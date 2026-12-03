// ============================================================
// Migration 085 — each person's own welcome: who is exempt, and the
// one way a person writes down that they have seen it.
// ============================================================

import { beforeAll, describe, expect, it } from 'vitest'
import type { PGlite } from '@electric-sql/pglite'

import {
  activeAccountOf,
  applyMigration,
  applyMigrationsBefore,
  asUser,
  createDb,
  errorCode,
  inviteAndRedeem,
  signUp,
  sql,
} from './harness'
import { buildWorld, U, type World } from './world'

const M085 = '085_boas_vindas_pessoa.sql'

interface Row {
  welcomed_at: string | null
  welcome_exempt: boolean
  updated_at: string
}

const member = (db: PGlite, accountId: string, userId: string) =>
  sql<Row>(
    db,
    `SELECT welcomed_at::text, welcome_exempt, updated_at::text
     FROM account_members WHERE account_id = $1 AND user_id = $2`,
    [accountId, userId],
  ).then((r) => r[0])

const mark = (db: PGlite, userId: string, accountId: string) =>
  asUser<{ at: string }>(db, userId, 'SELECT account_member_mark_welcomed($1)::text AS at', [
    accountId,
  ]).then((r) => r[0].at)

describe('085 — who gets the welcome', () => {
  it('people already in a CRM are exempt, once; whoever joins later is not', async () => {
    const db = await createDb()
    await applyMigrationsBefore(db, M085)
    await signUp(db, U.alice, 'Alice')
    await signUp(db, U.bob, 'Bob')
    const A = (await activeAccountOf(db, U.alice))!
    await inviteAndRedeem(db, A, U.bob, 'agent')
    const before = await sql<{ updated_at: string }>(
      db,
      'SELECT updated_at::text FROM account_members WHERE account_id = $1 AND user_id = $2',
      [A, U.bob],
    )

    await applyMigration(db, M085)
    const bob = await member(db, A, U.bob)
    expect(bob.welcome_exempt).toBe(true)
    expect(bob.welcomed_at).toBeNull()
    // Exempting them did not touch the membership itself.
    expect(bob.updated_at).toBe(before[0].updated_at)
    expect((await member(db, A, U.alice)).welcome_exempt).toBe(true)

    // A new attendant in the same (old) CRM is welcomed.
    await signUp(db, U.carol, 'Carol')
    await inviteAndRedeem(db, A, U.carol, 'viewer')
    expect(await member(db, A, U.carol)).toMatchObject({ welcome_exempt: false, welcomed_at: null })

    // Running the file again must not exempt who joined in between.
    await applyMigration(db, M085)
    expect((await member(db, A, U.carol)).welcome_exempt).toBe(false)
    expect((await member(db, A, U.bob)).welcome_exempt).toBe(true)
    // Builds a database of its own, migration by migration.
  }, 120_000)
})

describe('085 — "I have seen it"', () => {
  let w: World
  beforeAll(async () => {
    w = await buildWorld()
  })

  it('in the world, who joined after the migration is waiting for it', async () => {
    expect((await member(w.db, w.A, U.bob)).welcome_exempt).toBe(true)
    expect(await member(w.db, w.A, U.mia)).toMatchObject({ welcome_exempt: false, welcomed_at: null })
  })

  it('a person marks their own row, in the CRM they name, and only there', async () => {
    const at = await mark(w.db, U.mia, w.A)
    expect(at).toBeTruthy()
    expect((await member(w.db, w.A, U.mia)).welcomed_at).toBe(at)
    // Per membership: Mia is still to be welcomed in the other CRM.
    expect((await member(w.db, w.D, U.mia)).welcomed_at).toBeNull()
    // And nobody else's row moved.
    expect((await member(w.db, w.A, U.bob)).welcomed_at).toBeNull()
  })

  it('keeps the first time', async () => {
    const first = (await member(w.db, w.A, U.mia)).welcomed_at
    const again = await mark(w.db, U.mia, w.A)
    expect(again).toBe(first)
    expect((await member(w.db, w.A, U.mia)).welcomed_at).toBe(first)
  })

  it('leaves the role and "Receber conversas" as they were', async () => {
    const read = () =>
      sql<{ role: string; receives_conversations: boolean }>(
        w.db,
        'SELECT role::text, receives_conversations FROM account_members WHERE account_id = $1 AND user_id = $2',
        [w.D, U.mia],
      ).then((r) => r[0])
    const before = await read()
    await mark(w.db, U.mia, w.D)
    expect(await read()).toEqual(before)
  })

  it('an exempt person may still see it, from Ajuda', async () => {
    const at = await mark(w.db, U.bob, w.A)
    expect(await member(w.db, w.A, U.bob)).toMatchObject({ welcome_exempt: true, welcomed_at: at })
  })

  it('refuses whoever is not a member: a stranger, the agency, nobody', async () => {
    expect(await errorCode(mark(w.db, U.otto, w.A))).toBe('42501')
    // Agency staff reach a CRM by consent, not by a membership.
    expect(await errorCode(mark(w.db, U.agus, w.D))).toBe('42501')
    expect(await errorCode(sql(w.db, 'SELECT account_member_mark_welcomed($1)', [w.A]))).toBe('42501')
  })

  it('is the only way to write it: the table itself takes no update', async () => {
    await asUser(
      w.db,
      U.carol,
      'UPDATE account_members SET welcomed_at = NOW(), welcome_exempt = FALSE WHERE user_id = $1',
      [U.carol],
    )
    expect(await member(w.db, w.A, U.carol)).toMatchObject({ welcome_exempt: true, welcomed_at: null })
  })

  it('a teammate can read it; a stranger cannot', async () => {
    const seen = (userId: string) =>
      asUser<{ n: number }>(
        w.db,
        userId,
        'SELECT count(*)::int AS n FROM account_members WHERE account_id = $1 AND welcomed_at IS NOT NULL',
        [w.A],
      ).then((r) => r[0].n)
    expect(await seen(U.alice)).toBeGreaterThan(0)
    expect(await seen(U.otto)).toBe(0)
  })
})
