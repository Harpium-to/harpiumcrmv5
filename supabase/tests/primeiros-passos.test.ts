// ============================================================
// Migration 083 — the first-steps list: its state, the signals it
// reads from a CRM, and new CRMs born in BRL.
// ============================================================

import { beforeAll, describe, expect, it } from 'vitest'

import { activeAccountOf, applyMigration, asUser, errorCode, signUp, sql } from './harness'
import { buildWorld, U, type World } from './world'

const M083 = '083_primeiros_passos.sql'

interface Signals {
  whatsapp_connected: boolean
  instagram_connected: boolean
  pipelines: number
  single_pipeline: { name: string; stages: string[] } | null
  deals_moved: boolean
  members: number
  pending_invites: number
  customer_message: boolean
  active_automations: number
  has_leads: boolean
  lead_source_on: boolean
  calendar_ready: boolean
  ai_ready: boolean
  quick_replies: number
  teams: number
}

async function signals(w: World, userId: string, accountId: string): Promise<Signals> {
  const rows = await asUser<{ s: Signals }>(
    w.db,
    userId,
    'SELECT account_setup_signals($1) AS s',
    [accountId],
  )
  return rows[0].s
}

describe('083 — first steps: signals', () => {
  let w: World
  beforeAll(async () => {
    w = await buildWorld()
  })

  it('runs twice', async () => {
    await applyMigration(w.db, M083)
  })

  it('an untouched CRM reads as nothing set up, except its people', async () => {
    const s = await signals(w, U.alice, w.A)
    expect(s).toEqual({
      whatsapp_connected: false,
      instagram_connected: false,
      pipelines: 0,
      single_pipeline: null,
      deals_moved: false,
      // Alice (owner), Bob, Carol and Mia.
      members: 4,
      pending_invites: 0,
      customer_message: false,
      active_automations: 0,
      has_leads: false,
      lead_source_on: false,
      calendar_ready: false,
      ai_ready: false,
      quick_replies: 0,
      teams: 0,
    })
  })

  it('every member of the CRM can read it, and nobody else', async () => {
    // Carol is a viewer: the list is not a secret inside the CRM.
    expect((await signals(w, U.carol, w.A)).members).toBe(4)
    // Dave owns another CRM; Otto is in none of them.
    expect(await errorCode(signals(w, U.dave, w.A))).toBe('42501')
    expect(await errorCode(signals(w, U.otto, w.A))).toBe('42501')
    expect(
      await errorCode(asUser(w.db, U.alice, 'SELECT account_setup_signals(NULL)')),
    ).toBe('42501')
  })

  it('WhatsApp counts by any of the three ways in', async () => {
    await sql(
      w.db,
      `INSERT INTO uazapi_config (account_id, webhook_token, enabled) VALUES ($1, 'wh-setup-a', FALSE)`,
      [w.A],
    )
    expect((await signals(w, U.alice, w.A)).whatsapp_connected).toBe(false)
    await sql(w.db, `UPDATE uazapi_config SET enabled = TRUE WHERE account_id = $1`, [w.A])
    expect((await signals(w, U.alice, w.A)).whatsapp_connected).toBe(true)

    // The official API, on Dave's CRM: connected is what counts.
    await sql(
      w.db,
      `INSERT INTO whatsapp_config (user_id, account_id, phone_number_id, access_token, status)
       VALUES ($1, $2, 'pn-setup-d', 'tok', 'disconnected')`,
      [U.dave, w.D],
    )
    expect((await signals(w, U.dave, w.D)).whatsapp_connected).toBe(false)
    await sql(w.db, `UPDATE whatsapp_config SET status = 'connected' WHERE account_id = $1`, [w.D])
    expect((await signals(w, U.dave, w.D)).whatsapp_connected).toBe(true)
  })

  it('one funnel comes back with its stages in order; more than one does not', async () => {
    const [{ id: pipe }] = await sql<{ id: string }>(
      w.db,
      `INSERT INTO pipelines (user_id, account_id, name) VALUES ($1, $2, 'Funil de vendas') RETURNING id`,
      [U.alice, w.A],
    )
    await sql(
      w.db,
      `INSERT INTO pipeline_stages (pipeline_id, name, position) VALUES
         ($1, 'Ganho', 2), ($1, 'Novo lead', 0), ($1, 'Qualificado', 1)`,
      [pipe],
    )
    let s = await signals(w, U.alice, w.A)
    expect(s.pipelines).toBe(1)
    expect(s.single_pipeline).toEqual({
      name: 'Funil de vendas',
      stages: ['Novo lead', 'Qualificado', 'Ganho'],
    })

    // A deal sitting in the first stage is what the CRM creates on its
    // own; one further along means the funnel is being worked.
    const stages = await sql<{ id: string; position: number }>(
      w.db,
      'SELECT id, position FROM pipeline_stages WHERE pipeline_id = $1 ORDER BY position',
      [pipe],
    )
    const [{ id: deal }] = await sql<{ id: string }>(
      w.db,
      `INSERT INTO deals (user_id, account_id, pipeline_id, stage_id, title) VALUES ($1, $2, $3, $4, 'N') RETURNING id`,
      [U.alice, w.A, pipe, stages[0].id],
    )
    expect((await signals(w, U.alice, w.A)).deals_moved).toBe(false)
    await sql(w.db, 'UPDATE deals SET stage_id = $1 WHERE id = $2', [stages[1].id, deal])
    expect((await signals(w, U.alice, w.A)).deals_moved).toBe(true)

    await sql(
      w.db,
      `INSERT INTO pipelines (user_id, account_id, name) VALUES ($1, $2, 'Pós-venda')`,
      [U.alice, w.A],
    )
    s = await signals(w, U.alice, w.A)
    expect(s.pipelines).toBe(2)
    expect(s.single_pipeline).toBeNull()
  })

  it('a pending invitation counts, unless it is the owner’s or has expired', async () => {
    await sql(
      w.db,
      `INSERT INTO account_invitations (account_id, token_hash, role, expires_at) VALUES
         ($1, 'setup-owner', 'owner', NOW() + INTERVAL '1 day'),
         ($1, 'setup-old', 'agent', NOW() - INTERVAL '1 day')`,
      [w.D],
    )
    expect((await signals(w, U.dave, w.D)).pending_invites).toBe(0)
    await sql(
      w.db,
      `INSERT INTO account_invitations (account_id, token_hash, role, expires_at)
       VALUES ($1, 'setup-agent', 'agent', NOW() + INTERVAL '1 day')`,
      [w.D],
    )
    expect((await signals(w, U.dave, w.D)).pending_invites).toBe(1)
  })

  it('the test step waits for a message from a customer, not one sent out', async () => {
    const [{ id: contact }] = await sql<{ id: string }>(
      w.db,
      `SELECT id FROM contacts WHERE account_id = $1 LIMIT 1`,
      [w.A],
    )
    const [{ id: conv }] = await sql<{ id: string }>(
      w.db,
      `INSERT INTO conversations (user_id, account_id, contact_id, status)
       VALUES ($1, $2, $3, 'open') RETURNING id`,
      [U.alice, w.A, contact],
    )
    await sql(
      w.db,
      `INSERT INTO messages (conversation_id, sender_type, content_text) VALUES ($1, 'agent', 'oi')`,
      [conv],
    )
    expect((await signals(w, U.alice, w.A)).customer_message).toBe(false)
    await sql(
      w.db,
      `INSERT INTO messages (conversation_id, sender_type, content_text) VALUES ($1, 'customer', 'olá')`,
      [conv],
    )
    expect((await signals(w, U.alice, w.A)).customer_message).toBe(true)
    // Another CRM's conversation never leaks into this one's answer.
    expect((await signals(w, U.dave, w.D)).customer_message).toBe(false)
  })

  it('automations, leads, agenda, quick replies and setores', async () => {
    await sql(
      w.db,
      `INSERT INTO automations (user_id, account_id, name, trigger_type, trigger_config, is_active)
       VALUES ($1, $2, 'Desligada', 'lead_received', '{}', false)`,
      [U.alice, w.A],
    )
    expect((await signals(w, U.alice, w.A)).active_automations).toBe(0)
    await sql(w.db, `UPDATE automations SET is_active = TRUE WHERE account_id = $1`, [w.A])

    // A token nobody has used yet is not a source that is on.
    const [{ id: token }] = await sql<{ id: string }>(
      w.db,
      `INSERT INTO lead_ingest_tokens (account_id, name, token) VALUES ($1, 'Site', 'setup-tok-a') RETURNING id`,
      [w.A],
    )
    expect((await signals(w, U.alice, w.A)).lead_source_on).toBe(false)
    await sql(w.db, `UPDATE lead_ingest_tokens SET last_used_at = NOW() WHERE id = $1`, [token])

    // An agenda with no opening hours cannot take a booking yet.
    const [{ id: cal }] = await sql<{ id: string }>(
      w.db,
      `INSERT INTO calendars (account_id, name) VALUES ($1, 'Consultas') RETURNING id`,
      [w.A],
    )
    expect((await signals(w, U.alice, w.A)).calendar_ready).toBe(false)
    await sql(
      w.db,
      `INSERT INTO calendar_hours (account_id, calendar_id, weekday, starts, ends)
       VALUES ($1, $2, 1, '09:00', '18:00')`,
      [w.A, cal],
    )

    await sql(
      w.db,
      `INSERT INTO quick_replies (account_id, user_id, title, kind, content_text)
       VALUES ($1, $2, 'Oi', 'text', 'Olá!')`,
      [w.A, U.alice],
    )
    await sql(
      w.db,
      `INSERT INTO teams (account_id, name, code) VALUES ($1, 'Recepção', 'recepcao-setup')`,
      [w.A],
    )
    await sql(w.db, `INSERT INTO leads (account_id, source) VALUES ($1, 'site')`, [w.A])

    const s = await signals(w, U.alice, w.A)
    expect(s).toMatchObject({
      active_automations: 1,
      lead_source_on: true,
      has_leads: true,
      calendar_ready: true,
      quick_replies: 1,
      teams: 1,
    })
  })

  it('the AI is ready with a key, the master switch and something to answer with', async () => {
    await sql(
      w.db,
      `INSERT INTO ai_configs (account_id, provider, model, api_key, is_active, auto_reply_enabled)
       VALUES ($1, 'openai', 'gpt', 'enc', TRUE, FALSE)`,
      [w.A],
    )
    expect((await signals(w, U.alice, w.A)).ai_ready).toBe(false)

    // Agent mode: an active agent that speaks on WhatsApp.
    const [{ id: agent }] = await sql<{ id: string }>(
      w.db,
      `INSERT INTO agents (account_id, name, system_prompt, is_active, channels)
       VALUES ($1, 'Fê', 'Você é a SDR.', TRUE, '{instagram}') RETURNING id`,
      [w.A],
    )
    expect((await signals(w, U.alice, w.A)).ai_ready).toBe(false)
    await sql(w.db, `UPDATE agents SET channels = '{instagram,whatsapp}' WHERE id = $1`, [agent])
    expect((await signals(w, U.alice, w.A)).ai_ready).toBe(true)

    // The master switch off silences both modes.
    await sql(w.db, `UPDATE ai_configs SET is_active = FALSE WHERE account_id = $1`, [w.A])
    expect((await signals(w, U.alice, w.A)).ai_ready).toBe(false)

    // Single-assistant mode needs no agent.
    await sql(w.db, `UPDATE agents SET is_active = FALSE WHERE id = $1`, [agent])
    await sql(
      w.db,
      `UPDATE ai_configs SET is_active = TRUE, auto_reply_enabled = TRUE WHERE account_id = $1`,
      [w.A],
    )
    expect((await signals(w, U.alice, w.A)).ai_ready).toBe(true)
  })
})

describe('083 — first steps: the list’s state', () => {
  let w: World
  beforeAll(async () => {
    w = await buildWorld()
  })

  const upsert = (userId: string, accountId: string, skipped: string) =>
    asUser(
      w.db,
      userId,
      `INSERT INTO account_setup (account_id, skipped) VALUES ($1, $2::text[])
       ON CONFLICT (account_id) DO UPDATE SET skipped = EXCLUDED.skipped`,
      [accountId, skipped],
    )

  it('no CRM has a choice on record until someone acts on the list', async () => {
    // Since 084 the CRMs that already existed do have a row (it marks
    // them exempt from the welcome), but it says nothing about the list.
    expect(
      await sql(
        w.db,
        `SELECT 1 FROM account_setup
         WHERE skipped <> '{}' OR confirmed <> '{}'
            OR hidden_at IS NOT NULL OR essentials_done_at IS NOT NULL`,
      ),
    ).toEqual([])
  })

  it('the owner changes it; an attendant and a viewer only read it', async () => {
    await upsert(U.alice, w.A, '{equipe}')
    expect(await errorCode(upsert(U.bob, w.A, '{}'))).toBe('42501')
    expect(await errorCode(upsert(U.carol, w.A, '{}'))).toBe('42501')

    for (const reader of [U.bob, U.carol]) {
      const rows = await asUser<{ skipped: string[] }>(
        w.db,
        reader,
        'SELECT skipped FROM account_setup',
      )
      expect(rows).toEqual([{ skipped: ['equipe'] }])
    }
  })

  it('another CRM neither sees nor writes it', async () => {
    // Dave reads his own CRM's row and nobody else's.
    expect(
      await asUser<{ account_id: string }>(w.db, U.dave, 'SELECT account_id FROM account_setup'),
    ).toEqual([{ account_id: w.D }])
    expect(await errorCode(upsert(U.dave, w.A, '{}'))).toBe('42501')
    const [row] = await sql<{ skipped: string[] }>(
      w.db,
      'SELECT skipped FROM account_setup WHERE account_id = $1',
      [w.A],
    )
    expect(row.skipped).toEqual(['equipe'])
  })

  it('nobody deletes the row from a session', async () => {
    expect(
      await errorCode(asUser(w.db, U.alice, 'DELETE FROM account_setup WHERE account_id = $1', [w.A])),
    ).toBe('42501')
  })

  it('updating it moves updated_at', async () => {
    await sql(
      w.db,
      `UPDATE account_setup SET updated_at = NOW() - INTERVAL '1 hour' WHERE account_id = $1`,
      [w.A],
    )
    await asUser(
      w.db,
      U.alice,
      `UPDATE account_setup SET hidden_at = NOW(), hidden_by = auth.uid() WHERE account_id = $1`,
      [w.A],
    )
    const [row] = await sql<{ fresh: boolean; hidden_by: string }>(
      w.db,
      `SELECT updated_at > NOW() - INTERVAL '1 minute' AS fresh, hidden_by FROM account_setup WHERE account_id = $1`,
      [w.A],
    )
    expect(row).toEqual({ fresh: true, hidden_by: U.alice })
  })
})

describe('083 — new CRMs are born in BRL', () => {
  let w: World
  beforeAll(async () => {
    w = await buildWorld()
  })

  it('a CRM created from now on starts in Real', async () => {
    const zoe = '00000000-0000-4000-8000-00000000013b'
    await signUp(w.db, zoe, 'Zoe')
    const account = await activeAccountOf(w.db, zoe)
    expect(account).not.toBeNull()
    const [row] = await sql<{ default_currency: string }>(
      w.db,
      'SELECT default_currency FROM accounts WHERE id = $1',
      [account],
    )
    expect(row.default_currency).toBe('BRL')
  })

  it('a CRM that already existed keeps the currency it had', async () => {
    const [row] = await sql<{ default_currency: string }>(
      w.db,
      'SELECT default_currency FROM accounts WHERE id = $1',
      [w.A],
    )
    expect(row.default_currency).toBe('USD')
  })
})
