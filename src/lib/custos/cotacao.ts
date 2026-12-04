import type { SupabaseClient } from '@supabase/supabase-js'

// ============================================================
// The dollar (B3): Banco Central's PTAX (selling rate), fetched once a
// day by the cron and kept in fx_rates (094). The screens convert with
// the latest one they find and say which day it is from.
// ============================================================

const PTAX_URL =
  'https://olinda.bcb.gov.br/olinda/servico/PTAX/versao/v1/odata/' +
  'CotacaoDolarPeriodo(dataInicial=@dataInicial,dataFinalCotacao=@dataFinalCotacao)'

const DAY_MS = 86_400_000
/** A rate fetched less than this ago is not fetched again. */
const REFRESH_MS = 12 * 60 * 60_000

export interface FxRate {
  /** The day the Banco Central published it (YYYY-MM-DD). */
  day: string
  usdBrl: number
}

/** MM-DD-YYYY, the format the Olinda API takes. */
function bcbDate(d: Date): string {
  const p = (n: number) => String(n).padStart(2, '0')
  return `${p(d.getUTCMonth() + 1)}-${p(d.getUTCDate())}-${d.getUTCFullYear()}`
}

/** The last rate in an Olinda answer, or null. Pure. */
export function parsePtax(json: unknown): FxRate | null {
  const rows = (json as { value?: { cotacaoVenda?: number; dataHoraCotacao?: string }[] } | null)?.value ?? []
  let best: FxRate | null = null
  for (const r of rows) {
    const rate = Number(r.cotacaoVenda)
    const day = typeof r.dataHoraCotacao === 'string' ? r.dataHoraCotacao.slice(0, 10) : ''
    if (!(rate > 0) || !/^\d{4}-\d{2}-\d{2}$/.test(day)) continue
    if (!best || day >= best.day) best = { day, usdBrl: rate }
  }
  return best
}

/** The latest PTAX of the last week (weekends and holidays have none). */
export async function fetchPtax(now: Date, fetchImpl: typeof fetch = fetch): Promise<FxRate | null> {
  const from = new Date(now.getTime() - 7 * DAY_MS)
  const url =
    `${PTAX_URL}?@dataInicial='${bcbDate(from)}'&@dataFinalCotacao='${bcbDate(now)}'` +
    `&$format=json&$select=cotacaoVenda,dataHoraCotacao`
  const res = await fetchImpl(url, { signal: AbortSignal.timeout(15_000) })
  if (!res.ok) throw new Error(`Banco Central respondeu ${res.status}`)
  return parsePtax(await res.json())
}

/**
 * The cron step: fetch and keep today's rate, at most twice a day.
 * Never throws (a missing rate only means the screens use an older one).
 */
export async function refreshFxRate(
  db: SupabaseClient,
  now: Date,
  fetchImpl: typeof fetch = fetch,
): Promise<FxRate | null> {
  try {
    const { data: last, error } = await db
      .from('fx_rates')
      .select('day, usd_brl, fetched_at')
      .order('day', { ascending: false })
      .limit(1)
      .maybeSingle()
    if (error) return null // before 094
    const row = last as { day: string; usd_brl: number | string; fetched_at: string } | null
    if (row && now.getTime() - new Date(row.fetched_at).getTime() < REFRESH_MS) {
      return { day: row.day, usdBrl: Number(row.usd_brl) }
    }
    const rate = await fetchPtax(now, fetchImpl)
    if (!rate) return row ? { day: row.day, usdBrl: Number(row.usd_brl) } : null
    await db
      .from('fx_rates')
      .upsert(
        { day: rate.day, usd_brl: rate.usdBrl, source: 'bcb_ptax', fetched_at: now.toISOString() },
        { onConflict: 'day' },
      )
    return rate
  } catch (err) {
    console.error('[custos] dollar rate not refreshed:', err instanceof Error ? err.message : err)
    return null
  }
}

/** The latest rate kept, or null when there is none yet. */
export async function latestRate(db: SupabaseClient): Promise<FxRate | null> {
  const { data, error } = await db
    .from('fx_rates')
    .select('day, usd_brl')
    .order('day', { ascending: false })
    .limit(1)
    .maybeSingle()
  if (error || !data) return null
  const row = data as { day: string; usd_brl: number | string }
  const usdBrl = Number(row.usd_brl)
  return usdBrl > 0 ? { day: row.day, usdBrl } : null
}

/** An amount in reais; null when it is in dollars and there is no rate. */
export function toBrl(amount: number, currency: string | null, rate: FxRate | null): number | null {
  if (!currency || currency === 'BRL') return amount
  if (currency === 'USD') return rate ? amount * rate.usdBrl : null
  return null
}
