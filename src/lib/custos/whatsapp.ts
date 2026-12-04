import type { SupabaseClient } from '@supabase/supabase-js'

import { decrypt } from '@/lib/whatsapp/encryption'
import { supabaseAdmin } from '@/lib/whatsapp/admin-client'
import type { SendOrigin } from './fontes'

// ============================================================
// What the official WhatsApp cost (B2).
//
// Two sources, kept apart on purpose:
//   - Meta's cost report (pricing_analytics), fetched once a day: the
//     real value per day, category, country and pricing type. That is
//     the total the screen shows.
//   - The pricing part of each delivery notice: charged or free, and
//     the category, per message. With who sent it (send origins) this
//     splits the day's total by origin and by broadcast, in proportion,
//     because Meta never gives the value message by message.
// Everything here is best-effort: a cost that cannot be recorded must
// never fail a send or a webhook.
// ============================================================

/** The `pricing` object of a status notice (Cloud API). */
export interface StatusPricing {
  pricing_model?: string
  /** regular | free_customer_service | free_entry_point (since 2025). */
  type?: string
  category?: string
  /** Deprecated by Meta; read only when `type` is missing. */
  billable?: boolean
}

export interface MessageBilling {
  category: string
  pricingType: string | null
  billable: boolean
}

/** The charge a status notice describes, or null when it has none. */
export function billingOf(pricing: StatusPricing | null | undefined): MessageBilling | null {
  if (!pricing || typeof pricing !== 'object') return null
  const category = typeof pricing.category === 'string' ? pricing.category.trim().toLowerCase() : ''
  if (!category) return null
  const type = typeof pricing.type === 'string' && pricing.type.trim() ? pricing.type.trim().toLowerCase() : null
  return {
    category: category.slice(0, 60),
    pricingType: type ? type.slice(0, 60) : null,
    billable: type ? type === 'regular' : pricing.billable === true,
  }
}

// ------------------------------------------------------------
// Who sent it
// ------------------------------------------------------------

/**
 * Remember who sent a message, for the sends the database cannot tell
 * apart on its own (the public API, agenda notices: both are stored as
 * a person's message). Broadcasts, automations and the AI are told by
 * their own rows; see `resolveSendOrigin`.
 */
export async function noteSendOrigin(accountId: string, waMessageId: string, origin: SendOrigin): Promise<void> {
  if (!waMessageId) return
  try {
    const { error } = await supabaseAdmin()
      .from('whatsapp_send_origins')
      .upsert(
        { account_id: accountId, wa_message_id: waMessageId.slice(0, 200), origin },
        { onConflict: 'account_id,wa_message_id', ignoreDuplicates: true },
      )
    // Before 094 the table is missing: nothing to keep.
    if (error && error.code !== '42P01' && error.code !== 'PGRST205') {
      console.error('[custos] send origin not kept:', error.message)
    }
  } catch (err) {
    console.error('[custos] send origin threw:', err)
  }
}

export interface ResolvedOrigin {
  origin: SendOrigin
  broadcastId: string | null
}

/**
 * Where a message came from, in this order: what the sender noted;
 * a broadcast recipient row; the stored message (the AI marks its
 * replies, automations and flows send as 'bot', people as 'agent').
 */
export async function resolveSendOrigin(
  db: SupabaseClient,
  accountId: string,
  waMessageId: string,
): Promise<ResolvedOrigin> {
  const noted = await db
    .from('whatsapp_send_origins')
    .select('origin')
    .eq('account_id', accountId)
    .eq('wa_message_id', waMessageId)
    .maybeSingle()
  const notedOrigin = (noted.data as { origin?: SendOrigin } | null)?.origin
  if (notedOrigin) return { origin: notedOrigin, broadcastId: null }

  const recipient = await db
    .from('broadcast_recipients')
    .select('broadcast_id, broadcasts!inner(account_id)')
    .eq('whatsapp_message_id', waMessageId)
    .eq('broadcasts.account_id', accountId)
    .limit(1)
    .maybeSingle()
  const broadcastId = (recipient.data as { broadcast_id?: string } | null)?.broadcast_id
  if (broadcastId) return { origin: 'disparo', broadcastId }

  const message = await db
    .from('messages')
    .select('sender_type, ai_generated, conversations!inner(account_id)')
    .eq('message_id', waMessageId)
    .eq('conversations.account_id', accountId)
    .limit(1)
    .maybeSingle()
  const row = message.data as { sender_type?: string; ai_generated?: boolean } | null
  if (row?.ai_generated) return { origin: 'agente', broadcastId: null }
  if (row?.sender_type === 'bot') return { origin: 'automacao', broadcastId: null }
  if (row?.sender_type === 'agent') return { origin: 'manual', broadcastId: null }
  return { origin: 'outro', broadcastId: null }
}

// A number's CRM, for the status notices (one query per number every
// few minutes rather than per notice: a broadcast brings thousands).
const ACCOUNT_TTL_MS = 5 * 60_000
const accountByNumber = new Map<string, { at: number; accountId: string | null }>()

async function accountOfNumber(db: SupabaseClient, phoneNumberId: string): Promise<string | null> {
  const hit = accountByNumber.get(phoneNumberId)
  if (hit && Date.now() - hit.at < ACCOUNT_TTL_MS) return hit.accountId
  const { data, error } = await db
    .from('whatsapp_config')
    .select('account_id')
    .eq('phone_number_id', phoneNumberId)
    .limit(2)
  if (error) return null
  const rows = (data ?? []) as { account_id: string | null }[]
  // Two CRMs on one number (coexistence moves) is ambiguous: skip.
  const accountId = rows.length === 1 ? rows[0].account_id : null
  accountByNumber.set(phoneNumberId, { at: Date.now(), accountId })
  return accountId
}

/** Tests. */
export function clearNumberCache(): void {
  accountByNumber.clear()
}

/**
 * Keep the pricing part of a status notice. Meta repeats it on the
 * 'sent' and the 'delivered' notice; the second one may also find the
 * origin the first one raced (the sender notes it right after Meta
 * answers), so the row is rewritten, not kept from the first.
 */
export async function recordMessageBilling(
  db: SupabaseClient,
  args: { phoneNumberId: string | null | undefined; waMessageId: string; pricing: StatusPricing | null | undefined },
): Promise<void> {
  const billing = billingOf(args.pricing)
  if (!billing || !args.phoneNumberId || !args.waMessageId) return
  try {
    const accountId = await accountOfNumber(db, args.phoneNumberId)
    if (!accountId) return
    const { origin, broadcastId } = await resolveSendOrigin(db, accountId, args.waMessageId)
    const { error } = await db.from('whatsapp_message_billing').upsert(
      {
        account_id: accountId,
        wa_message_id: args.waMessageId.slice(0, 200),
        category: billing.category,
        pricing_type: billing.pricingType,
        billable: billing.billable,
        origin,
        broadcast_id: broadcastId,
      },
      { onConflict: 'account_id,wa_message_id' },
    )
    if (error && error.code !== '42P01' && error.code !== 'PGRST205') {
      console.error('[custos] billing not kept:', error.message)
    }
  } catch (err) {
    console.error('[custos] billing threw:', err)
  }
}

// ------------------------------------------------------------
// Meta's cost report
// ------------------------------------------------------------

/** pricing_analytics is documented on this version; the rest of the
 *  app stays on META_API_VERSION. */
export const PRICING_API_BASE = 'https://graph.facebook.com/v27.0'

export interface CostDayRow {
  day: string
  category: string
  country: string
  pricingType: string
  volume: number
  /** null when Meta sent none (partner credit line). */
  cost: number | null
}

const pacificDay = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'America/Los_Angeles',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
})

/**
 * The data points of a pricing_analytics answer, one row per day,
 * category, country and pricing type (summed if Meta splits further,
 * e.g. per phone). The day is taken at the middle of the bucket in
 * Pacific time, Meta's day, so it is right whichever edge Meta uses.
 */
export function parsePricingAnalytics(json: unknown): CostDayRow[] {
  const root = json as { pricing_analytics?: { data?: { data_points?: unknown[] }[] } } | null
  const groups = root?.pricing_analytics?.data ?? []
  const out = new Map<string, CostDayRow>()
  for (const group of groups) {
    for (const raw of group?.data_points ?? []) {
      const p = raw as {
        start?: number
        end?: number
        country?: string
        pricing_type?: string
        pricing_category?: string
        volume?: number
        cost?: number | null
      }
      const start = Number(p.start)
      if (!Number.isFinite(start)) continue
      const end = Number.isFinite(Number(p.end)) ? Number(p.end) : start
      const day = pacificDay.format(new Date(((start + end) / 2) * 1000))
      const category = String(p.pricing_category ?? 'unknown').toLowerCase().slice(0, 60)
      const country = String(p.country ?? '').toUpperCase().slice(0, 8)
      const pricingType = String(p.pricing_type ?? '').toLowerCase().slice(0, 60)
      const key = `${day}|${category}|${country}|${pricingType}`
      const entry = out.get(key) ?? { day, category, country, pricingType, volume: 0, cost: null }
      entry.volume += Math.max(0, Math.round(Number(p.volume) || 0))
      if (p.cost !== undefined && p.cost !== null && Number.isFinite(Number(p.cost))) {
        entry.cost = (entry.cost ?? 0) + Math.max(0, Number(p.cost))
      }
      out.set(key, entry)
    }
  }
  return [...out.values()]
}

export interface CategoryPrice {
  country: string
  category: string
  price: number
  currency: string
}

/**
 * Fill a row Meta sent no value for: free types cost nothing; a
 * regular one is volume × the agency's price for that category and
 * country (Brazil when the country has none). No price, no value.
 */
export function estimateRow(
  row: CostDayRow,
  prices: CategoryPrice[],
): { cost: number | null; currency: string | null } {
  if (row.pricingType && row.pricingType !== 'regular') return { cost: 0, currency: null }
  const category = row.category === 'marketing_lite' ? 'marketing' : row.category.replace(/_international$/, '')
  const price =
    prices.find((p) => p.category === category && p.country === row.country) ??
    prices.find((p) => p.category === category && p.country === 'BR')
  if (!price) return { cost: null, currency: null }
  return { cost: Math.round(row.volume * price.price * 1e6) / 1e6, currency: price.currency }
}

export async function loadCategoryPrices(db: SupabaseClient): Promise<CategoryPrice[]> {
  const { data, error } = await db.from('whatsapp_category_prices').select('country, category, price, currency')
  if (error) return []
  return ((data ?? []) as Record<string, unknown>[]).map((r) => ({
    country: String(r.country),
    category: String(r.category),
    price: Number(r.price) || 0,
    currency: String(r.currency),
  }))
}

const DAY_MS = 86_400_000
/** Fetched once a day per CRM; a failure waits the same. */
const FETCH_EVERY_MS = 20 * 60 * 60_000
/** The last days are rewritten each time: Meta finishes a day late. */
const LOOKBACK_DAYS = 3

interface ConfigRow {
  account_id: string
  waba_id: string | null
  access_token: string | null
}

async function stamp(db: SupabaseClient, accountId: string, fields: Record<string, unknown>): Promise<void> {
  await db
    .from('account_cost_settings')
    .upsert({ account_id: accountId, ...fields, updated_at: new Date().toISOString() }, { onConflict: 'account_id' })
}

/** One CRM: fetch, fill the gaps, store. Returns the rows written. */
export async function syncAccountWhatsappCost(
  db: SupabaseClient,
  config: ConfigRow,
  now: Date,
  fetchImpl: typeof fetch = fetch,
): Promise<number> {
  const accountId = config.account_id
  try {
    if (!config.waba_id || !config.access_token) return 0
    const token = decrypt(config.access_token)
    const end = Math.floor(now.getTime() / 1000)
    const start = Math.floor((now.getTime() - LOOKBACK_DAYS * DAY_MS) / 1000)
    const analytics =
      `pricing_analytics.start(${start}).end(${end}).granularity(DAILY)` +
      `.metric_types(["COST","VOLUME"]).dimensions(["PRICING_CATEGORY","PRICING_TYPE","COUNTRY"])`
    const url = `${PRICING_API_BASE}/${encodeURIComponent(config.waba_id)}?fields=${encodeURIComponent(`currency,${analytics}`)}`
    const res = await fetchImpl(url, {
      headers: { Authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(20_000),
    })
    const body = (await res.json().catch(() => null)) as { currency?: string; error?: { message?: string } } | null
    if (!res.ok) throw new Error(body?.error?.message ?? `Meta respondeu ${res.status}`)

    const currency = typeof body?.currency === 'string' && /^[A-Z]{3}$/.test(body.currency) ? body.currency : null
    const rows = parsePricingAnalytics(body)
    const prices = rows.some((r) => r.cost === null && r.volume > 0) ? await loadCategoryPrices(db) : []
    const stamped = new Date().toISOString()
    const payload = rows.map((r) => {
      if (r.cost !== null) {
        return { ...base(accountId, r, stamped), cost: r.cost, currency, source: 'meta' }
      }
      const est = estimateRow(r, prices)
      return { ...base(accountId, r, stamped), cost: est.cost, currency: est.currency ?? currency, source: 'estimativa' }
    })
    if (payload.length > 0) {
      const { error } = await db
        .from('whatsapp_cost_daily')
        .upsert(payload, { onConflict: 'account_id,day,category,country,pricing_type' })
      if (error) throw new Error(error.message)
    }
    await stamp(db, accountId, { wa_fetched_at: stamped, wa_fetch_error: null, wa_currency: currency })
    return payload.length
  } catch (err) {
    const message = (err instanceof Error ? err.message : String(err)).slice(0, 500)
    await stamp(db, accountId, { wa_fetched_at: new Date().toISOString(), wa_fetch_error: message }).catch(() => {})
    return 0
  }
}

function base(accountId: string, r: CostDayRow, stamped: string) {
  return {
    account_id: accountId,
    day: r.day,
    category: r.category,
    country: r.country,
    pricing_type: r.pricingType,
    volume: r.volume,
    updated_at: stamped,
  }
}

/**
 * The daily step: every CRM with an official number whose report is
 * older than a day, a few per run so one cron call stays short.
 */
export async function syncWhatsappCosts(
  db: SupabaseClient,
  now: Date,
  opts: { limit?: number; fetchImpl?: typeof fetch } = {},
): Promise<{ accounts: number; rows: number }> {
  const { data: configs, error } = await db
    .from('whatsapp_config')
    .select('account_id, waba_id, access_token')
    .not('waba_id', 'is', null)
    .not('account_id', 'is', null)
  if (error) return { accounts: 0, rows: 0 }

  const { data: stamps, error: stampErr } = await db
    .from('account_cost_settings')
    .select('account_id, wa_fetched_at')
  // Before 094 there is nowhere to write: stop here.
  if (stampErr) return { accounts: 0, rows: 0 }
  const fetchedAt = new Map(
    ((stamps ?? []) as { account_id: string; wa_fetched_at: string | null }[]).map((s) => [s.account_id, s.wa_fetched_at]),
  )

  const due = ((configs ?? []) as ConfigRow[]).filter((c) => {
    const at = fetchedAt.get(c.account_id)
    return !at || now.getTime() - new Date(at).getTime() >= FETCH_EVERY_MS
  })
  let rows = 0
  const batch = due.slice(0, opts.limit ?? 10)
  for (const config of batch) {
    rows += await syncAccountWhatsappCost(db, config, now, opts.fetchImpl)
  }
  return { accounts: batch.length, rows }
}

/** Send origins are only needed until the delivery notice: a week. */
export async function cleanupSendOrigins(db: SupabaseClient, now: Date): Promise<void> {
  await db
    .from('whatsapp_send_origins')
    .delete()
    .lt('created_at', new Date(now.getTime() - 7 * DAY_MS).toISOString())
}

// ------------------------------------------------------------
// Template reclassification
// ------------------------------------------------------------

const CATEGORY_WORD: Record<string, string> = {
  marketing: 'Marketing',
  utility: 'Utilidade',
  authentication: 'Autenticação',
}

function categoryWord(c: string): string {
  return CATEGORY_WORD[c.toLowerCase()] ?? c
}

/**
 * Meta moved a template to another category: keep where it was and
 * tell the CRM's owner and admins, because the price per send changed.
 */
export async function noteTemplateCategoryChange(
  db: SupabaseClient,
  args: { accountId: string; templateId: string; name: string; from: string; to: string; at?: Date },
): Promise<void> {
  if (!args.from || !args.to || args.from.toLowerCase() === args.to.toLowerCase()) return
  try {
    const { error } = await db
      .from('message_templates')
      .update({ previous_category: args.from, category_changed_at: (args.at ?? new Date()).toISOString() })
      .eq('id', args.templateId)
    // Before 094: nothing to mark, nobody to tell in a type that exists.
    if (error) return

    const { data: admins } = await db
      .from('account_members')
      .select('user_id')
      .eq('account_id', args.accountId)
      .in('role', ['owner', 'admin'])
    const users = ((admins ?? []) as { user_id: string }[]).map((r) => r.user_id)
    if (users.length === 0) return
    const pricier = args.to.toLowerCase() === 'marketing'
    await db.from('notifications').insert(
      users.map((userId) => ({
        account_id: args.accountId,
        user_id: userId,
        type: 'custos',
        title: `A Meta mudou o modelo "${args.name}" para ${categoryWord(args.to)}`,
        body: pricier
          ? `Antes era ${categoryWord(args.from)}. Cada envio dele passa a custar mais.`
          : `Antes era ${categoryWord(args.from)}. O preço de cada envio mudou.`,
      })),
    )
  } catch (err) {
    console.error('[custos] category change not noted:', err)
  }
}

// ------------------------------------------------------------
// Estimate before a broadcast
// ------------------------------------------------------------

export interface SendEstimate {
  /** Per charged message, in `currency`. null: nothing to go by. */
  perMessage: number | null
  currency: string | null
  total: number | null
  /** 'historico': this CRM's last 30 days; 'tabela': the agency's price. */
  basis: 'historico' | 'tabela' | null
}

/**
 * "320 people × Marketing ≈ R$ X": this CRM's average cost per charged
 * message of the category over the last 30 days, or the agency's price
 * when there is no history yet.
 */
export async function estimateBroadcast(
  db: SupabaseClient,
  args: { accountId: string; category: string; count: number; now?: Date },
): Promise<SendEstimate> {
  const category = args.category.toLowerCase()
  const count = Math.max(0, Math.round(args.count))
  const since = new Date((args.now ?? new Date()).getTime() - 30 * DAY_MS).toISOString().slice(0, 10)
  const { data } = await db
    .from('whatsapp_cost_daily')
    .select('volume, cost, currency')
    .eq('account_id', args.accountId)
    .eq('category', category)
    .eq('pricing_type', 'regular')
    .gte('day', since)
  let volume = 0
  let cost = 0
  let currency: string | null = null
  for (const r of (data ?? []) as { volume: number; cost: number | string | null; currency: string | null }[]) {
    if (r.cost === null) continue
    // One currency per CRM in practice; a mixed history is not averaged.
    if (currency && r.currency && r.currency !== currency) continue
    currency = currency ?? r.currency
    volume += Number(r.volume) || 0
    cost += Number(r.cost) || 0
  }
  if (volume > 0 && currency) {
    const perMessage = cost / volume
    return { perMessage, currency, total: Math.round(perMessage * count * 100) / 100, basis: 'historico' }
  }
  const prices = await loadCategoryPrices(db)
  const price = prices.find((p) => p.category === category && p.country === 'BR')
  if (!price) return { perMessage: null, currency: null, total: null, basis: null }
  return {
    perMessage: price.price,
    currency: price.currency,
    total: Math.round(price.price * count * 100) / 100,
    basis: 'tabela',
  }
}
