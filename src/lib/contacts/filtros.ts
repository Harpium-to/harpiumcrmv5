// ============================================================
// The Contacts screen's filters (C6): what they hold, how a saved
// segment stores them, and what the database search (filter_contacts,
// migration 095) and the CSV export receive.
// ============================================================

export type Temperature = 'cold' | 'warm' | 'hot'

export const TEMPERATURE_LABEL: Record<Temperature, string> = {
  cold: 'Frio',
  warm: 'Morno',
  hot: 'Quente',
}

/** "mine" is whoever looks; "none" is nobody answering; else a user id. */
export type OwnerFilter = 'mine' | 'none' | string

export interface ContactFilters {
  search: string
  tagIds: string[]
  /** '' = contacts with no origin. */
  source: string | null
  temperature: Temperature | null
  owner: OwnerFilter | null
  /** No message for at least this many days. */
  quietDays: number | null
}

export const EMPTY_FILTERS: ContactFilters = {
  search: '',
  tagIds: [],
  source: null,
  temperature: null,
  owner: null,
  quietDays: null,
}

export const QUIET_OPTIONS = [7, 15, 30, 60, 90] as const

/** The filters only the new database search knows (095). */
export function usesNewFilters(f: ContactFilters): boolean {
  return f.source !== null || f.temperature !== null || f.owner !== null || f.quietDays !== null
}

export function activeFilterCount(f: ContactFilters): number {
  return (
    (f.tagIds.length > 0 ? 1 : 0) +
    (f.source !== null ? 1 : 0) +
    (f.temperature !== null ? 1 : 0) +
    (f.owner !== null ? 1 : 0) +
    (f.quietDays !== null ? 1 : 0)
  )
}

export function hasAnyFilter(f: ContactFilters): boolean {
  return f.search.trim().length > 0 || activeFilterCount(f) > 0
}

/** "mine" turns into the person's id; a bad value is dropped. */
export function resolveOwner(owner: OwnerFilter | null, myUserId: string | null): string | null {
  if (owner === null) return null
  if (owner === 'mine') return myUserId
  if (owner === 'none') return 'none'
  return UUID.test(owner) ? owner : null
}

/** Arguments of filter_contacts() (095). */
export function filterArgs(
  f: ContactFilters,
  myUserId: string | null,
  page: { limit: number; offset: number },
): Record<string, unknown> {
  return {
    p_search: f.search.trim() || null,
    p_tag_ids: f.tagIds.length > 0 ? f.tagIds : null,
    p_source: f.source,
    p_temperature: f.temperature,
    p_owner: resolveOwner(f.owner, myUserId),
    p_quiet_days: f.quietDays,
    p_limit: page.limit,
    p_offset: page.offset,
  }
}

const UUID = /^[0-9a-f-]{36}$/i

function cleanDays(v: unknown): number | null {
  const n = Math.round(Number(v))
  return Number.isFinite(n) && n >= 1 && n <= 3650 ? n : null
}

/** A saved segment's (or a URL's) filters, never trusted as they come. */
export function parseFilters(raw: unknown): ContactFilters {
  const o = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {}
  const tagIds = Array.isArray(o.tagIds) ? o.tagIds.filter((t): t is string => typeof t === 'string' && UUID.test(t)) : []
  const temperature = typeof o.temperature === 'string' && o.temperature in TEMPERATURE_LABEL ? (o.temperature as Temperature) : null
  const owner =
    o.owner === 'mine' || o.owner === 'none' || (typeof o.owner === 'string' && UUID.test(o.owner)) ? (o.owner as string) : null
  return {
    search: typeof o.search === 'string' ? o.search.slice(0, 200) : '',
    tagIds: [...new Set(tagIds)].slice(0, 50),
    source: typeof o.source === 'string' ? o.source.trim().slice(0, 200) : null,
    temperature,
    owner,
    quietDays: o.quietDays === null || o.quietDays === undefined ? null : cleanDays(o.quietDays),
  }
}

/** What a segment stores: only what is set. */
export function segmentFilters(f: ContactFilters): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  if (f.search.trim()) out.search = f.search.trim()
  if (f.tagIds.length > 0) out.tagIds = f.tagIds
  if (f.source !== null) out.source = f.source
  if (f.temperature !== null) out.temperature = f.temperature
  if (f.owner !== null) out.owner = f.owner
  if (f.quietDays !== null) out.quietDays = f.quietDays
  return out
}

export function sameFilters(a: ContactFilters, b: ContactFilters): boolean {
  return JSON.stringify(segmentFilters(a)) === JSON.stringify(segmentFilters(b))
}

/** The CSV export's query: the filters as shown, or just the selection. */
export function exportQuery(f: ContactFilters, myUserId: string | null, ids?: readonly string[]): string {
  const q = new URLSearchParams()
  if (ids && ids.length > 0) {
    q.set('ids', ids.join(','))
    return q.toString()
  }
  if (f.search.trim()) q.set('search', f.search.trim())
  if (f.tagIds.length) q.set('tags', f.tagIds.join(','))
  if (f.source !== null) q.set('source', f.source)
  if (f.temperature) q.set('temperature', f.temperature)
  const owner = resolveOwner(f.owner, myUserId)
  if (owner) q.set('owner', owner)
  if (f.quietDays !== null) q.set('quiet', String(f.quietDays))
  return q.toString()
}

/** The chips under the search box, in words. */
export function filterChips(
  f: ContactFilters,
  names: { member: (userId: string) => string | undefined },
): { key: keyof ContactFilters; label: string }[] {
  const chips: { key: keyof ContactFilters; label: string }[] = []
  if (f.source !== null) chips.push({ key: 'source', label: f.source === '' ? 'Sem origem' : `Origem: ${f.source}` })
  if (f.temperature) chips.push({ key: 'temperature', label: TEMPERATURE_LABEL[f.temperature] })
  if (f.owner !== null) {
    const label =
      f.owner === 'mine' ? 'Meus' : f.owner === 'none' ? 'Sem responsável' : `De ${names.member(f.owner) ?? 'alguém da equipe'}`
    chips.push({ key: 'owner', label })
  }
  if (f.quietDays !== null) chips.push({ key: 'quietDays', label: `Sem conversa há ${f.quietDays}+ dias` })
  return chips
}

export function clearFilter(f: ContactFilters, key: keyof ContactFilters): ContactFilters {
  return { ...f, [key]: EMPTY_FILTERS[key] }
}
