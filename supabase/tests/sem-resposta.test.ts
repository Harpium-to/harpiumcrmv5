// ============================================================
// Migration 096 — conversations.awaiting_reply_since: the first
// customer message nobody (a person or the AI) has answered yet.
// ============================================================

import type { PGlite } from '@electric-sql/pglite'
import { beforeAll, describe, expect, it } from 'vitest'

import { activeAccountOf, applyMigration, asUser, createDb, migrationFiles, signUp, sql } from './harness'
import { buildWorld, U, type World } from './world'

const M096 = '096_sem_resposta.sql'

let phoneSeq = 0

/** One conversation per contact (036), so each gets a contact of its own. */
async function newConversation(db: PGlite, accountId: string, userId: string): Promise<string> {
  phoneSeq++
  const [{ id: contactId }] = await sql<{ id: string }>(
    db,
    `INSERT INTO contacts (user_id, account_id, phone, name)
     VALUES ($1, $2, '55119700' || lpad($3::text, 5, '0'), 'Cliente ' || $3)
     RETURNING id`,
    [userId, accountId, phoneSeq],
  )
  const [{ id }] = await sql<{ id: string }>(
    db,
    `INSERT INTO conversations (user_id, account_id, contact_id, status, last_message_at)
     VALUES ($1, $2, $3, 'open', now()) RETURNING id`,
    [userId, accountId, contactId],
  )
  return id
}

async function since(db: PGlite, conv: string): Promise<string | null> {
  const [row] = await sql<{ awaiting_reply_since: string | null }>(
    db,
    'SELECT awaiting_reply_since FROM conversations WHERE id = $1',
    [conv],
  )
  return row.awaiting_reply_since ? new Date(row.awaiting_reply_since).toISOString() : null
}

/** A message; `at` backdates it (ISO), otherwise it is live. */
async function message(
  db: PGlite,
  conv: string,
  sender: 'customer' | 'agent' | 'bot',
  opts: { ai?: boolean; at?: string } = {},
): Promise<string> {
  const [row] = await sql<{ created_at: string }>(
    db,
    `INSERT INTO messages (conversation_id, sender_type, content_text, ai_generated, created_at)
     VALUES ($1, $2, 'x', $3, COALESCE($4::timestamptz, now()))
     RETURNING created_at`,
    [conv, sender, opts.ai ?? false, opts.at ?? null],
  )
  return new Date(row.created_at).toISOString()
}

const iso = (minutesAgo: number) => new Date(Date.now() - minutesAgo * 60_000).toISOString()

describe('096 — since when the customer waits for an answer', () => {
  let w: World
  beforeAll(async () => {
    w = await buildWorld()
  })

  it('the first unanswered customer message starts the wait; more of them keep it', async () => {
    const conv = await newConversation(w.db, w.A, U.alice)
    expect(await since(w.db, conv)).toBeNull()

    const first = await message(w.db, conv, 'customer')
    expect(await since(w.db, conv)).toBe(first)

    await message(w.db, conv, 'customer')
    expect(await since(w.db, conv)).toBe(first)
  })

  it('a person or the AI answering ends the wait', async () => {
    const byPerson = await newConversation(w.db, w.A, U.alice)
    await message(w.db, byPerson, 'customer')
    await message(w.db, byPerson, 'agent')
    expect(await since(w.db, byPerson)).toBeNull()

    const byAi = await newConversation(w.db, w.A, U.alice)
    await message(w.db, byAi, 'customer')
    await message(w.db, byAi, 'bot', { ai: true })
    expect(await since(w.db, byAi)).toBeNull()
  })

  it('an automation or a flow is not an answer', async () => {
    const conv = await newConversation(w.db, w.A, U.alice)
    const first = await message(w.db, conv, 'customer')
    await message(w.db, conv, 'bot') // "recebemos sua mensagem"
    expect(await since(w.db, conv)).toBe(first)
  })

  it('a message of ours with nobody waiting changes nothing', async () => {
    const conv = await newConversation(w.db, w.A, U.alice)
    await message(w.db, conv, 'agent')
    await message(w.db, conv, 'bot')
    expect(await since(w.db, conv)).toBeNull()
  })

  it("a teammate's answer ends it through RLS, as the agent", async () => {
    const conv = await newConversation(w.db, w.A, U.alice)
    await message(w.db, conv, 'customer')
    await asUser(
      w.db,
      U.bob,
      `INSERT INTO messages (conversation_id, sender_type, sender_id, content_text)
       VALUES ($1, 'agent', $2, 'Oi, sou o Bob')`,
      [conv, U.bob],
    )
    expect(await since(w.db, conv)).toBeNull()
  })

  it('closing ends the wait; the customer writing again starts a new one', async () => {
    const conv = await newConversation(w.db, w.A, U.alice)
    await message(w.db, conv, 'customer')
    await sql(w.db, `UPDATE conversations SET status = 'closed' WHERE id = $1`, [conv])
    expect(await since(w.db, conv)).toBeNull()

    // The inbound path stores the message first and reopens right after:
    // the reopening must not wipe the wait.
    const again = await message(w.db, conv, 'customer')
    await sql(w.db, `UPDATE conversations SET status = 'open' WHERE id = $1`, [conv])
    expect(await since(w.db, conv)).toBe(again)
  })

  it('other updates of the conversation keep the wait', async () => {
    const conv = await newConversation(w.db, w.A, U.alice)
    const first = await message(w.db, conv, 'customer')
    await sql(w.db, `UPDATE conversations SET status = 'pending', assigned_agent_id = $2 WHERE id = $1`, [
      conv,
      U.bob,
    ])
    expect(await since(w.db, conv)).toBe(first)
  })

  it('rows stored with an older time are put in order by the thread', async () => {
    // History import or a late webhook: the answer arrives before the
    // message it answers, then a newer customer message nobody answered.
    const conv = await newConversation(w.db, w.A, U.alice)
    await message(w.db, conv, 'agent', { at: iso(50) })
    await message(w.db, conv, 'customer', { at: iso(60) })
    expect(await since(w.db, conv)).toBeNull()

    const unanswered = await message(w.db, conv, 'customer', { at: iso(40) })
    const later = await message(w.db, conv, 'customer', { at: iso(30) })
    expect(await since(w.db, conv)).toBe(unanswered)

    // An old answer that lands between them moves the wait to the
    // first customer message after it.
    await message(w.db, conv, 'agent', { at: iso(35) })
    expect(await since(w.db, conv)).toBe(later)
  })

  it('an old message never opens a wait on a closed conversation', async () => {
    const conv = await newConversation(w.db, w.A, U.alice)
    await sql(w.db, `UPDATE conversations SET status = 'closed' WHERE id = $1`, [conv])
    await message(w.db, conv, 'customer', { at: iso(90) })
    expect(await since(w.db, conv)).toBeNull()
  })

  it('other CRMs only see their own waiting conversations', async () => {
    const conv = await newConversation(w.db, w.A, U.alice)
    await message(w.db, conv, 'customer')
    const query = 'SELECT id FROM conversations WHERE awaiting_reply_since IS NOT NULL'
    expect((await asUser(w.db, U.dave, query)).map((r) => r.id)).not.toContain(conv)
    expect((await asUser(w.db, U.bob, query)).map((r) => r.id)).toContain(conv)
  })

  it('the recompute function is not open to the app', async () => {
    const conv = await newConversation(w.db, w.A, U.alice)
    await expect(
      asUser(w.db, U.alice, 'SELECT conversation_awaiting_reply_since($1)', [conv]),
    ).rejects.toThrow(/permission denied/)
  })
})

describe('096 — backfill of what was already waiting', () => {
  // Production gets 096 on top of 001–095 (097+ build on it): build it that way.
  let db: PGlite
  let waiting: string, answered: string, onlyAutomation: string, closed: string, old: string
  const firstUnanswered = iso(200)
  beforeAll(async () => {
    db = await createDb()
    for (const f of migrationFiles()) {
      if (f < M096) await applyMigration(db, f)
    }
    const owner = '00000000-0000-4000-8000-0000000009a1'
    await signUp(db, owner, 'Bia')
    const acct = (await activeAccountOf(db, owner))!

    waiting = await newConversation(db, acct, owner)
    answered = await newConversation(db, acct, owner)
    onlyAutomation = await newConversation(db, acct, owner)
    closed = await newConversation(db, acct, owner)
    old = await newConversation(db, acct, owner)

    const insert = (conv: string, sender: string, at: string, ai = false) =>
      sql(
        db,
        `INSERT INTO messages (conversation_id, sender_type, content_text, ai_generated, created_at)
         VALUES ($1, $2, 'x', $3, $4)`,
        [conv, sender, ai, at],
      )
    await insert(waiting, 'agent', iso(300))
    await insert(waiting, 'customer', firstUnanswered)
    await insert(waiting, 'customer', iso(100))
    await insert(answered, 'customer', iso(200))
    await insert(answered, 'bot', iso(150), true)
    await insert(onlyAutomation, 'customer', iso(200))
    await insert(onlyAutomation, 'bot', iso(150))
    await insert(closed, 'customer', iso(200))
    await sql(db, `UPDATE conversations SET status = 'closed' WHERE id = $1`, [closed])
    await insert(old, 'customer', iso(60 * 24 * 45))
    await sql(db, `UPDATE conversations SET last_message_at = $2 WHERE id = $1`, [old, iso(60 * 24 * 45)])
  })

  it('marks the open conversations of the last 30 days whose customer was not answered', async () => {
    await applyMigration(db, M096)

    expect(await since(db, waiting)).toBe(firstUnanswered)
    expect(await since(db, answered)).toBeNull()
    expect(await since(db, onlyAutomation)).not.toBeNull()
    expect(await since(db, closed)).toBeNull()
    expect(await since(db, old)).toBeNull()

    // Applying it again changes nothing.
    const before = await since(db, waiting)
    await applyMigration(db, M096)
    expect(await since(db, waiting)).toBe(before)
  })
})
