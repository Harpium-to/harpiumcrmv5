import { describe, expect, it } from 'vitest'

import { describeRunOptions, describeStep, describeTrigger } from './descrever'

const names = {
  tags: new Map([['t1', 'Orçamento']]),
  stages: new Map([['s1', 'Proposta (Vendas)']]),
  pipelines: new Map([['p1', 'Vendas']]),
  members: new Map([['u1', 'Ana']]),
  calendars: new Map([['c1', 'Dra. Paula']]),
  fields: new Map([['f1', 'Aniversário']]),
}

describe('the new triggers in words (093)', () => {
  it('the follow-up', () => {
    expect(
      describeTrigger('customer_silent', { amount: 2, unit: 'days', tag_ids: ['t1'], stage_ids: ['s1'] }, names),
    ).toBe(
      'Quando o cliente ficar 2 dias sem responder à nossa última mensagem (só em conversas abertas, com a etiqueta "Orçamento", com negócio aberto em Proposta (Vendas))',
    )
  })
  it('funnel, agenda and dates', () => {
    expect(describeTrigger('deal_stage_entered', { stage_id: 's1' }, names)).toBe(
      'Quando um negócio entrar na etapa Proposta (Vendas)',
    )
    expect(describeTrigger('deal_stuck', { stage_id: 's1', amount: 1, unit: 'days' }, names)).toBe(
      'Quando um negócio ficar 1 dia parado em Proposta (Vendas)',
    )
    expect(describeTrigger('deal_won', { pipeline_id: 'p1' }, names)).toBe('Quando um negócio for ganho no funil "Vendas"')
    expect(describeTrigger('appointment_no_show', { calendar_id: 'c1' }, names)).toBe(
      'Quando o cliente faltar a um horário na agenda "Dra. Paula"',
    )
    expect(describeTrigger('date_reached', { source: 'contact_field', field_id: 'f1', days: 0, yearly: true }, names)).toBe(
      'No dia da data do campo "Aniversário", todo ano',
    )
    expect(describeTrigger('date_reached', { source: 'deal_won', days: 30 }, names)).toBe(
      '30 dia(s) depois da venda (negócio ganho)',
    )
  })
})

describe('the new steps in words', () => {
  it('reads them', () => {
    expect(describeStep({ step_type: 'move_deal', step_config: { stage_id: 's1' } }, names)).toBe(
      'Mover o negócio para Proposta (Vendas)',
    )
    expect(
      describeStep({ step_type: 'create_task', step_config: { title: 'Ligar', due_in_days: 0, assignee: 'specific', user_id: 'u1' } }, names),
    ).toBe('Criar a tarefa "Ligar" para Ana, para hoje')
    expect(describeStep({ step_type: 'notify_member', step_config: { target: 'admins', text: 'Oi' } }, names)).toBe(
      'Avisar os administradores: "Oi"',
    )
    expect(describeStep({ step_type: 'condition', step_config: { subject: 'customer_replied', operand: 'no' } }, names)).toBe(
      'Se o cliente não respondeu',
    )
  })
})

describe('describeRunOptions', () => {
  it('says when it stops and when it sends', () => {
    expect(describeRunOptions('customer_silent', {})).toEqual([
      'Para sozinha se o cliente responder.',
      'Mensagens só no horário de atendimento.',
    ])
    expect(describeRunOptions('keyword_match', {})).toEqual([])
    expect(describeRunOptions('keyword_match', { stop_on_reply: true, send_window: 'business_hours' })).toHaveLength(2)
  })
})
