import { daysSince, DEFAULT_STALE_DAYS } from '@/lib/tasks/lista'

// ============================================================
// Funil (C5): how long a deal sits in its stage, what a column adds up
// to, why deals were lost, and the board's filters. Pure rules for the
// board, the deal form and their tests.
// ============================================================

interface DealLike {
  status?: string | null
  value?: number | string | null
  stage_changed_at?: string | null
  created_at?: string | null
}

const isOpen = (d: DealLike) => !d.status || d.status === 'open'

export interface StageAge {
  days: number
  limit: number
  /** Open and past the stage's limit. */
  stale: boolean
}

/** Days in the current stage (since it entered, 093), against the
 *  stage's limit (095) or the default. Null for a closed deal. */
export function stageAge(
  deal: DealLike,
  stage: { stale_after_days?: number | null } | null | undefined,
  now: Date,
): StageAge | null {
  if (!isOpen(deal)) return null
  const days = daysSince(deal.stage_changed_at ?? deal.created_at ?? null, now)
  if (days === null) return null
  const limit = stage?.stale_after_days ?? DEFAULT_STALE_DAYS
  return { days, limit, stale: days > limit }
}

export function daysLabel(days: number): string {
  if (days <= 0) return 'hoje'
  return days === 1 ? 'há 1 dia' : `há ${days} dias`
}

/** The stage-limit box: blank is the default (null); else 1–365 days. */
export function staleDaysInput(raw: string): number | null {
  const n = Math.round(Number(raw.trim()))
  if (!raw.trim() || !Number.isFinite(n)) return null
  return Math.min(365, Math.max(1, n))
}

/** A column's money: what can still close — won and lost stay out. */
export function openTotal(deals: readonly DealLike[]): number {
  return deals.reduce((sum, d) => (isOpen(d) ? sum + (Number(d.value) || 0) : sum), 0)
}

// ------------------------------------------------------------
// Why it was lost
// ------------------------------------------------------------

export const LOST_REASONS = [
  'Preço',
  'Fechou com a concorrência',
  'Parou de responder',
  'Sem orçamento agora',
  'Não era o momento',
  'Fora do perfil',
] as const

/** A reason as saved: trimmed, at most 200 characters, never empty. */
export function cleanReason(raw: string): string | null {
  const r = raw.replace(/\s+/g, ' ').trim().slice(0, 200)
  return r || null
}

export interface ReasonCount {
  reason: string
  count: number
  value: number
}

/** Lost deals by reason, most frequent first. Same reason in other
 *  case counts once; no reason is "Sem motivo". */
export function lostReasonReport(
  deals: readonly (DealLike & { lost_reason?: string | null })[],
): ReasonCount[] {
  const by = new Map<string, ReasonCount>()
  for (const d of deals) {
    if (d.status !== 'lost') continue
    const reason = cleanReason(d.lost_reason ?? '') ?? 'Sem motivo'
    const key = reason.toLocaleLowerCase('pt-BR')
    const cur = by.get(key) ?? { reason, count: 0, value: 0 }
    cur.count += 1
    cur.value += Number(d.value) || 0
    by.set(key, cur)
  }
  return [...by.values()].sort((a, b) => b.count - a.count || b.value - a.value)
}

// ------------------------------------------------------------
// Filters
// ------------------------------------------------------------

/** 'all', 'mine', 'none' (nobody), or a profile id. */
export type OwnerFilter = string

export function matchesBoardFilters(
  deal: { assigned_to?: string | null; contact_id?: string | null },
  filters: { owner: OwnerFilter; tagIds: readonly string[] },
  ctx: { myProfileId: string | null; tagsByContact: ReadonlyMap<string, readonly string[]> },
): boolean {
  const owner = filters.owner
  if (owner === 'mine') {
    if (!ctx.myProfileId || deal.assigned_to !== ctx.myProfileId) return false
  } else if (owner === 'none') {
    if (deal.assigned_to) return false
  } else if (owner !== 'all' && deal.assigned_to !== owner) {
    return false
  }
  if (filters.tagIds.length > 0) {
    const tags = deal.contact_id ? ctx.tagsByContact.get(deal.contact_id) ?? [] : []
    if (!filters.tagIds.some((t) => tags.includes(t))) return false
  }
  return true
}

/** The soonest open task of each deal, from tasks already soonest first. */
export function nextTaskByDeal<T extends { deal_id?: string | null }>(tasks: readonly T[]): Map<string, T> {
  const out = new Map<string, T>()
  for (const t of tasks) if (t.deal_id && !out.has(t.deal_id)) out.set(t.deal_id, t)
  return out
}
