// ============================================================
// How the agenda's grid lays things out — pure, so it is tested
// without a browser.
//
//   lanes        several appointments at the same time in one column
//                (a week with the whole team) sit side by side, as in
//                Google Agenda, instead of on top of each other
//   zoom         how tall an hour is; tall enough by default for a
//                30-minute appointment to show the name AND the title
//   snapping     where a drag lands
//   who works    the team view can leave out whoever does not attend
//                that day (the afternoon of the studio's sheet is
//                another team)
// ============================================================

import type { AgendaCalendar, AgendaEvent } from '@/types'

import { dayRanges, type HoursRow } from './slots'
import { addDays, dayKeyOf, weekdayOf, zonedToUtc } from './time'

/** Pixels per hour the person can choose from (the − / + buttons). */
export const ZOOM_LEVELS = [48, 64, 80, 104, 128] as const
/** 80 px an hour: a 30-minute appointment is 40 px, two lines of text. */
export const DEFAULT_HOUR_PX = 80

/** The zoom level closest to `px`, so an old saved value still works. */
export function nearestZoom(px: number): number {
  return ZOOM_LEVELS.reduce((best, level) =>
    Math.abs(level - px) < Math.abs(best - px) ? level : best,
  )
}

/** How many lines of text fit in a card this tall. */
export function cardLines(heightPx: number): number {
  // 4 px padding top and bottom, 14 px a line.
  return Math.max(1, Math.floor((heightPx - 8) / 14))
}

/** Where free times start: every `start_step_minutes`, or every slot (before 089). */
export function startStep(calendar: Pick<AgendaCalendar, 'slot_minutes' | 'start_step_minutes'>): number {
  return Math.max(5, calendar.start_step_minutes ?? calendar.slot_minutes)
}

/**
 * How far a drag moves at a time: quarter hours, or 5 minutes for an
 * agenda whose times start off the quarter (every 10 or 20 minutes).
 */
export function dragSnap(step: number): number {
  return step % 15 === 0 ? 15 : 5
}

/** `minute` rounded to the nearest multiple of `snap`. */
export function snapMinute(minute: number, snap: number): number {
  return Math.round(minute / snap) * snap
}

export interface Laned<T> {
  item: T
  /** Which lane, from 0 at the left. */
  lane: number
  /** How many lanes the group it belongs to needs. */
  lanes: number
}

/**
 * Side by side for whatever overlaps. Items that overlap, directly or
 * through a chain, form a group; each takes the leftmost lane free at
 * its start, and the whole group shares the width.
 */
export function assignLanes<T extends { start: number; end: number }>(items: T[]): Laned<T>[] {
  const sorted = [...items].sort((a, b) => a.start - b.start || b.end - b.start - (a.end - a.start))
  const out: Laned<T>[] = []
  let group: Laned<T>[] = []
  let laneEnds: number[] = []
  let groupEnd = -Infinity

  const close = () => {
    for (const placed of group) placed.lanes = laneEnds.length
    out.push(...group)
    group = []
    laneEnds = []
  }

  for (const item of sorted) {
    if (item.start >= groupEnd && group.length > 0) close()
    let lane = laneEnds.findIndex((end) => end <= item.start)
    if (lane === -1) {
      lane = laneEnds.length
      laneEnds.push(item.end)
    } else {
      laneEnds[lane] = item.end
    }
    group.push({ item, lane, lanes: 0 })
    groupEnd = group.length === 1 ? item.end : Math.max(groupEnd, item.end)
  }
  if (group.length > 0) close()
  return out
}

/**
 * The agendas worth a column on `dayKey`: those that attend that
 * weekday, plus any with something booked that day (an encaixe on a
 * day off still shows).
 */
export function workingCalendars(
  calendars: AgendaCalendar[],
  hoursByCalendar: Record<string, HoursRow[]>,
  events: Pick<AgendaEvent, 'calendar_id' | 'kind' | 'status' | 'starts_at' | 'ends_at'>[],
  dayKey: string,
): AgendaCalendar[] {
  return calendars.filter((calendar) => {
    if (dayRanges(hoursByCalendar[calendar.id] ?? [], weekdayOf(dayKey)).length > 0) return true
    const dayStart = zonedToUtc(dayKey, 0, calendar.timezone).getTime()
    const dayEnd = zonedToUtc(addDays(dayKey, 1), 0, calendar.timezone).getTime()
    return events.some(
      (e) =>
        e.calendar_id === calendar.id &&
        e.kind === 'appointment' &&
        e.status !== 'cancelled' &&
        new Date(e.starts_at).getTime() < dayEnd &&
        new Date(e.ends_at).getTime() > dayStart,
    )
  })
}

/** Whether an event starts and ends on the same agenda-local day (it can be dragged). */
export function sameDay(event: Pick<AgendaEvent, 'starts_at' | 'ends_at'>, zone: string): boolean {
  const start = new Date(event.starts_at)
  // An event that ends exactly at midnight still belongs to its day.
  const end = new Date(new Date(event.ends_at).getTime() - 1)
  return dayKeyOf(start, zone) === dayKeyOf(end, zone)
}

/** Appointments that can be picked up and moved. Done, missed and cancelled are history. */
export function canDrag(event: Pick<AgendaEvent, 'status' | 'starts_at' | 'ends_at'>, zone: string): boolean {
  return (
    (event.status === 'scheduled' || event.status === 'confirmed' || event.status === 'pending') &&
    sameDay(event, zone)
  )
}
