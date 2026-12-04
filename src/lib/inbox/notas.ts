// ============================================================
// Internal notes in a conversation (C2, migration 095): the "@" that
// names a colleague. Pure text rules for the note box, the thread and
// their tests. The note itself is a contact note (contact_notes), and
// naming someone fills its `mentions`, which notifies them.
// ============================================================

export interface Mentionable {
  user_id: string
  full_name?: string | null
  email?: string | null
}

export const NOTES_CHANGED_EVENT = 'harpium:notes-changed'

export function announceNotesChanged(contactId: string) {
  if (typeof window === 'undefined') return
  window.dispatchEvent(new CustomEvent(NOTES_CHANGED_EVENT, { detail: { contactId } }))
}

/** How a colleague is written after "@". */
export const mentionName = (m: Mentionable) => m.full_name?.trim() || m.email?.trim() || ''

const fold = (s: string) =>
  s
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()

/** The "@…" being typed at the caret: where its "@" is and what follows.
 *  Only after a space or the start, on one line, and short. */
export function mentionQuery(text: string, caret: number): { start: number; query: string } | null {
  const before = text.slice(0, caret)
  const at = before.lastIndexOf('@')
  if (at < 0) return null
  if (at > 0 && !/\s/.test(before[at - 1]!)) return null
  const query = before.slice(at + 1)
  if (query.length > 30 || /[\n@]/.test(query)) return null
  return { start: at, query }
}

/** Colleagues whose name (any word of it) or e-mail starts with what
 *  was typed, accents and case aside. */
export function matchMembers<T extends Mentionable>(members: readonly T[], query: string): T[] {
  const q = fold(query.trim())
  return members.filter((m) => {
    const name = fold(mentionName(m))
    if (!name) return false
    if (!q) return true
    return name.startsWith(q) || name.split(/\s+/).some((w) => w.startsWith(q)) || fold(m.email ?? '').startsWith(q)
  })
}

/** Puts "@Nome " in place of the "@…" being typed. */
export function insertMention(
  text: string,
  start: number,
  caret: number,
  name: string,
): { text: string; caret: number } {
  const inserted = `@${name} `
  return { text: text.slice(0, start) + inserted + text.slice(caret), caret: start + inserted.length }
}

/** Who the text still names — a mention deleted while editing is gone. */
export function mentionsIn(text: string, members: readonly Mentionable[]): string[] {
  const t = fold(text)
  const ids: string[] = []
  for (const m of members) {
    const name = mentionName(m)
    if (name && t.includes(`@${fold(name)}`) && !ids.includes(m.user_id)) ids.push(m.user_id)
  }
  return ids.slice(0, 20)
}

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/** The text in pieces, the "@Nome" ones marked, for drawing a note. */
export function noteSegments(text: string, names: readonly string[]): { text: string; mention: boolean }[] {
  const usable = [...new Set(names.filter(Boolean))].sort((a, b) => b.length - a.length)
  if (usable.length === 0) return [{ text, mention: false }]
  const alternatives = usable.map(escape).join('|')
  const split = new RegExp(`(@(?:${alternatives}))`, 'i')
  const whole = new RegExp(`^@(?:${alternatives})$`, 'i')
  return text
    .split(new RegExp(split.source, 'gi'))
    .filter((part) => part !== '')
    .map((part) => ({ text: part, mention: whole.test(part) }))
}
