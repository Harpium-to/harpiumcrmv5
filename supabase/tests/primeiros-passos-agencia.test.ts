// ============================================================
// Migration 086 — the agency follows the first steps: help requests
// from a CRM, and every live CRM's progress for the agency's panel.
// ============================================================

import { beforeAll, describe, expect, it } from 'vitest'

import { applyMigration, asUser, errorCode, sql } from './harness'
import { buildWorld, U, type World } from './world'

const M086 = '086_primeiros_passos_agencia.sql'

interface Progress {
  account_id: string
  signals: { whatsapp_connected: boolean; members: number }
  setup: { skipped: string[]; essentials_done_at: string | null } | null
  help: { id: string; step: string; requested_by: string; created_at: string }[]
}

const ask = (w: World, userId: string, accountId: string, step: string) =>
  asUser<{ at: string }>(w.db, userId, 'SELECT account_setup_request_help($1, $2)::text AS at', [
    accountId,
    step,
  ]).then((r) => r[0].at)

const openRequests = (w: World, accountId: string) =>
  sql<{ step: string; requested_by: string }>(
    w.db,
    `SELECT step, requested_by::text FROM setup_help_requests
     WHERE account_id = $1 AND resolved_at IS NULL ORDER BY step`,
    [accountId],
  )

const progress = (w: World) =>
  sql<Progress>(w.db, 'SELECT * FROM agencia_setup_progress()').then(
    (rows) => new Map(rows.map((r) => [r.account_id, r])),
  )

describe('086 — asking the agency for help', () => {
  let w: World
  beforeAll(async () => {
    w = await buildWorld()
  })

  it('runs twice', async () => {
    await applyMigration(w.db, M086)
  })

  it('the owner asks once per step; asking again is the same request', async () => {
    const first = await ask(w, U.alice, w.A, 'whatsapp')
    const again = await ask(w, U.alice, w.A, 'whatsapp')
    expect(again).toBe(first)
    await ask(w, U.alice, w.A, 'equipe')
    expect(await openRequests(w, w.A)).toEqual([
      { step: 'equipe', requested_by: U.alice },
      { step: 'whatsapp', requested_by: U.alice },
    ])
  })

  it('attendants, viewers and strangers cannot ask', async () => {
    expect(await errorCode(ask(w, U.bob, w.A, 'funil'))).toBe('42501')
    expect(await errorCode(ask(w, U.carol, w.A, 'funil'))).toBe('42501')
    expect(await errorCode(ask(w, U.otto, w.A, 'funil'))).toBe('42501')
    expect(await errorCode(ask(w, U.dave, w.A, 'funil'))).toBe('42501')
  })

  it('a step that is not a step is refused', async () => {
    expect(await errorCode(ask(w, U.alice, w.A, '../x'))).toBe('22023')
    expect(await errorCode(ask(w, U.alice, w.A, ''))).toBe('22023')
  })

  it("the CRM's own people read its requests; nobody else does", async () => {
    const asBob = await asUser<{ step: string }>(
      w.db,
      U.bob,
      'SELECT step FROM setup_help_requests WHERE account_id = $1',
      [w.A],
    )
    expect(asBob.map((r) => r.step).sort()).toEqual(['equipe', 'whatsapp'])
    const asDave = await asUser(w.db, U.dave, 'SELECT step FROM setup_help_requests')
    expect(asDave).toEqual([])
  })

  it('a session cannot write the table directly', async () => {
    expect(
      await errorCode(
        asUser(
          w.db,
          U.alice,
          `INSERT INTO setup_help_requests (account_id, step, requested_by) VALUES ($1, 'ia', $2)`,
          [w.A, U.alice],
        ),
      ),
    ).toBe('42501')
    expect(
      await errorCode(
        asUser(w.db, U.alice, `UPDATE setup_help_requests SET resolved_at = now() WHERE account_id = $1`, [
          w.A,
        ]),
      ),
    ).toBe('42501')
  })

  it('once the agency resolves it, the step can be asked about again', async () => {
    await sql(
      w.db,
      `UPDATE setup_help_requests SET resolved_at = now(), resolved_by = $2
       WHERE account_id = $1 AND step = 'whatsapp'`,
      [w.A, U.agus],
    )
    await ask(w, U.alice, w.A, 'whatsapp')
    const all = await sql<{ n: number }>(
      w.db,
      `SELECT count(*)::int AS n FROM setup_help_requests WHERE account_id = $1 AND step = 'whatsapp'`,
      [w.A],
    )
    expect(all[0].n).toBe(2)
  })

  it('the agency inside the CRM (support mode) does not ask itself', async () => {
    await asUser(w.db, U.dave, `SELECT set_agency_access('full')`)
    await asUser(w.db, U.agus, 'SELECT set_active_account($1)', [w.D])
    expect(await errorCode(ask(w, U.agus, w.D, 'whatsapp'))).toBe('42501')
  })

  it('a suspended CRM cannot ask', async () => {
    await asUser(w.db, U.agus, `SELECT agencia_update_account($1, '{"status":"suspended"}')`, [w.D])
    expect(await errorCode(ask(w, U.dave, w.D, 'whatsapp'))).toBe('42501')
  })
})

describe('086 — the agency reads the progress', () => {
  let w: World
  beforeAll(async () => {
    w = await buildWorld()
    await ask(w, U.alice, w.A, 'whatsapp')
  })

  it('one row per live CRM, with the signals, the list and the open requests', async () => {
    const rows = await progress(w)
    const a = rows.get(w.A)!
    expect(a.signals.whatsapp_connected).toBe(false)
    expect(a.signals.members).toBeGreaterThanOrEqual(3)
    expect(a.help).toHaveLength(1)
    expect(a.help[0]).toMatchObject({ step: 'whatsapp', requested_by: U.alice })
    expect(rows.has(w.D)).toBe(true)
  })

  it('the list choices arrive as the app reads them', async () => {
    await asUser(
      w.db,
      U.alice,
      `INSERT INTO account_setup (account_id, skipped) VALUES ($1, ARRAY['equipe'])
       ON CONFLICT (account_id) DO UPDATE SET skipped = ARRAY['equipe']`,
      [w.A],
    )
    const a = (await progress(w)).get(w.A)!
    expect(a.setup?.skipped).toEqual(['equipe'])
    expect(a.setup?.essentials_done_at).toBeNull()
  })

  it('archived and suspended CRMs are left out', async () => {
    await asUser(w.db, U.agus, `SELECT agencia_update_account($1, '{"status":"archived"}')`, [w.D])
    expect((await progress(w)).has(w.D)).toBe(false)
  })

  it('is not callable from a session, not even the agency', async () => {
    expect(await errorCode(asUser(w.db, U.agus, 'SELECT * FROM agencia_setup_progress()'))).toBe('42501')
    expect(await errorCode(asUser(w.db, U.alice, 'SELECT * FROM agencia_setup_progress()'))).toBe('42501')
  })

  it("the signals without a membership check are the server's only", async () => {
    expect(
      await errorCode(asUser(w.db, U.otto, 'SELECT account_setup_signals_for($1)', [w.A])),
    ).toBe('42501')
    expect(
      await errorCode(asUser(w.db, U.alice, 'SELECT account_setup_signals_for($1)', [w.A])),
    ).toBe('42501')
  })

  it("083's function still answers members, and only them", async () => {
    const mine = await asUser<{ s: { members: number } }>(
      w.db,
      U.alice,
      'SELECT account_setup_signals($1) AS s',
      [w.A],
    )
    expect(mine[0].s.members).toBeGreaterThanOrEqual(3)
    expect(await errorCode(asUser(w.db, U.otto, 'SELECT account_setup_signals($1)', [w.A]))).toBe(
      '42501',
    )
  })
})
