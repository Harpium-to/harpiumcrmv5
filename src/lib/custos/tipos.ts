// ============================================================
// The Custos screen's data (B3). Client-safe: the route builds it,
// the panel and the CSV read it. Money the screen shows is in reais;
// AI is measured in dollars and converted with the day's PTAX.
// ============================================================

export interface CostReport {
  /** YYYY-MM. */
  month: string
  timezone: string
  isCurrentMonth: boolean
  /** The rate used, or null: dollar amounts are then left out of the reais. */
  fx: { day: string; usdBrl: number } | null
  totals: {
    brl: number
    aiBrl: number
    whatsappBrl: number
    /** UAZAPI's fixed monthly cost, when set. */
    fixedBrl: number
    previousBrl: number | null
    /** To the end of the month at this pace; current month only. */
    projectionBrl: number | null
  }
  ai: {
    usd: number
    calls: number
    unpricedCalls: number
    bySource: { source: string; label: string; usd: number; calls: number }[]
    /** `priced`: the model has a price in the table today (its
     *  `unpricedCalls` are then calls logged before the price). */
    byModel: {
      provider: string
      model: string
      usd: number
      calls: number
      tokens: number
      unpricedCalls: number
      priced: boolean
    }[]
    byAgent: { agentId: string; name: string; usd: number; calls: number }[]
    conversationsServed: number
    costPerConversationBrl: number | null
  }
  whatsapp: {
    /** The door this CRM sends by. */
    provider: 'meta' | 'uazapi' | 'evolution' | null
    brl: number
    volume: number
    /** Some of the value is volume × the agency's table. */
    estimated: boolean
    fetchedAt: string | null
    fetchError: string | null
    byCategory: { category: string; label: string; volume: number; brl: number }[]
    byOrigin: { origin: string; label: string; billable: number; free: number; brl: number }[]
    topBroadcasts: { id: string; name: string; createdAt: string; category: string; billable: number; brl: number }[]
    /** Messages sent through the QR code this month (no per-message cost). */
    unofficialVolume: number | null
  }
  daily: { day: string; aiBrl: number; whatsappBrl: number }[]
  budget: { brl: number | null; usedPct: number | null; uazapiMonthlyBrl: number | null }
  tips: string[]
}

export function formatBrl(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return '—'
  return value.toLocaleString('pt-BR', {
    style: 'currency',
    currency: 'BRL',
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })
}

export function formatUsd(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return '—'
  return `US$ ${value.toLocaleString('pt-BR', {
    minimumFractionDigits: 2,
    maximumFractionDigits: value > 0 && value < 0.01 ? 4 : 2,
  })}`
}

/** "dezembro de 2026" for 2026-12. */
export function monthLabel(month: string): string {
  const [y, m] = month.split('-').map(Number)
  if (!y || !m) return month
  return new Date(Date.UTC(y, m - 1, 15)).toLocaleDateString('pt-BR', {
    month: 'long',
    year: 'numeric',
    timeZone: 'UTC',
  })
}

export function isMonthKey(v: unknown): v is string {
  return typeof v === 'string' && /^\d{4}-(0[1-9]|1[0-2])$/.test(v)
}

/**
 * A model's line in "IA por modelo": "sem preço" only while the table
 * has no price for it; calls logged before the price came are counted
 * as such, so nobody looks for a price that is already there.
 */
export function modelLabel(m: Pick<CostReport['ai']['byModel'][number], 'model' | 'unpricedCalls' | 'priced'>): string {
  if (m.unpricedCalls <= 0) return m.model
  if (!m.priced) return `${m.model} (sem preço)`
  return `${m.model} (${m.unpricedCalls} ${m.unpricedCalls === 1 ? 'chamada' : 'chamadas'} de antes do preço, sem valor)`
}
