// ============================================================
// Migration 091 — the agenda's picture.
//
// A new agenda has none; the CRM's admins set and clear it; a member
// who is not an admin, or another CRM, cannot; only a web address of
// sane length is kept.
// ============================================================

import { beforeAll, describe, expect, it } from 'vitest'

import { applyMigration, asUser, errorCode, sql } from './harness'
import { buildWorld, U, type World } from './world'

const M091 = '091_foto_agenda.sql'
const PHOTO = 'https://example.supabase.co/storage/v1/object/public/avatars/u1/agenda-1.webp'

describe('091 — foto da agenda', () => {
  let w: World
  let cal: string

  beforeAll(async () => {
    w = await buildWorld()
    ;[{ id: cal }] = await asUser<{ id: string }>(
      w.db,
      U.alice,
      `INSERT INTO calendars (account_id, name, created_by) VALUES ($1, 'Marcos', auth.uid()) RETURNING id`,
      [w.A],
    )
  })

  const photoOf = async () =>
    (await sql<{ avatar_url: string | null }>(w.db, 'SELECT avatar_url FROM calendars WHERE id = $1', [cal]))[0]
      .avatar_url

  it('a new agenda has no picture', async () => {
    expect(await photoOf()).toBeNull()
  })

  it('an admin of the CRM sets and clears it, and every member reads it', async () => {
    await asUser(w.db, U.alice, 'UPDATE calendars SET avatar_url = $2 WHERE id = $1', [cal, PHOTO])
    expect(await photoOf()).toBe(PHOTO)
    for (const u of [U.bob, U.carol]) {
      expect(await asUser(w.db, u, 'SELECT avatar_url FROM calendars WHERE id = $1', [cal])).toEqual([
        { avatar_url: PHOTO },
      ])
    }
    await asUser(w.db, U.alice, 'UPDATE calendars SET avatar_url = NULL WHERE id = $1', [cal])
    expect(await photoOf()).toBeNull()
  })

  it('someone who is not an admin, or another CRM, changes nothing', async () => {
    for (const u of [U.bob, U.carol, U.dave, U.otto]) {
      await asUser(w.db, u, 'UPDATE calendars SET avatar_url = $2 WHERE id = $1', [cal, PHOTO])
    }
    expect(await photoOf()).toBeNull()
  })

  it('keeps only a web address of sane length', async () => {
    const set = (url: string) => sql(w.db, 'UPDATE calendars SET avatar_url = $2 WHERE id = $1', [cal, url])
    expect(await errorCode(set('javascript:alert(1)'))).toBe('23514')
    expect(await errorCode(set(`https://x.co/${'a'.repeat(500)}`))).toBe('23514')
  })

  it('runs twice without harm', async () => {
    await applyMigration(w.db, M091)
    await applyMigration(w.db, M091)
    const [{ n }] = await sql<{ n: number }>(
      w.db,
      `SELECT count(*)::int AS n FROM pg_constraint WHERE conname = 'calendars_avatar_url_check'`,
    )
    expect(n).toBe(1)
  })
})
