// ============================================================
// The company's opening hours (migration 084) — pure, no I/O.
//
// One window on the chosen weekdays, read on the clock of the
// company's own time zone:
//
//   { days: [1, 2, 3, 4, 5], opens: "08:00", closes: "18:00" }
//
// ISO weekdays (1 = Monday … 7 = Sunday). "closes" before "opens"
// means the window crosses midnight (a bar: 18:00–02:00), and it
// belongs to the day it opens on: Friday's night runs into Saturday
// morning even when Saturday is not ticked.
//
// The database accepts the same shape and nothing else
// (account_setup_valid_hours); the two are tested against each other
// in supabase/tests/boas-vindas.test.ts.
// ============================================================

import {
  addDays,
  dayKeyOf,
  minutesOfDay,
  parseClock,
  safeTimeZone,
  weekdayOf,
  zonedToUtc,
} from '@/lib/agenda/time'
import type { TemplateCalendarHours } from '@/lib/agencia/templates'

export interface BusinessHours {
  /** ISO weekdays, sorted, no repeats. */
  days: number[]
  /** "HH:MM" */
  opens: string
  closes: string
}

/** What the welcome suggests: segunda a sexta, 8h às 18h. */
export const DEFAULT_BUSINESS_HOURS: BusinessHours = {
  days: [1, 2, 3, 4, 5],
  opens: '08:00',
  closes: '18:00',
}

const CLOCK = /^([01]\d|2[0-3]):[0-5]\d$/

/** Anything that is not a valid window reads as "no hours". */
export function parseBusinessHours(raw: unknown): BusinessHours | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const { days, opens, closes } = raw as Record<string, unknown>
  if (!Array.isArray(days) || days.length < 1 || days.length > 7) return null
  if (!days.every((d) => Number.isInteger(d) && d >= 1 && d <= 7)) return null
  if (typeof opens !== 'string' || typeof closes !== 'string') return null
  if (!CLOCK.test(opens) || !CLOCK.test(closes) || opens === closes) return null
  return { days: [...new Set(days as number[])].sort((a, b) => a - b), opens, closes }
}

/** The window crosses midnight. */
export function isOvernight(hours: BusinessHours): boolean {
  return parseClock(hours.closes) < parseClock(hours.opens)
}

/** Is the company open at the instant `at`? */
export function isOpenAt(hours: BusinessHours, timeZone: string | null | undefined, at: Date): boolean {
  const zone = safeTimeZone(timeZone)
  const today = weekdayOf(dayKeyOf(at, zone))
  const now = minutesOfDay(at, zone)
  const opens = parseClock(hours.opens)
  const closes = parseClock(hours.closes)

  if (opens < closes) return hours.days.includes(today) && now >= opens && now < closes

  // Overnight: after opening it is today's window, before closing it
  // is still yesterday's.
  if (now >= opens) return hours.days.includes(today)
  if (now < closes) return hours.days.includes(today === 1 ? 7 : today - 1)
  return false
}

/** Longest stretch businessMinutesBetween walks (a wait older than this is cut). */
const MAX_SPAN_DAYS = 14

/**
 * Minutes between `from` and `to` that fall inside the opening hours,
 * on the company's clock: a customer who wrote at 23h is not "late" at
 * 8h01. Walks the days (from the day before `from`, for a window that
 * crossed midnight into it) and adds each day's window that overlaps.
 */
export function businessMinutesBetween(
  hours: BusinessHours,
  timeZone: string | null | undefined,
  from: Date,
  to: Date,
): number {
  const start = from.getTime()
  const end = to.getTime()
  if (!(end > start)) return 0
  const zone = safeTimeZone(timeZone)
  const opens = parseClock(hours.opens)
  const closes = parseClock(hours.closes)
  const overnight = closes < opens

  const firstDay = addDays(dayKeyOf(from, zone), -1)
  const lastDay = dayKeyOf(to, zone)
  let total = 0
  let day = firstDay
  for (let i = 0; i <= MAX_SPAN_DAYS + 1; i++) {
    if (hours.days.includes(weekdayOf(day))) {
      const windowStart = zonedToUtc(day, opens, zone).getTime()
      const windowEnd = zonedToUtc(overnight ? addDays(day, 1) : day, closes, zone).getTime()
      const overlap = Math.min(end, windowEnd) - Math.max(start, windowStart)
      if (overlap > 0) total += overlap
    }
    if (day === lastDay) break
    day = addDays(day, 1)
  }
  return Math.floor(total / 60_000)
}

const DAY_NAME = ['segunda', 'terça', 'quarta', 'quinta', 'sexta', 'sábado', 'domingo']

/** "08:00" → "8h", "08:30" → "8h30". */
export function describeClock(clock: string): string {
  const minutes = parseClock(clock)
  const h = Math.floor(minutes / 60)
  const m = minutes % 60
  return m === 0 ? `${h}h` : `${h}h${String(m).padStart(2, '0')}`
}

/** [1,2,3,4,5] → "segunda a sexta"; [1,3,5] → "segunda, quarta e sexta". */
export function describeDays(days: number[]): string {
  const sorted = [...new Set(days)].filter((d) => d >= 1 && d <= 7).sort((a, b) => a - b)
  if (sorted.length === 0) return ''
  if (sorted.length === 7) return 'todos os dias'
  const names = sorted.map((d) => DAY_NAME[d - 1])
  const consecutive = sorted.every((d, i) => i === 0 || d === sorted[i - 1] + 1)
  if (consecutive && sorted.length >= 3) return `${names[0]} a ${names[names.length - 1]}`
  if (names.length === 1) return names[0]
  return `${names.slice(0, -1).join(', ')} e ${names[names.length - 1]}`
}

/**
 * The hours as a person would say them, for a message a customer
 * reads: "segunda a sexta, das 8h às 18h". Portuguese on purpose —
 * it goes into the text of an automation, which is content, not UI.
 */
export function describeHours(hours: BusinessHours): string {
  return `${describeDays(hours.days)}, das ${describeClock(hours.opens)} às ${describeClock(hours.closes)}`
}

/**
 * The same window as the opening hours of an agenda. An agenda's day
 * ends at midnight, so a window that crosses it has no agenda form.
 */
export function toCalendarHours(hours: BusinessHours): TemplateCalendarHours[] | null {
  if (isOvernight(hours)) return null
  return hours.days.map((weekday) => ({ weekday, starts: hours.opens, ends: hours.closes }))
}
