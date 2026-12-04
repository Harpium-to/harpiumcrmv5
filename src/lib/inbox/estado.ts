// ============================================================
// Each person's own state of a conversation (C2, migration 095):
// snoozed, pinned, marked unread. Pure rules, used by the inbox list,
// the thread's menu and their tests.
// ============================================================

export interface ConversationState {
  conversation_id: string
  snoozed_until: string | null
  pinned_at: string | null
  marked_unread_at: string | null
}

export type StateMap = ReadonlyMap<string, ConversationState>

/** Snoozed and not yet back. A customer message clears snoozed_until in
 *  the database, so the time is the only thing to check here. */
export function isSnoozed(state: ConversationState | undefined, now: Date): boolean {
  if (!state?.snoozed_until) return false
  const t = new Date(state.snoozed_until).getTime()
  return Number.isFinite(t) && t > now.getTime()
}

export const isPinned = (state: ConversationState | undefined) => !!state?.pinned_at
export const isMarkedUnread = (state: ConversationState | undefined) => !!state?.marked_unread_at

/** Pinned first, keeping the order the list already had inside each
 *  group (so "waiting first" still holds among the pinned and the rest). */
export function pinnedFirst<T extends { id: string }>(list: readonly T[], states: StateMap): T[] {
  const pinned: T[] = []
  const rest: T[] = []
  for (const item of list) (isPinned(states.get(item.id)) ? pinned : rest).push(item)
  return [...pinned, ...rest]
}

/** The list without what is snoozed — or, for the "Adiadas" filter,
 *  only what is snoozed, soonest back first. */
export function bySnooze<T extends { id: string }>(
  list: readonly T[],
  states: StateMap,
  now: Date,
  onlySnoozed: boolean,
): T[] {
  if (!onlySnoozed) return list.filter((c) => !isSnoozed(states.get(c.id), now))
  return list
    .filter((c) => isSnoozed(states.get(c.id), now))
    .sort(
      (a, b) =>
        new Date(states.get(a.id)!.snoozed_until!).getTime() - new Date(states.get(b.id)!.snoozed_until!).getTime(),
    )
}

export function countSnoozed(ids: Iterable<string>, states: StateMap, now: Date): number {
  let n = 0
  for (const id of ids) if (isSnoozed(states.get(id), now)) n++
  return n
}

/** The soonest snooze still running: when the list must look again. */
export function nextWake(states: StateMap, now: Date): Date | null {
  let best: number | null = null
  for (const s of states.values()) {
    if (!isSnoozed(s, now)) continue
    const t = new Date(s.snoozed_until!).getTime()
    if (best === null || t < best) best = t
  }
  return best === null ? null : new Date(best)
}

// ------------------------------------------------------------
// Snooze choices
// ------------------------------------------------------------

export type SnoozeKey = '1h' | '3h' | 'tomorrow' | 'monday'

export interface SnoozeOption {
  key: SnoozeKey
  label: string
  until: Date
}

const at = (base: Date, addDays: number, hour: number) => {
  const d = new Date(base)
  d.setDate(d.getDate() + addDays)
  d.setHours(hour, 0, 0, 0)
  return d
}

/** Next Monday at 9h — a week ahead when today is Monday. */
export function nextMonday(now: Date, hour = 9): Date {
  const day = now.getDay() // 0 = Sunday
  const ahead = ((8 - day) % 7) || 7
  return at(now, ahead, hour)
}

export function snoozeOptions(now: Date): SnoozeOption[] {
  const plus = (h: number) => new Date(now.getTime() + h * 3_600_000)
  const opts: SnoozeOption[] = [
    { key: '1h', label: 'Daqui a 1 hora', until: plus(1) },
    { key: '3h', label: 'Daqui a 3 horas', until: plus(3) },
    { key: 'tomorrow', label: 'Amanhã às 9h', until: at(now, 1, 9) },
  ]
  // On Sunday "amanhã" already is Monday: no second line saying the same.
  if (now.getDay() !== 0) opts.push({ key: 'monday', label: 'Segunda às 9h', until: nextMonday(now) })
  return opts
}

/** "até amanhã, 09:00", "até hoje, 15:30", "até seg., 09:00". */
export function snoozeLabel(until: Date, now: Date): string {
  const time = until.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })
  const days = Math.round((at(until, 0, 0).getTime() - at(now, 0, 0).getTime()) / 86_400_000)
  if (days === 0) return `até hoje, ${time}`
  if (days === 1) return `até amanhã, ${time}`
  if (days > 1 && days < 7) {
    return `até ${until.toLocaleDateString('pt-BR', { weekday: 'short' })}, ${time}`
  }
  return `até ${until.toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit' })}, ${time}`
}

/** A date from <input type="datetime-local">, only if it is ahead. */
export function parseCustomSnooze(value: string, now: Date): Date | null {
  if (!value) return null
  const d = new Date(value)
  if (!Number.isFinite(d.getTime()) || d.getTime() <= now.getTime() + 60_000) return null
  return d
}
