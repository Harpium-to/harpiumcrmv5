import { describe, expect, it } from 'vitest'

import {
  MAX_PARK_MS,
  loopGuardBlocks,
  nextOpening,
  proactiveFreeAt,
  sendWindowOf,
  stopsOnReply,
} from './send-rules'
import type { Automation } from '@/types'

const auto = (trigger_type: string, trigger_config: Record<string, unknown> = {}) =>
  ({ trigger_type, trigger_config }) as unknown as Pick<Automation, 'trigger_type' | 'trigger_config'>

const HOUR = 3_600_000
const DAY = 24 * HOUR

describe('stopsOnReply', () => {
  it('is on by default only for the follow-up', () => {
    expect(stopsOnReply(auto('customer_silent'))).toBe(true)
    expect(stopsOnReply(auto('customer_silent', { stop_on_reply: false }))).toBe(false)
    expect(stopsOnReply(auto('new_message_received'))).toBe(false)
    expect(stopsOnReply(auto('deal_won', { stop_on_reply: true }))).toBe(true)
  })
})

describe('sendWindowOf', () => {
  it('defaults to business hours for the triggers that start on their own', () => {
    expect(sendWindowOf(auto('customer_silent'))).toBe('business_hours')
    expect(sendWindowOf(auto('deal_stuck'))).toBe('business_hours')
    expect(sendWindowOf(auto('date_reached'))).toBe('business_hours')
    expect(sendWindowOf(auto('keyword_match'))).toBe('any')
  })
  it('follows what was chosen', () => {
    expect(sendWindowOf(auto('customer_silent', { send_window: 'any' }))).toBe('any')
    expect(sendWindowOf(auto('lead_received', { send_window: 'business_hours' }))).toBe('business_hours')
    expect(sendWindowOf(auto('lead_received', { send_window: 'weird' }))).toBe('any')
  })
})

describe('nextOpening', () => {
  const hours = { days: [1, 2, 3, 4, 5], opens: '08:00', closes: '18:00' }
  it('is now when open', () => {
    // Wed 2026-12-02 14:00 in São Paulo (UTC-3) = 17:00Z.
    const at = new Date('2026-12-02T17:00:00Z')
    expect(nextOpening(hours, 'America/Sao_Paulo', at)?.toISOString()).toBe(at.toISOString())
  })
  it('waits for the morning at night', () => {
    // Wed 23:00 local = Thu 02:00Z → Thu 08:00 local = 11:00Z.
    expect(nextOpening(hours, 'America/Sao_Paulo', new Date('2026-12-03T02:00:00Z'))?.toISOString()).toBe(
      '2026-12-03T11:00:00.000Z',
    )
  })
  it('skips the weekend', () => {
    // Sat 10:00 local → Mon 08:00 local.
    expect(nextOpening(hours, 'America/Sao_Paulo', new Date('2026-12-05T13:00:00Z'))?.toISOString()).toBe(
      '2026-12-07T11:00:00.000Z',
    )
  })
  it('uses the default hours when the company gave none', () => {
    expect(nextOpening(null, 'America/Sao_Paulo', new Date('2026-12-05T13:00:00Z'))?.toISOString()).toBe(
      '2026-12-07T11:00:00.000Z',
    )
  })
})

describe('proactiveFreeAt', () => {
  const now = new Date('2026-12-03T12:00:00Z')
  const ago = (ms: number) => new Date(now.getTime() - ms).toISOString()
  it('is now under the limits', () => {
    expect(proactiveFreeAt([], now).getTime()).toBe(now.getTime())
    expect(proactiveFreeAt([ago(2 * DAY)], now).getTime()).toBe(now.getTime())
  })
  it('waits for the day to pass after one today', () => {
    expect(proactiveFreeAt([ago(3 * HOUR)], now).getTime()).toBe(now.getTime() - 3 * HOUR + DAY)
  })
  it('waits for the week after three in seven days', () => {
    const sent = [ago(2 * DAY), ago(4 * DAY), ago(6 * DAY)]
    expect(proactiveFreeAt(sent, now).getTime()).toBe(now.getTime() - 6 * DAY + 7 * DAY)
  })
  it('parks at most three days', () => {
    expect(MAX_PARK_MS).toBe(3 * DAY)
  })
})

describe('loopGuardBlocks', () => {
  const now = new Date('2026-12-03T12:00:00Z')
  const ago = (ms: number) => new Date(now.getTime() - ms).toISOString()
  it('blocks a second run within the hour', () => {
    expect(loopGuardBlocks([ago(30 * 60_000)], now)).toBe(true)
    expect(loopGuardBlocks([ago(2 * HOUR)], now)).toBe(false)
  })
  it('blocks the fourth run of the day', () => {
    expect(loopGuardBlocks([ago(2 * HOUR), ago(5 * HOUR), ago(9 * HOUR)], now)).toBe(true)
    expect(loopGuardBlocks([ago(2 * HOUR), ago(5 * HOUR), ago(30 * HOUR)], now)).toBe(false)
  })
})
