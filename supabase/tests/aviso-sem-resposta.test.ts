// ============================================================
// Migration 099 — the "cliente sem resposta" rule, its marks and the
// list of conversations the scheduler looks at.
// ============================================================

import type { PGlite } from '@electric-sql/pglite'
import { beforeAll, describe, expect, it } from 'vitest'

import { applyMigration, asUser, errorCode, sql } from './harness'
import { buildWorld, U, type World } from './world'

const RULE = {
  enabled: true,
  levels: [
    { minutes: 15, to: { kind: 'responsavel' } },
    { minutes: 60, to: { kind: 'gestores' } },
  ],
  business_hours_only: false,
  show_excerpt: true,
}

let phoneSeq = 0

/** An open conversation whose customer has waited `minutes`. */
async function waiting(
  db: PGlite,
  accountId: string,
  userId: string,
  minutes: number,
  opts: { assigned?: string | null; team?: string | null; text?: string } = {},
): Promise<{ conv: string; contact: string; since: string }> {
  phoneSeq++
  const [{ id: contact }] = await sql<{ id: string }>(
    db,
    `INSERT INTO contacts (user_id, account_id, phone, name)
     VALUES ($1, $2, '55119800' || lpad($3::text, 5, '0'), 'Cliente ' || $3)
     RETURNING id`,
    [userId, accountId, phoneSeq],
  )
  const [{ id: conv }] = await sql<{ id: string }>(
    db,
    `INSERT INTO conversations (user_id, account_id, contact_id, status, last_message_at, assigned_agent_id, team_id)
     VALUES ($1, $2, $3, 'open', now(), $4, $5) RETURNING id`,
    [userId, accountId, contact, opts.assigned ?? null, opts.team ?? null],
  )
  await sql(
    db,
    `INSERT INTO messages (conversation_id, sender_type, content_text, created_at)
     VALUES ($1, 'customer', $2, now() - make_interval(mins => $3))`,
    [conv, opts.text ?? 'Oi, tem horário amanhã?', minutes],
  )
  const [{ since }] = await sql<{ since: string }>(
    db,
    `UPDATE conversations SET awaiting_reply_since = now() - make_interval(mins => $2)
     WHERE id = $1 RETURNING awaiting_reply_since AS since`,
    [conv, minutes],
  )
  return { conv, contact, since }
}

const setRule = (db: PGlite, accountId: string, rule: unknown) =>
  sql(
    db,
    `INSERT INTO inbox_settings (account_id, wait_alert) VALUES ($1, $2::jsonb)
     ON CONFLICT (account_id) DO UPDATE SET wait_alert = EXCLUDED.wait_alert`,
    [accountId, rule === null ? null : JSON.stringify(rule)],
  )

interface Candidate {
  conversation_id: string
  contact_name: string | null
  assigned_name: string | null
  team_name: string | null
  last_customer_text: string | null
  crm_name: string
  marked_levels: number[]
}

const candidates = async (db: PGlite) =>
  sql<Candidate>(db, 'SELECT * FROM wait_alert_candidates(500)')

const ids = async (db: PGlite) => (await candidates(db)).map((c) => c.conversation_id)

describe('099 — the rule', () => {
  let w: World
  beforeAll(async () => {
    w = await buildWorld()
  })

  it('accepts a valid rule and turning it off (null)', async () => {
    await setRule(w.db, w.A, RULE)
    await setRule(w.db, w.A, {
      ...RULE,
      levels: [
        { minutes: 10, to: { kind: 'pessoas', user_ids: [U.bob] } },
        { minutes: 30, to: { kind: 'numero', phone: '5511999991234' } },
      ],
      scope: { assigned: 'sem_responsavel', team_ids: [], skip_tag_ids: [] },
    })
    await setRule(w.db, w.A, null)
  })

  it.each([
    ['no levels', { ...RULE, levels: [] }],
    ['three levels', { ...RULE, levels: [...RULE.levels, { minutes: 120, to: { kind: 'gestores' } }] }],
    ['under 5 minutes', { ...RULE, levels: [{ minutes: 3, to: { kind: 'gestores' } }] }],
    ['over a day', { ...RULE, levels: [{ minutes: 1500, to: { kind: 'gestores' } }] }],
    ['not increasing', { ...RULE, levels: [{ minutes: 30, to: { kind: 'gestores' } }, { minutes: 30, to: { kind: 'gestores' } }] }],
    ['fractional', { ...RULE, levels: [{ minutes: 7.5, to: { kind: 'gestores' } }] }],
    ['unknown recipient', { ...RULE, levels: [{ minutes: 15, to: { kind: 'todo_mundo' } }] }],
    ['pessoas without anyone', { ...RULE, levels: [{ minutes: 15, to: { kind: 'pessoas', user_ids: [] } }] }],
    ['numero without a number', { ...RULE, levels: [{ minutes: 15, to: { kind: 'numero', phone: '1234' } }] }],
    ['bad scope', { ...RULE, scope: { assigned: 'alguns' } }],
    ['enabled not boolean', { ...RULE, enabled: 'sim' }],
    ['since not a date', { ...RULE, since: 'ontem' }],
  ])('refuses %s', async (_name, rule) => {
    expect(await errorCode(setRule(w.db, w.A, rule))).toBe('23514')
  })

  it('an agent cannot change it; an admin can (078 policies)', async () => {
    await setRule(w.db, w.A, null)
    const res = await asUser<{ id: string }>(
      w.db,
      U.bob,
      `UPDATE inbox_settings SET wait_alert = $2::jsonb WHERE account_id = $1 RETURNING account_id AS id`,
      [w.A, JSON.stringify(RULE)],
    )
    expect(res).toEqual([])
    await asUser(
      w.db,
      U.alice,
      `UPDATE inbox_settings SET wait_alert = $2::jsonb WHERE account_id = $1`,
      [w.A, JSON.stringify(RULE)],
    )
    const [{ on }] = await sql<{ on: boolean }>(
      w.db,
      `SELECT (wait_alert ->> 'enabled')::boolean AS on FROM inbox_settings WHERE account_id = $1`,
      [w.A],
    )
    expect(on).toBe(true)
  })

  it('re-running 099 keeps the rule and the types', async () => {
    await setRule(w.db, w.A, RULE)
    await applyMigration(w.db, '099_aviso_sem_resposta.sql')
    const [{ n }] = await sql<{ n: number }>(
      w.db,
      `SELECT jsonb_array_length(wait_alert -> 'levels') AS n FROM inbox_settings WHERE account_id = $1`,
      [w.A],
    )
    expect(n).toBe(2)
  })

  it('the bell accepts the new notification type', async () => {
    await sql(
      w.db,
      `INSERT INTO notifications (account_id, user_id, type, title, body)
       VALUES ($1, $2, 'cliente_esperando', 'Cliente esperando', 'x')`,
      [w.A, U.alice],
    )
    // The old types are kept.
    await sql(
      w.db,
      `INSERT INTO notifications (account_id, user_id, type, title, body)
       VALUES ($1, $2, 'conversation_overdue', 'x', 'x')`,
      [w.A, U.alice],
    )
  })
})

describe('099 — wait_alert_candidates', () => {
  let w: World
  beforeAll(async () => {
    w = await buildWorld()
  })

  it('lists nothing while the rule is off', async () => {
    await waiting(w.db, w.A, U.alice, 30)
    expect(await candidates(w.db)).toEqual([])
    await setRule(w.db, w.A, { ...RULE, enabled: false })
    expect(await candidates(w.db)).toEqual([])
  })

  it('lists waits past the first level, with what the message needs', async () => {
    await setRule(w.db, w.A, RULE)
    const old = await waiting(w.db, w.A, U.alice, 30, { assigned: U.bob, text: 'Quero orçamento' })
    const fresh = await waiting(w.db, w.A, U.alice, 5)
    const list = await candidates(w.db)
    const row = list.find((c) => c.conversation_id === old.conv)
    expect(row).toBeTruthy()
    expect(row?.last_customer_text).toBe('Quero orçamento')
    expect(row?.assigned_name).not.toBeNull()
    expect(row?.marked_levels).toEqual([])
    expect(list.some((c) => c.conversation_id === fresh.conv)).toBe(false)
  })

  it('leaves out closed conversations, answered ones and waits over 7 days', async () => {
    const closed = await waiting(w.db, w.A, U.alice, 30)
    await sql(w.db, `UPDATE conversations SET status = 'closed' WHERE id = $1`, [closed.conv])
    const answered = await waiting(w.db, w.A, U.alice, 30)
    await sql(
      w.db,
      `UPDATE conversations SET awaiting_reply_since = NULL, needs_human_since = NULL WHERE id = $1`,
      [answered.conv],
    )
    const ancient = await waiting(w.db, w.A, U.alice, 8 * 24 * 60)
    const list = await ids(w.db)
    expect(list).not.toContain(closed.conv)
    expect(list).not.toContain(answered.conv)
    expect(list).not.toContain(ancient.conv)
  })

  it('a handoff waiting for a person counts too (needs_human_since)', async () => {
    const h = await waiting(w.db, w.A, U.alice, 0)
    await sql(
      w.db,
      `UPDATE conversations SET awaiting_reply_since = NULL, ai_autoreply_disabled = true,
              needs_human_since = now() - interval '40 minutes' WHERE id = $1`,
      [h.conv],
    )
    expect(await ids(w.db)).toContain(h.conv)
  })

  it('leaves out contacts with a tag "IA nunca responde"', async () => {
    const sup = await waiting(w.db, w.A, U.alice, 30)
    const [{ id: tag }] = await sql<{ id: string }>(
      w.db,
      `INSERT INTO tags (user_id, account_id, name, color, ai_never_reply)
       VALUES ($1, $2, 'Fornecedor', '#000', true) RETURNING id`,
      [U.alice, w.A],
    )
    await sql(w.db, 'INSERT INTO contact_tags (contact_id, tag_id) VALUES ($1, $2)', [sup.contact, tag])
    expect(await ids(w.db)).not.toContain(sup.conv)
  })

  it('stops listing a wait once every level is marked; a new wait starts over', async () => {
    const c = await waiting(w.db, w.A, U.alice, 90)
    const mark = (level: number, recipient: string) =>
      sql(
        w.db,
        `INSERT INTO wait_alerts (account_id, conversation_id, wait_started_at, level, recipient, user_id)
         VALUES ($1, $2, $3, $4, $5, $6)`,
        [w.A, c.conv, c.since, level, recipient, U.alice],
      )
    await mark(1, `user:${U.alice}`)
    let row = (await candidates(w.db)).find((x) => x.conversation_id === c.conv)
    expect(row?.marked_levels).toEqual([1])

    // The same level, person and wait twice: refused.
    expect(await errorCode(mark(1, `user:${U.alice}`))).toBe('23505')

    await mark(2, `user:${U.alice}`)
    expect(await ids(w.db)).not.toContain(c.conv)

    // The customer was answered and wrote again: a new wait.
    await sql(
      w.db,
      `UPDATE conversations SET awaiting_reply_since = now() - interval '20 minutes' WHERE id = $1`,
      [c.conv],
    )
    row = (await candidates(w.db)).find((x) => x.conversation_id === c.conv)
    expect(row?.marked_levels).toEqual([])
  })

  it('follows the scope: with or without someone, setores, tags to skip', async () => {
    const [{ id: team }] = await sql<{ id: string }>(
      w.db,
      `INSERT INTO teams (account_id, name, code) VALUES ($1, 'Vendas', 'vendas-099') RETURNING id`,
      [w.A],
    )
    const mine = await waiting(w.db, w.A, U.alice, 30, { assigned: U.bob, team })
    const nobody = await waiting(w.db, w.A, U.alice, 30)

    await setRule(w.db, w.A, { ...RULE, scope: { assigned: 'sem_responsavel' } })
    let list = await ids(w.db)
    expect(list).toContain(nobody.conv)
    expect(list).not.toContain(mine.conv)

    await setRule(w.db, w.A, { ...RULE, scope: { assigned: 'com_responsavel', team_ids: [team] } })
    list = await ids(w.db)
    expect(list).toContain(mine.conv)
    expect(list).not.toContain(nobody.conv)
    expect((await candidates(w.db)).find((c) => c.conversation_id === mine.conv)?.team_name).toBe('Vendas')

    const [{ id: vip }] = await sql<{ id: string }>(
      w.db,
      `INSERT INTO tags (user_id, account_id, name, color) VALUES ($1, $2, 'VIP', '#000') RETURNING id`,
      [U.alice, w.A],
    )
    await sql(w.db, 'INSERT INTO contact_tags (contact_id, tag_id) VALUES ($1, $2)', [mine.contact, vip])
    await setRule(w.db, w.A, { ...RULE, scope: { skip_tag_ids: [vip] } })
    expect(await ids(w.db)).not.toContain(mine.conv)
  })

  it('a wait that began before the rule was turned on is left out', async () => {
    await setRule(w.db, w.A, RULE)
    const before = await waiting(w.db, w.A, U.alice, 120)
    const after = await waiting(w.db, w.A, U.alice, 30)
    await setRule(w.db, w.A, { ...RULE, since: new Date(Date.now() - 60 * 60_000).toISOString() })
    const list = await ids(w.db)
    expect(list).toContain(after.conv)
    expect(list).not.toContain(before.conv)
    await setRule(w.db, w.A, RULE)
  })

  it('a suspended CRM is left out', async () => {
    await setRule(w.db, w.A, RULE)
    const c = await waiting(w.db, w.A, U.alice, 30)
    await sql(w.db, `UPDATE accounts SET status = 'suspended' WHERE id = $1`, [w.A])
    expect(await ids(w.db)).not.toContain(c.conv)
    await sql(w.db, `UPDATE accounts SET status = 'active' WHERE id = $1`, [w.A])
    expect(await ids(w.db)).toContain(c.conv)
  })

  it('one CRM only sees its own rule', async () => {
    await setRule(w.db, w.A, null)
    const d = await waiting(w.db, w.D, U.dave, 30)
    expect(await ids(w.db)).not.toContain(d.conv)
    await setRule(w.db, w.D, RULE)
    const list = await candidates(w.db)
    expect(list.map((c) => c.conversation_id)).toEqual([d.conv])
  })

  it('only the server may call it', async () => {
    expect(await errorCode(asUser(w.db, U.alice, 'SELECT * FROM wait_alert_candidates(10)'))).toBe('42501')
  })
})

describe('099 — wait_alerts visibility', () => {
  let w: World
  beforeAll(async () => {
    w = await buildWorld()
  })

  it('admins read their CRM\'s marks; agents and other CRMs do not', async () => {
    await setRule(w.db, w.A, RULE)
    const c = await waiting(w.db, w.A, U.alice, 30)
    await sql(
      w.db,
      `INSERT INTO wait_alerts (account_id, conversation_id, wait_started_at, level, recipient, phone, whatsapp, reason)
       VALUES ($1, $2, $3, 1, 'phone:5511999991234', '5511999991234', 'skipped', 'template_not_ready')`,
      [w.A, c.conv, c.since],
    )
    expect(await asUser(w.db, U.alice, 'SELECT reason FROM wait_alerts')).toEqual([{ reason: 'template_not_ready' }])
    expect(await asUser(w.db, U.bob, 'SELECT reason FROM wait_alerts')).toEqual([])
    expect(await asUser(w.db, U.dave, 'SELECT reason FROM wait_alerts')).toEqual([])
    // No write policy: an update reaches no row.
    expect(
      await asUser(w.db, U.alice, `UPDATE wait_alerts SET whatsapp = 'sent' WHERE account_id = $1 RETURNING id`, [w.A]),
    ).toEqual([])
    const [{ whatsapp }] = await sql<{ whatsapp: string }>(w.db, 'SELECT whatsapp FROM wait_alerts LIMIT 1')
    expect(whatsapp).toBe('skipped')
  })

  it('refuses a malformed recipient', async () => {
    const c = await waiting(w.db, w.A, U.alice, 30)
    expect(
      await errorCode(
        sql(
          w.db,
          `INSERT INTO wait_alerts (account_id, conversation_id, wait_started_at, level, recipient)
           VALUES ($1, $2, $3, 1, 'alice')`,
          [w.A, c.conv, c.since],
        ),
      ),
    ).toBe('23514')
  })
})

describe('099 — wait_alert_pending', () => {
  let w: World
  beforeAll(async () => {
    w = await buildWorld()
  })

  const pending = (db: PGlite) =>
    sql<{
      id: string
      conversation_id: string
      still_waiting: boolean
      rule_on: boolean
      show_excerpt: boolean
      last_customer_text: string | null
      phone: string
    }>(db, 'SELECT * FROM wait_alert_pending(100)')

  const markPending = (c: { conv: string; since: string }, phone: string) =>
    sql(
      w.db,
      `INSERT INTO wait_alerts (account_id, conversation_id, wait_started_at, level, recipient, phone, whatsapp)
       VALUES ($1, $2, $3, 1, 'phone:' || $4, $4, 'pending')`,
      [w.A, c.conv, c.since, phone],
    )

  it('lists only pending marks, with whether the same wait goes on', async () => {
    await setRule(w.db, w.A, { ...RULE, show_excerpt: false })
    const a = await waiting(w.db, w.A, U.alice, 30, { text: 'Oi' })
    const b = await waiting(w.db, w.A, U.alice, 30)
    await markPending(a, '5511999991234')
    await markPending(b, '5511999991234')
    await sql(
      w.db,
      `INSERT INTO wait_alerts (account_id, conversation_id, wait_started_at, level, recipient, whatsapp)
       VALUES ($1, $2, $3, 2, $4, 'none')`,
      [w.A, a.conv, a.since, `user:${U.alice}`],
    )
    // b was answered.
    await sql(w.db, `UPDATE conversations SET awaiting_reply_since = NULL WHERE id = $1`, [b.conv])

    const list = await pending(w.db)
    expect(list).toHaveLength(2)
    const byConv = Object.fromEntries(list.map((r) => [r.conversation_id, r]))
    expect(byConv[a.conv].still_waiting).toBe(true)
    expect(byConv[a.conv].rule_on).toBe(true)
    expect(byConv[a.conv].show_excerpt).toBe(false)
    expect(byConv[a.conv].last_customer_text).toBe('Oi')
    expect(byConv[b.conv].still_waiting).toBe(false)
  })

  it('an audio shows its transcript, or what it was', async () => {
    const c = await waiting(w.db, w.A, U.alice, 30)
    await sql(
      w.db,
      `INSERT INTO messages (conversation_id, sender_type, content_type, content_text, created_at)
       VALUES ($1, 'customer', 'audio', NULL, now())`,
      [c.conv],
    )
    const [{ t }] = await sql<{ t: string }>(w.db, 'SELECT wait_alert_last_customer($1) AS t', [c.conv])
    expect(t).toBe('(áudio)')
    await sql(
      w.db,
      `UPDATE messages SET transcript = 'Pode me ligar?' WHERE conversation_id = $1 AND content_type = 'audio'`,
      [c.conv],
    )
    const [{ t: t2 }] = await sql<{ t: string }>(w.db, 'SELECT wait_alert_last_customer($1) AS t', [c.conv])
    expect(t2).toBe('Pode me ligar?')
  })

  it('only the server may call it', async () => {
    expect(await errorCode(asUser(w.db, U.alice, 'SELECT * FROM wait_alert_pending(10)'))).toBe('42501')
  })
})
