// ============================================================
// Avisos (C3): when a new message or a conversation for you should
// ping this browser, and which of the open tabs does it.
//
// Everything here is pure, so the provider (`hooks/use-avisos.tsx`)
// only wires Realtime, the BroadcastChannel and the browser APIs.
// ============================================================

/** Which conversations' new messages ping this person. */
export type AlertScope = 'mine' | 'mine_and_free' | 'all'

export interface AlertPrefs {
  /** A notification on the computer's screen (Notification API). */
  desktop: boolean
  sound: boolean
  scope: AlertScope
}

/** Sound on, the screen notice off until the person allows it (the
 *  browser asks, and only after a click). */
export const DEFAULT_PREFS: AlertPrefs = { desktop: false, sound: true, scope: 'mine_and_free' }

const SCOPES: AlertScope[] = ['mine', 'mine_and_free', 'all']

/** Per person and per browser: the permission is the browser's anyway. */
export function prefsKey(userId: string): string {
  return `harpium:avisos:v1:${userId}`
}

export function parsePrefs(raw: string | null | undefined): AlertPrefs {
  if (!raw) return { ...DEFAULT_PREFS }
  try {
    const v = JSON.parse(raw) as Partial<AlertPrefs>
    return {
      desktop: typeof v.desktop === 'boolean' ? v.desktop : DEFAULT_PREFS.desktop,
      sound: typeof v.sound === 'boolean' ? v.sound : DEFAULT_PREFS.sound,
      scope: SCOPES.includes(v.scope as AlertScope) ? (v.scope as AlertScope) : DEFAULT_PREFS.scope,
    }
  } catch {
    return { ...DEFAULT_PREFS }
  }
}

// ------------------------------------------------------------
// New messages
// ------------------------------------------------------------

/** The columns of a `conversations` Realtime row this reads. */
export interface ConversationRow {
  id: string
  contact_id?: string | null
  assigned_agent_id?: string | null
  unread_count?: number | null
  last_message_text?: string | null
  last_message_at?: string | null
  needs_human_since?: string | null
}

export interface MessageAlert {
  /** Same in every tab, so the tabs can agree on who pings. */
  key: string
  conversationId: string
  contactId: string | null
  preview: string
  /** The AI handed it to the team and nobody answered yet (058). */
  waiting: boolean
}

export function inScope(assignedTo: string | null | undefined, userId: string, scope: AlertScope): boolean {
  if (scope === 'all') return true
  if (scope === 'mine') return !!assignedTo && assignedTo === userId
  return !assignedTo || assignedTo === userId
}

const PREVIEW_MAX = 120

export function previewText(text: string | null | undefined): string {
  const flat = (text ?? '').replace(/\s+/g, ' ').trim()
  return flat.length > PREVIEW_MAX ? `${flat.slice(0, PREVIEW_MAX - 1)}…` : flat
}

/**
 * A customer's message raises `unread_count` (webhook and UAZAPI
 * ingest), so a row whose count went up is a new message. Anything
 * else that touches the row (a tag, a transfer, reading it) is not.
 *
 * `previousUnread` is what this tab knew; a conversation it never saw
 * counts as zero.
 */
export function messageAlert(
  previousUnread: number | undefined,
  row: ConversationRow,
  opts: { userId: string; scope: AlertScope },
): MessageAlert | null {
  const unread = row.unread_count ?? 0
  if (unread <= (previousUnread ?? 0)) return null
  if (!inScope(row.assigned_agent_id, opts.userId, opts.scope)) return null
  return {
    key: `m:${row.id}:${unread}:${row.last_message_at ?? ''}`,
    conversationId: row.id,
    contactId: row.contact_id ?? null,
    preview: previewText(row.last_message_text),
    waiting: !!row.needs_human_since,
  }
}

// ------------------------------------------------------------
// Notifications that are about a conversation for you
// ------------------------------------------------------------

/** The bell's types that also ping: someone (or the rotation, the AI,
 *  a deadline) put a conversation in your hands or your team's queue,
 *  a conversation you snoozed came back, a colleague named you in a
 *  note, a customer waits past the "sem resposta" rule (099). The database already skips a conversation you took yourself
 *  and a note you wrote. */
export const ALERT_NOTIFICATION_TYPES = [
  'conversation_assigned',
  'team_queue',
  'conversation_returned',
  'conversation_overdue',
  'snooze_ended',
  'mention',
  'cliente_esperando',
] as const

export interface NotificationRow {
  id: string
  type: string
  title?: string | null
  body?: string | null
  conversation_id?: string | null
  read_at?: string | null
}

export interface NoticeAlert {
  key: string
  conversationId: string | null
  title: string
  body: string
}

export function notificationAlert(row: NotificationRow): NoticeAlert | null {
  if (row.read_at) return null
  if (!(ALERT_NOTIFICATION_TYPES as readonly string[]).includes(row.type)) return null
  return {
    key: `n:${row.id}`,
    conversationId: row.conversation_id ?? null,
    title: row.title?.trim() || 'Conversa para você',
    body: previewText(row.body),
  }
}

// ------------------------------------------------------------
// Which tab pings
// ------------------------------------------------------------

/**
 * Where a tab is when an alert comes:
 *  - `viewing`: in front, on that very conversation (nothing to say);
 *  - `focused`: in front, somewhere else (a sound is enough);
 *  - `background`: hidden or another window has the focus (the screen
 *    notice and the sound).
 */
export type TabPresence = 'viewing' | 'focused' | 'background'

export interface TabClaim {
  tabId: string
  presence: TabPresence
}

const RANK: Record<TabPresence, number> = { viewing: 3, focused: 2, background: 1 }

/**
 * Every open tab hears the same Realtime event and says where it is;
 * all of them run this on the same claims and reach the same answer,
 * so exactly one pings. Someone looking at the conversation silences
 * it; otherwise the tab in front wins, then the lowest id.
 */
export function electTab(claims: TabClaim[]): TabClaim | null {
  if (claims.length === 0) return null
  const best = [...claims].sort(
    (a, b) => RANK[b.presence] - RANK[a.presence] || (a.tabId < b.tabId ? -1 : a.tabId > b.tabId ? 1 : 0),
  )[0]
  return best.presence === 'viewing' ? null : best
}

export function presenceOf(opts: {
  visible: boolean
  focused: boolean
  /** The `?c=` of the inbox this tab shows, if it is on the inbox. */
  openConversationId: string | null
  conversationId: string | null
}): TabPresence {
  if (!opts.visible || !opts.focused) return 'background'
  if (opts.conversationId && opts.openConversationId === opts.conversationId) return 'viewing'
  return 'focused'
}

// ------------------------------------------------------------
// The tab title
// ------------------------------------------------------------

/** "(3) Harpium CRM": conversations with something unread or waiting
 *  for a person, each once. */
export function titleWithCount(title: string, count: number): string {
  const base = title.replace(/^\(\d+\+?\) /, '')
  if (count <= 0) return base
  return `(${count > 99 ? '99+' : count}) ${base}`
}

export function attentionCount(unreadIds: Iterable<string>, waitingIds: Iterable<string>): number {
  const all = new Set<string>(unreadIds)
  for (const id of waitingIds) all.add(id)
  return all.size
}
