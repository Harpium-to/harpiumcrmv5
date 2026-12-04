// ============================================================
// The inbox in pages (C8): a conversation opens on its newest
// messages, and the list shows the newest conversations at once and
// brings the rest behind them. Nothing is cut at the database's
// 1,000-row limit any more. Pure helpers.
// ============================================================

/** Messages per page of a conversation. */
export const MESSAGE_PAGE = 100
/** Pages read at most, when a conversation opens, looking for the
 *  customer's last message (the 24-hour window needs it). */
export const MESSAGE_PAGES_FOR_CUSTOMER = 5

/** The first page of the list: what shows right away. */
export const CONVERSATION_FIRST_PAGE = 100
/** Each page after it, read in the background. */
export const CONVERSATION_PAGE = 500
/** Beyond this the oldest are reached through the search (Ctrl+K). */
export const CONVERSATION_MAX = 10_000

/** The rows of page `index` of the list: [from, to], inclusive. */
export function conversationRange(index: number): [number, number] {
  if (index <= 0) return [0, CONVERSATION_FIRST_PAGE - 1]
  const from = CONVERSATION_FIRST_PAGE + (index - 1) * CONVERSATION_PAGE
  return [from, from + CONVERSATION_PAGE - 1]
}

/** Whether a full page came back, so there may be more behind it. */
export function pageWasFull(got: number, asked: number): boolean {
  return got >= asked
}

interface Row {
  id: string
}

interface Timed extends Row {
  created_at: string
}

/** Older messages (oldest first) before the ones already on screen. */
export function prependOlder<T extends Row>(current: T[], older: T[]): T[] {
  const known = new Set(current.map((m) => m.id))
  const fresh = older.filter((m) => !known.has(m.id))
  return fresh.length > 0 ? [...fresh, ...current] : current
}

/**
 * A conversation read again (the connection came back, the tab came
 * back into view): its newest page takes over, and what the person had
 * already opened further back stays.
 */
export function mergeNewest<T extends Timed>(current: T[], newest: T[]): T[] {
  if (newest.length === 0) return newest
  const start = newest[0].created_at
  const known = new Set(newest.map((m) => m.id))
  const before = current.filter((m) => !m.id.startsWith('temp-') && !known.has(m.id) && m.created_at < start)
  return before.length > 0 ? [...before, ...newest] : newest
}

/** Older conversations, from a page read in the background, after the rest. */
export function appendConversations<T extends Row>(current: T[], more: T[]): T[] {
  const known = new Set(current.map((c) => c.id))
  const fresh = more.filter((c) => !known.has(c.id))
  return fresh.length > 0 ? [...current, ...fresh] : current
}

/** The list read again: its newest page on top, the older ones kept below. */
export function refreshConversations<T extends Row>(current: T[], firstPage: T[]): T[] {
  const known = new Set(firstPage.map((c) => c.id))
  return [...firstPage, ...current.filter((c) => !known.has(c.id))]
}
