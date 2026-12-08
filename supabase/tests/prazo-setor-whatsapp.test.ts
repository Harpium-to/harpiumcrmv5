// ============================================================
// Migration 100 — the setor deadline counts the same wait as "Sem
// resposta" and, besides the bell, queues a WhatsApp for whoever has a
// tested number.
// ============================================================

import type { PGlite } from '@electric-sql/pglite'
import { beforeAll, describe, expect, it } from 'vitest'

import { applyMigration, errorCode, sql } from './harness'
import { buildWorld, U, type World } from './world'

let seq = 0

async function team(db: PGlite, accountId: string, sla: number, action: 'avisar' | 'proximo' = 'avisar') {
  seq++
  const [{ id }] = await sql<{ id: string }>(
    db,
    `INSERT INTO teams (account_id, name, code, mode, online_only, sla_minutes, sla_action)
     VALUES ($1, 'Recepção ' || $2, 'recepcao-100-' || $2, $5, false, $3, $4) RETURNING id`,
    // "Passar para o próximo" needs a setor that picks people.
    [accountId, seq, sla, action, action === 'proximo' ? 'rodizio' : 'fila'],
  )
  return id
}

/** An open conversation of Bob's, in `teamId`, the customer waiting `minutes`. */
async function late(db: PGlite, accountId: string, teamId: string, minutes: number) {
  seq++
  const [{ id: contact }] = await sql<{ id: string }>(
    db,
    `INSERT INTO contacts (user_id, account_id, phone, name)
     VALUES ($1, $2, '55119900' || lpad($3::text, 5, '0'), 'Cliente ' || $3) RETURNING id`,
    [U.alice, accountId, seq],
  )
  const [{ id: conv }] = await sql<{ id: string }>(
    db,
    `INSERT INTO conversations (user_id, account_id, contact_id, status, last_message_at, team_id)
     VALUES ($1, $2, $3, 'open', now(), $4) RETURNING id`,
    [U.alice, accountId, contact, teamId],
  )
  // A new owner stamps assigned_at (076): backdate it afterwards.
  await sql(db, 'UPDATE conversations SET assigned_agent_id = $2 WHERE id = $1', [conv, U.bob])
  await sql(
    db,
    `UPDATE conversations
        SET assigned_at = now() - make_interval(mins => $2 + 5),
            awaiting_reply_since = now() - make_interval(mins => $2)
      WHERE id = $1`,
    [conv, minutes],
  )
  return { conv, contact }
}

const tick = async (db: PGlite) =>
  (await sql<{ r: { alerted: number } }>(db, 'SELECT atendimento_tick() AS r'))[0].r

const bells = (db: PGlite, conv: string) =>
  sql<{ user_id: string }>(
    db,
    `SELECT user_id FROM notifications WHERE type = 'conversation_overdue' AND conversation_id = $1`,
    [conv],
  )

const marks = (db: PGlite, conv: string) =>
  sql<{ user_id: string; level: number; phone: string; whatsapp: string; wait_started_at: string }>(
    db,
    `SELECT user_id, level, phone, whatsapp, wait_started_at FROM wait_alerts
      WHERE conversation_id = $1 ORDER BY user_id`,
    [conv],
  )

const number = (db: PGlite, accountId: string, userId: string, phone: string, tested = true) =>
  sql(
    db,
    `INSERT INTO member_alert_whatsapp (account_id, user_id, phone, verified_at)
     VALUES ($1, $2, $3, CASE WHEN $4 THEN now() END)`,
    [accountId, userId, phone, tested],
  )

describe('100 — the setor deadline', () => {
  let w: World
  beforeAll(async () => {
    w = await buildWorld()
    await number(w.db, w.A, U.alice, '5511911110000')
    await number(w.db, w.A, U.bob, '5511933330000')
    await number(w.db, w.A, U.carol, '5511944440000') // a viewer: never warned
    await number(w.db, w.A, U.mia, '5511955550000', false) // not tested
  })

  it('a message nobody answered counts, not only the AI handing it over', async () => {
    const t = await team(w.db, w.A, 15)
    const { conv } = await late(w.db, w.A, t, 20)
    expect((await tick(w.db)).alerted).toBe(1)
    expect((await bells(w.db, conv)).map((b) => b.user_id).sort()).toEqual([U.alice, U.bob].sort())
  })

  it('the bell\'s people with a tested number get a WhatsApp mark (level 0); once', async () => {
    const t = await team(w.db, w.A, 15)
    const { conv } = await late(w.db, w.A, t, 20)
    await tick(w.db)
    const m = await marks(w.db, conv)
    expect(m.map((x) => [x.user_id, x.level, x.phone, x.whatsapp])).toEqual(
      [
        [U.alice, 0, '5511911110000', 'pending'],
        [U.bob, 0, '5511933330000', 'pending'],
      ].sort((a, b) => String(a[0]).localeCompare(String(b[0]))),
    )
    // The mark is about this wait, as the sender checks it.
    const [{ since }] = await sql<{ since: string }>(
      w.db,
      'SELECT awaiting_reply_since AS since FROM conversations WHERE id = $1',
      [conv],
    )
    expect(new Date(m[0].wait_started_at).toISOString()).toBe(new Date(since).toISOString())

    expect((await tick(w.db)).alerted).toBe(0)
    expect(await marks(w.db, conv)).toHaveLength(2)
  })

  it('not yet past the deadline: nothing', async () => {
    const t = await team(w.db, w.A, 30)
    const { conv } = await late(w.db, w.A, t, 20)
    await tick(w.db)
    expect(await bells(w.db, conv)).toEqual([])
    expect(await marks(w.db, conv)).toEqual([])
  })

  it('answered and then a new wait: warned again', async () => {
    const t = await team(w.db, w.A, 15)
    const { conv } = await late(w.db, w.A, t, 20)
    await tick(w.db)
    // That was 40 min ago; Bob answered, and the customer wrote again 16 min ago.
    await sql(
      w.db,
      `UPDATE conversations SET sla_alerted_at = now() - interval '40 minutes',
              awaiting_reply_since = now() - interval '16 minutes' WHERE id = $1`,
      [conv],
    )
    expect((await tick(w.db)).alerted).toBe(1)
    expect(await bells(w.db, conv)).toHaveLength(4)
    expect(await marks(w.db, conv)).toHaveLength(4)
  })

  it('a contact "IA nunca responde" never counts', async () => {
    const t = await team(w.db, w.A, 15)
    const { conv, contact } = await late(w.db, w.A, t, 20)
    const [{ id: tag }] = await sql<{ id: string }>(
      w.db,
      `INSERT INTO tags (user_id, account_id, name, color, ai_never_reply)
       VALUES ($1, $2, 'Fornecedor 100', '#000', true) RETURNING id`,
      [U.alice, w.A],
    )
    await sql(w.db, 'INSERT INTO contact_tags (contact_id, tag_id) VALUES ($1, $2)', [contact, tag])
    await tick(w.db)
    expect(await bells(w.db, conv)).toEqual([])
  })

  it('"passar para o próximo" still moves it, with no WhatsApp', async () => {
    const t = await team(w.db, w.A, 15, 'proximo')
    await sql(w.db, 'INSERT INTO team_members (team_id, account_id, user_id) VALUES ($1, $2, $3), ($1, $2, $4)', [
      t,
      w.A,
      U.bob,
      U.mia,
    ])
    const { conv } = await late(w.db, w.A, t, 20)
    await tick(w.db)
    const [{ owner }] = await sql<{ owner: string }>(
      w.db,
      'SELECT assigned_agent_id AS owner FROM conversations WHERE id = $1',
      [conv],
    )
    expect(owner).toBe(U.mia)
    expect(await marks(w.db, conv)).toEqual([])
  })

  it('a suspended CRM keeps the bell but sends no WhatsApp', async () => {
    const t = await team(w.db, w.A, 15)
    const { conv } = await late(w.db, w.A, t, 20)
    await sql(w.db, `UPDATE accounts SET status = 'suspended' WHERE id = $1`, [w.A])
    await tick(w.db)
    await sql(w.db, `UPDATE accounts SET status = 'active' WHERE id = $1`, [w.A])
    expect(await bells(w.db, conv)).toHaveLength(2)
    expect(await marks(w.db, conv)).toEqual([])
  })
})

describe('100 — level 0 next to the "sem resposta" rule', () => {
  let w: World
  beforeAll(async () => {
    w = await buildWorld()
    await number(w.db, w.A, U.bob, '5511933330000')
  })

  it('a deadline mark does not count as one of the rule\'s levels', async () => {
    await sql(
      w.db,
      `INSERT INTO inbox_settings (account_id, wait_alert) VALUES ($1, $2::jsonb)`,
      [w.A, JSON.stringify({ enabled: true, levels: [{ minutes: 15, to: { kind: 'responsavel' } }] })],
    )
    const t = await team(w.db, w.A, 15)
    const { conv } = await late(w.db, w.A, t, 20)
    await tick(w.db)
    expect(await marks(w.db, conv)).toHaveLength(1)
    const [row] = await sql<{ marked_levels: number[] }>(
      w.db,
      'SELECT marked_levels FROM wait_alert_candidates(100) WHERE conversation_id = $1',
      [conv],
    )
    expect(row.marked_levels).toEqual([])
  })

  it('the sender lists it, with its setor', async () => {
    const rows = await sql<{ level: number; team_name: string; still_waiting: boolean }>(
      w.db,
      'SELECT level, team_name, still_waiting FROM wait_alert_pending(100) WHERE level = 0',
    )
    expect(rows).toEqual([{ level: 0, team_name: expect.stringMatching(/^Recepção/), still_waiting: true }])
  })

  it('levels are 0, 1 and 2', async () => {
    const [{ conversation_id, wait_started_at }] = await sql<{ conversation_id: string; wait_started_at: string }>(
      w.db,
      'SELECT conversation_id, wait_started_at FROM wait_alerts LIMIT 1',
    )
    expect(
      await errorCode(
        sql(
          w.db,
          `INSERT INTO wait_alerts (account_id, conversation_id, wait_started_at, level, recipient)
           VALUES ($1, $2, $3, 3, $4)`,
          [w.A, conversation_id, wait_started_at, `user:${U.alice}`],
        ),
      ),
    ).toBe('23514')
  })

  it('re-running 100 is harmless', async () => {
    await applyMigration(w.db, '100_prazo_setor_whatsapp.sql')
    expect((await sql<{ n: number }>(w.db, 'SELECT count(*)::int AS n FROM wait_alerts'))[0].n).toBe(1)
  })
})
