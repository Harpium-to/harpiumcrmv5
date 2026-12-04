// ============================================================
// Migration 094 — custos.
//
// What each AI call and each WhatsApp message cost is visible to the
// CRM's owner and admins only; prices and the dollar are readable by
// anyone signed in and written by the service role; the agency's
// totals are not callable from a session.
// ============================================================

import { beforeAll, describe, expect, it } from 'vitest'

import { asUser, errorCode, sql } from './harness'
import { buildWorld, U, type World } from './world'

describe('094 — custos', () => {
  let w: World
  let agent: string
  let conversation: string

  const from = '2026-12-01T03:00:00Z'
  const to = '2027-01-01T03:00:00Z'

  const logCall = (fields: Record<string, unknown>) => {
    const row = {
      account_id: w.A,
      mode: 'auto_reply',
      provider: 'anthropic',
      model: 'claude-haiku-5-5',
      prompt_tokens: 1000,
      completion_tokens: 200,
      total_tokens: 1200,
      created_at: '2026-12-02T15:00:00Z',
      ...fields,
    }
    const keys = Object.keys(row)
    return sql(
      w.db,
      `INSERT INTO ai_usage_log (${keys.join(', ')}) VALUES (${keys.map((_, i) => `$${i + 1}`).join(', ')})`,
      Object.values(row),
    )
  }

  beforeAll(async () => {
    w = await buildWorld()
    ;[{ id: agent }] = await sql<{ id: string }>(
      w.db,
      `INSERT INTO agents (account_id, name, system_prompt) VALUES ($1, 'Fê', 'oi') RETURNING id`,
      [w.A],
    )
    const [{ id: contact }] = await sql<{ id: string }>(
      w.db,
      `INSERT INTO contacts (user_id, account_id, phone, name) VALUES ($1, $2, '5511999990001', 'Ana') RETURNING id`,
      [U.alice, w.A],
    )
    ;[{ id: conversation }] = await sql<{ id: string }>(
      w.db,
      `INSERT INTO conversations (user_id, account_id, contact_id) VALUES ($1, $2, $3) RETURNING id`,
      [U.alice, w.A, contact],
    )
  }, 120_000)

  it('seeds the public prices, readable by anyone signed in and written by nobody', async () => {
    const rows = await asUser<{ input_usd: string; output_usd: string }>(
      w.db,
      U.carol,
      `SELECT input_usd, output_usd FROM ai_model_prices WHERE provider = 'anthropic' AND model = 'claude-haiku-5-5'`,
    )
    expect(rows).toHaveLength(1)
    expect(Number(rows[0].input_usd)).toBe(0.1)
    expect(Number(rows[0].output_usd)).toBe(0.5)
    expect(
      await asUser(w.db, U.alice, `UPDATE ai_model_prices SET input_usd = 0 WHERE model = 'claude-haiku-5-5' RETURNING model`),
    ).toEqual([])
    expect(await errorCode(asUser(w.db, U.alice, `INSERT INTO fx_rates (day, usd_brl) VALUES ('2026-12-03', 5.4)`))).toBe('42501')
  })

  it('keeps where a call came from, and refuses a source it does not know', async () => {
    await logCall({ source: 'agent', agent_id: agent, conversation_id: conversation, cost_usd: 0.0002, cache_read_tokens: 300 })
    await logCall({ source: 'agent', agent_id: agent, conversation_id: conversation, cost_usd: 0.0003 })
    await logCall({ source: 'draft', mode: 'draft', cost_usd: null })
    expect(await errorCode(logCall({ source: 'whatever' }))).toBe('23514')
    expect(await errorCode(logCall({ source: 'draft', cache_read_tokens: -1 }))).toBe('23514')
  })

  it('sums the AI spend per day, source, agent and model for owner and admin only', async () => {
    const rows = await asUser<{
      source: string
      agent_id: string | null
      calls: number
      cost_usd: string
      cache_read_tokens: string
      unpriced_calls: number
      day: string
    }>(w.db, U.alice, `SELECT * FROM ai_cost_rows($1, $2, $3, 'America/Sao_Paulo') ORDER BY source`, [w.A, from, to])
    const byAgent = rows.find((r) => r.source === 'agent')!
    expect(byAgent.agent_id).toBe(agent)
    expect(byAgent.calls).toBe(2)
    expect(Number(byAgent.cost_usd)).toBeCloseTo(0.0005, 8)
    expect(Number(byAgent.cache_read_tokens)).toBe(300)
    const draft = rows.find((r) => r.source === 'draft')!
    expect(draft.unpriced_calls).toBe(1)

    // An agent of the CRM sees nothing (spend is admin-only, as in 033).
    expect(await asUser(w.db, U.bob, `SELECT * FROM ai_cost_rows($1, $2, $3)`, [w.A, from, to])).toEqual([])

    const [{ served }] = await asUser<{ served: number }>(
      w.db,
      U.alice,
      `SELECT ai_conversations_served($1, $2, $3) AS served`,
      [w.A, from, to],
    )
    expect(served).toBe(1)
  })

  it('counts charged messages per origin and per broadcast', async () => {
    const [{ id: broadcast }] = await sql<{ id: string }>(
      w.db,
      `INSERT INTO broadcasts (user_id, account_id, name, template_name) VALUES ($1, $2, 'Black Friday', 'promo') RETURNING id`,
      [U.alice, w.A],
    )
    await sql(
      w.db,
      `INSERT INTO whatsapp_message_billing (account_id, wa_message_id, category, pricing_type, billable, origin, broadcast_id, created_at)
       VALUES ($1, 'wamid.1', 'marketing', 'regular', true, 'disparo', $2, '2026-12-02T12:00:00Z'),
              ($1, 'wamid.2', 'marketing', 'regular', true, 'disparo', $2, '2026-12-02T12:00:00Z'),
              ($1, 'wamid.3', 'service', 'free_customer_service', false, 'manual', NULL, '2026-12-02T12:00:00Z')`,
      [w.A, broadcast],
    )
    const rows = await asUser<{ origin: string; category: string; billable: number; free: number }>(
      w.db,
      U.alice,
      `SELECT * FROM whatsapp_billing_rows($1, $2, $3) ORDER BY origin`,
      [w.A, from, to],
    )
    expect(rows).toEqual([
      { origin: 'disparo', category: 'marketing', billable: 2, free: 0 },
      { origin: 'manual', category: 'service', billable: 0, free: 1 },
    ])
    const top = await asUser<{ name: string; billable: number }>(
      w.db,
      U.alice,
      `SELECT name, billable FROM whatsapp_broadcast_billing($1, $2, $3, 5)`,
      [w.A, from, to],
    )
    expect(top).toEqual([{ name: 'Black Friday', billable: 2 }])
    expect(await asUser(w.db, U.bob, `SELECT * FROM whatsapp_message_billing`)).toEqual([])
    // The origins table is the service role's alone.
    expect(await asUser(w.db, U.alice, `SELECT * FROM whatsapp_send_origins`)).toEqual([])
  })

  it('keeps the budget readable by owner and admin, written by the service role', async () => {
    await sql(w.db, `INSERT INTO account_cost_settings (account_id, budget_brl) VALUES ($1, 500)`, [w.A])
    expect(await asUser(w.db, U.alice, `SELECT budget_brl FROM account_cost_settings`)).toHaveLength(1)
    expect(await asUser(w.db, U.bob, `SELECT budget_brl FROM account_cost_settings`)).toEqual([])
    expect(
      await errorCode(asUser(w.db, U.alice, `UPDATE account_cost_settings SET budget_brl = 1 WHERE account_id = $1`, [w.A])),
    ).toBe('resolved')
    const [{ budget_brl }] = await sql<{ budget_brl: string }>(
      w.db,
      `SELECT budget_brl FROM account_cost_settings WHERE account_id = $1`,
      [w.A],
    )
    expect(Number(budget_brl)).toBe(500)
    expect(await errorCode(sql(w.db, `UPDATE account_cost_settings SET budget_brl = 0 WHERE account_id = $1`, [w.A]))).toBe('23514')
  })

  it("adds up every CRM's month for the agency, and nobody signed in can call it", async () => {
    await sql(
      w.db,
      `INSERT INTO whatsapp_cost_daily (account_id, day, category, country, pricing_type, volume, cost, currency, source)
       VALUES ($1, '2026-12-02', 'marketing', 'BR', 'regular', 10, 3.5, 'BRL', 'meta'),
              ($1, '2026-11-30', 'marketing', 'BR', 'regular', 99, 99, 'BRL', 'meta')`,
      [w.A],
    )
    const rows = await sql<{ account_id: string; wa_brl: string; wa_volume: number; ai_calls: number; budget_brl: string }>(
      w.db,
      `SELECT * FROM agencia_cost_totals($1, $2)`,
      [from, to],
    )
    const a = rows.find((r) => r.account_id === w.A)!
    expect(Number(a.wa_brl)).toBe(3.5)
    expect(a.wa_volume).toBe(10)
    expect(a.ai_calls).toBe(3)
    expect(Number(a.budget_brl)).toBe(500)
    expect(await errorCode(asUser(w.db, U.alice, `SELECT * FROM agencia_cost_totals($1, $2)`, [from, to]))).toBe('42501')
  })

  it("takes the 'custos' notification and the template's previous category", async () => {
    await sql(
      w.db,
      `INSERT INTO notifications (account_id, user_id, type, title) VALUES ($1, $2, 'custos', 'Orçamento em 80%')`,
      [w.A, U.alice],
    )
    await sql(w.db, `SELECT previous_category, category_changed_at FROM message_templates LIMIT 1`)
  })
})
