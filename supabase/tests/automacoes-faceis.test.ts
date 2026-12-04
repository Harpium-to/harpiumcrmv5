// ============================================================
// Migration 093 — automações fáceis.
//
// The event queue fills only when the CRM has an automation for the
// event (and never from an import); the look-back finders return each
// silence / stuck deal / date once, and only what happened after the
// automation was switched on; the CRM's suggestions and an
// automation's results are counted from what is in the database.
// ============================================================

import { beforeAll, describe, expect, it } from 'vitest'

import { asUser, errorCode, sql } from './harness'
import { buildWorld, U, type World } from './world'

describe('093 — automações fáceis', () => {
  let w: World
  let ana: string
  let pipeline: string
  let stageA: string
  let stageB: string

  const automation = async (trigger: string, config: Record<string, unknown> = {}, active = true) => {
    const [{ id }] = await sql<{ id: string }>(
      w.db,
      `INSERT INTO automations (user_id, account_id, name, trigger_type, trigger_config, is_active)
       VALUES ($1, $2, $3, $3, $4::jsonb, $5) RETURNING id`,
      [U.alice, w.A, trigger, JSON.stringify(config), active],
    )
    return id
  }

  const events = (trigger: string) =>
    sql<{ contact_id: string; context: Record<string, unknown> }>(
      w.db,
      `SELECT contact_id, context FROM automation_events WHERE account_id = $1 AND trigger_type = $2 ORDER BY created_at`,
      [w.A, trigger],
    )

  const newContact = async (name: string, phone: string) => {
    const [{ id }] = await sql<{ id: string }>(
      w.db,
      `INSERT INTO contacts (user_id, account_id, phone, name) VALUES ($1, $2, $3, $4) RETURNING id`,
      [U.alice, w.A, phone, name],
    )
    return id
  }

  const conversation = async (contact: string) => {
    const [{ id }] = await sql<{ id: string }>(
      w.db,
      `INSERT INTO conversations (user_id, account_id, contact_id, status, last_message_at)
       VALUES ($1, $2, $3, 'open', now()) RETURNING id`,
      [U.alice, w.A, contact],
    )
    return id
  }

  const message = (conv: string, sender: string, ago: string, text = 'oi') =>
    sql(
      w.db,
      `INSERT INTO messages (conversation_id, sender_type, content_type, content_text, created_at)
       VALUES ($1, $2, 'text', $4, now() - $3::interval)`,
      [conv, sender, ago, text],
    )

  beforeAll(async () => {
    w = await buildWorld()
    ana = (
      await sql<{ id: string }>(w.db, `SELECT id FROM contacts WHERE account_id = $1 AND name = 'Ana'`, [w.A])
    )[0].id
    ;[{ id: pipeline }] = await sql<{ id: string }>(
      w.db,
      `INSERT INTO pipelines (user_id, account_id, name) VALUES ($1, $2, 'Vendas') RETURNING id`,
      [U.alice, w.A],
    )
    ;[{ id: stageA }] = await sql<{ id: string }>(
      w.db,
      `INSERT INTO pipeline_stages (pipeline_id, name, position) VALUES ($1, 'Orçamento', 1) RETURNING id`,
      [pipeline],
    )
    ;[{ id: stageB }] = await sql<{ id: string }>(
      w.db,
      `INSERT INTO pipeline_stages (pipeline_id, name, position) VALUES ($1, 'Fechamento', 2) RETURNING id`,
      [pipeline],
    )
  })

  it('stamps when an automation is switched on, and again after a pause', async () => {
    const id = await automation('tag_added', {}, false)
    const read = async () =>
      (await sql<{ at: string | null }>(w.db, 'SELECT activated_at AS at FROM automations WHERE id = $1', [id]))[0].at
    expect(await read()).toBeNull()
    await sql(w.db, 'UPDATE automations SET is_active = true WHERE id = $1', [id])
    const first = await read()
    expect(first).not.toBeNull()
    await sql(w.db, `UPDATE automations SET activated_at = now() - interval '3 days' WHERE id = $1`, [id])
    await sql(w.db, 'UPDATE automations SET is_active = false WHERE id = $1', [id])
    await sql(w.db, 'UPDATE automations SET is_active = true WHERE id = $1', [id])
    expect(new Date((await read())!).getTime()).toBeGreaterThan(Date.now() - 60_000)
    await sql(w.db, 'DELETE FROM automations WHERE id = $1', [id])
  })

  it('queues "etiqueta adicionada" only when an automation waits for it, and never from an import', async () => {
    const [{ id: tag }] = await sql<{ id: string }>(
      w.db,
      `INSERT INTO tags (user_id, account_id, name) VALUES ($1, $2, 'Quente') RETURNING id`,
      [U.alice, w.A],
    )
    await sql(w.db, 'INSERT INTO contact_tags (contact_id, tag_id) VALUES ($1, $2)', [ana, tag])
    expect(await events('tag_added')).toHaveLength(0)
    await sql(w.db, 'DELETE FROM contact_tags WHERE contact_id = $1', [ana])

    const auto = await automation('tag_added', { tag_id: tag })
    // A teammate adding it from the browser (RLS session) counts.
    await asUser(w.db, U.bob, 'INSERT INTO contact_tags (contact_id, tag_id) VALUES ($1, $2)', [ana, tag])
    const queued = await events('tag_added')
    expect(queued).toHaveLength(1)
    expect(queued[0].contact_id).toBe(ana)
    expect(queued[0].context.tag_id).toBe(tag)

    const bia = await newContact('Bia', '5511900000301')
    await sql(w.db, `INSERT INTO contact_tags (contact_id, tag_id, via) VALUES ($1, $2, 'import')`, [bia, tag])
    expect(await events('tag_added')).toHaveLength(1)
    await sql(w.db, 'DELETE FROM automations WHERE id = $1', [auto])
  })

  it('the queue is the scheduler’s: nobody reads or writes it from a session', async () => {
    expect(await errorCode(asUser(w.db, U.alice, 'SELECT * FROM automation_events'))).toBe('42501')
    expect(
      await errorCode(
        asUser(w.db, U.alice, `SELECT automation_enqueue($1, 'tag_added', NULL, '{}'::jsonb)`, [w.A]),
      ),
    ).toBe('42501')
  })

  it('queues a deal entering a stage, being won and being lost; keeps when it reached its stage', async () => {
    await automation('deal_stage_entered', { stage_id: stageB })
    await automation('deal_won')
    await automation('deal_lost')
    const [{ id: deal, stage_changed_at: born }] = await sql<{ id: string; stage_changed_at: string }>(
      w.db,
      `INSERT INTO deals (user_id, account_id, pipeline_id, stage_id, contact_id, title)
       VALUES ($1, $2, $3, $4, $5, 'Cozinha') RETURNING id, stage_changed_at`,
      [U.alice, w.A, pipeline, stageA, ana],
    )
    expect(born).not.toBeNull()
    await sql(w.db, `UPDATE deals SET stage_changed_at = now() - interval '9 days' WHERE id = $1`, [deal])
    await sql(w.db, `UPDATE deals SET title = 'Cozinha planejada' WHERE id = $1`, [deal])
    const kept = (await sql<{ at: string }>(w.db, 'SELECT stage_changed_at AS at FROM deals WHERE id = $1', [deal]))[0].at
    expect(new Date(kept).getTime()).toBeLessThan(Date.now() - 8 * 86_400_000)

    await sql(w.db, 'UPDATE deals SET stage_id = $2 WHERE id = $1', [deal, stageB])
    const moved = (await sql<{ at: string }>(w.db, 'SELECT stage_changed_at AS at FROM deals WHERE id = $1', [deal]))[0].at
    expect(new Date(moved).getTime()).toBeGreaterThan(Date.now() - 60_000)

    const entered = await events('deal_stage_entered')
    expect(entered.map((e) => e.context.stage_id)).toEqual([stageA, stageB])

    await sql(w.db, `UPDATE deals SET status = 'won' WHERE id = $1`, [deal])
    expect(await events('deal_won')).toHaveLength(1)
    await sql(w.db, `UPDATE deals SET status = 'lost' WHERE id = $1`, [deal])
    expect(await events('deal_lost')).toHaveLength(1)
    await sql(w.db, `DELETE FROM automations WHERE account_id = $1`, [w.A])
  })

  it('queues an appointment booked (once per series) and a missed one, and a conversation closed', async () => {
    await automation('appointment_booked')
    await automation('appointment_no_show')
    await automation('conversation_closed')
    const [{ id: cal }] = await sql<{ id: string }>(
      w.db,
      `INSERT INTO calendars (account_id, name) VALUES ($1, 'Consultório') RETURNING id`,
      [w.A],
    )
    const [{ id: ev }] = await sql<{ id: string }>(
      w.db,
      `INSERT INTO calendar_events (account_id, calendar_id, contact_id, starts_at, ends_at)
       VALUES ($1, $2, $3, now() + interval '1 day', now() + interval '1 day 1 hour') RETURNING id`,
      [w.A, cal, ana],
    )
    // A reservation waiting for an OK is not booked yet.
    await sql(
      w.db,
      `INSERT INTO calendar_events (account_id, calendar_id, contact_id, starts_at, ends_at, status)
       VALUES ($1, $2, $3, now() + interval '2 days', now() + interval '2 days 1 hour', 'pending')`,
      [w.A, cal, ana],
    )
    expect(await events('appointment_booked')).toHaveLength(1)
    await sql(w.db, `UPDATE calendar_events SET status = 'scheduled' WHERE status = 'pending' AND calendar_id = $1`, [cal])
    expect(await events('appointment_booked')).toHaveLength(2)

    await sql(w.db, `UPDATE calendar_events SET status = 'no_show' WHERE id = $1`, [ev])
    const missed = await events('appointment_no_show')
    expect(missed).toHaveLength(1)
    expect(missed[0].context.event_id).toBe(ev)

    const conv = await conversation(ana)
    await sql(w.db, `UPDATE conversations SET status = 'closed' WHERE id = $1`, [conv])
    await sql(w.db, `UPDATE conversations SET status = 'closed' WHERE id = $1`, [conv])
    expect(await events('conversation_closed')).toHaveLength(1)
    await sql(w.db, `DELETE FROM automations WHERE account_id = $1`, [w.A])
  })

  it('finds each silence once, after the automation was switched on, and never an opted-out contact', async () => {
    const auto = await automation('customer_silent', { amount: 2, unit: 'days' })
    await sql(w.db, `UPDATE automations SET activated_at = now() - interval '5 days' WHERE id = $1`, [auto])

    const caio = await newContact('Caio', '5511900000302')
    const dani = await newContact('Dani', '5511900000303')
    const edu = await newContact('Edu', '5511900000304')
    const fabi = await newContact('Fabi', '5511900000305')
    const silent = await conversation(caio) // we answered 3 days ago, nothing since
    await message(silent, 'customer', '4 days', 'quanto custa?')
    await message(silent, 'agent', '3 days', 'R$ 900')
    const replied = await conversation(dani) // the customer wrote last
    await message(replied, 'agent', '3 days')
    await message(replied, 'customer', '2 days 12 hours')
    const tooSoon = await conversation(edu) // only 1 day of silence
    await message(tooSoon, 'agent', '1 day')
    const optedOut = await conversation(fabi)
    await message(optedOut, 'agent', '3 days')
    await sql(w.db, 'UPDATE contacts SET opted_out_at = now() WHERE id = $1', [fabi])

    const found = await sql<{ conversation_id: string; silence_key: string }>(
      w.db,
      'SELECT * FROM automation_silent_conversations($1)',
      [auto],
    )
    expect(found.map((f) => f.conversation_id)).toEqual([silent])

    // Marked: not again — not even after our own follow-up goes out.
    await sql(
      w.db,
      'INSERT INTO automation_fired_marks (automation_id, subject_id, mark) VALUES ($1, $2, $3)',
      [auto, silent, found[0].silence_key],
    )
    await message(silent, 'bot', '2 days 1 hour', 'Ficou alguma dúvida?')
    expect(await sql(w.db, 'SELECT * FROM automation_silent_conversations($1)', [auto])).toHaveLength(0)

    // The customer writes again and goes quiet again: a new silence.
    await message(silent, 'customer', '2 days 30 minutes')
    await message(silent, 'agent', '2 days 20 minutes')
    expect(
      (await sql<{ conversation_id: string }>(w.db, 'SELECT * FROM automation_silent_conversations($1)', [auto])).map(
        (f) => f.conversation_id,
      ),
    ).toEqual([silent])

    // A silence that crossed its 2 days before the switch-on is left alone.
    await sql(w.db, `UPDATE automations SET activated_at = now() WHERE id = $1`, [auto])
    expect(await sql(w.db, 'SELECT * FROM automation_silent_conversations($1)', [auto])).toHaveLength(0)
    await sql(w.db, 'DELETE FROM automations WHERE id = $1', [auto])
  })

  it('filters the silence by tag and by stage', async () => {
    const [{ id: tag }] = await sql<{ id: string }>(
      w.db,
      `INSERT INTO tags (user_id, account_id, name) VALUES ($1, $2, 'Orçamento enviado') RETURNING id`,
      [U.alice, w.A],
    )
    const gil = await newContact('Gil', '5511900000306')
    const conv = await conversation(gil)
    await message(conv, 'agent', '3 days')
    const byTag = await automation('customer_silent', { amount: 1, unit: 'days', tag_ids: [tag] })
    const byStage = await automation('customer_silent', { amount: 1, unit: 'days', stage_ids: [stageA] })
    await sql(w.db, `UPDATE automations SET activated_at = now() - interval '5 days' WHERE id IN ($1, $2)`, [byTag, byStage])
    const count = async (id: string) =>
      (await sql<{ contact_id: string }>(w.db, 'SELECT * FROM automation_silent_conversations($1)', [id])).filter(
        (r) => r.contact_id === gil,
      ).length
    expect(await count(byTag)).toBe(0)
    expect(await count(byStage)).toBe(0)
    await sql(w.db, 'INSERT INTO contact_tags (contact_id, tag_id) VALUES ($1, $2)', [gil, tag])
    await sql(
      w.db,
      `INSERT INTO deals (user_id, account_id, pipeline_id, stage_id, contact_id, title) VALUES ($1, $2, $3, $4, $5, 'Gil')`,
      [U.alice, w.A, pipeline, stageA, gil],
    )
    expect(await count(byTag)).toBe(1)
    expect(await count(byStage)).toBe(1)
    await sql(w.db, `DELETE FROM automations WHERE account_id = $1`, [w.A])
  })

  it('finds a deal stuck in its stage once per arrival in it', async () => {
    const auto = await automation('deal_stuck', { stage_id: stageA, amount: 7, unit: 'days' })
    await sql(w.db, `UPDATE automations SET activated_at = now() - interval '3 days' WHERE id = $1`, [auto])
    const hugo = await newContact('Hugo', '5511900000307')
    const [{ id: deal }] = await sql<{ id: string }>(
      w.db,
      `INSERT INTO deals (user_id, account_id, pipeline_id, stage_id, contact_id, title, stage_changed_at)
       VALUES ($1, $2, $3, $4, $5, 'Hugo', now() - interval '8 days') RETURNING id`,
      [U.alice, w.A, pipeline, stageA, hugo],
    )
    const stuck = await sql<{ deal_id: string; stage_changed_at: string }>(
      w.db,
      'SELECT * FROM automation_stuck_deals($1)',
      [auto],
    )
    expect(stuck.map((s) => s.deal_id)).toContain(deal)
    const row = stuck.find((s) => s.deal_id === deal)!
    await sql(w.db, 'INSERT INTO automation_fired_marks (automation_id, subject_id, mark) VALUES ($1, $2, $3)', [
      auto,
      deal,
      row.stage_changed_at,
    ])
    expect((await sql<{ deal_id: string }>(w.db, 'SELECT * FROM automation_stuck_deals($1)', [auto])).map((s) => s.deal_id)).not.toContain(deal)
    await sql(w.db, 'DELETE FROM automations WHERE id = $1', [auto])
  })

  it('finds the dates that came: days after a sale, and a birthday every year', async () => {
    const ivo = await newContact('Ivo', '5511900000308')
    await sql(
      w.db,
      `INSERT INTO deals (user_id, account_id, pipeline_id, stage_id, contact_id, title, status, closed_at)
       VALUES ($1, $2, $3, $4, $5, 'Ivo', 'won', now() - interval '30 days')`,
      [U.alice, w.A, pipeline, stageB, ivo],
    )
    const afterSale = await automation('date_reached', { source: 'deal_won', days: 30 })
    const due = await sql<{ contact_id: string }>(w.db, 'SELECT * FROM automation_dates_due($1)', [afterSale])
    expect(due.map((d) => d.contact_id)).toEqual([ivo])

    const [{ id: field }] = await sql<{ id: string }>(
      w.db,
      `INSERT INTO custom_fields (user_id, account_id, field_name) VALUES ($1, $2, 'Aniversário') RETURNING id`,
      [U.alice, w.A],
    )
    const [{ today }] = await sql<{ today: string }>(
      w.db,
      `SELECT to_char((now() AT TIME ZONE 'America/Sao_Paulo')::date, 'DD/MM') AS today`,
    )
    await sql(w.db, 'INSERT INTO contact_custom_values (contact_id, custom_field_id, value) VALUES ($1, $2, $3)', [
      ivo,
      field,
      `${today}/1990`,
    ])
    const birthday = await automation('date_reached', { source: 'contact_field', field_id: field, days: 0, yearly: true })
    expect((await sql<{ contact_id: string }>(w.db, 'SELECT * FROM automation_dates_due($1)', [birthday])).map((d) => d.contact_id)).toEqual([ivo])
    const once = await automation('date_reached', { source: 'contact_field', field_id: field, days: 0 })
    expect(await sql(w.db, 'SELECT * FROM automation_dates_due($1)', [once])).toHaveLength(0)
    await sql(w.db, `DELETE FROM automations WHERE account_id = $1`, [w.A])
  })

  it('reads dates written the Brazilian way, the ISO way, or not at all', async () => {
    const parse = async (s: string) =>
      (await sql<{ d: string | null }>(w.db, 'SELECT automation_parse_date($1)::text AS d', [s]))[0].d
    expect(await parse('14/03/1990')).toBe('1990-03-14')
    expect(await parse('1990-03-14')).toBe('1990-03-14')
    expect(await parse('14/03')).toBe('2000-03-14')
    expect(await parse('31/02/1990')).toBeNull()
    expect(await parse('amanhã')).toBeNull()
  })

  it('suggests a follow-up when customers went quiet after our message', async () => {
    const before = await sql<{ kind: string; amount: number }>(w.db, 'SELECT * FROM automation_detect_suggestions($1)', [w.A])
    const names = ['Jó', 'Kai', 'Lia', 'Max', 'Noa', 'Oto']
    for (const [i, name] of names.entries()) {
      const c = await newContact(name, `55119000004${i}0`)
      const conv = await conversation(c)
      await message(conv, 'customer', '5 days')
      await message(conv, 'agent', '4 days', 'Segue o orçamento, qualquer dúvida estou aqui!')
    }
    const after = await sql<{ kind: string; amount: number }>(w.db, 'SELECT * FROM automation_detect_suggestions($1)', [w.A])
    const followUp = after.find((s) => s.kind === 'follow_up')
    expect(followUp?.amount).toBeGreaterThanOrEqual(names.length)
    expect(before.find((s) => s.kind === 'follow_up')?.amount ?? 0).toBeLessThan(followUp!.amount)

    // A CRM that already has one active is not told again.
    await automation('customer_silent', { amount: 2, unit: 'days' })
    expect(
      (await sql<{ kind: string }>(w.db, 'SELECT * FROM automation_detect_suggestions($1)', [w.A])).some(
        (s) => s.kind === 'follow_up',
      ),
    ).toBe(false)
    await sql(w.db, `DELETE FROM automations WHERE account_id = $1`, [w.A])
  })

  it('suggests a quick reply for the same message typed by hand again and again', async () => {
    const text = 'Nosso horário é de segunda a sexta, das 9h às 18h. Posso ajudar em algo mais?'
    const c = await newContact('Pia', '5511900000501')
    const conv = await conversation(c)
    for (let i = 0; i < 8; i++) await message(conv, 'agent', `${i + 1} hours`, i % 2 ? text : `  ${text.toUpperCase()} `)
    const s = (await sql<{ kind: string; amount: number; details: { text: string } }>(
      w.db,
      'SELECT * FROM automation_detect_suggestions($1)',
      [w.A],
    )).find((r) => r.kind === 'quick_reply')
    expect(s?.amount).toBe(8)
  })

  it('counts what an automation achieved, for members of its CRM only', async () => {
    const auto = await automation('customer_silent', { amount: 1, unit: 'days' })
    const quim = await newContact('Quim', '5511900000601')
    const conv = await conversation(quim)
    const steps = JSON.stringify([
      { step_type: 'send_message', status: 'success', detail: 'sent' },
      { step_type: 'wait', status: 'success', detail: 'aguardando' },
      { step_type: 'send_message', status: 'success', detail: 'pulado: fora do horário' },
    ])
    await sql(
      w.db,
      `INSERT INTO automation_logs (automation_id, account_id, user_id, contact_id, trigger_event, steps_executed, status, created_at)
       VALUES ($1, $2, $3, $4, 'customer_silent', $5::jsonb, 'partial', now() - interval '2 days'),
              ($1, $2, $3, $4, 'customer_silent', '[]'::jsonb, 'partial', now() - interval '1 day'),
              ($1, $2, $3, NULL, 'customer_silent', '[]'::jsonb, 'failed', now() - interval '1 day')`,
      [auto, w.A, U.alice, quim, steps],
    )
    await sql(w.db, `UPDATE automation_logs SET error_message = 'Parada: o cliente respondeu.' WHERE automation_id = $1 AND status = 'partial' AND steps_executed = '[]'::jsonb`, [auto])
    await message(conv, 'customer', '1 day 12 hours')

    const [mine] = await asUser<{ started: number; messages: number; replied: number; stopped: number; failed: number }>(
      w.db,
      U.bob,
      'SELECT * FROM automation_results($1)',
      [auto],
    )
    expect(mine).toEqual({ started: 3, messages: 1, replied: 1, stopped: 1, failed: 1 })
    const [theirs] = await asUser<{ started: number }>(w.db, U.dave, 'SELECT * FROM automation_results($1)', [auto])
    expect(theirs.started).toBe(0)
  })

  it('accepts the "automacao" notification and keeps the older types', async () => {
    await sql(
      w.db,
      `INSERT INTO notifications (account_id, user_id, type, title) VALUES ($1, $2, 'automacao', 'Avise o vendedor'),
                                                                         ($1, $2, 'radar', 'Radar')`,
      [w.A, U.alice],
    )
    expect(
      await errorCode(
        sql(w.db, `INSERT INTO notifications (account_id, user_id, type, title) VALUES ($1, $2, 'xyz', 'x')`, [w.A, U.alice]),
      ),
    ).toBe('23514')
  })

  it('shows suggestions to the CRM’s members and lets none of them write one directly', async () => {
    await sql(w.db, `INSERT INTO automation_suggestions (account_id, kind, amount) VALUES ($1, 'follow_up', 9)`, [w.A])
    expect(await asUser(w.db, U.carol, 'SELECT kind FROM automation_suggestions')).toHaveLength(1)
    expect(await asUser(w.db, U.dave, 'SELECT kind FROM automation_suggestions')).toHaveLength(0)
    expect(
      await errorCode(asUser(w.db, U.alice, `UPDATE automation_suggestions SET status = 'never'`)),
    ).toBe('42501')
    // One card per kind on screen.
    expect(
      await errorCode(sql(w.db, `INSERT INTO automation_suggestions (account_id, kind) VALUES ($1, 'follow_up')`, [w.A])),
    ).toBe('23505')
  })
})
