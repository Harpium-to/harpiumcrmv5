// ============================================================
// Search inside one conversation (C2): the text a person typed made
// safe for an ILIKE, and the snippet around what was found.
// ============================================================

/** "%" and "_" are wildcards in LIKE: searched as themselves. */
export function likePattern(q: string): string {
  const safe = q.trim().replace(/[\\%_]/g, (c) => `\\${c}`)
  return `%${safe}%`
}

const fold = (s: string) =>
  s
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()

/** Up to `radius` characters each side of the first match, split so the
 *  match can be drawn in bold. Accents and case aside, as the search. */
export function snippet(
  text: string,
  q: string,
  radius = 40,
): { before: string; match: string; after: string } {
  const needle = fold(q.trim())
  // Folding keeps one character per character for Portuguese text, so
  // the index found in the folded text holds in the original.
  const at = needle ? fold(text).indexOf(needle) : -1
  if (at < 0) {
    const cut = text.slice(0, radius * 2)
    return { before: cut + (text.length > cut.length ? '…' : ''), match: '', after: '' }
  }
  const start = Math.max(0, at - radius)
  const end = Math.min(text.length, at + needle.length + radius)
  return {
    before: (start > 0 ? '…' : '') + text.slice(start, at),
    match: text.slice(at, at + needle.length),
    after: text.slice(at + needle.length, end) + (end < text.length ? '…' : ''),
  }
}
