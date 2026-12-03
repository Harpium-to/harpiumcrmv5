import { describe, expect, it } from 'vitest'

import {
  DEFAULT_BUSINESS_HOURS,
  describeClock,
  describeDays,
  describeHours,
  isOpenAt,
  isOvernight,
  parseBusinessHours,
  toCalendarHours,
} from './hours'

const SP = 'America/Sao_Paulo' // UTC−3, no daylight saving
const at = (iso: string) => new Date(iso)

describe('parseBusinessHours', () => {
  it('reads a valid window, sorting the days and dropping repeats', () => {
    expect(parseBusinessHours({ days: [5, 1, 3, 1], opens: '08:00', closes: '18:00' })).toEqual({
      days: [1, 3, 5],
      opens: '08:00',
      closes: '18:00',
    })
  })

  it('accepts a window that crosses midnight', () => {
    expect(parseBusinessHours({ days: [5, 6], opens: '18:00', closes: '02:00' })).not.toBeNull()
  })

  it.each([
    ['nothing', null],
    ['a list', [1, 2]],
    ['no days', { days: [], opens: '08:00', closes: '18:00' }],
    ['a day that does not exist', { days: [0], opens: '08:00', closes: '18:00' }],
    ['day 8', { days: [8], opens: '08:00', closes: '18:00' }],
    ['a day and a half', { days: [1.5], opens: '08:00', closes: '18:00' }],
    ['days as text', { days: ['1'], opens: '08:00', closes: '18:00' }],
    ['an hour that does not exist', { days: [1], opens: '24:00', closes: '18:00' }],
    ['a loose clock', { days: [1], opens: '8:00', closes: '18:00' }],
    ['opening and closing at the same time', { days: [1], opens: '08:00', closes: '08:00' }],
    ['no closing time', { days: [1], opens: '08:00' }],
  ])('refuses %s', (_name, raw) => {
    expect(parseBusinessHours(raw)).toBeNull()
  })
})

describe('isOpenAt', () => {
  const week = DEFAULT_BUSINESS_HOURS // seg–sex, 08:00–18:00

  it('is open inside the window, on the company clock', () => {
    // Wednesday 2026-12-02, 10:00 in São Paulo = 13:00 UTC.
    expect(isOpenAt(week, SP, at('2026-12-02T13:00:00Z'))).toBe(true)
  })

  it('opens on the minute and closes on the minute', () => {
    expect(isOpenAt(week, SP, at('2026-12-02T10:59:00Z'))).toBe(false) // 07:59
    expect(isOpenAt(week, SP, at('2026-12-02T11:00:00Z'))).toBe(true) // 08:00
    expect(isOpenAt(week, SP, at('2026-12-02T20:59:00Z'))).toBe(true) // 17:59
    expect(isOpenAt(week, SP, at('2026-12-02T21:00:00Z'))).toBe(false) // 18:00
  })

  it('is closed on a day that is not ticked', () => {
    // Saturday 2026-12-05, 10:00 in São Paulo.
    expect(isOpenAt(week, SP, at('2026-12-05T13:00:00Z'))).toBe(false)
  })

  it('reads the weekday on the company clock, not in UTC', () => {
    // Friday 22:00 in São Paulo is already Saturday 01:00 in UTC.
    const lateFriday = { days: [5], opens: '20:00', closes: '23:00' }
    expect(isOpenAt(lateFriday, SP, at('2026-12-05T01:00:00Z'))).toBe(true)
  })

  it('follows the time zone it is given', () => {
    // 12:30 UTC is 09:30 in São Paulo and 08:30 in Manaus.
    const fromNine = { days: [1, 2, 3, 4, 5], opens: '09:00', closes: '18:00' }
    expect(isOpenAt(fromNine, SP, at('2026-12-02T12:30:00Z'))).toBe(true)
    expect(isOpenAt(fromNine, 'America/Manaus', at('2026-12-02T12:30:00Z'))).toBe(false)
  })

  it('reads an unknown or missing zone as São Paulo', () => {
    expect(isOpenAt(week, 'Lua/Mar_da_Tranquilidade', at('2026-12-02T13:00:00Z'))).toBe(true)
    expect(isOpenAt(week, null, at('2026-12-02T13:00:00Z'))).toBe(true)
  })

  describe('a window that crosses midnight', () => {
    const bar = { days: [5, 6], opens: '18:00', closes: '02:00' } // sex e sáb

    it('is open on the night it opens', () => {
      // Friday 2026-12-04, 23:00 in São Paulo.
      expect(isOpenAt(bar, SP, at('2026-12-05T02:00:00Z'))).toBe(true)
    })

    it('stays open after midnight, even into a day that is not ticked', () => {
      // Sunday 2026-12-06, 01:00: still Saturday's night.
      expect(isOpenAt(bar, SP, at('2026-12-06T04:00:00Z'))).toBe(true)
    })

    it('is closed after midnight when the night before was not ticked', () => {
      // Friday 2026-12-04, 01:00: Thursday's night does not exist.
      expect(isOpenAt(bar, SP, at('2026-12-04T04:00:00Z'))).toBe(false)
    })

    it('is closed in the afternoon', () => {
      expect(isOpenAt(bar, SP, at('2026-12-05T18:00:00Z'))).toBe(false) // sáb 15:00
    })

    it('wraps from Monday back to Sunday', () => {
      const sundayNight = { days: [7], opens: '22:00', closes: '03:00' }
      // Monday 2026-12-07, 02:00.
      expect(isOpenAt(sundayNight, SP, at('2026-12-07T05:00:00Z'))).toBe(true)
    })
  })
})

describe('saying the hours', () => {
  it('says a clock the way people do', () => {
    expect(describeClock('08:00')).toBe('8h')
    expect(describeClock('08:30')).toBe('8h30')
    expect(describeClock('18:05')).toBe('18h05')
    expect(describeClock('00:00')).toBe('0h')
  })

  it('says a run of days as a range', () => {
    expect(describeDays([1, 2, 3, 4, 5])).toBe('segunda a sexta')
    expect(describeDays([1, 2, 3, 4, 5, 6])).toBe('segunda a sábado')
  })

  it('lists days that are not a run', () => {
    expect(describeDays([1, 3, 5])).toBe('segunda, quarta e sexta')
    expect(describeDays([6, 7])).toBe('sábado e domingo')
    expect(describeDays([2])).toBe('terça')
  })

  it('says every day when it is every day', () => {
    expect(describeDays([7, 1, 2, 3, 4, 5, 6])).toBe('todos os dias')
  })

  it('puts days and clock together', () => {
    expect(describeHours(DEFAULT_BUSINESS_HOURS)).toBe('segunda a sexta, das 8h às 18h')
  })
})

describe('toCalendarHours', () => {
  it('gives each ticked day the same stretch', () => {
    expect(toCalendarHours({ days: [1, 3], opens: '09:00', closes: '17:30' })).toEqual([
      { weekday: 1, starts: '09:00', ends: '17:30' },
      { weekday: 3, starts: '09:00', ends: '17:30' },
    ])
  })

  it('has no agenda form for a window that crosses midnight', () => {
    const bar = { days: [5], opens: '18:00', closes: '02:00' }
    expect(isOvernight(bar)).toBe(true)
    expect(toCalendarHours(bar)).toBeNull()
  })
})
