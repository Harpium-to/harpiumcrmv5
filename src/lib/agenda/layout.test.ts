import { describe, expect, it } from 'vitest'

import type { AgendaCalendar } from '@/types'

import {
  assignLanes,
  canDrag,
  cardLines,
  dragSnap,
  nearestZoom,
  sameDay,
  snapMinute,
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
