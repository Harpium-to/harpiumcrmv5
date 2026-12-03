// ============================================================
// The two conditions an automation can put on the clock — pure.
//
//   time_of_day      "HH:mm-HH:mm": now is inside that window.
//   business_hours   "closed" | "open": against the company's own
//                    opening hours (account_setup, migration 084).
//
// Both read the clock in the company's time zone. The server runs in
// UTC: read there, "18:00-09:00" would mean 15h–6h to someone in
// São Paulo.
// ============================================================

import { minutesOfDay, safeTimeZone } from '@/lib/agenda/time'
import { isOpenAt, type BusinessHours } from '@/lib/setup/hours'

// Minutes are optional ("18-9"), as they always were.
const WINDOW = /^\s*(\d{1,2})(?::(\d{2}))?\s*-\s*(\d{1,2})(?::(\d{2}))?\s*$/

/**
 * Is `at` inside "HH:mm-HH:mm" on the clock of `timeZone`? A window
 * whose end is before its start crosses midnight ("18:00-09:00").
 * Anything that is not a window is never true.
 */
export function inClockWindow(
  operand: string | null | undefined,
  timeZone: string | null | undefined,
  at: Date,
): boolean {
  const m = WINDOW.exec(operand ?? '')
  if (!m) return false
  const from = Number(m[1]) * 60 + Number(m[2] ?? 0)
  const to = Number(m[3]) * 60 + Number(m[4] ?? 0)
  const now = minutesOfDay(at, safeTimeZone(timeZone))
  return from <= to ? now >= from && now < to : now >= from || now < to
}

/**
 * "closed": outside the company's hours; "open": inside them. A
 * company that never said its hours is neither — an automation does
 * not start talking to customers on a guess.
 */
export function matchesBusinessHours(
  operand: string | null | undefined,
  hours: BusinessHours | null,
  timeZone: string | null | undefined,
  at: Date,
): boolean {
  if (!hours) return false
  const open = isOpenAt(hours, timeZone, at)
  return operand === 'open' ? open : !open
}
