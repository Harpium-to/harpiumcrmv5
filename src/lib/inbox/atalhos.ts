// ============================================================
// Inbox keys (C2): J/K to the next and previous conversation, P to
// take it, E to close it, N for an internal note. Single letters, so
// only while not typing anywhere and with no modifier held.
// ============================================================

export type InboxKeyAction = 'next' | 'prev' | 'take' | 'close' | 'note'

const KEYS: Record<string, InboxKeyAction> = {
  j: 'next',
  k: 'prev',
  p: 'take',
  e: 'close',
  n: 'note',
}

export interface KeyLike {
  key: string
  metaKey?: boolean
  ctrlKey?: boolean
  altKey?: boolean
  defaultPrevented?: boolean
  repeat?: boolean
}

interface TargetLike {
  tagName?: string
  isContentEditable?: boolean
  closest?: (selector: string) => unknown
}

/** A box, a menu or a dialog has the keys: they are not ours. */
export function isBusyTarget(target: TargetLike | null | undefined): boolean {
  if (!target) return false
  const tag = (target.tagName ?? '').toUpperCase()
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true
  if (target.isContentEditable) return true
  if (typeof target.closest === 'function') {
    return !!target.closest('[role="dialog"],[role="menu"],[role="listbox"],[contenteditable="true"]')
  }
  return false
}

export function inboxKey(e: KeyLike, target: TargetLike | null | undefined): InboxKeyAction | null {
  if (e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey) return null
  if (isBusyTarget(target)) return null
  return KEYS[e.key.toLowerCase()] ?? null
}

/** The conversation one step down (or up) the list, from the open one.
 *  Nothing open: the first (or last). At the ends it stays. */
export function neighbor(ids: readonly string[], activeId: string | null, dir: 1 | -1): string | null {
  if (ids.length === 0) return null
  const at = activeId ? ids.indexOf(activeId) : -1
  if (at < 0) return dir === 1 ? ids[0]! : ids[ids.length - 1]!
  const next = at + dir
  if (next < 0 || next >= ids.length) return ids[at]!
  return ids[next]!
}

/** "Esta conversa": the composer opens its note box on this event. */
export const OPEN_NOTE_EVENT = 'harpium:open-note'
