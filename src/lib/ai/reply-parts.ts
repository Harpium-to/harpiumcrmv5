// ============================================================
// A reply sent the way a person types on WhatsApp (090, Fase 3):
// a few short messages instead of one block, with a pause between
// them that looks like someone typing.
// ============================================================

/** At most this many messages for one reply. */
export const MAX_REPLY_PARTS = 4

/** A part shorter than this ("Ok!", "😊") rides with its neighbour. */
const MIN_PART_CHARS = 6

/** The waits a reply can be held for, in seconds (the form's options). */
export const REPLY_DELAY_OPTIONS = [0, 5, 10, 15, 30] as const

/** The database's own bound (090: CHECK 0–30). */
export const MAX_REPLY_DELAY_SECONDS = 30

/**
 * Told to the model when the reply will be split, so the blank lines
 * fall where a person would hit "send". Ranked as a capability: our
 * words, not the customer's.
 */
export const SPLIT_REPLY_PROMPT =
  'How your reply is delivered: it is sent on WhatsApp the way a person types — each block you separate with a blank line goes out as its own message, one after the other. ' +
  `Write short messages: one idea per block, at most ${MAX_REPLY_PARTS} blocks, and most replies need only one or two. ` +
  'Never put a blank line inside a single idea (keep a list in one block, one item per line).'

/** A delay from the settings, kept inside what the database accepts. */
export function clampDelaySeconds(raw: unknown): number {
  const n = Math.round(Number(raw))
  if (!Number.isFinite(n) || n <= 0) return 0
  return Math.min(n, MAX_REPLY_DELAY_SECONDS)
}

/**
 * Cut a reply into the messages to send: at blank lines, with tiny
 * parts joined to a neighbour and, past `max`, the two shortest
 * neighbours joined until it fits. Never splits inside a paragraph,
 * so a sentence is never cut in half. An empty reply gives no parts.
 */
export function splitReply(text: string, max: number = MAX_REPLY_PARTS): string[] {
  const parts = text
    .replace(/\r\n/g, '\n')
    .split(/\n[ \t]*\n+/)
    .map((p) => p.trim())
    .filter((p) => p.length > 0)
  if (parts.length <= 1) return parts

  // Tiny parts first: an "Ok!" on its own looks like a slip.
  for (let i = 0; i < parts.length && parts.length > 1; ) {
    if (parts[i].length >= MIN_PART_CHARS) {
      i++
      continue
    }
    if (i === 0) {
      parts.splice(0, 2, `${parts[0]} ${parts[1]}`)
    } else {
      parts.splice(i - 1, 2, `${parts[i - 1]} ${parts[i]}`)
      i--
    }
  }

  const limit = Math.max(1, Math.floor(max))
  while (parts.length > limit) {
    let best = 0
    for (let i = 1; i < parts.length - 1; i++) {
      if (parts[i].length + parts[i + 1].length < parts[best].length + parts[best + 1].length) {
        best = i
      }
    }
    parts.splice(best, 2, `${parts[best]}\n\n${parts[best + 1]}`)
  }
  return parts
}

/**
 * How long "typing…" shows before a part goes out: about a quick
 * typist's speed, never under a second nor over four, so four parts
 * still fit well inside one server call.
 */
export function typingMs(part: string): number {
  return Math.min(4000, Math.max(1000, Math.round(part.length * 25)))
}
