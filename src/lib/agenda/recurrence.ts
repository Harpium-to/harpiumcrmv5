// ============================================================
// Repeating appointments (migration 089) — the rule and its words.
//
// The database creates the occurrences (calendar_series_create /
// calendar_series_extend); this module is what the screen and the
// messages say about a rule: "toda segunda e quarta às 06:00".
// ============================================================

import type { AgendaSeries } from '@/types'

import { addDays, formatClock, parseClock, weekdayLong, weekdayOf } from './time'

export type RepeatPreset = 'none' | 'weekly' | 'biweekly' | 'monthly' | 'custom'

/** What the "Repetir" fields of the booking form hold. */
export interface RepeatRule {
  freq: 'weekly' | 'monthly'
  /** Every N weeks / months. */
  interval: number
  /** ISO weekdays, for 'weekly'. */
  weekdays: number[]
  /** Last day included ("YYYY-MM-DD"), or null. */
  until: string | null
  /** How many times in all, or null. */
  count: number | null
}

/** The preset a rule starts from, for a first occurrence on `dayKey`. */
export function presetRule(preset: Exclude<RepeatPreset, 'none'>, dayKey: string): RepeatRule {
  const weekday = weekdayOf(dayKey)
  switch (preset) {
    case 'biweekly':
      return { freq: 'weekly', interval: 2, weekdays: [weekday], until: null, count: null }
    case 'monthly':
      return { freq: 'monthly', interval: 1, weekdays: [], until: null, count: null }
    default:
      return { freq: 'weekly', interval: 1, weekdays: [weekday], until: null, count: null }
  }
}

/** "segunda", "segunda e quarta", "segunda, quarta e sexta". */
function joinDays(weekdays: number[]): string {
  const names = [...new Set(weekdays)]
    .sort((a, b) => a - b)
    .map((w) => weekdayLong(w).replace('-feira', ''))
  if (names.length <= 1) return names[0] ?? ''
  return `${names.slice(0, -1).join(', ')} e ${names[names.length - 1]}`
}

/** "toda segunda", "todo sábado" — Portuguese agrees with the day. */
function every(weekdays: number[]): string {
  const days = joinDays(weekdays)
  const masculine = weekdays.length === 1 && (weekdays[0] === 6 || weekdays[0] === 7)
  return `${masculine ? 'todo' : 'toda'} ${days}`
}

/**
 * How a rule is said: "toda segunda e quarta às 06:00", "a cada 2
 * semanas, na terça, às 07:30", "todo mês, no dia 8, às 09:00".
 */
export function describeRule(
  rule: Pick<RepeatRule, 'freq' | 'interval' | 'weekdays'>,
  startDayKey: string,
  startMinute: number,
): string {
  const at = `às ${formatClock(startMinute)}`
  if (rule.freq === 'monthly') {
    const day = Number(startDayKey.slice(8, 10))
    return rule.interval === 1
      ? `todo mês, no dia ${day}, ${at}`
      : `a cada ${rule.interval} meses, no dia ${day}, ${at}`
  }
  const weekdays = rule.weekdays.length > 0 ? rule.weekdays : [weekdayOf(startDayKey)]
  if (rule.interval === 1) return `${every(weekdays)} ${at}`
  const days = joinDays(weekdays)
  const article = weekdays.length === 1 && (weekdays[0] === 6 || weekdays[0] === 7) ? 'no' : 'na'
  return `a cada ${rule.interval} semanas, ${weekdays.length === 1 ? `${article} ${days}` : `${days}`}, ${at}`
}

/** The same, for a stored series. */
export function describeSeries(series: Pick<AgendaSeries, 'freq' | 'interval_count' | 'weekdays' | 'start_date' | 'start_time'>): string {
  return describeRule(
    { freq: series.freq, interval: series.interval_count, weekdays: series.weekdays ?? [] },
    series.start_date,
    parseClock(series.start_time),
  )
}

/**
 * The days a rule falls on, from its first day up to `lastDay`, at
 * most `limit` of them. The database has its own copy of this rule
 * (calendar_series_dates); this one is for the screen's tests and
 * for saying "até 12 de março" before anything is saved.
 */
export function ruleDays(rule: RepeatRule, firstDay: string, lastDay: string, limit = 500): string[] {
  const out: string[] = []
  const max = Math.min(limit, rule.count ?? limit)
  const end = rule.until && rule.until < lastDay ? rule.until : lastDay
  if (rule.freq === 'monthly') {
    const [y, m, d] = firstDay.split('-').map(Number)
    for (let n = 0; out.length < max; n += rule.interval) {
      const month = m - 1 + n
      const year = y + Math.floor(month / 12)
      const monthIndex = ((month % 12) + 12) % 12
      const daysInMonth = new Date(Date.UTC(year, monthIndex + 1, 0)).getUTCDate()
      const key = `${year}-${String(monthIndex + 1).padStart(2, '0')}-${String(d).padStart(2, '0')}`
      if (key > end) break
      // A month without that day (the 31st in April) is skipped.
      if (d <= daysInMonth) out.push(key)
    }
    return out
  }
  const weekdays = new Set(rule.weekdays.length > 0 ? rule.weekdays : [weekdayOf(firstDay)])
  const weekStart = addDays(firstDay, 1 - weekdayOf(firstDay))
  for (let day = firstDay; day <= end && out.length < max; day = addDays(day, 1)) {
    if (!weekdays.has(weekdayOf(day))) continue
    const weeks = Math.floor(daysBetween(weekStart, day) / 7)
    if (weeks % rule.interval === 0) out.push(day)
  }
  return out
}

/**
 * Repeating an appointment that already exists: it stays where it is,
 * as the first time, and the series starts on the next day the rule
 * gives after `firstDay` (counted from `firstDay`'s week or month, so
 * "a cada 2 semanas" keeps its rhythm). null when the rule has no day
 * after it (it ends before the next one).
 */
export function nextRuleDay(rule: RepeatRule, firstDay: string): string | null {
  // Every rule the form makes comes back within 12 months (+ a skipped 31st).
  const days = ruleDays({ ...rule, count: null }, firstDay, addDays(firstDay, 1100), 2)
  return days.find((day) => day > firstDay) ?? null
}

function daysBetween(a: string, b: string): number {
  return Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86_400_000)
}
