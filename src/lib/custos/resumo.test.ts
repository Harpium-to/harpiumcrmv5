import { describe, expect, it } from 'vitest'

import { agencyRows, parseAiPrice, parseWhatsappPrice } from './agencia'
import { costsCsv } from './csv'
import { budgetWarningDue } from './orcamento'
import { buildCostReport, monthBounds, monthDays, previousMonth, type CostInputs } from './resumo'
import { isMonthKey, modelLabel } from './tipos'

const base = (over: Partial<CostInputs> = {}): CostInputs => ({
  month: '2026-12',
  timezone: 'America/Sao_Paulo',
  now: new Date('2026-12-10T15:00:00Z'),
  fx: { day: '2026-12-09', usdBrl: 5 },
  aiRows: [],
  agentNames: new Map(),
  conversationsServed: 0,
  waDaily: [],
  billing: [],
  broadcasts: [],
  settings: null,
  provider: 'meta',
  unofficialVolume: null,
  previous: null,
  reclassified: [],
  ...over,
})

const ai = (fields: Partial<CostInputs['aiRows'][number]>) => ({
  day: '2026-12-02',
  source: 'auto_reply',
  agent_id: null,
  provider: 'anthropic',
  model: 'claude-haiku-5-5',
  calls: 10,
  prompt_tokens: 1000,
  completion_tokens: 100,
  cost_usd: '1',
  unpriced_calls: 0,
  ...fields,
})

const wa = (fields: Partial<CostInputs['waDaily'][number]>) => ({
  day: '2026-12-02',
  category: 'marketing',
  pricing_type: 'regular',
  volume: 100,
  cost: '50',
  currency: 'BRL',
  source: 'meta',
  ...fields,
})

describe('month helpers', () => {
  it('knows the days, the bounds in the zone and the month before', () => {
    const { first, next, keys } = monthDays('2026-02')
    expect([first, next, keys.length]).toEqual(['2026-02-01', '2026-03-01', 28])
    expect(monthBounds('2026-12', 'America/Sao_Paulo').from.toISOString()).toBe('2026-12-01T03:00:00.000Z')
    expect(previousMonth('2026-01')).toBe('2025-12')
    expect(isMonthKey('2026-12')).toBe(true)
    expect(isMonthKey('2026-13')).toBe(false)
  })
})

describe('buildCostReport', () => {
  it('converts AI with the dollar, adds WhatsApp and the fixed cost, and projects the month', () => {
    const r = buildCostReport(
      base({
        aiRows: [
          ai({ cost_usd: '2', calls: 20 }),
          ai({ source: 'agent', agent_id: 'ag1', model: 'claude-sonnet-5-5', cost_usd: '6', calls: 5 }),
          ai({ source: 'draft', day: '2026-12-05', model: 'gpt-x', provider: 'openai', cost_usd: '0', unpriced_calls: 3, calls: 3 }),
        ],
        agentNames: new Map([['ag1', 'Fê']]),
        conversationsServed: 8,
        waDaily: [wa({}), wa({ day: '2026-11-30', cost: '999' }), wa({ category: 'utility', cost: '2', currency: 'USD', volume: 40 })],
        settings: { budget_brl: '200', uazapi_monthly_brl: '30', wa_fetched_at: null, wa_fetch_error: null },
      }),
    )
    // AI: 8 USD × 5 = 40; WhatsApp: 50 BRL + 2 USD × 5 = 60; fixed 30.
    expect(r.totals).toMatchObject({ aiBrl: 40, whatsappBrl: 60, fixedBrl: 30, brl: 130 })
    // 100 variable over 10 days of a 31-day month, plus the fixed 30.
    expect(r.totals.projectionBrl).toBe(340)
    expect(r.budget).toEqual({ brl: 200, usedPct: 65, uazapiMonthlyBrl: 30 })
    expect(r.ai.bySource[0]).toMatchObject({ source: 'agent', label: 'Agentes', usd: 6 })
    expect(r.ai.byAgent).toEqual([{ agentId: 'ag1', name: 'Fê', usd: 6, calls: 5 }])
    expect(r.ai.unpricedCalls).toBe(3)
    // (2 + 6) USD × 5 over 8 conversations.
    expect(r.ai.costPerConversationBrl).toBe(5)
    expect(r.daily.find((d) => d.day === '2026-12-02')).toEqual({ day: '2026-12-02', aiBrl: 40, whatsappBrl: 60 })
    expect(r.daily).toHaveLength(31)
    // The biggest pair is 75% of the AI: a tip says so; the unpriced model too.
    expect(r.tips.some((t) => t.startsWith('75% do custo de IA vem do agente Fê no modelo claude-sonnet-5-5'))).toBe(true)
    expect(r.tips.some((t) => t.includes('gpt-x está sem preço'))).toBe(true)
  })

  it('asks for a price only for a model the table still lacks, not for calls logged before its price', () => {
    const r = buildCostReport(
      base({
        aiRows: [
          // Dated snapshot of a model priced today: its old calls have no value.
          ai({ model: 'claude-haiku-4-5-20251001', cost_usd: '0.002', calls: 42, unpriced_calls: 30 }),
          ai({ model: 'claude-sonnet-5-5', cost_usd: '0', calls: 2, unpriced_calls: 2 }),
          ai({ provider: 'openai', model: 'gpt-x', cost_usd: '0', calls: 3, unpriced_calls: 3 }),
        ],
        pricedModels: new Set(['anthropic:claude-haiku-4-5', 'anthropic:claude-sonnet-5-5']),
      }),
    )
    const by = Object.fromEntries(r.ai.byModel.map((m) => [m.model, m.priced]))
    expect(by).toEqual({ 'claude-haiku-4-5-20251001': true, 'claude-sonnet-5-5': true, 'gpt-x': false })
    const tip = r.tips.find((t) => t.includes('sem preço cadastrado'))
    expect(tip).toBe('gpt-x está sem preço cadastrado: essas chamadas aparecem só com os tokens. A agência cadastra o preço.')
    expect(r.ai.unpricedCalls).toBe(35)
  })

  it('without the table, treats any model with unpriced calls as unpriced, as before', () => {
    const r = buildCostReport(
      base({ aiRows: [ai({ unpriced_calls: 1, calls: 1 }), ai({ model: 'claude-opus-5-5', unpriced_calls: 0 })] }),
    )
    expect(Object.fromEntries(r.ai.byModel.map((m) => [m.model, m.priced]))).toEqual({
      'claude-haiku-5-5': false,
      'claude-opus-5-5': true,
    })
    expect(r.tips.some((t) => t.startsWith('claude-haiku-5-5 está sem preço'))).toBe(true)
  })

  it('labels each model by what is missing', () => {
    expect(modelLabel({ model: 'm', unpricedCalls: 0, priced: true })).toBe('m')
    expect(modelLabel({ model: 'm', unpricedCalls: 3, priced: false })).toBe('m (sem preço)')
    expect(modelLabel({ model: 'm', unpricedCalls: 1, priced: true })).toBe('m (1 chamada de antes do preço, sem valor)')
    expect(modelLabel({ model: 'm', unpricedCalls: 30, priced: true })).toBe('m (30 chamadas de antes do preço, sem valor)')
  })

  it('splits each category by the charged messages of each origin, and keeps what has no notice', () => {
    const r = buildCostReport(
      base({
        waDaily: [wa({ cost: '60', volume: 120 }), wa({ category: 'utility', cost: '8', volume: 20 })],
        billing: [
          { origin: 'disparo', category: 'marketing', billable: 90, free: 0 },
          { origin: 'automacao', category: 'marketing', billable: 30, free: 0 },
          { origin: 'manual', category: 'service', billable: 0, free: 15 },
        ],
        broadcasts: [{ broadcast_id: 'b1', name: 'Black Friday', created_at: '2026-12-01T12:00:00Z', category: 'marketing', billable: 90 }],
      }),
    )
    const by = Object.fromEntries(r.whatsapp.byOrigin.map((o) => [o.origin, o.brl]))
    expect(by).toEqual({ disparo: 45, automacao: 15, outro: 8, manual: 0 })
    expect(r.whatsapp.topBroadcasts[0]).toMatchObject({ name: 'Black Friday', brl: 45 })
    expect(r.whatsapp.byCategory.map((c) => c.label)).toEqual(['Marketing', 'Utilidade'])
  })

  it('leaves dollars out of the reais without a rate, and compares with the month before', () => {
    const r = buildCostReport(
      base({
        fx: null,
        now: new Date('2027-01-05T12:00:00Z'),
        aiRows: [ai({ cost_usd: '3' })],
        waDaily: [wa({ cost: '10' }), wa({ day: '2026-11-15', cost: '4' })],
        previous: { aiUsd: 100, waDaily: [wa({ day: '2026-11-15', cost: '4' })] },
      }),
    )
    expect(r.isCurrentMonth).toBe(false)
    expect(r.totals.projectionBrl).toBeNull()
    expect(r.totals).toMatchObject({ aiBrl: 0, whatsappBrl: 10, brl: 10, previousBrl: 4 })
    expect(r.ai.costPerConversationBrl).toBeNull()
  })

  it('exports one CSV row per line of the screen', () => {
    const csv = costsCsv(buildCostReport(base({ aiRows: [ai({})], waDaily: [wa({})] })))
    expect(csv.split('\r\n')[0]).toBe('﻿Seção,Item,Quantidade,Valor (R$),Valor (US$)')
    expect(csv).toContain('IA por função,Resposta automática,10,5.00,1.000000')
    expect(csv).toContain('WhatsApp por categoria,Marketing,100,50.00,')
  })
})

describe('budgetWarningDue', () => {
  it('warns once at 80% and once at 100%, never twice', () => {
    expect(budgetWarningDue(79.9, { alerted80: false, alerted100: false })).toBeNull()
    expect(budgetWarningDue(80, { alerted80: false, alerted100: false })).toBe(80)
    expect(budgetWarningDue(95, { alerted80: true, alerted100: false })).toBeNull()
    expect(budgetWarningDue(120, { alerted80: true, alerted100: false })).toBe(100)
    // Straight past 100: one warning, the 100% one.
    expect(budgetWarningDue(150, { alerted80: false, alerted100: false })).toBe(100)
    expect(budgetWarningDue(150, { alerted80: true, alerted100: true })).toBeNull()
    expect(budgetWarningDue(null, { alerted80: false, alerted100: false })).toBeNull()
  })
})

describe('agency', () => {
  it('puts every CRM side by side, biggest first, and hides the ones with nothing', () => {
    const rows = agencyRows(
      [
        { account_id: 'a', ai_usd: '2', ai_calls: 4, ai_unpriced_calls: 0, wa_brl: '10', wa_usd: '1', wa_volume: 20, wa_estimated: false, uazapi_monthly_brl: null, budget_brl: '50' },
        { account_id: 'b', ai_usd: '0', ai_calls: 0, ai_unpriced_calls: 0, wa_brl: '0', wa_usd: '0', wa_volume: 0, wa_estimated: false, uazapi_monthly_brl: null, budget_brl: null },
        { account_id: 'c', ai_usd: '20', ai_calls: 40, ai_unpriced_calls: 2, wa_brl: '0', wa_usd: '0', wa_volume: 0, wa_estimated: false, uazapi_monthly_brl: '50', budget_brl: null },
      ],
      new Map([['a', 'Loja A'], ['c', 'Clínica C']]),
      { day: '2026-12-09', usdBrl: 5 },
    )
    expect(rows.map((r) => [r.name, r.totalBrl])).toEqual([['Clínica C', 150], ['Loja A', 25]])
    expect(rows[1]).toMatchObject({ aiBrl: 10, whatsappBrl: 15, budgetPct: 50 })
  })

  it('validates the prices the agency types', () => {
    expect(parseAiPrice({ provider: 'anthropic', model: 'Claude-X', input_usd: '1,5', output_usd: 5 })).toMatchObject({
      model: 'claude-x',
      input_usd: 1.5,
      cache_read_usd: null,
      long_context_tokens: null,
    })
    expect(parseAiPrice({ provider: 'x', model: 'm', input_usd: 1, output_usd: 1 })).toBe('Provedor inválido.')
    expect(parseAiPrice({ provider: 'openai', model: 'm', input_usd: '', output_usd: 1 })).toBe('Valor inválido em input_usd.')
    expect(parseWhatsappPrice({ country: 'br', category: 'utility', price: '0.0068', currency: 'USD' })).toEqual({
      country: 'BR',
      category: 'utility',
      price: 0.0068,
      currency: 'USD',
    })
    expect(parseWhatsappPrice({ country: 'BR', category: 'promo', price: 1, currency: 'USD' })).toBe('Categoria inválida.')
  })
})
