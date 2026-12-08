import type { Conversation } from "@/types";

/**
 * Conversations the AI handed to the team that no person has answered
 * yet (`conversations.needs_human_since`, migration 058).
 *
 * The database sets the timestamp at handoff and clears it when a
 * person writes to the customer, the AI is resumed or the
 * conversation is closed. Everything here only reads it.
 */

/** Past this many minutes without an answer, the wait shows as late. */
export const HANDOFF_LATE_MINUTES = 10;

export interface WaitInfo {
  waiting: boolean;
  /** Whole minutes since the handoff (0 when not waiting). */
  minutes: number;
  /** Waiting for longer than {@link HANDOFF_LATE_MINUTES}. */
  late: boolean;
}

const NOT_WAITING: WaitInfo = { waiting: false, minutes: 0, late: false };

export function waitInfo(
  needsHumanSince: string | null | undefined,
  now: number,
): WaitInfo {
  if (!needsHumanSince) return NOT_WAITING;
  const since = Date.parse(needsHumanSince);
  if (!Number.isFinite(since)) return NOT_WAITING;
  // A clock a little behind the database would show a negative wait.
  const minutes = Math.max(0, Math.floor((now - since) / 60_000));
  return { waiting: true, minutes, late: minutes >= HANDOFF_LATE_MINUTES };
}

/**
 * A customer with no answer for less than this is not shown as waiting:
 * the AI and a person at the screen answer within it, and a chip that
 * blinks on and off on every message would only be noise.
 */
export const NO_REPLY_GRACE_MINUTES = 3;

/** Past this many minutes without an answer, the chip draws attention. */
export const NO_REPLY_LATE_MINUTES = 30;

/**
 * The customer wrote and nobody — a person or the AI — answered yet
 * (`conversations.awaiting_reply_since`, migration 096), or the AI
 * handed the conversation over and no person wrote since (058).
 * Counts from the earlier of the two; a closed conversation never waits.
 */
export function noReplyInfo(
  conversation: Pick<Conversation, "status" | "awaiting_reply_since" | "needs_human_since">,
  now: number,
): WaitInfo {
  if (conversation.status === "closed") return NOT_WAITING;
  const starts = [conversation.awaiting_reply_since, conversation.needs_human_since]
    .map((v) => (v ? Date.parse(v) : NaN))
    .filter((v) => Number.isFinite(v));
  if (starts.length === 0) return NOT_WAITING;
  const minutes = Math.max(0, Math.floor((now - Math.min(...starts)) / 60_000));
  if (minutes < NO_REPLY_GRACE_MINUTES) return NOT_WAITING;
  return { waiting: true, minutes, late: minutes >= NO_REPLY_LATE_MINUTES };
}

/** "agora", "4 min", "1 h 05 min", "3 h", "2 dias". */
export function formatWait(minutes: number): string {
  if (minutes < 1) return "agora";
  if (minutes < 60) return `${minutes} min`;
  if (minutes < 24 * 60) {
    const h = Math.floor(minutes / 60);
    const m = minutes % 60;
    return m === 0 ? `${h} h` : `${h} h ${String(m).padStart(2, "0")} min`;
  }
  const days = Math.floor(minutes / (24 * 60));
  return days === 1 ? "1 dia" : `${days} dias`;
}

/**
 * Waiting conversations first, the longest wait on top; the rest keep
 * their order. Stable, and returns the same array when nothing waits
 * so memoised lists don't re-render for nothing.
 */
export function waitingFirst<T extends Pick<Conversation, "needs_human_since">>(
  conversations: T[],
): T[] {
  if (!conversations.some((c) => c.needs_human_since)) return conversations;
  const waiting = conversations
    .filter((c) => c.needs_human_since)
    .sort(
      (a, b) =>
        Date.parse(a.needs_human_since as string) -
        Date.parse(b.needs_human_since as string),
    );
  const rest = conversations.filter((c) => !c.needs_human_since);
  return [...waiting, ...rest];
}
