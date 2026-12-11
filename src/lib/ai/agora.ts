import {
  addDays,
  dayKeyOf,
  formatDayAndMonth,
  formatDayLong,
  formatTime,
  safeTimeZone,
  weekdayLong,
  weekdayOf,
} from '@/lib/agenda/time'

// ============================================================
// "Que dia é amanhã?" — the date, ready-made, for every reply.
//
// Models are bad at calendar arithmetic: told only "today is Friday
// the 11th", Claude Haiku answered "amanhã é sábado, 13" and "depois
// de amanhã é segunda". So the prompt carries the next days already
// worked out, and the model only has to read them.
// ============================================================

/** How many days ahead the list goes, today included. */
const DIAS = 8

export function agoraPrompt(now: Date, timeZone: string | null | undefined): string {
  const zone = safeTimeZone(timeZone)
  const today = dayKeyOf(now, zone)
  const lines: string[] = []
  for (let i = 0; i < DIAS; i++) {
    const key = addDays(today, i)
    const label = i === 0 ? 'hoje' : i === 1 ? 'amanhã' : i === 2 ? 'depois de amanhã' : null
    const day = `${weekdayLong(weekdayOf(key))}, ${formatDayAndMonth(key)}`
    lines.push(label ? `- ${label}: ${day}` : `- ${day}`)
  }
  return [
    `Current date and time: ${formatDayLong(today)}, ${formatTime(now, zone)} (${zone}).`,
    'For any day the customer mentions ("amanhã", "sexta", "dia 15"), read it from this list. Never work out weekdays or dates yourself:',
    ...lines,
  ].join('\n')
}
