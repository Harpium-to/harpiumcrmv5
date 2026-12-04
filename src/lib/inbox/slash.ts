// ============================================================
// "/" in the conversation box, as in WhatsApp Business: a "/" at the
// start opens the quick replies, and what follows it filters them by
// name ("/preço"). Pure helpers, so the composer only wires keys.
// ============================================================

/** The longest "/…" still read as a search, not a message. */
export const SLASH_MAX_QUERY = 40

/** Lines shown at once. */
export const SLASH_MAX_RESULTS = 8

/**
 * The search after a leading "/", or null when the box is not a quick
 * reply search: no "/" at the start, a second line, or too long.
 */
export function slashQuery(text: string): string | null {
  if (!text.startsWith('/')) return null
  const rest = text.slice(1)
  if (rest.includes('\n') || rest.length > SLASH_MAX_QUERY) return null
  return rest
}

/** Lower case, no accents, single spaces: "Preço  Ação" → "preco acao". */
export function fold(value: string): string {
  return value
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim()
}

interface Searchable {
  title: string
  content_text?: string | null
}

/**
 * The quick replies that match, best first: name starting with the
 * search, then name containing it, then text containing it.
 */
export function matchQuickReplies<T extends Searchable>(
  items: T[],
  query: string,
  limit = SLASH_MAX_RESULTS,
): T[] {
  const q = fold(query)
  if (!q) return items.slice(0, limit)
  const ranked: { item: T; rank: number; index: number }[] = []
  items.forEach((item, index) => {
    const title = fold(item.title)
    const rank = title.startsWith(q)
      ? 0
      : title.includes(q)
        ? 1
        : fold(item.content_text ?? '').includes(q)
          ? 2
          : -1
    if (rank >= 0) ranked.push({ item, rank, index })
  })
  return ranked
    .sort((a, b) => a.rank - b.rank || a.index - b.index)
    .slice(0, limit)
    .map((r) => r.item)
}

/** The next highlighted line, wrapping at both ends. */
export function moveHighlight(current: number, delta: 1 | -1, count: number): number {
  if (count <= 0) return 0
  return (current + delta + count) % count
}
