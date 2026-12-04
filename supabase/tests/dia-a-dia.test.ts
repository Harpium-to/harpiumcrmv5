// ============================================================
// Migration 095 — dia a dia (lote C).
//
// Tasks tied to a deal or a conversation of their own CRM only; the
// follow-ups Meu dia suggests; how long a deal may sit in a stage and
// why it was lost; each person's snooze/pin/unread of a conversation;
// a note that names a colleague.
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

  it("keeps each person's snooze, pin and unread mark to themselves, in the conversation's own CRM", async () => {
    // The CRM comes from the conversation, whatever the client sends.
    await asUser(
      w.db,
      U.bob,
      `INSERT INTO conversation_user_state (conversation_id, user_id, account_id, pinned_at)
       VALUES ($1, auth.uid(), $2, now())`,
      [convQuiet, w.D],
    )
    const [mine] = await asUser<{ account_id: string }>(
      w.db,
      U.bob,
      `SELECT account_id FROM conversation_user_state WHERE conversation_id = $1`,
      [convQuiet],
    )
    expect(mine.account_id).toBe(w.A)
    // Alice does not see Bob's; she cannot write one for him.
    expect(await asUser(w.db, U.alice, `SELECT 1 FROM conversation_user_state`)).toEqual([])
    expect(
      await errorCode(
        asUser(
          w.db,
          U.alice,
          `INSERT INTO conversation_user_state (conversation_id, user_id, account_id) VALUES ($1, $2, $3)`,
          [convAnswered, U.bob, w.A],
        ),
      ),
    ).toBe('42501')
    // Dave, of another CRM, cannot mark A's conversations.
    expect(
      await errorCode(
        asUser(
          w.db,
          U.dave,
          `INSERT INTO conversation_user_state (conversation_id, user_id, account_id) VALUES ($1, auth.uid(), $2)`,
          [convQuiet, w.D],
        ),
      ),
    ).toBe('42501')
  })

  it('ends a snooze when the customer writes, and tells the person once when it runs out', async () => {
    const snooze = (conv: string, interval: string) =>
      asUser(
        w.db,
        U.bob,
        `INSERT INTO conversation_user_state (conversation_id, user_id, account_id, snoozed_until)
         VALUES ($1, auth.uid(), $2, now() + $3::interval)
         ON CONFLICT (conversation_id, user_id) DO UPDATE SET snoozed_until = EXCLUDED.snoozed_until`,
        [conv, w.A, interval],
      )
    const snoozedUntil = async (conv: string) =>
      (
        await sql<{ snoozed_until: string | null }>(
          w.db,
          `SELECT snoozed_until FROM conversation_user_state WHERE conversation_id = $1 AND user_id = $2`,
          [conv, U.bob],
        )
      )[0]?.snoozed_until ?? null

    await snooze(convAnswered, '1 day')
    expect(await snoozedUntil(convAnswered)).not.toBeNull()
    await message(convAnswered, 'agent', 0, 'Te respondo amanhã')
    expect(await snoozedUntil(convAnswered)).not.toBeNull()
    await message(convAnswered, 'customer', 0, 'Oi de novo')
    expect(await snoozedUntil(convAnswered)).toBeNull()

    // Ran out an hour ago: one notification for Bob, then nothing.
    await snooze(convQuiet, '-1 hour')
    const emit = async () =>
      (await sql<{ n: number }>(w.db, `SELECT emit_snooze_returns() AS n`))[0].n
    expect(await emit()).toBe(1)
    expect(await emit()).toBe(0)
    const sent = await sql<{ user_id: string; type: string; conversation_id: string }>(
      w.db,
      `SELECT user_id, type, conversation_id FROM notifications WHERE type = 'snooze_ended'`,
    )
    expect(sent).toEqual([{ user_id: U.bob, type: 'snooze_ended', conversation_id: convQuiet }])
    // Snoozed again: it may tell again.
    await snooze(convQuiet, '-1 minute')
    expect(await emit()).toBe(1)

    const [grants] = await sql<{ authenticated: boolean }>(
      w.db,
      `SELECT has_function_privilege('authenticated', 'emit_snooze_returns(integer)', 'EXECUTE') AS authenticated`,
    )
    expect(grants.authenticated).toBe(false)
  })

  it('notifies the colleagues a note names — on the team, never the author', async () => {
    await asUser(
      w.db,
      U.bob,
      `INSERT INTO contact_notes (account_id, contact_id, user_id, note_text, mentions)
       VALUES ($1, $2, auth.uid(), 'Alice, ela pediu desconto', ARRAY[$3, $4, $5]::uuid[])`,
      [w.A, ana, U.alice, U.bob, U.dave],
    )
    const sent = await sql<{ user_id: string; actor_user_id: string; conversation_id: string | null; body: string }>(
      w.db,
      `SELECT user_id, actor_user_id, conversation_id, body FROM notifications WHERE type = 'mention'`,
    )
    expect(sent).toEqual([
      { user_id: U.alice, actor_user_id: U.bob, conversation_id: convQuiet, body: 'Alice, ela pediu desconto' },
    ])
  })

  // ---------------------------------------------------------------
  // C6 — Contatos
  // ---------------------------------------------------------------

  const contactIn = async (name: string, phone: string, extra: { email?: string; source?: string } = {}) =>
    (
      await sql<{ id: string }>(
        w.db,
        `INSERT INTO contacts (user_id, account_id, phone, name, email, source)
         VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
        [U.alice, w.A, phone, name, extra.email ?? null, extra.source ?? null],
      )
    )[0].id

  it('filters the contacts by origin, temperature, who answers and silence — inside the CRM', async () => {
    const quiz = await contactIn('Lia Quiz', '5511900000021', { source: 'Quiz planejados' })
    await sql(w.db, `UPDATE contacts SET temperature = 'hot' WHERE id = $1`, [quiz])
    await sql(w.db, `UPDATE conversations SET last_message_at = now() - interval '40 days' WHERE id = $1`, [convQuiet])
    await sql(w.db, `UPDATE conversations SET last_message_at = now() WHERE id IN ($1, $2)`, [convAnswered, convRecent])

    const names = async (user: string, args: string) =>
      (
        await asUser<{ name: string }>(
          w.db,
          user,
          `SELECT (contact).name AS name FROM filter_contacts(${args}) ORDER BY 1`,
        )
      ).map((r) => r.name)

    expect(await names(U.bob, `p_source => 'Quiz planejados'`)).toEqual(['Lia Quiz'])
    expect(await names(U.bob, `p_temperature => 'hot'`)).toEqual(['Lia Quiz'])
    expect(await names(U.bob, `p_owner => '${U.bob}'`)).toEqual(['Ana', 'Bia', 'Caio'])
    // Nobody answers: no conversation, or one with nobody on it.
    expect(await names(U.bob, `p_owner => 'none'`)).not.toContain('Ana')
    expect(await names(U.bob, `p_owner => 'none'`)).toContain('Lia Quiz')
    // 30 days quiet: Ana's last message was 40 days ago; Lia was just created.
    expect(await names(U.bob, `p_quiet_days => 30, p_owner => '${U.bob}'`)).toEqual(['Ana'])
    expect(await names(U.bob, `p_quiet_days => 30, p_source => 'Quiz planejados'`)).toEqual([])
    // Another CRM's member sees none of it.
    expect(await names(U.dave, `p_owner => '${U.bob}'`)).toEqual([])

    const total = await asUser<{ total_count: number }>(
      w.db,
      U.carol,
      `SELECT total_count FROM filter_contacts(p_owner => $1, p_limit => 1)`,
      [U.bob],
    )
    expect(total).toEqual([{ total_count: 3 }])

    const sources = await asUser<{ source: string; total: number }>(w.db, U.carol, `SELECT * FROM contact_sources()`)
    expect(sources).toEqual([{ source: 'Quiz planejados', total: 1 }])
  })

  it('saves a segment for the team; a viewer or another CRM cannot write one', async () => {
    const save = (user: string, name: string) =>
      asUser(
        w.db,
        user,
        `INSERT INTO contact_segments (account_id, name, filters) VALUES ($1, $2, '{"temperature":"hot"}') RETURNING id`,
        [w.A, name],
      )
    expect(await save(U.bob, 'Quentes')).toHaveLength(1)
    expect(await errorCode(save(U.bob, ' quentes '))).toBe('23505')
    expect(await errorCode(save(U.carol, 'Da Carol'))).toBe('42501')
    expect(await errorCode(save(U.dave, 'Do Dave'))).toBe('42501')
    const seen = async (user: string) =>
      (await asUser<{ name: string }>(w.db, user, `SELECT name FROM contact_segments`)).map((r) => r.name)
    expect(await seen(U.carol)).toEqual(['Quentes'])
    expect(await seen(U.dave)).toEqual([])
  })

  it('finds the same person written twice — phone with or without 55, email, full name', async () => {
    await contactIn('Rui Lima', '11987650001')
    await contactIn('Rui Lima', '5511987650001')
    await contactIn('Teo', '5511900000031', { email: 'teo@x.com' })
    await contactIn('Teodoro', '5511900000032', { email: ' TEO@x.com' })
    const groups = await asUser<{ reason: string; n: number }>(
      w.db,
      U.bob,
      `SELECT reason, cardinality(contact_ids) AS n FROM find_duplicate_contacts() ORDER BY reason`,
    )
    // Rui's pair shows once (phone), not again for the name.
    expect(groups).toEqual([
      { reason: 'email', n: 2 },
      { reason: 'phone', n: 2 },
    ])
    expect(await asUser(w.db, U.dave, `SELECT * FROM find_duplicate_contacts()`)).toEqual([])
  })

  it('merges two contacts: one conversation, every tag, task and deal, nothing lost', async () => {
    const keep = await contactIn('Gil', '5511900000041')
    const drop = await contactIn('Gil Souza', '5511900000042', { email: 'gil@x.com' })
    const convKeep = await conversation(U.bob, keep)
    const convDrop = await conversation(null, drop)
    await message(convKeep, 'customer', 5, 'Oi, sou o Gil')
    await message(convDrop, 'customer', 1, 'Oi de novo, outro número')
    await sql(w.db, `UPDATE conversations SET unread_count = 2 WHERE id = $1`, [convKeep])
    await sql(w.db, `UPDATE conversations SET unread_count = 1 WHERE id = $1`, [convDrop])

    const tag = async (name: string) =>
      (
        await sql<{ id: string }>(
          w.db,
          `INSERT INTO tags (user_id, account_id, name) VALUES ($1, $2, $3) RETURNING id`,
          [U.alice, w.A, name],
        )
      )[0].id
    const vip = await tag('VIP')
    const novo = await tag('Novo')
    await sql(w.db, `INSERT INTO contact_tags (contact_id, tag_id) VALUES ($1, $3), ($2, $3), ($2, $4)`, [
      keep,
      drop,
      vip,
      novo,
    ])
    await sql(
      w.db,
      `INSERT INTO contact_tasks (account_id, contact_id, title, conversation_id) VALUES ($1, $2, 'Retornar', $3)`,
      [w.A, drop, convDrop],
    )
    // Bob pinned both conversations: his pin of the kept one stays.
    await asUser(
      w.db,
      U.bob,
      `INSERT INTO conversation_user_state (conversation_id, user_id, pinned_at) VALUES ($1, auth.uid(), now()), ($2, auth.uid(), now())`,
      [convKeep, convDrop],
    )

    // A viewer, or someone from another CRM, cannot.
    const merge = (user: string) =>
      asUser<{ r: { ok: boolean; merged_conversation: boolean } }>(
        w.db,
        user,
        `SELECT merge_contacts($1, $2) AS r`,
        [keep, drop],
      )
    expect(await errorCode(merge(U.carol))).toBe('42501')
    expect(await errorCode(merge(U.dave))).toBe('42501')
    expect(await errorCode(asUser(w.db, U.bob, `SELECT merge_contacts($1, $1)`, [keep]))).toBe('22023')

    const [{ r }] = await merge(U.bob)
    expect(r).toMatchObject({ ok: true, merged_conversation: true })

    const one = <T>(q: string, params: unknown[] = []) => sql<T>(w.db, q, params)
    expect(await one(`SELECT 1 FROM contacts WHERE id = $1`, [drop])).toEqual([])
    expect(await one(`SELECT 1 FROM conversations WHERE id = $1`, [convDrop])).toEqual([])
    const [c] = await one<{ name: string; email: string }>(`SELECT name, email FROM contacts WHERE id = $1`, [keep])
    expect(c).toEqual({ name: 'Gil', email: 'gil@x.com' })
    const msgs = await one<{ content_text: string }>(
      `SELECT content_text FROM messages WHERE conversation_id = $1 ORDER BY created_at`,
      [convKeep],
    )
    expect(msgs.map((m) => m.content_text)).toEqual(['Oi, sou o Gil', 'Oi de novo, outro número'])
    const [conv] = await one<{ unread_count: number; assigned_agent_id: string; last_message_text: string }>(
      `SELECT unread_count, assigned_agent_id, last_message_text FROM conversations WHERE id = $1`,
      [convKeep],
    )
    expect(conv).toEqual({ unread_count: 3, assigned_agent_id: U.bob, last_message_text: 'Oi de novo, outro número' })
    const tags = await one<{ name: string }>(
      `SELECT t.name FROM contact_tags ct JOIN tags t ON t.id = ct.tag_id WHERE ct.contact_id = $1 ORDER BY 1`,
      [keep],
    )
    expect(tags.map((t) => t.name)).toEqual(['Novo', 'VIP'])
    const tasks = await one<{ contact_id: string; conversation_id: string }>(
      `SELECT contact_id, conversation_id FROM contact_tasks WHERE title = 'Retornar'`,
    )
    expect(tasks).toEqual([{ contact_id: keep, conversation_id: convKeep }])
    const pins = await one<{ conversation_id: string }>(
      `SELECT conversation_id FROM conversation_user_state WHERE user_id = $1 AND conversation_id IN ($2, $3)`,
      [U.bob, convKeep, convDrop],
    )
    expect(pins).toEqual([{ conversation_id: convKeep }])
    const notes = await one<{ note_text: string; user_id: string }>(
      `SELECT note_text, user_id FROM contact_notes WHERE contact_id = $1`,
      [keep],
    )
    expect(notes).toEqual([
      { note_text: 'Contato juntado com este: Gil Souza · 5511900000042 · gil@x.com', user_id: U.bob },
    ])
  })

  it('lists for the scheduler only recent customer audio of CRMs that turned it on, and bills it as transcription', async () => {
    const conv = await conversation(null, await contactIn('Ivo', '5511900000051'))
    const audio = async (sender: 'customer' | 'agent', hoursAgo: number) =>
      (
        await sql<{ id: string }>(
          w.db,
          `INSERT INTO messages (conversation_id, sender_type, content_type, media_url, created_at)
           VALUES ($1, $2, 'audio', '/api/whatsapp/media/123', now() - make_interval(hours => $3)) RETURNING id`,
          [conv, sender, hoursAgo],
        )
      )[0].id
    const fresh = await audio('customer', 1)
    await audio('customer', 30) // too old
    await audio('agent', 1) // the team's own audio
    await sql(
      w.db,
      `INSERT INTO ai_configs (account_id, provider, model, api_key, is_active)
       VALUES ($1, 'openai', 'gpt', 'enc', TRUE)
       ON CONFLICT (account_id) DO NOTHING`,
      [w.A],
    )

    const pending = async () => {
      await w.db.exec('SET ROLE service_role')
      try {
        return (await w.db.query<{ message_id: string; account_id: string }>(
          `SELECT * FROM pending_auto_transcriptions(10)`,
        )).rows
      } finally {
        await w.db.exec('RESET ROLE')
      }
    }
    // Off by default: nothing to do.
    expect(await pending()).toEqual([])
    await sql(w.db, `UPDATE ai_configs SET auto_transcribe = TRUE WHERE account_id = $1`, [w.A])
    expect(await pending()).toEqual([{ message_id: fresh, account_id: w.A }])
    // Tried once (even if it failed): never again.
    await sql(w.db, `UPDATE messages SET transcript_at = now(), transcript_error = 'x' WHERE id = $1`, [fresh])
    expect(await pending()).toEqual([])

    // Only the scheduler may ask.
    expect(await errorCode(asUser(w.db, U.alice, `SELECT * FROM pending_auto_transcriptions(10)`))).toBe('42501')

    // The cost goes to Custos as "Áudio em texto".
    await sql(
      w.db,
      `INSERT INTO ai_usage_log (account_id, conversation_id, mode, source, provider, model, prompt_tokens, completion_tokens, total_tokens)
       VALUES ($1, $2, 'draft', 'transcription', 'openai', 'gpt-4o-mini-transcribe', 100, 20, 120)`,
      [w.A, conv],
    )
    expect(
      await errorCode(
        sql(w.db, `UPDATE messages SET transcript = repeat('a', 20001) WHERE id = $1`, [fresh]),
      ),
    ).toBe('23514')
  })
})
