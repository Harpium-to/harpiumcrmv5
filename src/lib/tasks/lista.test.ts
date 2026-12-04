import { describe, expect, it } from 'vitest'

import { bucketOf, daysSince, followUpTitle, groupTasks, tomorrowMorning } from './lista'

// Local times, like the screens: the buckets follow the viewer's day.
const at = (y: number, mo: number, d: number, h = 0, mi = 0) => new Date(y, mo - 1, d, h, mi)
const iso = (date: Date) => date.toISOString()

describe('task buckets', () => {
  const now = at(2026, 12, 4, 10, 0)

  it('late is past its time, today is until midnight', () => {
    expect(bucketOf({ due_at: iso(at(2026, 12, 4, 9, 59)) }, now)).toBe('overdue')
    expect(bucketOf({ due_at: iso(at(2026, 12, 3, 18)) }, now)).toBe('overdue')
    expect(bucketOf({ due_at: iso(at(2026, 12, 4, 23, 59)) }, now)).toBe('today')
    expect(bucketOf({ due_at: iso(at(2026, 12, 5, 0, 0)) }, now)).toBe('upcoming')
    expect(bucketOf({ due_at: null }, now)).toBe('undated')
    expect(bucketOf({ due_at: iso(at(2026, 12, 1)), done_at: iso(now) }, now)).toBe('done')
  })

  it('sorts each bucket the way it is worked', () => {
    const g = groupTasks(
      [
        { id: 'b', due_at: iso(at(2026, 12, 4, 15)) },
        { id: 'a', due_at: iso(at(2026, 12, 4, 11)) },
        { id: 'old', due_at: null, created_at: iso(at(2026, 11, 1)) },
        { id: 'new', due_at: null, created_at: iso(at(2026, 12, 1)) },
        { id: 'd1', due_at: null, done_at: iso(at(2026, 12, 2)) },
        { id: 'd2', due_at: null, done_at: iso(at(2026, 12, 3)) },
      ],
      now,
    )
    expect(g.today.map((t) => t.id)).toEqual(['a', 'b'])
    expect(g.undated.map((t) => t.id)).toEqual(['new', 'old'])
    expect(g.done.map((t) => t.id)).toEqual(['d2', 'd1'])
  })

  it('"Lembrar amanhã" is tomorrow at 9:00, across a month end', () => {
    expect(tomorrowMorning(at(2026, 12, 31, 22))).toEqual(at(2027, 1, 1, 9))
    expect(followUpTitle(' Ana ')).toBe('Retomar conversa com Ana')
    expect(followUpTitle(null)).toBe('Retomar conversa')
  })

  it('counts whole days in a stage', () => {
    expect(daysSince(iso(at(2026, 11, 27, 10)), now)).toBe(7)
    expect(daysSince(iso(at(2026, 11, 27, 10, 1)), now)).toBe(6)
    expect(daysSince(null, now)).toBeNull()
  })
})
