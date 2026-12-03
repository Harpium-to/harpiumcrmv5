import { describe, expect, it } from 'vitest'

import { DEFAULT_BUSINESS_HOURS } from '@/lib/setup/hours'

import { inClockWindow, matchesBusinessHours } from './time-conditions'

const SP = 'America/Sao_Paulo' // UTC−3
const at = (iso: string) => new Date(iso)

describe('time_of_day', () => {
  it('reads the window on the company clock, not the server one', () => {
    // 20:00 UTC is 17:00 in São Paulo: the company is still open.
    expect(inClockWindow('18:00-09:00', SP, at('2026-12-02T20:00:00Z'))).toBe(false)
    // 22:00 UTC is 19:00 in São Paulo.
    expect(inClockWindow('18:00-09:00', SP, at('2026-12-02T22:00:00Z'))).toBe(true)
  })

  it('a window across midnight covers the small hours too', () => {
    expect(inClockWindow('18:00-09:00', SP, at('2026-12-02T08:00:00Z'))).toBe(true) // 05:00
    expect(inClockWindow('18:00-09:00', SP, at('2026-12-02T12:00:00Z'))).toBe(false) // 09:00
  })

  it('a window inside one day', () => {
    expect(inClockWindow('08:00-18:00', SP, at('2026-12-02T11:00:00Z'))).toBe(true) // 08:00
    expect(inClockWindow('08:00-18:00', SP, at('2026-12-02T21:00:00Z'))).toBe(false) // 18:00
  })

  it('a company that never said its zone is read in São Paulo', () => {
    expect(inClockWindow('18:00-09:00', null, at('2026-12-02T22:00:00Z'))).toBe(true)
  })

  it('follows another zone when the company has one', () => {
    // 22:00 UTC is 18:00 in Manaus and 19:00 in São Paulo.
    expect(inClockWindow('19:00-23:00', 'America/Manaus', at('2026-12-02T22:00:00Z'))).toBe(false)
    expect(inClockWindow('19:00-23:00', SP, at('2026-12-02T22:00:00Z'))).toBe(true)
  })

  it('is never true for something that is not a window', () => {
    for (const operand of ['', '18:00', 'noite', 'closed', null, undefined]) {
      expect(inClockWindow(operand, SP, at('2026-12-02T22:00:00Z'))).toBe(false)
    }
  })

  it('accepts whole hours without minutes, as it always did', () => {
    expect(inClockWindow('18-9', SP, at('2026-12-02T22:00:00Z'))).toBe(true)
    expect(inClockWindow('18-9', SP, at('2026-12-02T15:00:00Z'))).toBe(false)
  })
})

describe('business_hours', () => {
  const open = at('2026-12-02T13:00:00Z') // Wednesday 10:00
  const night = at('2026-12-02T23:00:00Z') // Wednesday 20:00
  const saturday = at('2026-12-05T13:00:00Z') // Saturday 10:00

  it('"closed" is true outside the hours: at night and on a day off', () => {
    expect(matchesBusinessHours('closed', DEFAULT_BUSINESS_HOURS, SP, open)).toBe(false)
    expect(matchesBusinessHours('closed', DEFAULT_BUSINESS_HOURS, SP, night)).toBe(true)
    expect(matchesBusinessHours('closed', DEFAULT_BUSINESS_HOURS, SP, saturday)).toBe(true)
  })

  it('"open" is the opposite', () => {
    expect(matchesBusinessHours('open', DEFAULT_BUSINESS_HOURS, SP, open)).toBe(true)
    expect(matchesBusinessHours('open', DEFAULT_BUSINESS_HOURS, SP, night)).toBe(false)
  })

  it('a company with no hours is neither open nor closed', () => {
    expect(matchesBusinessHours('closed', null, SP, night)).toBe(false)
    expect(matchesBusinessHours('open', null, SP, open)).toBe(false)
  })
})
