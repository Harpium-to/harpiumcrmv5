// ============================================================
// Migration 097 — tags.ai_never_reply and contact_ai_blocked().
// ============================================================

import type { PGlite } from '@electric-sql/pglite'
import { beforeAll, describe, expect, it } from 'vitest'

import { asUser, sql } from './harness'
import { buildWorld, U, type World } from './world'

let seq = 0

async function newContact(db: PGlite, accountId: string, userId: string): Promise<string> {
  seq++
  const [{ id }] = await sql<{ id: string }>(
    db,
    `INSERT INTO contacts (user_id, account_id, phone, name)
     VALUES ($1, $2, '55119600' || lpad($3::text, 5, '0'), 'Contato ' || $3)
     RETURNING id`,
    [userId, accountId, seq],
  )
  return id
}

async function newTag(db: PGlite, accountId: string, userId: string, name: string, blocks = false): Promise<string> {
  const [{ id }] = await sql<{ id: string }>(
    db,
    `INSERT INTO tags (user_id, account_id, name, color, ai_never_reply)
     VALUES ($1, $2, $3, '#999999', $4) RETURNING id`,
    [userId, accountId, name, blocks],
  )
  return id
}

const tag = (db: PGlite, contactId: string, tagId: string) =>
  sql(db, 'INSERT INTO contact_tags (contact_id, tag_id) VALUES ($1, $2)', [contactId, tagId])

const blocked = async (db: PGlite, contactId: string) =>
  (await sql<{ b: boolean }>(db, 'SELECT contact_ai_blocked($1) AS b', [contactId]))[0].b

describe('097 — tags the AI never answers', () => {
  let w: World
  beforeAll(async () => {
    w = await buildWorld()
  })

  it('a tag is off by default', async () => {
    const [{ ai_never_reply }] = await sql<{ ai_never_reply: boolean }>(
      w.db,
      `INSERT INTO tags (user_id, account_id, name, color) VALUES ($1, $2, 'Cliente', '#000')
       RETURNING ai_never_reply`,
      [U.alice, w.A],
    )
    expect(ai_never_reply).toBe(false)
  })

  it('a contact is blocked only while it has a tag marked so', async () => {
    const supplier = await newContact(w.db, w.A, U.alice)
    const plain = await newTag(w.db, w.A, U.alice, 'VIP')
    const never = await newTag(w.db, w.A, U.alice, 'Fornecedor', true)

    expect(await blocked(w.db, supplier)).toBe(false)
    await tag(w.db, supplier, plain)
    expect(await blocked(w.db, supplier)).toBe(false)
    await tag(w.db, supplier, never)
    expect(await blocked(w.db, supplier)).toBe(true)

    await sql(w.db, 'UPDATE tags SET ai_never_reply = false WHERE id = $1', [never])
    expect(await blocked(w.db, supplier)).toBe(false)
  })

  it('only an admin of the CRM turns it on', async () => {
    const id = await newTag(w.db, w.A, U.alice, 'Equipe')
    // Bob is an agent of A: the update matches no row he may change.
    await asUser(w.db, U.bob, 'UPDATE tags SET ai_never_reply = true WHERE id = $1', [id])
    const [row] = await sql<{ ai_never_reply: boolean }>(w.db, 'SELECT ai_never_reply FROM tags WHERE id = $1', [id])
    expect(row.ai_never_reply).toBe(false)

    await asUser(w.db, U.alice, 'UPDATE tags SET ai_never_reply = true WHERE id = $1', [id])
    const [after] = await sql<{ ai_never_reply: boolean }>(w.db, 'SELECT ai_never_reply FROM tags WHERE id = $1', [id])
    expect(after.ai_never_reply).toBe(true)
  })

  it('members read it for their own contacts only', async () => {
    const contact = await newContact(w.db, w.A, U.alice)
    await tag(w.db, contact, await newTag(w.db, w.A, U.alice, 'Funcionário', true))

    const asBob = await asUser<{ b: boolean }>(w.db, U.bob, 'SELECT contact_ai_blocked($1) AS b', [contact])
    expect(asBob[0].b).toBe(true)
    const asDave = await asUser<{ b: boolean }>(w.db, U.dave, 'SELECT contact_ai_blocked($1) AS b', [contact])
    expect(asDave[0].b).toBe(false)
  })
})
