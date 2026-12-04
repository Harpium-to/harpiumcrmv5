import { describe, expect, it } from 'vitest'

import { cleanQuestions, parseModelJson, pedidoSystemPrompt, toModelSteps } from './pedido'

describe('parseModelJson', () => {
  it('reads a bare object', () => {
    expect(parseModelJson('{"nome":"X","perguntas":[]}')).toEqual({ nome: 'X', perguntas: [] })
  })
  it('reads one inside fences and prose', () => {
    const text = 'Claro!\n```json\n{"nome":"Follow {up}","passos":[{"tipo":"wait"}]}\n```\nPronto.'
    expect(parseModelJson(text)).toEqual({ nome: 'Follow {up}', passos: [{ tipo: 'wait' }] })
  })
  it('is null for no object or a broken one', () => {
    expect(parseModelJson('sem json')).toBeNull()
    expect(parseModelJson('{"nome": ')).toBeNull()
    expect(parseModelJson('[1,2]')).toBeNull()
  })
})

describe('cleanQuestions', () => {
  it('keeps up to three non-empty strings', () => {
    expect(cleanQuestions([' Qual etapa? ', '', 'Qual etiqueta?', 'a', 'b'])).toEqual(['Qual etapa?', 'Qual etiqueta?', 'a'])
    expect(cleanQuestions('nada')).toEqual([])
  })
})

describe('toModelSteps', () => {
  it('turns the editor tree into the guide format', () => {
    expect(
      toModelSteps([
        { step_type: 'wait', step_config: { amount: 1, unit: 'days' } },
        {
          step_type: 'condition',
          step_config: { subject: 'customer_replied', operand: 'no' },
          branches: { yes: [{ step_type: 'send_message', step_config: { text: 'oi' } }], no: [] },
        },
      ]),
    ).toEqual([
      { tipo: 'wait', config: { amount: 1, unit: 'days' } },
      {
        tipo: 'condition',
        config: { subject: 'customer_replied', operand: 'no' },
        sim: [{ tipo: 'send_message', config: { text: 'oi' } }],
        nao: [],
      },
    ])
  })
})

describe('pedidoSystemPrompt', () => {
  it('carries the guide, the map and, when changing, the automation as it is', () => {
    const p = pedidoSystemPrompt('Etiquetas: VIP.', { nome: 'X', gatilho: { tipo: 'manual' }, passos: [] })
    expect(p).toContain('customer_silent')
    expect(p).toContain('Etiquetas: VIP.')
    expect(p).toContain('AUTOMAÇÃO ATUAL')
    expect(pedidoSystemPrompt('m', null)).not.toContain('AUTOMAÇÃO ATUAL')
  })
})
