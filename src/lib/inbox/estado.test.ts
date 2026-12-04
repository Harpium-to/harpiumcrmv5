import { describe, expect, it } from 'vitest'

import {
  bySnooze,
  countSnoozed,
  isSnoozed,
  nextMonday,
  nextWake,
  parseCustomSnooze,
  pinnedFirst,
  snoozeLabel,
  snoozeOptions,
  type ConversationState,
} from './estado'

const now = new Date(2026, 11, 4, 10, 0) // Friday 4 Dec 2026, 10:00
const st = (id: string, p: Partial<ConversationState>): [string, ConversationState] => [
  id,
  { conversation_id: id, snoozed_until: null, pinned_at: null, marked_unread_at: null, ...p },
]

describe('snooze', () => {
  const states = new Map([
    st('a', { snoozed_until: new Date(2026, 11, 4, 12).toISOString() }),
    st('b', { snoozed_until: new Date(2026, 11, 4, 9).toISOString() }),
    st('c', { snoozed_until: new Date(2026, 11, 4, 11).toISOString() }),
  ])
  const list = [{ id: 'a' }, { id: 'b' }, { id: 'c' }, { id: 'd' }]

  it('hides only what has not come back yet', () => {
    expect(isSnoozed(states.get('a'), now)).toBe(true)
    expect(isSnoozed(states.get('b'), now)).toBe(false)
    expect(isSnoozed(undefined, now)).toBe(false)
    expect(bySnooze(list, states, now, false).map((c) => c.id)).toEqual(['b', 'd'])
  })

  it('lists the snoozed soonest back first, and counts them', () => {
    expect(bySnooze(list, states, now, true).map((c) => c.id)).toEqual(['c', 'a'])
    expect(countSnoozed(['a', 'b', 'c', 'd'], states, now)).toBe(2)
    expect(nextWake(states, now)?.getHours()).toBe(11)
    expect(nextWake(new Map(), now)).toBeNull()
  })
})

describe('pinnedFirst', () => {
  it('moves the pinned up and keeps each group in its order', () => {
    const states = new Map([st('c', { pinned_at: 'x' }), st('a', { pinned_at: 'y' })])
    const list = [{ id: 'a' }, { id: 'b' }, { id: 'c' }, { id: 'd' }]
    expect(pinnedFirst(list, states).map((c) => c.id)).toEqual(['a', 'c', 'b', 'd'])
  })
})

describe('snooze choices', () => {
  it('offers an hour, three, tomorrow 9h and Monday 9h', () => {
    const opts = snoozeOptions(now)
    expect(opts.map((o) => o.key)).toEqual(['1h', '3h', 'tomorrow', 'monday'])
    expect(opts[2].until).toEqual(new Date(2026, 11, 5, 9))
    expect(opts[3].until).toEqual(new Date(2026, 11, 7, 9))
  })

  it('skips Monday on a Sunday (tomorrow is Monday) and goes a week ahead on a Monday', () => {
    expect(snoozeOptions(new Date(2026, 11, 6, 20)).map((o) => o.key)).toEqual(['1h', '3h', 'tomorrow'])
    expect(nextMonday(new Date(2026, 11, 7, 8))).toEqual(new Date(2026, 11, 14, 9))
  })

  it('says until when in plain words', () => {
    expect(snoozeLabel(new Date(2026, 11, 4, 15, 30), now)).toBe('até hoje, 15:30')
    expect(snoozeLabel(new Date(2026, 11, 5, 9), now)).toBe('até amanhã, 09:00')
    expect(snoozeLabel(new Date(2026, 11, 25, 9), now)).toBe('até 25/12, 09:00')
  })

  it('takes a custom date only when it is ahead', () => {
    expect(parseCustomSnooze('2026-12-04T09:00', now)).toBeNull()
    expect(parseCustomSnooze('', now)).toBeNull()
    expect(parseCustomSnooze('2026-12-04T18:00', now)).toEqual(new Date(2026, 11, 4, 18))
  })
})
