// ============================================================
// The rules every automatic message follows (docs/plano-crm-dia-a-dia.md,
// lote A2) — pure: config and times in, verdict out. The engine
// (engine.ts) feeds them from the database.
//
//   stop on reply   after a wait, a run ends if the customer wrote
//                   since it started. Any trigger may ask for it; the
//                   follow-up ("Cliente sem responder") does by default.
//   send window     "business_hours": a message that would go out with
//                   the company closed waits for it to open. Default
//                   for the triggers that start on their own (silence,
//                   a stuck deal, a date); "any" for the rest.
//   proactive limit at most 1 automatic message a day and 3 a week to
//                   a customer who has not answered — counted together
//                   with the AI agents' (limites.ts, decision 3).
// ============================================================

import { isOpenAt, DEFAULT_BUSINESS_HOURS, type BusinessHours } from '@/lib/setup/hours'
import { PROACTIVE_LIMITS } from '@/lib/agents/limites'
import type { Automation, AutomationTriggerType } from '@/types'

/** Triggers that start a run on their own, with nobody writing. */
export const SELF_STARTING_TRIGGERS: AutomationTriggerType[] = [
  'customer_silent',
  'deal_stuck',
  'date_reached',
]

/**
 * Triggers fed by the database's event queue (migration 093). A run
 * of these can set off another (a step adds a tag, moves a deal…), so
 * they carry the loop guard (`loopGuardBlocks`).
 */
export const EVENT_TRIGGERS: AutomationTriggerType[] = [
  'tag_added',
  'deal_stage_entered',
  'deal_won',
  'deal_lost',
  'appointment_booked',
  'appointment_no_show',
  'conversation_closed',
]

type Cfg = Record<string, unknown>

function cfgOf(automation: Pick<Automation, 'trigger_config'>): Cfg {
  const c = automation.trigger_config
  return c && typeof c === 'object' && !Array.isArray(c) ? (c as Cfg) : {}
}

/** Does this automation end when the customer writes? */
export function stopsOnReply(automation: Pick<Automation, 'trigger_type' | 'trigger_config'>): boolean {
  const v = cfgOf(automation).stop_on_reply
  if (automation.trigger_type === 'customer_silent') return v !== false
  return v === true
}

export type SendWindow = 'any' | 'business_hours'

/** When this automation's messages may go out. */
export function sendWindowOf(automation: Pick<Automation, 'trigger_type' | 'trigger_config'>): SendWindow {
  const v = cfgOf(automation).send_window
  if (v === 'business_hours' || v === 'any') return v
  return SELF_STARTING_TRIGGERS.includes(automation.trigger_type) ? 'business_hours' : 'any'
}

const STEP_MS = 15 * 60_000
const LOOK_AHEAD_MS = 8 * 86_400_000

/**
 * The first moment, at or after `from`, the company is open. Without
 * hours of its own it is the welcome's default (seg–sex, 8h–18h): a
 * follow-up never goes out at 23h on a guess. Null only for hours that
 * never open (which the database refuses anyway).
 */
export function nextOpening(
  hours: BusinessHours | null,
  timeZone: string | null | undefined,
  from: Date,
): Date | null {
  const h = hours ?? DEFAULT_BUSINESS_HOURS
  if (isOpenAt(h, timeZone, from)) return from
  // Quarter-hour steps from the next quarter: opening times are whole
  // or half hours, and this runs once per parked message.
  const start = Math.ceil(from.getTime() / STEP_MS) * STEP_MS
  for (let t = start; t <= from.getTime() + LOOK_AHEAD_MS; t += STEP_MS) {
    const at = new Date(t)
    if (isOpenAt(h, timeZone, at)) return at
  }
  return null
}

const DAY = 86_400_000

/**
 * When a contact who reached the proactive limit may get the next
 * automatic message: the moment enough of the earlier ones leave the
 * rolling windows (24 hours, 7 days). `now` itself when under it.
 */
export function proactiveFreeAt(sentAt: string[], now: Date): Date {
  const t = now.getTime()
  const times = sentAt
    .map((s) => new Date(s).getTime())
    .filter((n) => Number.isFinite(n) && n <= t)
    .sort((a, b) => b - a)
  let free = t
  const lastDay = times.filter((n) => t - n < DAY)
  if (lastDay.length >= PROACTIVE_LIMITS.perDay) {
    // The oldest of the newest `perDay` has to leave the day.
    free = Math.max(free, lastDay[PROACTIVE_LIMITS.perDay - 1] + DAY)
  }
  const lastWeek = times.filter((n) => t - n < 7 * DAY)
  if (lastWeek.length >= PROACTIVE_LIMITS.perWeek) {
    free = Math.max(free, lastWeek[PROACTIVE_LIMITS.perWeek - 1] + 7 * DAY)
  }
  return new Date(free)
}

/** A message postponed further than this is skipped instead. */
export const MAX_PARK_MS = 3 * DAY

/**
 * The loop guard of the event triggers: the same automation runs at
 * most once an hour and 3 times a day for the same contact. Two
 * automations that set each other off (A adds a tag that B removes and
 * puts back) stop there instead of running forever.
 */
export function loopGuardBlocks(previousRuns: string[], now: Date): boolean {
  const t = now.getTime()
  const times = previousRuns.map((s) => new Date(s).getTime()).filter((n) => Number.isFinite(n))
  if (times.some((n) => t - n < 3_600_000)) return true
  return times.filter((n) => t - n < DAY).length >= 3
}
