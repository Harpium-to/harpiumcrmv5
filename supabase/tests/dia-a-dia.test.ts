// ============================================================
// Migration 095 — dia a dia (lote C).
//
// Tasks tied to a deal or a conversation of their own CRM only; the
// follow-ups Meu dia suggests; how long a deal may sit in a stage and
// why it was lost.
// ============================================================

import { beforeAll, describe, expect, it } from 'vitest'

import { asUser, errorCode, sql } from './harness'
import { buildWorld, U, type World } from './world'

describe('095 — dia a dia', () => {
  let w: World
  let ana: string
  let duda: string
  let stage: string
  let dealA: string
  let dealD: string
  let convQuiet: string
  let convAnswered: string
  let convRecent: string

  const conversation = async (assigned: string | null, contact: string) =>
    (
      await sql<{ id: string }>(
        w.db,
        `INSERT INTO conversations (user_id, account_id, contact_id, assigned_agent_id, status)
         VALUES ($1, $2, $3, $4, 'open') RETURNING id`,
        [U.alice, w.A, contact, assigned],
      )
    )[0].id

  const message = (conv: string, sender: 'customer' | 'agent', hoursAgo: number, text: string) =>
    sql(
      w.db,
      `INSERT INTO messages (conversation_id, sender_type, content_text, created_at)
       VALUES ($1, $2, $3, now() - make_interval(hours => $4))`,
      [conv, sender, text, hoursAgo],
    )

  beforeAll(async () => {
    w = await buildWorld()
    ;[{ id: ana }] = await sql<{ id: string }>(w.db, `SELECT id FROM contacts WHERE name = 'Ana'`)
    ;[{ id: duda }] = await sql<{ id: string }>(w.db, `SELECT id FROM contacts WHERE name = 'Duda'`)

    const pipeline = async (owner: string, account: string) =>
      (
        await sql<{ id: string }>(
          w.db,
          `INSERT INTO pipelines (user_id, account_id, name) VALUES ($1, $2, 'Vendas') RETURNING id`,
          [owner, account],
        )
      )[0].id
    const pA = await pipeline(U.alice, w.A)
    const pD = await pipeline(U.dave, w.D)
    ;[{ id: stage }] = await sql<{ id: string }>(
      w.db,
      `INSERT INTO pipeline_stages (pipeline_id, name, position) VALUES ($1, 'Proposta', 0) RETURNING id`,
      [pA],
    )
    const [{ id: stageD }] = await sql<{ id: string }>(
      w.db,
      `INSERT INTO pipeline_stages (pipeline_id, name, position) VALUES ($1, 'Proposta', 0) RETURNING id`,
      [pD],
    )
    ;[{ id: dealA }] = await sql<{ id: string }>(
      w.db,
      `INSERT INTO deals (user_id, account_id, pipeline_id, stage_id, contact_id, title, value)
       VALUES ($1, $2, $3, $4, $5, 'Plano anual', 1200) RETURNING id`,
      [U.alice, w.A, pA, stage, ana],
    )
    ;[{ id: dealD }] = await sql<{ id: string }>(
      w.db,
      `INSERT INTO deals (user_id, account_id, pipeline_id, stage_id, contact_id, title, value)
       VALUES ($1, $2, $3, $4, $5, 'De outro CRM', 10) RETURNING id`,
      [U.dave, w.D, pD, stageD, duda],
    )

    const newContact = async (name: string, phone: string) =>
      (
        await sql<{ id: string }>(
          w.db,
          `INSERT INTO contacts (user_id, account_id, phone, name) VALUES ($1, $2, $3, $4) RETURNING id`,
          [U.alice, w.A, phone, name],
        )
      )[0].id
    const bia = await newContact('Bia', '5511900000011')
    const caio = await newContact('Caio', '5511900000012')

    // Bob's: he wrote last, three days ago, after the customer.
    convQuiet = await conversation(U.bob, ana)
    await message(convQuiet, 'customer', 80, 'Quanto custa?')
    await message(convQuiet, 'agent', 72, 'Mandei a proposta, o que acha?')
    // Bob's: the customer wrote last — not a follow-up, it waits for him.
    convAnswered = await conversation(U.bob, bia)
    await message(convAnswered, 'agent', 90, 'Oi')
    await message(convAnswered, 'customer', 70, 'Pode ser amanhã?')
    // Bob's: he wrote an hour ago — too soon.
    convRecent = await conversation(U.bob, caio)
    await message(convRecent, 'customer', 3, 'Oi')
    await message(convRecent, 'agent', 1, 'Já te mando')
  }, 120_000)

  const addTask = (fields: { deal?: string | null; conversation?: string | null }) =>
    asUser<{ id: string }>(
      w.db,
      U.bob,
      `INSERT INTO contact_tasks (account_id, contact_id, title, created_by, assigned_to, deal_id, conversation_id)
       VALUES ($1, $2, 'Ligar', auth.uid(), auth.uid(), $3, $4) RETURNING id`,
      [w.A, ana, fields.deal ?? null, fields.conversation ?? null],
    )

  it('ties a task to a deal and a conversation of its own CRM, never to another CRM', async () => {
    expect(await addTask({ deal: dealA, conversation: convAnswered })).toHaveLength(1)
    expect(await errorCode(addTask({ deal: dealD }))).toBe('23503')
    const [{ id: otherConv }] = await sql<{ id: string }>(
      w.db,
      `INSERT INTO conversations (user_id, account_id, contact_id) VALUES ($1, $2, $3) RETURNING id`,
      [U.dave, w.D, duda],
    )
    expect(await errorCode(addTask({ conversation: otherConv }))).toBe('23503')
  })

  it('lets a task outlive the deal it was for', async () => {
    const [{ id }] = await addTask({ deal: dealA })
    await sql(w.db, `DELETE FROM deals WHERE id = $1`, [dealA])
    const [row] = await sql<{ deal_id: string | null }>(w.db, `SELECT deal_id FROM contact_tasks WHERE id = $1`, [id])
    expect(row.deal_id).toBeNull()
  })

  it('suggests a follow-up only where the team wrote last, long enough ago, to the person who has it', async () => {
    const follow = (user: string) =>
      asUser<{ conversation_id: string; last_text: string }>(
        w.db,
        user,
        `SELECT conversation_id, last_text FROM meu_dia_followups($1)`,
        [w.A],
      )
    expect(await follow(U.bob)).toEqual([{ conversation_id: convQuiet, last_text: 'Mandei a proposta, o que acha?' }])
    // Not Alice's conversation; not visible to another CRM.
    expect(await follow(U.alice)).toEqual([])
    expect(await follow(U.dave)).toEqual([])
    // An open task on it means someone already plans to come back.
    await addTask({ conversation: convQuiet })
    expect(await follow(U.bob)).toEqual([])
    const [grants] = await sql<{ anon: boolean; authenticated: boolean }>(
      w.db,
      `SELECT has_function_privilege('anon', 'meu_dia_followups(uuid,integer,integer)', 'EXECUTE') AS anon,
              has_function_privilege('authenticated', 'meu_dia_followups(uuid,integer,integer)', 'EXECUTE') AS authenticated`,
    )
    expect(grants).toEqual({ anon: false, authenticated: true })
  })

  it('keeps a stage limit between 1 and 365 days and a lost reason that says something', async () => {
    await sql(w.db, `UPDATE pipeline_stages SET stale_after_days = 10 WHERE id = $1`, [stage])
    expect(await errorCode(sql(w.db, `UPDATE pipeline_stages SET stale_after_days = 0 WHERE id = $1`, [stage]))).toBe(
      '23514',
    )
    await sql(w.db, `UPDATE deals SET status = 'lost', lost_reason = 'Preço' WHERE id = $1`, [dealD])
    expect(await errorCode(sql(w.db, `UPDATE deals SET lost_reason = '  ' WHERE id = $1`, [dealD]))).toBe('23514')
  })
})
