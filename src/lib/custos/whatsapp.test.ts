import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { SupabaseClient } from '@supabase/supabase-js'

vi.mock('@/lib/whatsapp/encryption', () => ({ decrypt: (v: string) => `plain:${v}` }))

import {
  billingOf,
  clearNumberCache,
  estimateBroadcast,
  estimateRow,
  noteTemplateCategoryChange,
  parsePricingAnalytics,
  recordMessageBilling,
  resolveSendOrigin,
  syncAccountWhatsappCost,
  type CostDayRow,
} from './whatsapp'
import { parsePtax, toBrl } from './cotacao'

// A tiny stand-in for the Supabase query builder: every chain ends in
// the handler for its table, which sees the action, payload and filters.
interface Op {
  table: string
  action: string
  payload?: unknown
  filters: Record<string, unknown>
}
type Handler = (op: Op) => { data?: unknown; error?: unknown }

function fakeDb(handlers: Record<string, Handler>) {
  const ops: Op[] = []
  const from = (table: string) => {
    const op: Op = { table, action: 'select', filters: {} }
    const run = () => {
      ops.push(op)
      const h = handlers[table]
      const r = h ? h(op) : {}
      return Promise.resolve({ data: r.data ?? null, error: r.error ?? null })
    }
    const b: Record<string, unknown> = {}
    for (const m of ['select', 'order', 'limit', 'not', 'gte', 'lt']) {
      b[m] = (...args: unknown[]) => {
        if (m === 'select' && op.action === 'select') op.payload = args[0]
        if (m === 'gte' || m === 'lt' || m === 'not') op.filters[`${m}:${args[0]}`] = args[args.length - 1]
        return b
      }
    }
    for (const m of ['insert', 'upsert', 'update', 'delete']) {
      b[m] = (payload?: unknown) => {
        op.action = m
        op.payload = payload
        return b
      }
    }
    b.eq = (col: string, v: unknown) => {
      op.filters[col] = v
      return b
    }
    b.in = (col: string, v: unknown) => {
      op.filters[col] = v
      return b
    }
    b.maybeSingle = run
    b.single = run
    b.then = (ok: (v: unknown) => unknown, ko?: (e: unknown) => unknown) => run().then(ok, ko)
    return b
  }
  return { db: { from } as unknown as SupabaseClient, ops }
}

describe('billingOf', () => {
  it('reads the 2025 pricing type, and the old billable flag only without one', () => {
    expect(billingOf({ category: 'MARKETING', type: 'regular', billable: false })).toEqual({
      category: 'marketing',
      pricingType: 'regular',
      billable: true,
    })
    expect(billingOf({ category: 'service', type: 'free_customer_service' })?.billable).toBe(false)
    expect(billingOf({ category: 'utility', billable: true })).toEqual({
      category: 'utility',
      pricingType: null,
      billable: true,
    })
    expect(billingOf({ type: 'regular' })).toBeNull()
    expect(billingOf(undefined)).toBeNull()
  })
})

describe('parsePricingAnalytics', () => {
  it('turns data points into one row per Pacific day, category, country and type', () => {
    // 2026-12-02 00:00 and 2026-12-03 00:00 in Los Angeles (UTC-8).
    const d2 = Date.UTC(2026, 11, 2, 8) / 1000
    const d3 = Date.UTC(2026, 11, 3, 8) / 1000
    const rows = parsePricingAnalytics({
      pricing_analytics: {
        data: [
          {
            data_points: [
              { start: d2, end: d3, country: 'BR', pricing_type: 'REGULAR', pricing_category: 'MARKETING', volume: 10, cost: 0.625 },
              // Split further (per phone): summed.
              { start: d2, end: d3, country: 'BR', pricing_type: 'REGULAR', pricing_category: 'MARKETING', volume: 2, cost: 0.125 },
              { start: d2, end: d3, country: 'BR', pricing_type: 'FREE_CUSTOMER_SERVICE', pricing_category: 'SERVICE', volume: 40 },
              { start: 'x' },
            ],
          },
        ],
      },
    })
    expect(rows).toEqual([
      { day: '2026-12-02', category: 'marketing', country: 'BR', pricingType: 'regular', volume: 12, cost: 0.75 },
      { day: '2026-12-02', category: 'service', country: 'BR', pricingType: 'free_customer_service', volume: 40, cost: null },
    ])
    expect(parsePricingAnalytics(null)).toEqual([])
  })
})

describe('estimateRow', () => {
  const row = (fields: Partial<CostDayRow>): CostDayRow => ({
    day: '2026-12-02',
    category: 'marketing',
    country: 'BR',
    pricingType: 'regular',
    volume: 100,
    cost: null,
    ...fields,
  })
  const prices = [
    { country: 'BR', category: 'marketing', price: 0.0625, currency: 'USD' },
    { country: 'BR', category: 'utility', price: 0.008, currency: 'USD' },
  ]

  it('prices a charged row by category and country, Brazil as the default', () => {
    expect(estimateRow(row({}), prices)).toEqual({ cost: 6.25, currency: 'USD' })
    expect(estimateRow(row({ country: 'PT', category: 'utility' }), prices)).toEqual({ cost: 0.8, currency: 'USD' })
    expect(estimateRow(row({ category: 'marketing_lite' }), prices).cost).toBe(6.25)
  })

  it('costs nothing for a free type, and stays empty without a price', () => {
    expect(estimateRow(row({ pricingType: 'free_entry_point' }), prices)).toEqual({ cost: 0, currency: null })
    expect(estimateRow(row({ category: 'authentication' }), prices)).toEqual({ cost: null, currency: null })
  })
})

describe('resolveSendOrigin', () => {
  it('prefers what the sender noted, then a broadcast, then the stored message', async () => {
    const noted = fakeDb({ whatsapp_send_origins: () => ({ data: { origin: 'api' } }) })
    expect(await resolveSendOrigin(noted.db, 'A', 'wamid.1')).toEqual({ origin: 'api', broadcastId: null })

    const broadcast = fakeDb({ broadcast_recipients: () => ({ data: { broadcast_id: 'b1' } }) })
    expect(await resolveSendOrigin(broadcast.db, 'A', 'wamid.1')).toEqual({ origin: 'disparo', broadcastId: 'b1' })

    const ai = fakeDb({ messages: () => ({ data: { sender_type: 'agent', ai_generated: true } }) })
    expect((await resolveSendOrigin(ai.db, 'A', 'wamid.1')).origin).toBe('agente')
    const bot = fakeDb({ messages: () => ({ data: { sender_type: 'bot', ai_generated: false } }) })
    expect((await resolveSendOrigin(bot.db, 'A', 'wamid.1')).origin).toBe('automacao')
    const person = fakeDb({ messages: () => ({ data: { sender_type: 'agent', ai_generated: false } }) })
    expect((await resolveSendOrigin(person.db, 'A', 'wamid.1')).origin).toBe('manual')
    expect((await resolveSendOrigin(fakeDb({}).db, 'A', 'wamid.1')).origin).toBe('outro')
  })
})

describe('recordMessageBilling', () => {
  beforeEach(() => clearNumberCache())

  it('keeps the charge under the number’s CRM, with its origin', async () => {
    const { db, ops } = fakeDb({
      whatsapp_config: () => ({ data: [{ account_id: 'A' }] }),
      broadcast_recipients: () => ({ data: { broadcast_id: 'b1' } }),
    })
    await recordMessageBilling(db, {
      phoneNumberId: 'pn1',
      waMessageId: 'wamid.9',
      pricing: { category: 'marketing', type: 'regular', pricing_model: 'PMP' },
    })
    const write = ops.find((o) => o.table === 'whatsapp_message_billing')
    expect(write?.action).toBe('upsert')
    expect(write?.payload).toEqual({
      account_id: 'A',
      wa_message_id: 'wamid.9',
      category: 'marketing',
      pricing_type: 'regular',
      billable: true,
      origin: 'disparo',
      broadcast_id: 'b1',
    })
  })

  it('does nothing without pricing, or when two CRMs share the number', async () => {
    const none = fakeDb({ whatsapp_config: () => ({ data: [{ account_id: 'A' }] }) })
    await recordMessageBilling(none.db, { phoneNumberId: 'pn1', waMessageId: 'w', pricing: undefined })
    expect(none.ops).toEqual([])

    const two = fakeDb({ whatsapp_config: () => ({ data: [{ account_id: 'A' }, { account_id: 'B' }] }) })
    await recordMessageBilling(two.db, { phoneNumberId: 'pn2', waMessageId: 'w', pricing: { category: 'utility', type: 'regular' } })
    expect(two.ops.some((o) => o.table === 'whatsapp_message_billing')).toBe(false)
  })
})

describe('syncAccountWhatsappCost', () => {
  const now = new Date('2026-12-04T12:00:00Z')
  const config = { account_id: 'A', waba_id: 'waba1', access_token: 'enc' }

  it('stores Meta’s value and estimates the rows Meta left without one', async () => {
    const fetchImpl = vi.fn(async () =>
      new Response(
        JSON.stringify({
          currency: 'USD',
          pricing_analytics: {
            data: [
              {
                data_points: [
                  { start: Date.UTC(2026, 11, 2, 8) / 1000, end: Date.UTC(2026, 11, 3, 8) / 1000, country: 'BR', pricing_type: 'REGULAR', pricing_category: 'MARKETING', volume: 10, cost: 0.6 },
                  { start: Date.UTC(2026, 11, 3, 8) / 1000, end: Date.UTC(2026, 11, 4, 8) / 1000, country: 'BR', pricing_type: 'REGULAR', pricing_category: 'UTILITY', volume: 5 },
                ],
              },
            ],
          },
        }),
        { status: 200 },
      ),
    ) as unknown as typeof fetch
    const { db, ops } = fakeDb({
      whatsapp_category_prices: () => ({ data: [{ country: 'BR', category: 'utility', price: 0.008, currency: 'USD' }] }),
    })
    expect(await syncAccountWhatsappCost(db, config, now, fetchImpl)).toBe(2)

    const url = String((fetchImpl as unknown as { mock: { calls: unknown[][] } }).mock.calls[0][0])
    expect(url).toContain('https://graph.facebook.com/v27.0/waba1?fields=')
    expect(decodeURIComponent(url)).toContain('granularity(DAILY)')
    const init = (fetchImpl as unknown as { mock: { calls: unknown[][] } }).mock.calls[0][1] as RequestInit
    expect((init.headers as Record<string, string>).Authorization).toBe('Bearer plain:enc')

    const write = ops.find((o) => o.table === 'whatsapp_cost_daily')!.payload as Record<string, unknown>[]
    expect(write.map((r) => [r.day, r.category, r.cost, r.currency, r.source])).toEqual([
      ['2026-12-02', 'marketing', 0.6, 'USD', 'meta'],
      ['2026-12-03', 'utility', 0.04, 'USD', 'estimativa'],
    ])
    const stamp = ops.find((o) => o.table === 'account_cost_settings')!.payload as Record<string, unknown>
    expect(stamp).toMatchObject({ account_id: 'A', wa_fetch_error: null, wa_currency: 'USD' })
  })

  it('keeps Meta’s error on the stamp and writes nothing else', async () => {
    const fetchImpl = vi.fn(async () =>
      new Response(JSON.stringify({ error: { message: 'Missing permission' } }), { status: 403 }),
    ) as unknown as typeof fetch
    const { db, ops } = fakeDb({})
    expect(await syncAccountWhatsappCost(db, config, now, fetchImpl)).toBe(0)
    expect(ops.some((o) => o.table === 'whatsapp_cost_daily')).toBe(false)
    expect(ops.find((o) => o.table === 'account_cost_settings')!.payload).toMatchObject({
      wa_fetch_error: 'Missing permission',
    })
  })
})

describe('noteTemplateCategoryChange', () => {
  it('keeps the old category and tells the owner and admins', async () => {
    const { db, ops } = fakeDb({ account_members: () => ({ data: [{ user_id: 'u1' }, { user_id: 'u2' }] }) })
    await noteTemplateCategoryChange(db, {
      accountId: 'A',
      templateId: 't1',
      name: 'boas_vindas',
      from: 'Utility',
      to: 'Marketing',
      at: new Date('2026-12-04T10:00:00Z'),
    })
    expect(ops[0]).toMatchObject({
      table: 'message_templates',
      action: 'update',
      payload: { previous_category: 'Utility', category_changed_at: '2026-12-04T10:00:00.000Z' },
    })
    const notes = ops.find((o) => o.table === 'notifications')!.payload as Record<string, unknown>[]
    expect(notes).toHaveLength(2)
    expect(notes[0]).toMatchObject({ type: 'custos', title: 'A Meta mudou o modelo "boas_vindas" para Marketing' })
    expect(String(notes[0].body)).toContain('passa a custar mais')
  })

  it('does nothing when the category did not change', async () => {
    const { db, ops } = fakeDb({})
    await noteTemplateCategoryChange(db, { accountId: 'A', templateId: 't1', name: 'x', from: 'Marketing', to: 'marketing' })
    expect(ops).toEqual([])
  })
})

describe('estimateBroadcast', () => {
  it('uses the CRM’s last 30 days, then the agency’s table', async () => {
    const history = fakeDb({
      whatsapp_cost_daily: () => ({ data: [{ volume: 100, cost: 6, currency: 'USD' }, { volume: 50, cost: null, currency: null }] }),
    })
    expect(await estimateBroadcast(history.db, { accountId: 'A', category: 'Marketing', count: 320 })).toEqual({
      perMessage: 0.06,
      currency: 'USD',
      total: 19.2,
      basis: 'historico',
    })

    const table = fakeDb({
      whatsapp_category_prices: () => ({ data: [{ country: 'BR', category: 'marketing', price: 0.35, currency: 'BRL' }] }),
    })
    expect(await estimateBroadcast(table.db, { accountId: 'A', category: 'marketing', count: 10 })).toMatchObject({
      total: 3.5,
      currency: 'BRL',
      basis: 'tabela',
    })
    expect((await estimateBroadcast(fakeDb({}).db, { accountId: 'A', category: 'marketing', count: 10 })).basis).toBeNull()
  })
})

describe('cotacao', () => {
  it('takes the latest selling rate of the answer', () => {
    expect(
      parsePtax({
        value: [
          { cotacaoVenda: 5.3, dataHoraCotacao: '2026-12-02 13:04:11.200' },
          { cotacaoVenda: 5.41, dataHoraCotacao: '2026-12-03 13:05:00.000' },
        ],
      }),
    ).toEqual({ day: '2026-12-03', usdBrl: 5.41 })
    expect(parsePtax({ value: [] })).toBeNull()
  })

  it('converts dollars with the rate, keeps reais, and gives up on anything else', () => {
    const rate = { day: '2026-12-03', usdBrl: 5 }
    expect(toBrl(2, 'USD', rate)).toBe(10)
    expect(toBrl(2, 'BRL', null)).toBe(2)
    expect(toBrl(2, 'USD', null)).toBeNull()
    expect(toBrl(2, 'EUR', rate)).toBeNull()
  })
})
