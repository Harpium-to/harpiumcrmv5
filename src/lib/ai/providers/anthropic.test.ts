import { describe, expect, it } from 'vitest'
import { normalizeForAnthropic } from './anthropic'
import { NEXT_MESSAGE_NOTE } from './shared'

describe('normalizeForAnthropic', () => {
  it('a conversa que termina no cliente fica como está', () => {
    expect(
      normalizeForAnthropic([
        { role: 'assistant', content: 'Oi! Como posso ajudar?' },
        { role: 'user', content: 'E qual o valor?' },
      ]),
    ).toEqual([{ role: 'user', content: 'E qual o valor?' }])
  })

  it('quando a empresa falou por último, fecha com um turno do cliente (sem prefill)', () => {
    const out = normalizeForAnthropic([
      { role: 'user', content: 'E qual o valor?' },
      { role: 'assistant', content: '80,00' },
    ])
    expect(out.map((m) => m.role)).toEqual(['user', 'assistant', 'user'])
    expect(out[2].content).toBe(NEXT_MESSAGE_NOTE)
  })
})
