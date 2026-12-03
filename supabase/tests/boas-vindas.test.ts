// ============================================================
// Migration 084 — the welcome: its answers and opening hours on the
// list's row, which CRMs are exempt, the segment template a CRM starts
// from, and the owner applying the pre-configuration to their own CRM.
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
  signUp,
  sql,
} from './harness'
import { buildWorld, U, type World } from './world'

const M084 = '084_boas_vindas.sql'

const HOURS = { days: [1, 2, 3, 4, 5], opens: '08:00', closes: '18:00' }

const CONTENT = {
  pipelines: [
    { name: 'Pacientes', stages: [{ name: 'Novo contato' }, { name: 'Agendamento' }, { name: 'Fidelizado' }] },
  ],
  tags: [{ name: 'Particular' }],
  custom_fields: [{ name: 'Convênio', type: 'text' }],
  quick_replies: [{ title: 'Endereço', text: 'Ficamos na Rua das Flores, 100.' }],
  automations: [
    {
      name: 'Boas-vindas ao novo paciente',
      trigger: 'first_inbound_message',
      steps: [{ type: 'send_message', config: { text: 'Olá! Já vamos te atender.' } }],
    },
  ],
  calendars: [
    {
      name: 'Consultas',
      slot_minutes: 30,
      hours: [{ weekday: 1, starts: '08:00', ends: '18:00' }],
    },
  ],
  teams: [{ name: 'Recepção', is_entry: true }],
}

interface Summary {
  pipelines: number
  stages: number
  tags: number
  custom_fields: number
  quick_replies: number
  automations: number
  calendars: number
  skipped: number
}

function finish(
  db: PGlite,
  userId: string,
  accountId: string,
  over: {
    company?: unknown
    hours?: unknown
    timezone?: string | null
    answers?: unknown
    content?: unknown
    templateId?: string | null
  } = {},
) {
  return asUser<{ s: Summary }>(
    db,
    userId,
    'SELECT account_setup_finish_welcome($1, $2, $3, $4, $5, $6, $7) AS s',
    [
      accountId,
      JSON.stringify(over.company ?? {}),
      over.hours === undefined ? JSON.stringify(HOURS) : over.hours === null ? null : JSON.stringify(over.hours),
      over.timezone === undefined ? 'America/Sao_Paulo' : over.timezone,
      JSON.stringify(over.answers ?? { team: 'solo', origins: ['whatsapp'], wants: ['welcome'] }),
      JSON.stringify(over.content ?? {}),
      over.templateId ?? null,
    ],
  ).then((r) => r[0].s)
}

const setupRow = (db: PGlite, accountId: string) =>
  sql<{
    welcome_answers: Record<string, unknown>
    welcome_done_at: string | null
    welcome_later_at: string | null
    welcome_exempt: boolean
    timezone: string | null
    business_hours: unknown
  }>(
    db,
    `SELECT welcome_answers, welcome_done_at, welcome_later_at, welcome_exempt, timezone, business_hours
     FROM account_setup WHERE account_id = $1`,
    [accountId],
  ).then((r) => r[0])

describe('084 — which CRMs get the welcome', () => {
  it('CRMs that existed before are exempt, once; later ones are not', async () => {
    const db = await createDb()
    await applyMigrationsBefore(db, M084)
    await signUp(db, U.alice, 'Alice')
    const old = (await activeAccountOf(db, U.alice))!

    await applyMigration(db, M084)
    expect((await setupRow(db, old)).welcome_exempt).toBe(true)

    await signUp(db, U.dave, 'Dave')
    const fresh = (await activeAccountOf(db, U.dave))!
    expect(await setupRow(db, fresh)).toBeUndefined()

    // Running the file again must not exempt the CRM created in between.
    await applyMigration(db, M084)
    expect(await setupRow(db, fresh)).toBeUndefined()
    expect((await setupRow(db, old)).welcome_exempt).toBe(true)
    // Builds a database of its own, migration by migration.
  }, 120_000)

  it('an exempt CRM keeps the choices it had already made on the list', async () => {
    const db = await createDb()
    await applyMigrationsBefore(db, M084)
    await signUp(db, U.alice, 'Alice')
    const old = (await activeAccountOf(db, U.alice))!
    await sql(db, `INSERT INTO account_setup (account_id, skipped) VALUES ($1, '{equipe}')`, [old])

    await applyMigration(db, M084)
    const [row] = await sql<{ skipped: string[]; welcome_exempt: boolean }>(
      db,
      'SELECT skipped, welcome_exempt FROM account_setup WHERE account_id = $1',
      [old],
    )
    expect(row).toEqual({ skipped: ['equipe'], welcome_exempt: true })
    // Builds a database of its own, migration by migration.
  }, 120_000)
})

describe('084 — opening hours', () => {
  let w: World
  beforeAll(async () => {
    w = await buildWorld()
  })

  const valid = (hours: unknown) =>
    sql<{ ok: boolean }>(w.db, 'SELECT account_setup_valid_hours($1::jsonb) AS ok', [
      hours === null ? null : JSON.stringify(hours),
    ]).then((r) => r[0].ok)

  it('accepts one window on chosen weekdays, also across midnight', async () => {
    expect(await valid(null)).toBe(true)
    expect(await valid(HOURS)).toBe(true)
    expect(await valid({ days: [5, 6], opens: '18:00', closes: '02:00' })).toBe(true)
    expect(await valid({ days: [7], opens: '00:00', closes: '23:59' })).toBe(true)
  })

  it('refuses anything else', async () => {
    for (const bad of [
      {},
      [],
      'sempre',
      { days: [], opens: '08:00', closes: '18:00' },
      { days: [0], opens: '08:00', closes: '18:00' },
      { days: [8], opens: '08:00', closes: '18:00' },
      { days: ['1'], opens: '08:00', closes: '18:00' },
      { days: [1, 2, 3, 4, 5, 6, 7, 1], opens: '08:00', closes: '18:00' },
      { days: [1], opens: '8:00', closes: '18:00' },
      { days: [1], opens: '08:00', closes: '24:00' },
      { days: [1], opens: '08:00' },
      { days: [1], opens: '08:00', closes: '08:00' },
    ]) {
      expect(await valid(bad), JSON.stringify(bad)).toBe(false)
    }
  })

  it('the column refuses them too', async () => {
    expect(
      await errorCode(
        asUser(
          w.db,
          U.alice,
          `INSERT INTO account_setup (account_id, business_hours) VALUES ($1, '{"days":[9]}')`,
          [w.A],
        ),
      ),
    ).toBe('23514')
  })
})

describe('084 — the template a CRM starts from', () => {
  let w: World
  beforeAll(async () => {
    w = await buildWorld()
  })

  const preset = (userId: string, accountId: string, niche: string | null = null) =>
    asUser<{ p: Record<string, unknown> & { content: { pipelines: { name: string }[] } } }>(
      w.db,
      userId,
      'SELECT account_setup_preset($1, $2) AS p',
      [accountId, niche],
    ).then((r) => r[0].p)

  it('runs twice', async () => {
    await applyMigration(w.db, M084)
  })

  it('a CRM without a segment starts from Serviços', async () => {
    const p = await preset(U.alice, w.A)
    expect(p).toMatchObject({
      template_name: 'Serviços / Agência',
      niche: null,
      fallback: true,
      applied_before: 0,
    })
    expect(p.content.pipelines.map((x) => x.name)).toEqual(['Vendas'])
  })

  it('the segment picks its own template', async () => {
    await sql(w.db, `UPDATE accounts SET niche = 'gym' WHERE id = $1`, [w.A])
    expect(await preset(U.alice, w.A)).toMatchObject({
      template_name: 'Academia / Studio',
      niche: 'gym',
      fallback: false,
    })
    // The welcome lets the person correct the segment before applying.
    expect(await preset(U.alice, w.A, 'medical_clinic')).toMatchObject({
      template_name: 'Clínica médica',
      niche: 'medical_clinic',
      fallback: false,
    })
    await sql(w.db, `UPDATE accounts SET niche = NULL WHERE id = $1`, [w.A])
  })

  it('a segment without a template of its own falls back to Serviços', async () => {
    expect(await preset(U.alice, w.A, 'law')).toMatchObject({
      template_name: 'Serviços / Agência',
      niche: 'law',
      fallback: true,
    })
  })

  it('a template the agency turned off is not offered', async () => {
    await sql(w.db, `UPDATE crm_templates SET active = FALSE WHERE slug = 'academia'`)
    expect(await preset(U.alice, w.A, 'gym')).toMatchObject({
      template_name: 'Serviços / Agência',
      fallback: true,
    })
    await sql(w.db, `UPDATE crm_templates SET active = TRUE WHERE slug = 'academia'`)
  })

  it('only the CRM’s own admins read it', async () => {
    expect(await errorCode(preset(U.bob, w.A))).toBe('42501') // agent
    expect(await errorCode(preset(U.carol, w.A))).toBe('42501') // viewer
    expect(await errorCode(preset(U.dave, w.A))).toBe('42501') // another CRM
  })
})

describe('084 — finishing the welcome', () => {
  let w: World
  let clinic: string
  beforeAll(async () => {
    w = await buildWorld()
    const [tpl] = await sql<{ id: string }>(w.db, `SELECT id FROM crm_templates WHERE slug = 'clinica-medica'`)
    clinic = tpl.id
  })

  it('saves the company, the hours and the answers, and builds the CRM', async () => {
    const s = await finish(w.db, U.alice, w.A, {
      company: { name: '  Clínica Sol  ', niche: 'medical_clinic', currency: 'BRL' },
      answers: { team: 'team', team_size: 3, origins: ['whatsapp', 'site'], wants: ['welcome', 'agenda'] },
      content: CONTENT,
      templateId: clinic,
    })
    expect(s).toEqual({
      pipelines: 1,
      stages: 3,
      tags: 1,
      custom_fields: 1,
      quick_replies: 1,
      automations: 1,
      calendars: 1,
      skipped: 0,
    })

    const [account] = await sql<{ name: string; niche: string; default_currency: string }>(
      w.db,
      'SELECT name, niche, default_currency FROM accounts WHERE id = $1',
      [w.A],
    )
    expect(account).toEqual({ name: 'Clínica Sol', niche: 'medical_clinic', default_currency: 'BRL' })

    const row = await setupRow(w.db, w.A)
    expect(row.welcome_answers).toEqual({
      team: 'team',
      team_size: 3,
      origins: ['whatsapp', 'site'],
      wants: ['welcome', 'agenda'],
    })
    expect(row.business_hours).toEqual(HOURS)
    expect(row.timezone).toBe('America/Sao_Paulo')
    expect(row.welcome_done_at).not.toBeNull()
    expect(row.welcome_later_at).toBeNull()
    // The world's CRMs existed before 084: exempt from the welcome opening
    // by itself, and still free to answer it from Ajuda.
    expect(row.welcome_exempt).toBe(true)
  })

  it('automations are born off', async () => {
    const rows = await sql<{ name: string; is_active: boolean }>(
      w.db,
      'SELECT name, is_active FROM automations WHERE account_id = $1',
      [w.A],
    )
    expect(rows).toEqual([{ name: 'Boas-vindas ao novo paciente', is_active: false }])
  })

  it('never creates setores', async () => {
    const [{ n }] = await sql<{ n: number }>(w.db, 'SELECT count(*)::int AS n FROM teams WHERE account_id = $1', [w.A])
    expect(n).toBe(0)
  })

  it('leaves the same record an agency application leaves', async () => {
    const rows = await sql<{ template_name: string; template_id: string; applied_by: string }>(
      w.db,
      'SELECT template_name, template_id, applied_by FROM crm_template_applications WHERE account_id = $1',
      [w.A],
    )
    expect(rows).toEqual([
      { template_name: 'Boas-vindas · Clínica médica', template_id: clinic, applied_by: U.alice },
    ])
  })

  it('answering again changes nothing that is already there', async () => {
    const before = await setupRow(w.db, w.A)
    const s = await finish(w.db, U.alice, w.A, {
      hours: null,
      timezone: null,
      answers: { team: 'solo' },
      content: CONTENT,
      templateId: clinic,
    })
    expect(s).toMatchObject({
      pipelines: 0,
      tags: 0,
      custom_fields: 0,
      quick_replies: 0,
      automations: 0,
      calendars: 0,
      skipped: 6,
    })

    const row = await setupRow(w.db, w.A)
    expect(row.welcome_answers).toEqual({ team: 'solo' })
    // A skipped question keeps what the CRM had; the first date stays.
    expect(row.business_hours).toEqual(HOURS)
    expect(row.timezone).toBe('America/Sao_Paulo')
    expect(row.welcome_done_at).toEqual(before.welcome_done_at)

    const [{ n }] = await sql<{ n: number }>(
      w.db,
      'SELECT count(*)::int AS n FROM crm_template_applications WHERE account_id = $1',
      [w.A],
    )
    expect(n).toBe(1)
    const [{ p }] = await sql<{ p: number }>(
      w.db,
      'SELECT count(*)::int AS p FROM pipelines WHERE account_id = $1',
      [w.A],
    )
    expect(p).toBe(1)
  })

  it('hours sent as a JSON null are a skipped question too', async () => {
    // What an API client sends for "skipped": 'null'::jsonb, not SQL NULL.
    const [{ s }] = await asUser<{ s: Summary }>(
      w.db,
      U.alice,
      `SELECT account_setup_finish_welcome($1, '{}'::jsonb, 'null'::jsonb, NULL, '{}'::jsonb, '{}'::jsonb, NULL) AS s`,
      [w.A],
    )
    expect(s.skipped).toBe(0)
    const row = await setupRow(w.db, w.A)
    expect(row.business_hours).toEqual(HOURS)
  })

  it('an empty company keeps the name, segment and currency', async () => {
    await finish(w.db, U.alice, w.A, { company: {} })
    const [account] = await sql<{ name: string; niche: string; default_currency: string }>(
      w.db,
      'SELECT name, niche, default_currency FROM accounts WHERE id = $1',
      [w.A],
    )
    expect(account).toEqual({ name: 'Clínica Sol', niche: 'medical_clinic', default_currency: 'BRL' })
  })

  it('the agendas it makes follow the company’s timezone, and only those', async () => {
    await sql(
      w.db,
      `INSERT INTO calendars (account_id, name, timezone) VALUES ($1, 'Agenda antiga', 'America/Sao_Paulo')`,
      [w.D],
    )
    await finish(w.db, U.dave, w.D, {
      timezone: 'America/Manaus',
      content: { calendars: CONTENT.calendars },
    })
    const rows = await sql<{ name: string; timezone: string }>(
      w.db,
      'SELECT name, timezone FROM calendars WHERE account_id = $1 ORDER BY name',
      [w.D],
    )
    expect(rows).toEqual([
      { name: 'Agenda antiga', timezone: 'America/Sao_Paulo' },
      { name: 'Consultas', timezone: 'America/Manaus' },
    ])
  })

  it('finishing clears "Configurar depois"', async () => {
    await asUser(
      w.db,
      U.dave,
      `INSERT INTO account_setup (account_id, welcome_later_at) VALUES ($1, NOW())
       ON CONFLICT (account_id) DO UPDATE SET welcome_later_at = EXCLUDED.welcome_later_at`,
      [w.D],
    )
    expect((await setupRow(w.db, w.D)).welcome_later_at).not.toBeNull()
    await finish(w.db, U.dave, w.D)
    const row = await setupRow(w.db, w.D)
    expect(row.welcome_later_at).toBeNull()
    expect(row.welcome_done_at).not.toBeNull()
  })

  it('only the CRM’s own admins finish it', async () => {
    expect(await errorCode(finish(w.db, U.bob, w.A))).toBe('42501') // agent
    expect(await errorCode(finish(w.db, U.carol, w.A))).toBe('42501') // viewer
    expect(await errorCode(finish(w.db, U.dave, w.A))).toBe('42501') // another CRM
  })

  it('a suspended CRM is not configured', async () => {
    await sql(w.db, `UPDATE accounts SET status = 'suspended' WHERE id = $1`, [w.D])
    expect(await errorCode(finish(w.db, U.dave, w.D))).toBe('42501')
    await sql(w.db, `UPDATE accounts SET status = 'active' WHERE id = $1`, [w.D])
  })

  it('refuses what it does not understand', async () => {
    const bad = (over: Parameters<typeof finish>[3]) => errorCode(finish(w.db, U.alice, w.A, over))
    expect(await bad({ company: { name: 'x'.repeat(81) } })).toBe('22023')
    expect(await bad({ company: { niche: 'Clínica!' } })).toBe('22023')
    expect(await bad({ company: { currency: 'real' } })).toBe('22023')
    expect(await bad({ timezone: 'São Paulo' })).toBe('22023')
    expect(await bad({ hours: { days: [9], opens: '08:00', closes: '18:00' } })).toBe('22023')
    expect(await bad({ answers: ['solo'] })).toBe('22023')
    expect(await bad({ content: [] })).toBe('22023')
  })

  it('the segment still cannot be changed by hand', async () => {
    expect(
      await errorCode(asUser(w.db, U.alice, `UPDATE accounts SET niche = 'gym' WHERE id = $1`, [w.A])),
    ).toBe('42501')
  })
})
