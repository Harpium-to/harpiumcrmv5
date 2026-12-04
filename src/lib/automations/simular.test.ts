import { describe, expect, it } from 'vitest'

import { simulateTimeline } from './simular'

const names = { tags: new Map(), stages: new Map(), pipelines: new Map() }
const hours = { days: [1, 2, 3, 4, 5], opens: '08:00', closes: '18:00' }

describe('simulateTimeline', () => {
  it('adds up the waits and fills the contact in', () => {
    const items = simulateTimeline({
      triggerType: 'customer_silent',
      triggerConfig: { amount: 1, unit: 'days', send_window: 'any' },
      steps: [
        { step_type: 'send_message', step_config: { text: 'Oi {{ contato.primeiro_nome }}!' } },
        { step_type: 'wait', step_config: { amount: 2, unit: 'days' } },
        { step_type: 'send_message', step_config: { text: 'E aí?' } },
      ],
      start: new Date('2026-12-02T15:00:00Z'),
      hours,
      timeZone: 'America/Sao_Paulo',
      names,
      values: { contact: { 'contato.primeiro_nome': 'Ana' } },
    })
    const sends = items.filter((i) => i.kind === 'send')
    expect(sends.map((s) => s.text)).toEqual(['Mensagem: "Oi Ana!"', 'Mensagem: "E aí?"'])
    expect(sends[1].at).toBe('2026-12-04T15:00:00.000Z')
    expect(items.some((i) => i.text.includes('para ali'))).toBe(true)
  })

  it('moves a message to the opening when it only sends in business hours', () => {
    const items = simulateTimeline({
      triggerType: 'customer_silent',
      triggerConfig: { amount: 1, unit: 'days' },
      steps: [{ step_type: 'send_message', step_config: { text: 'Oi' } }],
      // Sat 10:00 in São Paulo.
      start: new Date('2026-12-05T13:00:00Z'),
      hours,
      timeZone: 'America/Sao_Paulo',
      names,
      values: {},
    })
    expect(items.find((i) => i.kind === 'send')?.at).toBe('2026-12-07T11:00:00.000Z')
    expect(items.some((i) => i.text.includes('espera abrir'))).toBe(true)
  })

  it('shows both ways of a condition', () => {
    const items = simulateTimeline({
      triggerType: 'lead_received',
      triggerConfig: {},
      steps: [
        { step_type: 'wait', step_config: { amount: 15, unit: 'minutes' } },
        {
          step_type: 'condition',
          step_config: { subject: 'team_replied', operand: 'no' },
          branches: {
            yes: [{ step_type: 'notify_member', step_config: { target: 'admins', text: 'Lead parado' } }],
            no: [],
          },
        },
      ],
      start: new Date('2026-12-02T15:00:00Z'),
      hours,
      timeZone: 'America/Sao_Paulo',
      names,
      values: {},
    })
    expect(items.map((i) => i.text)).toEqual(
      expect.arrayContaining(['Se ninguém da equipe respondeu?', 'Sim:', 'Não:', 'Avisar os administradores: "Lead parado"']),
    )
  })
})
