import { describe, expect, it } from 'vitest'

import { stalledFrom, toDayTask } from './carregar'

describe('stalledFrom', () => {
  const now = new Date('2026-12-04T12:00:00Z')
  const deal = (fields: Record<string, unknown>) => ({
    id: 'd',
    title: 'Proposta',
    value: 1000,
    currency: 'BRL',
    stage_changed_at: '2026-11-20T12:00:00Z',
    contact: { name: 'Ana', phone: '55119' },
    stage: { name: 'Proposta', color: '#f00', stale_after_days: null },
    ...fields,
  })

  it('keeps deals past the stage limit (7 days by default), longest first', () => {
    const rows = stalledFrom(
      [
        deal({ id: 'a' }),
        deal({ id: 'b', stage_changed_at: '2026-11-30T12:00:00Z' }),
        deal({ id: 'c', stage_changed_at: '2026-11-01T12:00:00Z', stage: [{ name: 'Contato', color: '#0f0', stale_after_days: 60 }] }),
        deal({ id: 'e', stage_changed_at: '2026-10-01T12:00:00Z' }),
      ],
      now,
    )
    expect(rows.map((r) => [r.id, r.days, r.limit])).toEqual([
      ['e', 64, 7],
      ['a', 14, 7],
    ])
    expect(rows[1]).toMatchObject({ contactName: 'Ana', stageName: 'Proposta', value: 1000 })
  })
})

describe('toDayTask', () => {
  it('reads the contact embed in either shape', () => {
    expect(
      toDayTask({ id: 't', title: 'Ligar', contact_id: 'k', contact: [{ name: null, phone: '5511' }] }).contactName,
    ).toBe('5511')
    expect(toDayTask({ id: 't', title: 'Ligar', contact_id: 'k', contact: null }).contactName).toBe('Sem nome')
  })
})
