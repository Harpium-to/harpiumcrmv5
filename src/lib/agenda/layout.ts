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
 *
 * `minLanes` (an agenda with several spots, 092): a group is never
 * split in fewer lanes than that, so one student of three takes a third
 * of the column and the free spots show as free space. A group made
 * only of `full` items (a block, which takes every spot) keeps the
 * whole width.
 */
export function assignLanes<T extends { start: number; end: number; full?: boolean }>(
  items: T[],
  minLanes = 1,
): Laned<T>[] {
  const sorted = [...items].sort((a, b) => a.start - b.start || b.end - b.start - (a.end - a.start))
  const out: Laned<T>[] = []
  let group: Laned<T>[] = []
  let laneEnds: number[] = []
  let groupEnd = -Infinity

  const close = () => {
    const wide = group.every((placed) => placed.item.full)
    const lanes = wide ? laneEnds.length : Math.max(laneEnds.length, minLanes)
    for (const placed of group) placed.lanes = lanes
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
 * Beyond this many spots the lanes stop being one per spot: ten lanes
 * of a class would be too thin to read a name, so the cards share the
 * width among those actually there, and the "N de M" says the rest.
 */
export const MAX_SPOT_LANES = 4

/** The lanes an agenda with `capacity` spots keeps (1 for a one-spot agenda). */
export function spotLanes(capacity: number | null | undefined): number {
  return Math.min(MAX_SPOT_LANES, Math.max(1, Math.floor(capacity ?? 1)))
}

/** A grid column's least width, in rem: wider with more spots side by side. */
export const COLUMN_REM = 8.5
const SPOT_LANE_REM = 3.5

export function columnRem(capacity: number | null | undefined): number {
  const lanes = spotLanes(capacity)
  return lanes > 1 ? Math.max(COLUMN_REM, lanes * SPOT_LANE_REM) : COLUMN_REM
}

export interface SpotBadge {
  /** Where the busy stretch starts (the badge sits at its top). */
  start: number
  /** The most people there at once in it, never above the capacity. */
  used: number
  /** No spot left at its busiest moment (or a block takes them all). */
  full: boolean
}

/**
 * "2 de 3" / "lotado" for an agenda with several spots: one per busy
 * stretch (items that overlap, directly or through a chain), counting
 * the most there at the same time. Only stretches with an appointment
 * get one; a block on its own already says "Bloqueado". Give it what
 * holds a spot (cancelled ones left out); `full` marks a block.
 */
export function spotBadges(
  items: { start: number; end: number; full?: boolean }[],
  capacity: number,
): SpotBadge[] {
  const cap = Math.max(1, Math.floor(capacity || 1))
  const sorted = [...items].filter((i) => i.end > i.start).sort((a, b) => a.start - b.start)
  const badges: SpotBadge[] = []
  let group: typeof sorted = []
  let groupEnd = -Infinity

  const close = () => {
    if (group.length === 0) return
    const start = group[0].start
    const hasAppointment = group.some((i) => !i.full)
    if (hasAppointment) {
      // The count only rises where someone starts.
      let peak = 0
      for (const { start: at } of group) {
        const there = group.filter((i) => i.start <= at && i.end > at).length
        if (there > peak) peak = there
      }
      const full = group.some((i) => i.full) || peak >= cap
      badges.push({ start, used: Math.min(peak, cap), full })
    }
    group = []
  }

  for (const item of sorted) {
    if (item.start >= groupEnd) close()
    group.push(item)
    groupEnd = group.length === 1 ? item.end : Math.max(groupEnd, item.end)
  }
  close()
  return badges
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
