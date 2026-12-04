// ============================================================
// "Você digita isso sempre" (C7): the message the team types the same
// way again and again, found by A4 (migration 093, suggestion kind
// quick_reply), offered as a quick reply right where it is typed.
// ============================================================

/** The same comparison the database makes: case, spaces and line breaks
 *  do not count. Pure. */
export function normalizeTyped(text: string | null | undefined): string {
  return (text ?? '').trim().replace(/\s+/g, ' ').toLowerCase()
}

/** Whether what was typed (or just sent) is the repeated message. Pure. */
export function isRepeatedText(typed: string | null | undefined, repeated: string | null | undefined): boolean {
  const target = normalizeTyped(repeated)
  return target.length > 0 && normalizeTyped(typed) === target
}
