import { describe, expect, it } from 'vitest'

import {
  cleanReason,
  daysLabel,
  lostReasonReport,
  matchesBoardFilters,
  nextTaskByDeal,
  openTotal,
  stageAge,
  staleDaysInput,
} from './cartao'

const now = new Date('2026-12-04T12:00:00Z')

describe('stageAge', () => {
  it('counts days in the stage against its limit, or the default 7', () => {
    const entered = '2026-11-24T12:00:00Z' // 10 days
    expect(stageAge({ stage_changed_at: entered }, { stale_after_days: 14 }, now)).toEqual({
      days: 10,
      limit: 14,
      stale: false,
    })
    expect(stageAge({ stage_changed_at: entered }, null, now)).toEqual({ days: 10, limit: 7, stale: true })
    expect(stageAge({ created_at: '2026-12-04T08:00:00Z' }, null, now)?.days).toBe(0)
    expect(stageAge({ status: 'won', stage_changed_at: entered }, null, now)).toBeNull()
  })

  it('says it in words', () => {
    expect(daysLabel(0)).toBe('hoje')
    expect(daysLabel(1)).toBe('há 1 dia')
    expect(daysLabel(12)).toBe('há 12 dias')
  })
})

describe('openTotal', () => {
  it('adds only what can still close', () => {
    expect(openTotal([{ value: 100 }, { value: '50', status: 'open' }, { value: 900, status: 'won' }, { value: 70, status: 'lost' }])).toBe(150)
  })
})

describe('lost reasons', () => {
  it('cleans what is typed', () => {
    expect(cleanReason('  preço   alto ')).toBe('preço alto')
    expect(cleanReason('   ')).toBeNull()
  })

  it('counts by reason, case aside, most frequent first', () => {
    const report = lostReasonReport([
      { status: 'lost', lost_reason: 'Preço', value: 100 },
      { status: 'lost', lost_reason: 'preço', value: 50 },
      { status: 'lost', lost_reason: null, value: 10 },
      { status: 'lost', lost_reason: 'Sumiu', value: 500 },
      { status: 'won', lost_reason: 'Preço', value: 999 },
    ])
    expect(report).toEqual([
      { reason: 'Preço', count: 2, value: 150 },
      { reason: 'Sumiu', count: 1, value: 500 },
      { reason: 'Sem motivo', count: 1, value: 10 },
    ])
  })
})

describe('matchesBoardFilters', () => {
  const ctx = { myProfileId: 'p1', tagsByContact: new Map([['c1', ['vip']]]) }
  const mine = { assigned_to: 'p1', contact_id: 'c1' }
  const nobody = { assigned_to: null, contact_id: 'c2' }
  it('filters by owner and by any of the tags', () => {
    expect(matchesBoardFilters(mine, { owner: 'mine', tagIds: [] }, ctx)).toBe(true)
    expect(matchesBoardFilters(nobody, { owner: 'mine', tagIds: [] }, ctx)).toBe(false)
    expect(matchesBoardFilters(nobody, { owner: 'none', tagIds: [] }, ctx)).toBe(true)
    expect(matchesBoardFilters(mine, { owner: 'p2', tagIds: [] }, ctx)).toBe(false)
    expect(matchesBoardFilters(mine, { owner: 'all', tagIds: ['vip', 'x'] }, ctx)).toBe(true)
    expect(matchesBoardFilters(nobody, { owner: 'all', tagIds: ['vip'] }, ctx)).toBe(false)
  })
})

describe('nextTaskByDeal', () => {
  it('keeps the first (soonest) task of each deal', () => {
    const m = nextTaskByDeal([
      { id: 'a', deal_id: 'd1' },
      { id: 'b', deal_id: 'd1' },
      { id: 'c', deal_id: null },
      { id: 'd', deal_id: 'd2' },
    ])
    expect([...m.entries()].map(([k, v]) => [k, v.id])).toEqual([
      ['d1', 'a'],
      ['d2', 'd'],
    ])
  })
})

describe('staleDaysInput', () => {
  it('blank is the default, else 1 to 365', () => {
    expect(staleDaysInput('')).toBeNull()
    expect(staleDaysInput('  ')).toBeNull()
    expect(staleDaysInput('abc')).toBeNull()
    expect(staleDaysInput('14')).toBe(14)
    expect(staleDaysInput('0')).toBe(1)
    expect(staleDaysInput('900')).toBe(365)
    expect(staleDaysInput('2.6')).toBe(3)
  })
})
