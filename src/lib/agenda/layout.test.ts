import { describe, expect, it } from 'vitest'

import type { AgendaCalendar } from '@/types'

import {
  assignLanes,
  canDrag,
  cardLines,
  columnRem,
  dragSnap,
  nearestZoom,
  sameDay,
  snapMinute,
  spotBadges,
  spotLanes,
  startStep,
  workingCalendars,
} from './layout'

const base = { slot_minutes: 30, start_step_minutes: null }

describe('zoom and cards', () => {
  it('an old saved zoom snaps to the nearest level', () => {
    expect(nearestZoom(56)).toBe(48)
    expect(nearestZoom(60)).toBe(64)
    expect(nearestZoom(200)).toBe(128)
  })

  it('a 30-minute card at the default zoom has room for two lines', () => {
    expect(cardLines(40 - 2)).toBe(2)
    expect(cardLines(20)).toBe(1)
    expect(cardLines(64)).toBe(4)
  })
})

describe('where times start and where a drag lands', () => {
  it('free times start with each appointment, unless the agenda says otherwise', () => {
    expect(startStep(base)).toBe(30)
    expect(startStep({ slot_minutes: 50, start_step_minutes: 60 })).toBe(60)
    expect(startStep({ slot_minutes: 2, start_step_minutes: null })).toBe(5)
  })

  it('drags in quarter hours, or 5 minutes off the quarter', () => {
    expect(dragSnap(30)).toBe(15)
    expect(dragSnap(60)).toBe(15)
    expect(dragSnap(20)).toBe(5)
    expect(snapMinute(9 * 60 + 8, 15)).toBe(9 * 60 + 15)
    expect(snapMinute(9 * 60 + 7, 15)).toBe(9 * 60)
  })
})

describe('assignLanes', () => {
  const lanes = (items: [number, number][]) =>
    assignLanes(items.map(([start, end]) => ({ start, end }))).map((l) => [l.item.start, l.lane, l.lanes])

  it('one lane for what does not overlap', () => {
    expect(lanes([[0, 30], [30, 60]])).toEqual([[0, 0, 1], [30, 0, 1]])
  })

  it('side by side for what does, through a chain too', () => {
    expect(lanes([[0, 60], [30, 90], [70, 100]])).toEqual([
      [0, 0, 2],
      [30, 1, 2],
      // Starts after the first ended: back in lane 0, same group.
      [70, 0, 2],
    ])
  })

  it('keeps one lane per spot on an agenda with several (092)', () => {
    const laned = (items: { start: number; end: number; full?: boolean }[], min: number) =>
      assignLanes(items, min).map((l) => [l.item.start, l.lane, l.lanes])
    // One student of three: a third of the column, the rest stays free.
    expect(laned([{ start: 0, end: 60 }], 3)).toEqual([[0, 0, 3]])
    expect(laned([{ start: 0, end: 60 }, { start: 0, end: 60 }], 3)).toEqual([
      [0, 0, 3],
      [0, 1, 3],
    ])
    // More there than spots (booked before the number went down): all fit.
    expect(laned([{ start: 0, end: 60 }, { start: 0, end: 60 }, { start: 0, end: 60 }], 2)).toEqual([
      [0, 0, 3],
      [0, 1, 3],
      [0, 2, 3],
    ])
    // A block takes every spot: the whole width.
    expect(laned([{ start: 0, end: 60, full: true }], 3)).toEqual([[0, 0, 1]])
  })
})

describe('spots on the grid (092)', () => {
  it('one lane per spot up to four, and a wider column', () => {
    expect([1, 2, 3, 4, 10].map(spotLanes)).toEqual([1, 2, 3, 4, 4])
    expect(spotLanes(undefined)).toBe(1)
    expect(columnRem(1)).toBe(8.5)
    expect(columnRem(2)).toBe(8.5)
    expect(columnRem(3)).toBeGreaterThan(8.5)
    expect(columnRem(10)).toBe(columnRem(4))
  })

  it('says how many are there at the busiest moment', () => {
    expect(
      spotBadges(
        [
          { start: 60, end: 120 },
          { start: 60, end: 90 },
        ],
        3,
      ),
    ).toEqual([{ start: 60, used: 2, full: false }])
  })

  it('counts who is there together, not who touches the hour', () => {
    // 13:00-13:30, 13:30-14:00 and 13:00-14:00: never more than 2 at once.
    expect(
      spotBadges(
        [
          { start: 0, end: 30 },
          { start: 30, end: 60 },
          { start: 0, end: 60 },
        ],
        3,
      ),
    ).toEqual([{ start: 0, used: 2, full: false }])
  })

  it('full when the spots run out, one badge per busy stretch', () => {
    expect(
      spotBadges(
        [
          { start: 0, end: 60 },
          { start: 0, end: 60 },
          { start: 120, end: 180 },
        ],
        2,
      ),
    ).toEqual([
      { start: 0, used: 2, full: true },
      { start: 120, used: 1, full: false },
    ])
  })

  it('a block alone has no badge; a block with someone is full', () => {
    expect(spotBadges([{ start: 0, end: 60, full: true }], 3)).toEqual([])
    expect(
      spotBadges(
        [
          { start: 0, end: 60, full: true },
          { start: 30, end: 90 },
        ],
        3,
      ),
    ).toEqual([{ start: 0, used: 2, full: true }])
  })
})

describe('who works that day', () => {
  const cal = (id: string): AgendaCalendar =>
    ({ id, timezone: 'America/Sao_Paulo', slot_minutes: 30 }) as AgendaCalendar
  const hours = {
    a: [{ weekday: 1, starts: '08:00', ends: '12:00' }],
    b: [{ weekday: 2, starts: '08:00', ends: '12:00' }],
  }

  it('leaves out who does not attend on that weekday', () => {
    expect(workingCalendars([cal('a'), cal('b')], hours, [], '2030-01-07').map((c) => c.id)).toEqual(['a'])
  })

  it('keeps someone off that day who still has something booked', () => {
    const encaixe = {
      calendar_id: 'b',
      kind: 'appointment' as const,
      status: 'scheduled' as const,
      starts_at: '2030-01-07T13:00:00Z',
      ends_at: '2030-01-07T13:30:00Z',
    }
    expect(workingCalendars([cal('a'), cal('b')], hours, [encaixe], '2030-01-07').map((c) => c.id)).toEqual([
      'a',
      'b',
    ])
  })
})

describe('what can be dragged', () => {
  const zone = 'America/Sao_Paulo'
  const e = (status: string, start: string, end: string) =>
    ({ status, starts_at: start, ends_at: end }) as Parameters<typeof canDrag>[0]

  it('appointments still on, within one day', () => {
    expect(canDrag(e('scheduled', '2030-01-07T12:00:00Z', '2030-01-07T12:30:00Z'), zone)).toBe(true)
    expect(canDrag(e('done', '2030-01-07T12:00:00Z', '2030-01-07T12:30:00Z'), zone)).toBe(false)
    expect(canDrag(e('scheduled', '2030-01-07T12:00:00Z', '2030-01-09T12:00:00Z'), zone)).toBe(false)
  })

  it('one that ends at midnight still belongs to its day', () => {
    expect(sameDay({ starts_at: '2030-01-08T02:00:00Z', ends_at: '2030-01-08T03:00:00Z' }, zone)).toBe(true)
  })
})
