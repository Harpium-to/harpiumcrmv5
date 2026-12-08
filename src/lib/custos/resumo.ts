import type { SupabaseClient } from '@supabase/supabase-js'

import { resolveWhatsAppProvider } from '@/lib/channels/whatsapp-route'
import { startOfZonedDay, zonedDayKey } from '@/lib/reports/range'
import { latestRate, toBrl, type FxRate } from './cotacao'
import { buildTips } from './dicas'
import { aiSourceLabel, categoryLabel, sendOriginLabel } from './fontes'
import { loadPrices, priceKey } from './precos'
import type { CostReport } from './tipos'

// ============================================================
// One month of costs for one CRM (B3): what the Custos screen, its
// CSV, the budget check and the platform API all read. The loader
// asks the database for sums (094's functions), never for one row
// per message; `buildCostReport` puts them together and is pure.
// ============================================================

export interface AiCostRow {
  day: string
  source: string
  agent_id: string | null
  provider: string
  model: string
  calls: number
  prompt_tokens: number | string
  completion_tokens: number | string
  cost_usd: number | string
  unpriced_calls: number
}

export interface WaDailyRow {
  day: string
  category: string
  pricing_type: string
  volume: number
  cost: number | string | null
  currency: string | null
  source: string
}

export interface CostInputs {
  month: string
  timezone: string
  now: Date
  fx: FxRate | null
  aiRows: AiCostRow[]
  agentNames: Map<string, string>
  conversationsServed: number
  waDaily: WaDailyRow[]
  billing: { origin: string; category: string; billable: number; free: number }[]
  broadcasts: { broadcast_id: string; name: string; created_at: string; category: string; billable: number }[]
  settings: {
    budget_brl: number | string | null
    uazapi_monthly_brl: number | string | null
    wa_fetched_at: string | null
    wa_fetch_error: string | null
  } | null
  provider: CostReport['whatsapp']['provider']
  unofficialVolume: number | null
  previous: { aiUsd: number; waDaily: WaDailyRow[] } | null
  reclassified: { name: string; from: string; to: string }[]
  /**
   * The models with a price in the table today, as `provider:model`
   * (dated snapshots folded, see priceKey). A call logged before its
   * model had a price stays "sem preço", but the model no longer is:
   * no tip asks the agency for a price it already set. Left out (or
   * unreadable): every model with unpriced calls counts as unpriced.
   */
  pricedModels?: Set<string> | null
}

const n = (v: unknown) => {
  const x = Number(v)
  return Number.isFinite(x) ? x : 0
}
const round2 = (v: number) => Math.round(v * 100) / 100

/** First and last+1 day of a month, as YYYY-MM-DD. */
export function monthDays(month: string): { first: string; next: string; keys: string[] } {
  const [y, m] = month.split('-').map(Number)
  const keys: string[] = []
  const d = new Date(Date.UTC(y, m - 1, 1))
  while (d.getUTCMonth() === m - 1) {
    keys.push(d.toISOString().slice(0, 10))
    d.setUTCDate(d.getUTCDate() + 1)
  }
  const next = new Date(Date.UTC(y, m, 1)).toISOString().slice(0, 10)
  return { first: keys[0], next, keys }
}

/** The month's bounds as instants in the CRM's zone. */
export function monthBounds(month: string, timezone: string): { from: Date; to: Date } {
  const { first, next } = monthDays(month)
  return { from: startOfZonedDay(first, timezone), to: startOfZonedDay(next, timezone) }
}

export function previousMonth(month: string): string {
  const [y, m] = month.split('-').map(Number)
  const d = new Date(Date.UTC(y, m - 2, 1))
  return d.toISOString().slice(0, 7)
}

export function currentMonth(now: Date, timezone: string): string {
  return zonedDayKey(now, timezone).slice(0, 7)
}

function waBrl(row: Pick<WaDailyRow, 'cost' | 'currency'>, fx: FxRate | null): number {
  if (row.cost === null || row.cost === undefined) return 0
  return toBrl(n(row.cost), row.currency, fx) ?? 0
}

export function buildCostReport(input: CostInputs): CostReport {
  const { fx } = input
  const usdBrl = fx?.usdBrl ?? 0
  const { first, next, keys } = monthDays(input.month)
  const inMonth = (day: string) => day >= first && day < next

  // ---- AI
  const bySource = new Map<string, { usd: number; calls: number }>()
  const byModel = new Map<
    string,
    { provider: string; model: string; usd: number; calls: number; tokens: number; unpricedCalls: number; priced: boolean }
  >()
  const byAgent = new Map<string, { usd: number; calls: number }>()
  const pairs = new Map<string, { who: string; model: string; usd: number }>()
  const aiDaily = new Map<string, number>()
  let aiUsd = 0
  let aiCalls = 0
  let unpriced = 0
  let servingUsd = 0
  for (const r of input.aiRows) {
    const usd = n(r.cost_usd)
    aiUsd += usd
    aiCalls += n(r.calls)
    unpriced += n(r.unpriced_calls)
    if (r.source === 'auto_reply' || r.source === 'agent') servingUsd += usd
    aiDaily.set(r.day, (aiDaily.get(r.day) ?? 0) + usd)

    const s = bySource.get(r.source) ?? { usd: 0, calls: 0 }
    s.usd += usd
    s.calls += n(r.calls)
    bySource.set(r.source, s)

    const mk = `${r.provider}:${r.model}`
    const m = byModel.get(mk) ?? {
      provider: r.provider,
      model: r.model,
      usd: 0,
      calls: 0,
      tokens: 0,
      unpricedCalls: 0,
      priced: false,
    }
    m.usd += usd
    m.calls += n(r.calls)
    m.tokens += n(r.prompt_tokens) + n(r.completion_tokens)
    m.unpricedCalls += n(r.unpriced_calls)
    byModel.set(mk, m)

    if (r.agent_id) {
      const a = byAgent.get(r.agent_id) ?? { usd: 0, calls: 0 }
      a.usd += usd
      a.calls += n(r.calls)
      byAgent.set(r.agent_id, a)
    }

    // Worded to follow "vem": "do agente Fê", "da função Harpi".
    const who = r.agent_id
      ? `do agente ${input.agentNames.get(r.agent_id) ?? 'removido'}`
      : `da função ${aiSourceLabel(r.source)}`
    const pk = `${who}|${r.model}`
    const p = pairs.get(pk) ?? { who, model: r.model, usd: 0 }
    p.usd += usd
    pairs.set(pk, p)
  }

  // Priced today: by the table when it was read; otherwise all we know
  // is whether every call of the month came with a price.
  for (const m of byModel.values()) {
    m.priced = input.pricedModels
      ? input.pricedModels.has(`${m.provider}:${priceKey(m.model)}`)
      : m.unpricedCalls === 0
  }

  // ---- WhatsApp
  const waRows = input.waDaily.filter((r) => inMonth(r.day))
  const catCost = new Map<string, { volume: number; brl: number }>()
  const waDaily = new Map<string, number>()
  let waTotal = 0
  let waVolume = 0
  let estimated = false
  for (const r of waRows) {
    const brl = waBrl(r, fx)
    waTotal += brl
    waVolume += n(r.volume)
    if (r.source === 'estimativa') estimated = true
    waDaily.set(r.day, (waDaily.get(r.day) ?? 0) + brl)
    const c = catCost.get(r.category) ?? { volume: 0, brl: 0 }
    c.volume += n(r.volume)
    c.brl += brl
    catCost.set(r.category, c)
  }

  // The day's total is Meta's; each origin gets its share of the
  // charged messages of each category.
  const billableByCat = new Map<string, number>()
  for (const b of input.billing) billableByCat.set(b.category, (billableByCat.get(b.category) ?? 0) + n(b.billable))
  const perBillable = (category: string) => {
    const count = billableByCat.get(category) ?? 0
    const cost = catCost.get(category)?.brl ?? 0
    return count > 0 ? cost / count : 0
  }
  const byOrigin = new Map<string, { billable: number; free: number; brl: number }>()
  for (const b of input.billing) {
    const o = byOrigin.get(b.origin) ?? { billable: 0, free: 0, brl: 0 }
    o.billable += n(b.billable)
    o.free += n(b.free)
    o.brl += n(b.billable) * perBillable(b.category)
    byOrigin.set(b.origin, o)
  }
  // Charged by Meta, with no notice kept (before 094, or a notice that
  // never came): shown as such rather than dropped.
  for (const [category, c] of catCost) {
    if (c.brl > 0 && !billableByCat.get(category)) {
      const o = byOrigin.get('outro') ?? { billable: 0, free: 0, brl: 0 }
      o.brl += c.brl
      byOrigin.set('outro', o)
    }
  }

  const fixedBrl = n(input.settings?.uazapi_monthly_brl)
  const aiBrl = aiUsd * usdBrl
  const total = aiBrl + waTotal + fixedBrl

  // ---- Pace
  let projectionBrl: number | null = null
  const isCurrentMonth = currentMonth(input.now, input.timezone) === input.month
  if (isCurrentMonth) {
    const elapsed = Number(zonedDayKey(input.now, input.timezone).slice(8, 10))
    projectionBrl = round2(((aiBrl + waTotal) / Math.max(1, elapsed)) * keys.length + fixedBrl)
  }
  let previousBrl: number | null = null
  if (input.previous) {
    const { first: pf, next: pn } = monthDays(previousMonth(input.month))
    const prevWa = input.previous.waDaily
      .filter((r) => r.day >= pf && r.day < pn)
      .reduce((sum, r) => sum + waBrl(r, fx), 0)
    previousBrl = round2(input.previous.aiUsd * usdBrl + prevWa + fixedBrl)
  }

  const budget = input.settings?.budget_brl === null || input.settings?.budget_brl === undefined ? null : n(input.settings.budget_brl)

  const report: Omit<CostReport, 'tips'> = {
    month: input.month,
    timezone: input.timezone,
    isCurrentMonth,
    fx,
    totals: {
      brl: round2(total),
      aiBrl: round2(aiBrl),
      whatsappBrl: round2(waTotal),
      fixedBrl: round2(fixedBrl),
      previousBrl,
      projectionBrl,
    },
    ai: {
      usd: Math.round(aiUsd * 1e6) / 1e6,
      calls: aiCalls,
      unpricedCalls: unpriced,
      bySource: [...bySource]
        .map(([source, v]) => ({ source, label: aiSourceLabel(source), usd: v.usd, calls: v.calls }))
        .sort((a, b) => b.usd - a.usd || b.calls - a.calls),
      byModel: [...byModel.values()].sort((a, b) => b.usd - a.usd || b.calls - a.calls),
      byAgent: [...byAgent]
        .map(([agentId, v]) => ({ agentId, name: input.agentNames.get(agentId) ?? 'Agente removido', usd: v.usd, calls: v.calls }))
        .sort((a, b) => b.usd - a.usd),
      conversationsServed: input.conversationsServed,
      costPerConversationBrl:
        input.conversationsServed > 0 && usdBrl > 0 ? round2((servingUsd * usdBrl) / input.conversationsServed) : null,
    },
    whatsapp: {
      provider: input.provider,
      brl: round2(waTotal),
      volume: waVolume,
      estimated,
      fetchedAt: input.settings?.wa_fetched_at ?? null,
      fetchError: input.settings?.wa_fetch_error ?? null,
      byCategory: [...catCost]
        .map(([category, v]) => ({ category, label: categoryLabel(category), volume: v.volume, brl: round2(v.brl) }))
        .sort((a, b) => b.brl - a.brl || b.volume - a.volume),
      byOrigin: [...byOrigin]
        .map(([origin, v]) => ({ origin, label: sendOriginLabel(origin), billable: v.billable, free: v.free, brl: round2(v.brl) }))
        .sort((a, b) => b.brl - a.brl || b.billable - a.billable),
      topBroadcasts: input.broadcasts
        .map((b) => ({
          id: b.broadcast_id,
          name: b.name,
          createdAt: b.created_at,
          category: b.category,
          billable: n(b.billable),
          brl: round2(n(b.billable) * perBillable(b.category)),
        }))
        .sort((a, b) => b.brl - a.brl || b.billable - a.billable)
        .slice(0, 5),
      unofficialVolume: input.unofficialVolume,
    },
    daily: keys.map((day) => ({
      day,
      aiBrl: round2((aiDaily.get(day) ?? 0) * usdBrl),
      whatsappBrl: round2(waDaily.get(day) ?? 0),
    })),
    budget: {
      brl: budget,
      usedPct: budget && budget > 0 ? Math.round((total / budget) * 1000) / 10 : null,
      uazapiMonthlyBrl: input.settings?.uazapi_monthly_brl === null || input.settings?.uazapi_monthly_brl === undefined ? null : fixedBrl,
    },
  }

  const topAiPair = [...pairs.values()].sort((a, b) => b.usd - a.usd)[0] ?? null
  // Only a model still missing from the table: its old calls alone are
  // no reason to ask for a price.
  const unpricedModels = [...byModel.values()].filter((m) => m.unpricedCalls > 0 && !m.priced).map((m) => m.model)
  const tips = buildTips({
    report,
    topAiPair,
    reclassified: input.reclassified,
    utilityBillable: billableByCat.get('utility') ?? 0,
    unpricedModels,
  })
  return { ...report, tips }
}

// ------------------------------------------------------------
// Loader
// ------------------------------------------------------------

async function rows<T>(p: PromiseLike<{ data: unknown; error: unknown }>): Promise<T[]> {
  try {
    const { data, error } = await p
    return error || !Array.isArray(data) ? [] : (data as T[])
  } catch {
    return []
  }
}

/**
 * Everything the month needs, read under the caller's client: the
 * functions and tables are owner/admin-only, so a session client sees
 * its own CRM's spend and nothing for a lower role; the service role
 * (cron, agency, platform API) sees all.
 */
export async function loadCostInputs(
  db: SupabaseClient,
  accountId: string,
  opts: { month: string; timezone: string; now?: Date; fx?: FxRate | null },
): Promise<CostInputs> {
  const now = opts.now ?? new Date()
  const { from, to } = monthBounds(opts.month, opts.timezone)
  const prev = previousMonth(opts.month)
  const prevBounds = monthBounds(prev, opts.timezone)
  const { first: prevFirst } = monthDays(prev)
  const { next } = monthDays(opts.month)
  const span = { p_account: accountId, p_from: from.toISOString(), p_to: to.toISOString() }

  const [aiRows, prevAi, served, waDaily, billing, broadcasts, settingsRes, agents, reclassified, fx, provider, prices] =
    await Promise.all([
      rows<AiCostRow>(db.rpc('ai_cost_rows', { ...span, p_tz: opts.timezone })),
      rows<AiCostRow>(
        db.rpc('ai_cost_rows', {
          p_account: accountId,
          p_from: prevBounds.from.toISOString(),
          p_to: prevBounds.to.toISOString(),
          p_tz: opts.timezone,
        }),
      ),
      db.rpc('ai_conversations_served', span).then(
        (r) => (r.error ? 0 : n(r.data)),
        () => 0,
      ),
      rows<WaDailyRow>(
        db
          .from('whatsapp_cost_daily')
          .select('day, category, pricing_type, volume, cost, currency, source')
          .eq('account_id', accountId)
          .gte('day', prevFirst)
          .lt('day', next)
          .limit(5000),
      ),
      rows<CostInputs['billing'][number]>(db.rpc('whatsapp_billing_rows', span)),
      rows<CostInputs['broadcasts'][number]>(db.rpc('whatsapp_broadcast_billing', { ...span, p_limit: 5 })),
      db
        .from('account_cost_settings')
        .select('budget_brl, uazapi_monthly_brl, wa_fetched_at, wa_fetch_error')
        .eq('account_id', accountId)
        .maybeSingle()
        .then(
          (r) => (r.error ? null : (r.data as CostInputs['settings'])),
          () => null,
        ),
      rows<{ id: string; name: string }>(db.from('agents').select('id, name').eq('account_id', accountId)),
      rows<{ name: string; category: string; previous_category: string | null }>(
        db
          .from('message_templates')
          .select('name, category, previous_category')
          .eq('account_id', accountId)
          .gte('category_changed_at', from.toISOString())
          .lt('category_changed_at', to.toISOString()),
      ),
      opts.fx !== undefined ? Promise.resolve(opts.fx) : latestRate(db).catch(() => null),
      resolveWhatsAppProvider(db, accountId).catch(() => null),
      loadPrices(db).catch(() => null),
    ])

  let unofficialVolume: number | null = null
  if (provider && provider !== 'meta') {
    unofficialVolume = await db.rpc('outbound_message_count', span).then(
      (r) => (r.error ? null : n(r.data)),
      () => null,
    )
  }

  return {
    month: opts.month,
    timezone: opts.timezone,
    now,
    fx,
    aiRows,
    agentNames: new Map(agents.map((a) => [a.id, a.name])),
    conversationsServed: served,
    waDaily,
    billing,
    broadcasts,
    settings: settingsRes,
    provider: provider as CostReport['whatsapp']['provider'],
    unofficialVolume,
    previous: { aiUsd: prevAi.reduce((s, r) => s + n(r.cost_usd), 0), waDaily },
    reclassified: reclassified
      .filter((t) => t.previous_category)
      .map((t) => ({ name: t.name, from: t.previous_category!, to: t.category })),
    // An empty table reads as "could not tell": the old behaviour.
    pricedModels: prices && prices.size > 0 ? new Set(prices.keys()) : null,
  }
}

export async function loadCostReport(
  db: SupabaseClient,
  accountId: string,
  opts: { month: string; timezone: string; now?: Date; fx?: FxRate | null },
): Promise<CostReport> {
  return buildCostReport(await loadCostInputs(db, accountId, opts))
}
