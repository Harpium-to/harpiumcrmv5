// ============================================================
// Migration 098 — "WhatsApp para avisos", the send limits and the
// "Equipe" tag.
// ============================================================

import { beforeAll, describe, expect, it } from 'vitest'

import { applyMigration, asUser, errorCode, sql } from './harness'
import { buildWorld, U, type World } from './world'

const set = (w: World, as: string, target: string | null, phone: string | null) =>
  asUser<{ r: { phone: string; verified_at: string | null } | null }>(
    w.db,
    as,
    'SELECT set_alert_whatsapp($1, $2) AS r',
    [target, phone],
  )

const rowOf = async (w: World, account: string, user: string) =>
  (
    await sql<{ phone: string; verified_at: string | null; contact_id: string | null }>(
      w.db,
      'SELECT phone, verified_at, contact_id FROM member_alert_whatsapp WHERE account_id = $1 AND user_id = $2',
      [account, user],
    )
  )[0] ?? null

describe('098 — WhatsApp para avisos', () => {
  let w: World
  beforeAll(async () => {
    w = await buildWorld()
  })

  it('a person sets their own number, digits only', async () => {
    const [{ r }] = await set(w, U.bob, null, '+55 (11) 99999-1234')
    expect(r).toEqual({ phone: '5511999991234', verified_at: null })
    expect((await rowOf(w, w.A, U.bob))?.phone).toBe('5511999991234')
  })

  it('refuses a number without country code and area code', async () => {
    expect(await errorCode(set(w, U.bob, null, '99991234'))).toBe('22023')
  })

  it('a new number is untested again; the same number keeps its test', async () => {
    await set(w, U.bob, null, '5511999991234')
    await sql(
      w.db,
      `UPDATE member_alert_whatsapp SET verified_at = now() WHERE account_id = $1 AND user_id = $2`,
      [w.A, U.bob],
    )
    await set(w, U.bob, null, '+55 11 99999-1234')
    expect((await rowOf(w, w.A, U.bob))?.verified_at).not.toBeNull()

    await set(w, U.bob, null, '5511988887777')
    const row = await rowOf(w, w.A, U.bob)
    expect(row?.phone).toBe('5511988887777')
    expect(row?.verified_at).toBeNull()
  })

  it('only an admin sets the number of someone else, and only in the team', async () => {
    expect(await errorCode(set(w, U.bob, U.carol, '5511977776666'))).toBe('42501')
    expect(await rowOf(w, w.A, U.carol)).toBeNull()

    await set(w, U.alice, U.carol, '5511977776666')
    expect((await rowOf(w, w.A, U.carol))?.phone).toBe('5511977776666')

    // Dave is not in A.
    expect(await errorCode(set(w, U.alice, U.dave, '5511966665555'))).toBe('22023')
  })

  it('an empty number removes it', async () => {
    await set(w, U.alice, U.carol, '5511977776666')
    const [{ r }] = await set(w, U.alice, U.carol, '')
    expect(r).toBeNull()
    expect(await rowOf(w, w.A, U.carol)).toBeNull()
  })

  it('a person reads only their own; an admin reads the whole CRM; nobody writes directly', async () => {
    await set(w, U.bob, null, '5511999991234')
    await set(w, U.alice, null, '5511955554444')

    const asBob = await asUser<{ user_id: string }>(w.db, U.bob, 'SELECT user_id FROM member_alert_whatsapp')
    expect(asBob.map((r) => r.user_id)).toEqual([U.bob])

    const asAlice = await asUser<{ user_id: string }>(
      w.db,
      U.alice,
      'SELECT user_id FROM member_alert_whatsapp ORDER BY user_id',
    )
    expect(asAlice.map((r) => r.user_id).sort()).toEqual([U.alice, U.bob].sort())

    const asDave = await asUser(w.db, U.dave, 'SELECT user_id FROM member_alert_whatsapp')
    expect(asDave).toEqual([])

    // No write policy: marking yourself "tested" changes nothing.
    await sql(w.db, 'UPDATE member_alert_whatsapp SET verified_at = NULL WHERE user_id = $1', [U.bob])
    const updated = await asUser(
      w.db,
      U.bob,
      'UPDATE member_alert_whatsapp SET verified_at = now() WHERE user_id = $1 RETURNING 1',
      [U.bob],
    ).catch(() => [])
    expect(updated).toEqual([])
    expect((await rowOf(w, w.A, U.bob))?.verified_at).toBeNull()
  })
})

describe('098 — leaving the team', () => {
  let w: World
  beforeAll(async () => {
    w = await buildWorld()
  })

  it('takes the number along, in that CRM only', async () => {
    await set(w, U.alice, U.bob, '5511944443333')
    await sql(
      w.db,
      `INSERT INTO member_alert_whatsapp (account_id, user_id, phone) VALUES ($1, $2, '5511944442222')`,
      [w.D, U.bob],
    )
    await sql(w.db, 'DELETE FROM account_members WHERE account_id = $1 AND user_id = $2', [w.A, U.bob])
    expect(await rowOf(w, w.A, U.bob)).toBeNull()
    expect((await rowOf(w, w.D, U.bob))?.phone).toBe('5511944442222')
  })
})

describe('098 — send limits', () => {
  let w: World
  beforeAll(async () => {
    w = await buildWorld()
  })

  const claim = (phone: string, gap = 600, cap = 20) =>
    sql<{ r: { id?: string; refused?: string; retry_at?: string } }>(
      w.db,
      `SELECT team_alert_claim($1, NULL, $2, 'teste', $3, $4) AS r`,
      [w.A, phone, gap, cap],
    ).then((rows) => rows[0].r)

  it('one notice per number in the interval', async () => {
    const first = await claim('5511911110001')
    expect(first.id).toBeTruthy()
    const second = await claim('5511911110001')
    expect(second.refused).toBe('intervalo')
    expect(second.retry_at).toBeTruthy()
    // Another number is free.
    expect((await claim('5511911110002')).id).toBeTruthy()
  })

  it('a failed send frees its slot', async () => {
    const first = await claim('5511911110003')
    await sql(w.db, `UPDATE team_alerts SET status = 'failed' WHERE id = $1`, [first.id])
    expect((await claim('5511911110003')).id).toBeTruthy()
  })

  it('a ceiling per hour per CRM', async () => {
    const before = await sql<{ n: number }>(
      w.db,
      `SELECT count(*)::int AS n FROM team_alerts WHERE account_id = $1 AND status <> 'failed'`,
      [w.A],
    )
    const cap = before[0].n + 1
    expect((await claim('5511911110010', 0, cap)).id).toBeTruthy()
    expect((await claim('5511911110011', 0, cap)).refused).toBe('teto')
  })

  it('only the server takes a slot', async () => {
    expect(
      await errorCode(
        asUser(w.db, U.alice, `SELECT team_alert_claim($1, NULL, '5511911110020', 'teste', 0, 0)`, [w.A]),
      ),
    ).toBe('42501')
  })

  it('admins read the history of their CRM; agents do not', async () => {
    const asAlice = await asUser(w.db, U.alice, 'SELECT id FROM team_alerts')
    expect(asAlice.length).toBeGreaterThan(0)
    expect(await asUser(w.db, U.bob, 'SELECT id FROM team_alerts')).toEqual([])
    expect(await asUser(w.db, U.dave, 'SELECT id FROM team_alerts')).toEqual([])
  })
})

describe('098 — the "Equipe" tag', () => {
  let w: World
  beforeAll(async () => {
    w = await buildWorld()
  })

  const ensure = (account: string) =>
    sql<{ id: string }>(w.db, 'SELECT ensure_team_tag($1) AS id', [account]).then((r) => r[0].id)

  it('is created once, marked "IA nunca responde"', async () => {
    const id = await ensure(w.A)
    expect(await ensure(w.A)).toBe(id)
    const [tag] = await sql<{ name: string; ai_never_reply: boolean; account_id: string }>(
      w.db,
      'SELECT name, ai_never_reply, account_id FROM tags WHERE id = $1',
      [id],
    )
    expect(tag).toEqual({ name: 'Equipe', ai_never_reply: true, account_id: w.A })
    // Each CRM has its own.
    expect(await ensure(w.D)).not.toBe(id)
  })

  it('reuses an "equipe" tag the CRM already had, and marks it', async () => {
    const [{ id }] = await sql<{ id: string }>(
      w.db,
      `INSERT INTO tags (user_id, account_id, name, color) VALUES ($1, $2, ' EQUIPE ', '#111') RETURNING id`,
      [U.eve, w.E],
    )
    expect(await ensure(w.E)).toBe(id)
    const [{ ai_never_reply }] = await sql<{ ai_never_reply: boolean }>(
      w.db,
      'SELECT ai_never_reply FROM tags WHERE id = $1',
      [id],
    )
    expect(ai_never_reply).toBe(true)
  })

  it('only the server calls it', async () => {
    expect(await errorCode(asUser(w.db, U.alice, 'SELECT ensure_team_tag($1)', [w.A]))).toBe('42501')
  })
})

describe('098 — re-run', () => {
  it('applies twice without error and keeps the numbers', async () => {
    const w = await buildWorld()
    await set(w, U.bob, null, '5511999991234')
    await applyMigration(w.db, '098_whatsapp_avisos_equipe.sql')
    expect((await rowOf(w, w.A, U.bob))?.phone).toBe('5511999991234')
  })
})

describe('098 — Custos', () => {
  let w: World
  beforeAll(async () => {
    w = await buildWorld()
  })

  it("accepts the send origin 'aviso'", async () => {
    await sql(
      w.db,
      `INSERT INTO whatsapp_send_origins (account_id, wa_message_id, origin) VALUES ($1, 'wamid.aviso1', 'aviso')`,
      [w.A],
    )
    expect(
      await errorCode(
        sql(
          w.db,
          `INSERT INTO whatsapp_send_origins (account_id, wa_message_id, origin) VALUES ($1, 'wamid.x', 'nada')`,
          [w.A],
        ),
      ),
    ).toBe('23514')
  })
})
