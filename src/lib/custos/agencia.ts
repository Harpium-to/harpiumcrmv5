import type { SupabaseClient } from '@supabase/supabase-js'

import { latestRate, type FxRate } from './cotacao'
import { monthBounds } from './resumo'

// ============================================================
// The agency's view (B3): every CRM's month side by side, from one
// SQL call (agencia_cost_totals, service role only). Same money rules
// as the CRM's own screen: AI in dollars × PTAX, WhatsApp in the
// account's currency, the QR code's fixed cost added as is.
// ============================================================

/** The agency counts months in Brazil's time. */
export const AGENCY_TIMEZONE = 'America/Sao_Paulo'

export interface AgencyCostRow {
  accountId: string
  name: string
  aiBrl: number
  aiUsd: number
  aiCalls: number
  aiUnpricedCalls: number
  whatsappBrl: number
  whatsappVolume: number
  whatsappEstimated: boolean
  fixedBrl: number
  totalBrl: number
  budgetBrl: number | null
  budgetPct: number | null
}

const n = (v: unknown) => {
  const x = Number(v)
  return Number.isFinite(x) ? x : 0
}
const round2 = (v: number) => Math.round(v * 100) / 100

interface TotalsRow {
  account_id: string
  ai_usd: number | string
  ai_calls: number
  ai_unpriced_calls: number
  wa_brl: number | string
  wa_usd: number | string
  wa_volume: number
  wa_estimated: boolean
  uazapi_monthly_brl: number | string | null
  budget_brl: number | string | null
}

/** Pure: the SQL rows and names into the table the page shows. */
export function agencyRows(
  totals: TotalsRow[],
  names: Map<string, string>,
  fx: FxRate | null,
): AgencyCostRow[] {
  const rate = fx?.usdBrl ?? 0
  return totals
    .map((t) => {
      const aiBrl = n(t.ai_usd) * rate
      const whatsappBrl = n(t.wa_brl) + n(t.wa_usd) * rate
      const fixedBrl = n(t.uazapi_monthly_brl)
      const totalBrl = aiBrl + whatsappBrl + fixedBrl
      const budgetBrl = t.budget_brl === null ? null : n(t.budget_brl)
      return {
        accountId: t.account_id,
        name: names.get(t.account_id) ?? 'CRM sem nome',
        aiBrl: round2(aiBrl),
        aiUsd: n(t.ai_usd),
        aiCalls: n(t.ai_calls),
        aiUnpricedCalls: n(t.ai_unpriced_calls),
        whatsappBrl: round2(whatsappBrl),
        whatsappVolume: n(t.wa_volume),
        whatsappEstimated: t.wa_estimated === true,
        fixedBrl: round2(fixedBrl),
        totalBrl: round2(totalBrl),
        budgetBrl,
        budgetPct: budgetBrl && budgetBrl > 0 ? Math.round((totalBrl / budgetBrl) * 1000) / 10 : null,
      }
    })
    .filter((r) => r.totalBrl > 0 || r.aiCalls > 0 || r.whatsappVolume > 0 || r.budgetBrl !== null)
    .sort((a, b) => b.totalBrl - a.totalBrl || b.aiCalls - a.aiCalls)
}

/** Service role only. Throws when 094 is not applied. */
export async function loadAgencyCosts(
  admin: SupabaseClient,
  month: string,
): Promise<{ month: string; fx: FxRate | null; rows: AgencyCostRow[] }> {
  const { from, to } = monthBounds(month, AGENCY_TIMEZONE)
  const [totals, accounts, fx] = await Promise.all([
    admin.rpc('agencia_cost_totals', { p_from: from.toISOString(), p_to: to.toISOString() }),
    admin.from('accounts').select('id, name'),
    latestRate(admin).catch(() => null),
  ])
  if (totals.error) throw new Error(totals.error.message)
  const names = new Map(((accounts.data ?? []) as { id: string; name: string | null }[]).map((a) => [a.id, a.name ?? '']))
  return { month, fx, rows: agencyRows((totals.data ?? []) as TotalsRow[], names, fx) }
}

// ------------------------------------------------------------
// Price tables (edited by the agency)
// ------------------------------------------------------------

export interface AiPriceInput {
  provider: 'openai' | 'anthropic'
  model: string
  input_usd: number
  output_usd: number
  cache_read_usd: number | null
  cache_write_usd: number | null
  long_context_tokens: number | null
  long_input_usd: number | null
  long_output_usd: number | null
}

export interface WhatsappPriceInput {
  country: string
  category: 'marketing' | 'utility' | 'authentication' | 'service'
  price: number
  currency: 'USD' | 'BRL'
}

function money(v: unknown, opts: { optional: boolean }): number | null | 'bad' {
  if (v === null || v === undefined || v === '') return opts.optional ? null : 'bad'
  const x = typeof v === 'number' ? v : Number(String(v).replace(',', '.'))
  return Number.isFinite(x) && x >= 0 && x < 100_000 ? x : 'bad'
}

/** Validate an AI price from the page; a string is the error. */
export function parseAiPrice(body: Record<string, unknown>): AiPriceInput | string {
  const provider = body.provider
  if (provider !== 'openai' && provider !== 'anthropic') return 'Provedor inválido.'
  const model = typeof body.model === 'string' ? body.model.trim().toLowerCase() : ''
  if (!/^[a-z0-9][a-z0-9._-]{0,99}$/.test(model)) return 'Nome do modelo inválido.'
  const fields = {
    input_usd: money(body.input_usd, { optional: false }),
    output_usd: money(body.output_usd, { optional: false }),
    cache_read_usd: money(body.cache_read_usd, { optional: true }),
    cache_write_usd: money(body.cache_write_usd, { optional: true }),
    long_input_usd: money(body.long_input_usd, { optional: true }),
    long_output_usd: money(body.long_output_usd, { optional: true }),
  }
  for (const [k, v] of Object.entries(fields)) if (v === 'bad') return `Valor inválido em ${k}.`
  const longRaw = body.long_context_tokens
  const long =
    longRaw === null || longRaw === undefined || longRaw === '' ? null : Math.round(Number(longRaw))
  if (long !== null && !(long > 0 && long < 100_000_000)) return 'Limite de contexto longo inválido.'
  return { provider, model, ...(fields as Omit<AiPriceInput, 'provider' | 'model' | 'long_context_tokens'>), long_context_tokens: long }
}

export function parseWhatsappPrice(body: Record<string, unknown>): WhatsappPriceInput | string {
  const country = typeof body.country === 'string' ? body.country.trim().toUpperCase() : 'BR'
  if (!/^[A-Z]{2}$/.test(country)) return 'País inválido (duas letras, ex.: BR).'
  const category = body.category
  if (category !== 'marketing' && category !== 'utility' && category !== 'authentication' && category !== 'service') {
    return 'Categoria inválida.'
  }
  const price = money(body.price, { optional: false })
  if (price === 'bad' || price === null) return 'Preço inválido.'
  const currency = body.currency === 'BRL' ? 'BRL' : body.currency === 'USD' ? 'USD' : null
  if (!currency) return 'Moeda inválida.'
  return { country, category, price, currency }
}
