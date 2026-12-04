import { beforeEach, describe, expect, it, vi } from 'vitest'

// ---------------------------------------------------------------------------
// The welcome questions over HTTP.
//
// The real requireRole runs here; the session, the tables and the database
// functions come from a fake SSR client. What each answer puts into a CRM is
// tested in src/lib/setup/welcome.test.ts and what the database does with it
// in supabase/tests/boas-vindas.test.ts — this file is about who may do
// what, and what is asked of the database.
// ---------------------------------------------------------------------------

type Row = Record<string, unknown>

interface Caller {
  id: string
  role: 'owner' | 'admin' | 'agent' | 'viewer'
  viaAgency?: boolean
  status?: 'active' | 'onboarding' | 'suspended'
}

const CRM = 'acct-clinica-sol'

const CLINIC = {
  pipelines: [{ name: 'Pacientes', stages: [{ name: 'Novo contato' }, { name: 'Agendamento' }] }],
  tags: [{ name: 'Particular' }],
  custom_fields: [{ name: 'Convênio', type: 'text' }],
  quick_replies: [{ title: 'Endereço', text: 'Rua X' }],
  automations: [
    {
      name: 'Boas-vindas ao novo paciente',
      trigger: 'first_inbound_message',
      steps: [{ type: 'send_message', config: { text: 'Olá!' } }],
    },
  ],
}

let caller: Caller | null = null
/** false = migration 084 is not applied. */
let migrated = true
let setupRow: Row | null = null
let account: Row = {}
let tables: Record<string, Row[]> = {}
let appliedBefore = 0
let upserts: Row[] = []
let rpcCalls: { fn: string; args: Row }[] = []
let finishError: { code: string; message: string } | null = null
let adminInserts: Row[] = []
let stepInserts: { automationId: string; steps: Row[] }[] = []
let adminInsertFails = false

function query(table: string) {
  const q = { columns: '', head: false }
  const rows = () => tables[table] ?? []
  const answer = () => {
    if (table === 'account_setup') {
      if (!migrated && q.columns.includes('welcome_')) {
        return { data: null, error: { code: '42703', message: 'column does not exist' } }
      }
      if (!migrated && q.columns.includes('business_hours')) {
        return { data: null, error: { code: '42703', message: 'column does not exist' } }
      }
      return { data: setupRow, error: null }
    }
    if (table === 'accounts') return { data: account, error: null }
    if (q.head) return { data: null, count: rows().length, error: null }
    return { data: rows(), error: null }
  }
  const chain = {
    select(columns = '*', opts?: { head?: boolean }) {
      q.columns = columns
      q.head = !!opts?.head
      return chain
    },
    eq: () => chain,
    order: () => chain,
    limit: () => chain,
    maybeSingle: async () => answer(),
    upsert: async (payload: Row) => {
      upserts.push(payload)
      setupRow = { ...(setupRow ?? {}), ...payload }
      return { error: null }
    },
    then: (ok: (v: unknown) => unknown, ko?: (e: unknown) => unknown) =>
      Promise.resolve(answer()).then(ok, ko),
  }
  return chain
}

function fakeSsrClient() {
  return {
    auth: {
      getUser: async () => ({ data: { user: caller ? { id: caller.id } : null }, error: null }),
    },
    rpc: async (fn: string, args: Row = {}) => {
      if (fn === 'current_account_context') {
        if (!caller) return { data: null, error: null }
        return {
          data: {
            account_id: CRM,
            account_name: 'Clínica Sol',
            role: caller.role,
            status: caller.status ?? 'active',
            via_agency: caller.viaAgency ?? false,
          },
          error: null,
        }
      }
      rpcCalls.push({ fn, args })
      if (fn === 'account_setup_preset') {
        return {
          data: {
            template_id: 'tpl-clinica',
            template_name: 'Clínica médica',
            niche: args.p_niche ?? account.niche ?? null,
            fallback: false,
            content: CLINIC,
            applied_before: appliedBefore,
          },
          error: null,
        }
      }
      if (fn === 'account_setup_finish_welcome') {
        if (finishError) return { data: null, error: finishError }
        const content = args.p_content as typeof CLINIC & { calendars?: unknown[] }
        // What the real function does to the row, as far as the route reads it back.
        setupRow = {
          ...(setupRow ?? {}),
          welcome_done_at: '2026-12-03T15:00:00Z',
          welcome_later_at: null,
          welcome_answers: args.p_answers,
          business_hours: args.p_hours ?? setupRow?.business_hours ?? null,
          timezone: args.p_timezone ?? setupRow?.timezone ?? null,
        }
        return {
          data: {
            pipelines: content.pipelines.length,
            stages: 2,
            tags: content.tags.length,
            custom_fields: content.custom_fields.length,
            quick_replies: content.quick_replies.length,
            automations: content.automations.length,
            calendars: content.calendars?.length ?? 0,
            skipped: 0,
          },
          error: null,
        }
      }
      if (fn === 'agency_access_level') return { data: 'metrics', error: null }
      return { data: null, error: null }
    },
    from: (table: string) => query(table),
  }
}

vi.mock('@/lib/supabase/server', () => ({ createClient: async () => fakeSsrClient() }))

vi.mock('@/lib/automations/admin-client', () => ({
  supabaseAdmin: () => ({
    from: (table: string) => ({
      insert: (payload: Row) => ({
        select: () => ({
          single: async () => {
            if (table !== 'automations') throw new Error(`unexpected admin insert into ${table}`)
            if (adminInsertFails) return { data: null, error: { message: 'boom' } }
            adminInserts.push(payload)
            return { data: { id: `auto-${adminInserts.length}` }, error: null }
          },
        }),
      }),
      delete: () => ({ eq: async () => ({ error: null }) }),
    }),
  }),
}))

vi.mock('@/lib/automations/steps-tree', () => ({
  insertSteps: async (automationId: string, steps: Row[]) => {
    stepInserts.push({ automationId, steps })
    return null
  },
}))

import { GET, PATCH, POST } from './route'

const send = (handler: (r: Request) => Promise<Response>, method: string, body: unknown) =>
  handler(
    new Request('http://localhost/api/setup/welcome', {
      method,
      headers: { 'Content-Type': 'application/json' },
      body: typeof body === 'string' ? body : JSON.stringify(body),
    }),
  )
const post = (body: unknown) => send(POST, 'POST', body)
const patch = (body: unknown) => send(PATCH, 'PATCH', body)

const HOURS = { days: [1, 2, 3, 4, 5], opens: '08:00', closes: '18:00' }
const ANSWERED = {
  company: { name: 'Clínica Sol', niche: 'medical_clinic' },
  timezone: 'America/Sao_Paulo',
  hours: HOURS,
  answers: {
    team: 'team',
    team_size: 3,
    origins: ['whatsapp', 'site'],
    wants: ['welcome', 'out_of_office', 'follow_up', 'agenda', 'ia'],
  },
}

const finishCall = () => rpcCalls.find((c) => c.fn === 'account_setup_finish_welcome')

beforeEach(() => {
  caller = { id: 'user-dona', role: 'owner' }
  migrated = true
  setupRow = null
  account = { name: 'Clínica Sol', niche: 'medical_clinic', default_currency: 'BRL' }
  tables = {}
  appliedBefore = 0
  upserts = []
  rpcCalls = []
  finishError = null
  adminInserts = []
  stepInserts = []
  adminInsertFails = false
  vi.spyOn(console, 'error').mockImplementation(() => {})
})

describe('GET /api/setup/welcome', () => {
  it('needs a session', async () => {
    caller = null
    expect((await GET()).status).toBe(401)
  })

  it('is for the owner and the administrators', async () => {
    for (const role of ['agent', 'viewer'] as const) {
      caller = { id: 'user-x', role }
      const res = await GET()
      expect(res.status).toBe(403)
      // The screen shows this sentence as it comes: it says who may.
      expect((await res.json()).error).toBe(
        'Só o proprietário ou um administrador do CRM pode fazer isto.',
      )
    }
    caller = { id: 'user-admin', role: 'admin' }
    expect((await GET()).status).toBe(200)
  })

  it('before migration 084 there is no welcome, and nothing breaks', async () => {
    migrated = false
    const res = await GET()
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ available: false })
  })

  it('starts a new CRM from what the agency filled in', async () => {
    const { welcome } = await (await GET()).json()
    expect(welcome).toEqual({
      status: 'open',
      company: { name: 'Clínica Sol', niche: 'medical_clinic', currency: 'BRL' },
      timezone: null,
      hours: null,
      answers: { team: null, teamSize: null, origins: null, wants: null },
    })
  })

  it('brings back what was answered before', async () => {
    setupRow = {
      welcome_done_at: '2026-12-01T10:00:00Z',
      welcome_answers: { team: 'solo', wants: ['ia'] },
      business_hours: HOURS,
      timezone: 'America/Manaus',
    }
    const { welcome } = await (await GET()).json()
    expect(welcome).toMatchObject({
      status: 'done',
      timezone: 'America/Manaus',
      hours: HOURS,
      answers: { team: 'solo', wants: ['ia'] },
    })
  })

  it('a suspended CRM is told so, in words', async () => {
    caller = { id: 'user-dona', role: 'owner', status: 'suspended' }
    const res = await GET()
    expect(res.status).toBe(403)
    expect((await res.json()).error).toContain('suspenso')
  })
})

describe('POST /api/setup/welcome', () => {
  it('is for the owner and the administrators', async () => {
    caller = { id: 'user-x', role: 'agent' }
    expect((await post(ANSWERED)).status).toBe(403)
    expect(rpcCalls).toEqual([])
  })

  it('refuses a suspended CRM before touching anything', async () => {
    caller = { id: 'user-dona', role: 'owner', status: 'suspended' }
    expect((await post(ANSWERED)).status).toBe(403)
    expect(rpcCalls).toEqual([])
  })

  it('refuses an answer it does not understand', async () => {
    const res = await post({ ...ANSWERED, hours: { days: [], opens: '08:00', closes: '18:00' } })
    expect(res.status).toBe(400)
    expect((await res.json()).error).toBe('Horário de atendimento inválido')
    expect(await (await post('not json')).status).toBe(400)
    expect(finishCall()).toBeUndefined()
  })

  it('before migration 084 it says so', async () => {
    migrated = false
    expect((await post(ANSWERED)).status).toBe(409)
  })

  it('saves the answers and builds a new CRM from its segment', async () => {
    const res = await post(ANSWERED)
    expect(res.status).toBe(200)

    const preset = rpcCalls.find((c) => c.fn === 'account_setup_preset')
    expect(preset?.args).toEqual({ p_account_id: CRM, p_niche: 'medical_clinic' })

    const args = finishCall()!.args
    expect(args.p_account_id).toBe(CRM)
    expect(args.p_company).toEqual({ name: 'Clínica Sol', niche: 'medical_clinic' })
    expect(args.p_hours).toEqual(HOURS)
    expect(args.p_timezone).toBe('America/Sao_Paulo')
    expect(args.p_answers).toEqual(ANSWERED.answers)
    expect(args.p_template_id).toBe('tpl-clinica')
    const content = args.p_content as typeof CLINIC & { calendars?: Row[]; teams?: unknown }
    expect(content.pipelines).toEqual(CLINIC.pipelines)
    expect(content.quick_replies).toEqual(CLINIC.quick_replies)
    expect(content.automations.map((a) => a.name)).toEqual(['Boas-vindas ao novo paciente'])
    expect(content.calendars).toHaveLength(1)
    expect(content.teams).toBeUndefined()
  })

  it('creates the out-of-hours notice and the follow-up, off', async () => {
    await post(ANSWERED)
    expect(adminInserts.map((a) => a.name)).toEqual(['Fora do horário', 'Follow-up em 3 toques'])
    for (const a of adminInserts) {
      expect(a).toMatchObject({ account_id: CRM, user_id: 'user-dona', is_active: false })
    }
    expect(stepInserts[0].steps[0]).toMatchObject({
      step_type: 'condition',
      step_config: { subject: 'business_hours', operand: 'closed' },
    })
  })

  it('answers with the CRM as it stands, and the warning about the AI', async () => {
    tables = {
      pipelines: [
        {
          name: 'Pacientes',
          stages: [
            { name: 'Agendamento', position: 1 },
            { name: 'Novo contato', position: 0 },
          ],
        },
      ],
      quick_replies: [{ title: 'Endereço' }],
      automations: [],
      calendars: [],
    }
    const { result } = await (await post(ANSWERED)).json()
    // 1 from the template + the 2 the app created.
    expect(result.created).toMatchObject({ quickReplies: 1, automations: 3, calendars: 1 })
    expect(result.overview.pipelines).toEqual([{ name: 'Pacientes', stages: ['Novo contato', 'Agendamento'] }])
    expect(result.overview.hours).toEqual(HOURS)
    expect(result.overview.timezone).toBe('America/Sao_Paulo')
    expect(result.aiWarning).toBe(true)
    expect(result.prepared).toBe(false)
    expect(result.agencyLevel).toBe('metrics')
  })

  it('no warning when the AI was not asked for together with a message automation', async () => {
    const body = { ...ANSWERED, answers: { wants: ['welcome', 'ia'] } }
    expect((await (await post(body)).json()).result.aiWarning).toBe(false)
  })

  it('where the agency already applied a template, builds nothing of the base again', async () => {
    appliedBefore = 1
    tables = {
      pipelines: [{ name: 'Pacientes', stages: [] }],
      automations: [{ name: 'Oi da agência', trigger_type: 'first_inbound_message', is_active: false }],
    }
    const { result } = await (await post(ANSWERED)).json()
    const content = finishCall()!.args.p_content as typeof CLINIC
    expect(content.pipelines).toEqual([])
    expect(content.tags).toEqual([])
    expect(content.quick_replies).toEqual([])
    // The agency's greeting stays the only one.
    expect(content.automations).toEqual([])
    expect(result.prepared).toBe(true)
  })

  it('does not create an automation that is already there', async () => {
    tables = {
      automations: [
        { name: 'Fora do horário', trigger_type: 'new_message_received', is_active: true },
        { name: 'Lembrete de retorno', trigger_type: 'new_message_received', is_active: false },
      ],
    }
    await post(ANSWERED)
    expect(adminInserts).toEqual([])
  })

  it('every question skipped still finishes, changing nothing about the company', async () => {
    const res = await post({})
    expect(res.status).toBe(200)
    const args = finishCall()!.args
    expect(args.p_company).toEqual({})
    expect(args.p_hours).toBeNull()
    expect(args.p_timezone).toBeNull()
    expect(args.p_answers).toEqual({})
    expect((args.p_content as typeof CLINIC).automations).toEqual([])
    expect(adminInserts).toEqual([])
  })

  it('a skipped hours question uses the hours the CRM already had', async () => {
    setupRow = { welcome_done_at: '2026-12-01T10:00:00Z', business_hours: HOURS, timezone: 'America/Sao_Paulo' }
    await post({ answers: { wants: ['out_of_office'] } })
    expect(finishCall()!.args.p_hours).toBeNull()
    expect(stepInserts[0].steps[0].step_config).toEqual({ subject: 'business_hours', operand: 'closed' })
  })

  it('without any hours the out-of-hours notice is the generic 18h–9h one', async () => {
    await post({ answers: { wants: ['out_of_office'] } })
    expect(stepInserts[0].steps[0].step_config).toEqual({ subject: 'time_of_day', operand: '18:00-09:00' })
  })

  it("passes on the database's own refusal, in its words", async () => {
    finishError = { code: '42501', message: 'Só o dono ou um administrador configura o CRM' }
    const res = await post(ANSWERED)
    expect(res.status).toBe(403)
    expect((await res.json()).error).toBe('Só o dono ou um administrador configura o CRM')
    expect(adminInserts).toEqual([])
  })

  it('an automation that fails to be created does not undo the welcome', async () => {
    adminInsertFails = true
    const res = await post(ANSWERED)
    expect(res.status).toBe(200)
    // Only the one the template engine made.
    expect((await res.json()).result.created.automations).toBe(1)
  })
})

describe('PATCH /api/setup/welcome — "Configurar depois"', () => {
  it('is for the owner and the administrators', async () => {
    caller = { id: 'user-x', role: 'agent' }
    expect((await patch({ action: 'later' })).status).toBe(403)
  })

  it('refuses anything else', async () => {
    expect((await patch({ action: 'done' })).status).toBe(400)
    expect((await patch('nope')).status).toBe(400)
  })

  it('writes down that the questions were left for later, and only that', async () => {
    const res = await patch({ action: 'later' })
    expect(res.status).toBe(200)
    expect(upserts).toHaveLength(1)
    expect(Object.keys(upserts[0]).sort()).toEqual(['account_id', 'welcome_later_at'])
    expect(upserts[0].account_id).toBe(CRM)
  })

  it('writes nothing when the welcome was already answered or left for later', async () => {
    setupRow = { welcome_done_at: '2026-12-01T10:00:00Z' }
    await patch({ action: 'later' })
    setupRow = { welcome_later_at: '2026-12-01T10:00:00Z' }
    await patch({ action: 'later' })
    expect(upserts).toEqual([])
  })

  it('a CRM from before the welcome keeps the list it had', async () => {
    setupRow = { welcome_exempt: true }
    expect((await patch({ action: 'later' })).status).toBe(200)
    expect(upserts).toEqual([])
  })

  it('before migration 084 it says so', async () => {
    migrated = false
    expect((await patch({ action: 'later' })).status).toBe(409)
  })
})
