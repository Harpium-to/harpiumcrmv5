import { describe, expect, it } from 'vitest'

import { buildTimeline, dayKey } from './linha-do-tempo'

describe('buildTimeline', () => {
  const events = buildTimeline({
    contact: { created_at: '2026-11-01T12:00:00Z', source: 'Quiz planejados' },
    messages: [
      { created_at: '2026-11-02T12:00:00Z', sender_type: 'customer', content_text: 'Oi' },
      { created_at: '2026-11-02T13:00:00Z', sender_type: 'agent', content_text: 'Olá! Como posso ajudar?' },
      { created_at: '2026-11-03T12:00:00Z', sender_type: 'customer', content_text: 'Fechado' },
    ],
    deals: [
      {
        id: 'd1',
        title: 'Plano anual',
        value: 1200,
        status: 'lost',
        created_at: '2026-11-02T14:00:00Z',
        closed_at: '2026-11-04T12:00:00Z',
        lost_reason: 'Preço',
      },
    ],
    appointments: [{ id: 'a1', title: 'Consulta', starts_at: '2026-11-05T12:00:00Z', status: 'no_show' }],
    tasks: [{ id: 't1', title: 'Ligar', created_at: '2026-11-02T15:00:00Z', done_at: '2026-11-03T15:00:00Z' }],
    notes: [{ id: 'n1', note_text: 'Pediu desconto', created_at: '2026-11-03T16:00:00Z' }],
  })

  it('puts everything newest first, one line per day of talk', () => {
    expect(events.map((e) => e.title)).toEqual([
      'Horário: Consulta',
      'Perdido: Plano anual',
      'Nota',
      'Feita: Ligar',
      '1 mensagem do cliente',
      'Tarefa: Ligar',
      'Negócio criado: Plano anual',
      '2 mensagens (1 do cliente)',
      'Entrou no CRM',
    ])
  })

  it('says why a deal was lost and how an appointment went', () => {
    expect(events.find((e) => e.key === 'negocio-fim-d1')).toMatchObject({ detail: 'Preço', bad: true })
    expect(events.find((e) => e.key === 'horario-a1')).toMatchObject({ detail: 'faltou', bad: true })
    expect(events.find((e) => e.key === 'contato')?.detail).toBe('Origem: Quiz planejados')
    expect(events.find((e) => e.key === 'conversa-2026-11-02')?.detail).toBe('Olá! Como posso ajudar?')
  })
})

describe('dayKey', () => {
  it("uses Brazil's day", () => {
    expect(dayKey('2026-11-03T02:00:00Z')).toBe('2026-11-02')
  })
})
