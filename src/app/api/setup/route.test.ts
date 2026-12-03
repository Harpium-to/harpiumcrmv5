import { beforeEach, describe, expect, it, vi } from 'vitest'

import { DEFAULT_PIPELINE_NAME, DEFAULT_PIPELINE_STAGES } from '@/lib/deals/default-pipeline'

// ---------------------------------------------------------------------------
// The first-steps list over HTTP.
//
// The real getCurrentAccount / requireRole run here: the session and the
// `current_account_context()` answer come from a fake SSR client, and so do
// `account_setup_signals()` and the one `account_setup` row. The rules
// themselves are tested in src/lib/setup/steps.test.ts; this file is about
// who gets what, and what is written.
// ---------------------------------------------------------------------------

type Row = Record<string, unknown>

interface Caller {
  id: string
  role: 'owner' | 'admin' | 'agent' | 'viewer'
  viaAgency?: boolean
  status?: 'active' | 'onboarding' | 'suspended'
}

const CRM = 'acct-clinica-sol'

const NEW_CRM = {
  whatsapp_connected: false,
  instagram_connected: false,
  pipelines: 0,
  single_pipeline: null,
  deals_moved: false,
  members: 1,
  pending_invites: 0,
  customer_message: false,
  active_automations: 0,
  has_leads: false,
  lead_source_on: false,
  calendar_ready: false,
  ai_ready: false,
  quick_replies: 0,
  teams: 0,
}

const READY_CRM = {
  ...NEW_CRM,
  whatsapp_connected: true,
  pipelines: 2,
  members: 2,
  customer_message: true,
}

let caller: Caller | null = null
let signals: Row | null = NEW_CRM
/** false = migration 083 is not applied. */
let migrated = true
/** false = 083 is applied, 084 (the welcome columns) is not. */
let welcomeMigrated = false
let row: Row | null = null
let upserts: Row[] = []
let refuseWrites = false
/**
 * The caller's own row in account_members, as far as the person's welcome
 * goes (085). 'before-085' = the columns do not exist yet.
 */
let member: Row | null | 'before-085' = { welcomed_at: null, welcome_exempt: true }
let memberReads = 0
/** false = migration 086 (help requests) is not applied. */
let helpMigrated = true
/** Open requests of this CRM (setup_help_requests). */
let helpRows: Row[] = []
/** What account_setup_request_help() was asked. */
let helpCalls: Row[] = []
/** An error account_setup_request_help() answers with. */
let helpError: Row | null = null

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
      if (fn === 'account_setup_request_help') {
        if (!helpMigrated) return { data: null, error: { code: 'PGRST202', message: 'function not found' } }
        if (helpError) return { data: null, error: helpError }
        helpCalls.push(args)
        if (!helpRows.some((h) => h.step === args.p_step)) helpRows.push({ step: args.p_step })
        return { data: '2026-12-03T12:00:00Z', error: null }
      }
      if (fn === 'account_setup_signals') {
        return migrated
          ? { data: signals, error: null }
          : { data: null, error: { code: 'PGRST202', message: 'function not found' } }
      }
      return { data: null, error: null }
    },
    from(table: string) {
      if (table === 'account_members') {
        memberReads += 1
        const chain = {
          select: () => chain,
          eq: () => chain,
          maybeSingle: async () =>
            member === 'before-085'
              ? { data: null, error: { code: '42703', message: 'column account_members.welcomed_at does not exist' } }
              : { data: member, error: null },
        }
        return chain
      }
      if (table === 'setup_help_requests') {
        const chain = {
          select: () => chain,
          eq: () => chain,
          is: async () =>
            helpMigrated
              ? { data: helpRows, error: null }
              : { data: null, error: { code: 'PGRST205', message: 'table not found' } },
        }
        return chain
      }
      if (table !== 'account_setup') throw new Error(`unexpected table ${table}`)
      return {
        select: (columns: string) => ({
          eq: () => ({
            maybeSingle: async () => {
              if (!migrated) {
                return { data: null, error: { code: 'PGRST205', message: 'table not found' } }
              }
              if (!welcomeMigrated && columns.includes('welcome_')) {
                return {
                  data: null,
                  error: { code: '42703', message: 'column account_setup.welcome_answers does not exist' },
                }
              }
              return { data: row, error: null }
            },
          }),
        }),
        upsert: async (payload: Row) => {
          if (refuseWrites) return { error: { code: '42501', message: 'denied' } }
          upserts.push(payload)
          row = { ...(row ?? {}), ...payload }
          return { error: null }
        },
      }
    },
  }
}

vi.mock('@/lib/supabase/server', () => ({ createClient: async () => fakeSsrClient() }))

import { GET, PATCH } from './route'

const patch = (body: unknown) =>
  PATCH(
    new Request('http://localhost/api/setup', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: typeof body === 'string' ? body : JSON.stringify(body),
    }),
  )

beforeEach(() => {
  caller = { id: 'user-dona', role: 'owner' }
  signals = NEW_CRM
  migrated = true
  welcomeMigrated = false
  row = null
  upserts = []
  refuseWrites = false
  member = { welcomed_at: null, welcome_exempt: true }
  memberReads = 0
  helpMigrated = true
  helpRows = []
  helpCalls = []
  helpError = null
  vi.spyOn(console, 'error').mockImplementation(() => {})
})

describe('GET /api/setup', () => {
  it('needs a session', async () => {
    caller = null
    expect((await GET()).status).toBe(401)
  })

  it('before migration 083 there is no list, and nothing breaks', async () => {
    migrated = false
    const res = await GET()
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ available: false })
  })

  it('the owner of a new CRM gets 0 of 4 and the card', async () => {
    const json = await (await GET()).json()
    expect(json.available).toBe(true)
    expect(json.setup).toMatchObject({ done: 0, total: 4, showCard: true, canManage: true })
    expect(upserts).toEqual([])
  })

  it('an attendant gets only their own steps, and no card', async () => {
    caller = { id: 'user-ana', role: 'agent' }
    const { setup } = await (await GET()).json()
    expect(setup.steps.map((s: { id: string }) => s.id)).toEqual(['teste', 'respostas'])
    expect(setup.showCard).toBe(false)
    expect(setup.canManage).toBe(false)
  })

  it('the agency on read-only consent sees the whole list and cannot change it', async () => {
    caller = { id: 'user-agencia', role: 'viewer', viaAgency: true }
    const { setup } = await (await GET()).json()
    expect(setup.steps.length).toBe(9)
    expect(setup.showCard).toBe(true)
    expect(setup.canManage).toBe(false)
  })

  it('reads what was left for later', async () => {
    row = { skipped: ['equipe'], confirmed: [], hidden_at: null, essentials_done_at: null }
    const { setup } = await (await GET()).json()
    expect(setup.total).toBe(3)
    expect(setup.steps.find((s: { id: string }) => s.id === 'equipe').status).toBe('skipped')
  })

  it('writes down the first time every essential is done, and only that column', async () => {
    signals = READY_CRM
    const { setup } = await (await GET()).json()
    expect(upserts).toHaveLength(1)
    expect(Object.keys(upserts[0]).sort()).toEqual(['account_id', 'essentials_done_at'])
    expect(upserts[0].account_id).toBe(CRM)
    expect(setup.completedAt).toBe(upserts[0].essentials_done_at)
    expect(setup.showCard).toBe(false)

    // The next read finds it written and writes nothing.
    await GET()
    expect(upserts).toHaveLength(1)
  })

  it('an attendant seeing a ready CRM writes nothing', async () => {
    signals = READY_CRM
    caller = { id: 'user-ana', role: 'agent' }
    const { setup } = await (await GET()).json()
    expect(setup.complete).toBe(true)
    expect(upserts).toEqual([])
  })

  it('a suspended CRM is read-only here too', async () => {
    signals = READY_CRM
    caller = { id: 'user-dona', role: 'owner', status: 'suspended' }
    expect((await GET()).status).toBe(200)
    expect(upserts).toEqual([])
  })

  it('a refused write does not fail the read', async () => {
    signals = READY_CRM
    refuseWrites = true
    const res = await GET()
    expect(res.status).toBe(200)
    expect((await res.json()).setup.completedAt).toBeNull()
  })
})

describe('PATCH /api/setup', () => {
  it('only owner and admin change the list', async () => {
    for (const role of ['agent', 'viewer'] as const) {
      caller = { id: 'user-x', role }
      expect((await patch({ action: 'hide' })).status).toBe(403)
    }
    // Read-only consent makes the agency a viewer here.
    caller = { id: 'user-agencia', role: 'viewer', viaAgency: true }
    expect((await patch({ action: 'hide' })).status).toBe(403)
    expect(upserts).toEqual([])
  })

  it('refuses what it does not understand', async () => {
    for (const body of ['not json', {}, { action: 'skip' }, { action: 'confirm', step: 'whatsapp' }]) {
      expect((await patch(body)).status).toBe(400)
    }
    expect(upserts).toEqual([])
  })

  it('leaving a step for later saves it and answers with the new list', async () => {
    const res = await patch({ action: 'skip', step: 'equipe' })
    expect(res.status).toBe(200)
    const { setup } = await res.json()
    expect(setup.total).toBe(3)
    expect(upserts).toEqual([
      { account_id: CRM, skipped: ['equipe'], confirmed: [], hidden_at: null },
    ])
  })

  it('keeps earlier choices when adding another', async () => {
    row = { skipped: ['equipe'], confirmed: [], hidden_at: null, essentials_done_at: null }
    await patch({ action: 'skip', step: 'teste' })
    expect(upserts[0].skipped).toEqual(['equipe', 'teste'])
  })

  it('accepting the funnel as it is makes the step done', async () => {
    signals = {
      ...NEW_CRM,
      pipelines: 1,
      single_pipeline: {
        name: 'Funil de vendas',
        stages: ['Novo lead', 'Qualificado', 'Proposta enviada', 'Negociação', 'Ganho'],
      },
    }
    const { setup } = await (await patch({ action: 'confirm', step: 'funil' })).json()
    expect(setup.steps.find((s: { id: string }) => s.id === 'funil').status).toBe('done')
    expect(upserts[0].confirmed).toEqual(['funil'])
  })

  it('when that click finishes the last essential, the same answer says the CRM is ready', async () => {
    signals = {
      ...READY_CRM,
      pipelines: 1,
      single_pipeline: {
        name: 'Funil de vendas',
        stages: ['Novo lead', 'Qualificado', 'Proposta enviada', 'Negociação', 'Ganho'],
      },
    }
    const { setup } = await (await patch({ action: 'confirm', step: 'funil' })).json()
    // The choice, then the date: two writes, the second only that column.
    expect(upserts).toHaveLength(2)
    expect(Object.keys(upserts[1]).sort()).toEqual(['account_id', 'essentials_done_at'])
    expect(setup.completedAt).toBe(upserts[1].essentials_done_at)
    expect(setup.showCard).toBe(false)
  })

  it('leaving the last essential for later is not the same as finishing', async () => {
    signals = { ...READY_CRM, customer_message: false }
    const { setup } = await (await patch({ action: 'skip', step: 'teste' })).json()
    expect(setup).toMatchObject({ resolved: true, complete: false, completedAt: null, showCard: false })
    expect(upserts).toHaveLength(1)
  })

  it('hiding records who hid it; showing clears it', async () => {
    const hidden = await (await patch({ action: 'hide' })).json()
    expect(hidden.setup).toMatchObject({ hidden: true, showCard: false })
    expect(upserts[0].hidden_by).toBe('user-dona')
    expect(typeof upserts[0].hidden_at).toBe('string')

    const shown = await (await patch({ action: 'show' })).json()
    expect(shown.setup).toMatchObject({ hidden: false, showCard: true })
    expect(upserts[1]).toMatchObject({ hidden_at: null, hidden_by: null })
  })

  it('the agency with full consent can do it for the client', async () => {
    caller = { id: 'user-agencia', role: 'admin', viaAgency: true }
    expect((await patch({ action: 'skip', step: 'equipe' })).status).toBe(200)
  })

  it('a suspended CRM changes nothing', async () => {
    caller = { id: 'user-dona', role: 'owner', status: 'suspended' }
    expect((await patch({ action: 'hide' })).status).toBe(403)
    expect(upserts).toEqual([])
  })

  it('before migration 083 it says the list is not there yet', async () => {
    migrated = false
    expect((await patch({ action: 'hide' })).status).toBe(409)
  })
})

describe('with the welcome (migration 084)', () => {
  beforeEach(() => {
    welcomeMigrated = true
  })

  it('before 084 the list is the one from 083, with no welcome', async () => {
    welcomeMigrated = false
    const { setup } = await (await GET()).json()
    expect(setup.welcome).toEqual({ status: 'unavailable', autoOpen: false })
    expect(setup.total).toBe(4)
  })

  it("sends the owner of a new CRM to the questions, and counts them as the first step", async () => {
    const { setup } = await (await GET()).json()
    expect(setup.welcome).toEqual({ status: 'open', autoOpen: true })
    expect(setup.steps[0]).toMatchObject({ id: 'empresa', status: 'pending', href: '/boas-vindas' })
    expect(setup.total).toBe(5)
  })

  it('does not send an administrator or the agency', async () => {
    caller = { id: 'user-admin', role: 'admin' }
    expect((await (await GET()).json()).setup.welcome.autoOpen).toBe(false)
    caller = { id: 'user-agencia', role: 'admin', viaAgency: true }
    expect((await (await GET()).json()).setup.welcome.autoOpen).toBe(false)
  })

  it('does not send anyone in a suspended CRM, where nothing could be saved', async () => {
    caller = { id: 'user-dona', role: 'owner', status: 'suspended' }
    expect((await (await GET()).json()).setup.welcome.autoOpen).toBe(false)
  })

  it('leaves the CRMs that existed before the welcome as they were', async () => {
    row = { welcome_exempt: true }
    const { setup } = await (await GET()).json()
    expect(setup.welcome).toEqual({ status: 'exempt', autoOpen: false })
    expect(setup.total).toBe(4)
  })

  it('hides the steps the answers ruled out', async () => {
    row = {
      welcome_done_at: '2026-12-03T12:00:00Z',
      welcome_answers: { team: 'solo', origins: ['whatsapp'], wants: ['ia'] },
    }
    const { setup } = await (await GET()).json()
    const ids = setup.steps.map((s: { id: string }) => s.id)
    expect(ids).toEqual(['empresa', 'whatsapp', 'funil', 'teste', 'ia', 'respostas'])
    expect(setup.steps[0].status).toBe('done')
  })

  it('a choice about the list does not touch the welcome', async () => {
    row = { welcome_later_at: '2026-12-03T12:00:00Z' }
    const { setup } = await (await patch({ action: 'skip', step: 'empresa' })).json()
    expect(setup.steps[0]).toMatchObject({ id: 'empresa', status: 'skipped' })
    expect(Object.keys(upserts[0]).some((k) => k.startsWith('welcome'))).toBe(false)
  })
})

describe('steps done in the list (Fase 3)', () => {
  // The funnel the CRM seeds by itself: there, and still to be looked at.
  const FUNNEL = {
    name: DEFAULT_PIPELINE_NAME,
    stages: DEFAULT_PIPELINE_STAGES.map((stage) => stage.name),
  }
  const SEEDED = { ...NEW_CRM, whatsapp_connected: true, pipelines: 1, single_pipeline: FUNNEL }
  /** The steps still to do that open in place. */
  const toDoHere = (setup: { steps: { id: string; inline: boolean; status: string }[] }) =>
    setup.steps.filter((s) => s.inline && s.status === 'pending').map((s) => s.id)

  it('tells the owner which steps open in place, and brings the funnel to review', async () => {
    signals = SEEDED
    const { setup } = await (await GET()).json()
    expect(toDoHere(setup)).toEqual(['funil', 'equipe', 'teste'])
    expect(setup.funnel).toEqual(FUNNEL)
  })

  it('an attendant only watches the test, and is not sent the funnel', async () => {
    signals = SEEDED
    caller = { id: 'user-ana', role: 'agent' }
    const { setup } = await (await GET()).json()
    expect(toDoHere(setup)).toEqual(['teste'])
    expect(setup.funnel).toBeNull()
  })

  it('in a suspended CRM nothing that writes opens in place', async () => {
    signals = { ...SEEDED, whatsapp_connected: false }
    caller = { id: 'user-dona', role: 'owner', status: 'suspended' }
    const { setup } = await (await GET()).json()
    expect(toDoHere(setup)).toEqual([])
  })

  it('accepting the funnel from the step ticks it, and the answer says what is next', async () => {
    signals = SEEDED
    const res = await patch({ action: 'confirm', step: 'funil' })
    expect(res.status).toBe(200)
    const { setup } = await res.json()
    expect(setup.steps.find((s: { id: string }) => s.id === 'funil').status).toBe('done')
    expect(toDoHere(setup)).toEqual(['equipe', 'teste'])
  })
})

describe('the person\'s own welcome (Fase 4)', () => {
  const read = async () => {
    const res = await GET()
    expect(res.status).toBe(200)
    return (await res.json()).setup.person as { status: string; autoOpen: boolean }
  }

  it('opens by itself for a new attendant and a new viewer', async () => {
    member = { welcomed_at: null, welcome_exempt: false }
    caller = { id: 'user-bia', role: 'agent' }
    expect(await read()).toEqual({ status: 'open', autoOpen: true })
    caller = { id: 'user-leo', role: 'viewer' }
    expect(await read()).toEqual({ status: 'open', autoOpen: true })
  })

  it('never for the owner or an admin: they have the list', async () => {
    member = { welcomed_at: null, welcome_exempt: false }
    caller = { id: 'user-dona', role: 'owner' }
    expect(await read()).toEqual({ status: 'open', autoOpen: false })
    caller = { id: 'user-gerente', role: 'admin' }
    expect(await read()).toEqual({ status: 'open', autoOpen: false })
  })

  it('never twice, and never for who was already in the CRM', async () => {
    caller = { id: 'user-bia', role: 'agent' }
    member = { welcomed_at: '2026-12-03T12:00:00Z', welcome_exempt: false }
    expect(await read()).toEqual({ status: 'seen', autoOpen: false })
    member = { welcomed_at: null, welcome_exempt: true }
    expect(await read()).toEqual({ status: 'exempt', autoOpen: false })
  })

  it('never in a suspended CRM', async () => {
    member = { welcomed_at: null, welcome_exempt: false }
    caller = { id: 'user-bia', role: 'agent', status: 'suspended' }
    expect(await read()).toEqual({ status: 'open', autoOpen: false })
  })

  it('the agency has no membership here, so no welcome — and nothing is read for it', async () => {
    caller = { id: 'user-agencia', role: 'admin', viaAgency: true }
    expect(await read()).toEqual({ status: 'unavailable', autoOpen: false })
    expect(memberReads).toBe(0)
  })

  it('before migration 085 the list answers as before', async () => {
    member = 'before-085'
    caller = { id: 'user-bia', role: 'agent' }
    expect(await read()).toEqual({ status: 'unavailable', autoOpen: false })
  })

  it('choices on the list carry it along too', async () => {
    member = { welcomed_at: null, welcome_exempt: false }
    const res = await patch({ action: 'skip', step: 'equipe' })
    expect(res.status).toBe(200)
    expect((await res.json()).setup.person).toEqual({ status: 'open', autoOpen: false })
  })
})

describe('asking the agency for help (Fase 5)', () => {
  const help = async () => ((await (await GET()).json()) as { setup: { help: unknown } }).setup.help

  it('the owner may ask; the steps already asked about come along', async () => {
    expect(await help()).toEqual({ canAsk: true, asked: [] })
    helpRows = [{ step: 'whatsapp' }, { step: 'not-a-step' }]
    expect(await help()).toEqual({ canAsk: true, asked: ['whatsapp'] })
  })

  it('an attendant, the agency itself and a suspended CRM are not offered to ask', async () => {
    caller = { id: 'user-bia', role: 'agent' }
    expect(await help()).toMatchObject({ canAsk: false })
    caller = { id: 'user-agencia', role: 'admin', viaAgency: true }
    expect(await help()).toMatchObject({ canAsk: false })
    caller = { id: 'user-dona', role: 'owner', status: 'suspended' }
    expect(await help()).toMatchObject({ canAsk: false })
  })

  it('before migration 086 nobody is offered to ask, and the list carries on', async () => {
    helpMigrated = false
    const res = await GET()
    expect(res.status).toBe(200)
    const json = await res.json()
    expect(json.setup.help).toEqual({ canAsk: false, asked: [] })
    expect(json.setup.total).toBeGreaterThan(0)
  })

  it('asking sends the step, changes nothing on the list, and answers with it asked', async () => {
    const res = await patch({ action: 'help', step: 'whatsapp' })
    expect(res.status).toBe(200)
    expect(helpCalls).toEqual([{ p_account_id: CRM, p_step: 'whatsapp' }])
    expect(upserts).toEqual([])
    expect((await res.json()).setup.help).toEqual({ canAsk: true, asked: ['whatsapp'] })
  })

  it('the agency inside the CRM is told plainly, and nothing is sent', async () => {
    caller = { id: 'user-agencia', role: 'admin', viaAgency: true }
    const res = await patch({ action: 'help', step: 'whatsapp' })
    expect(res.status).toBe(400)
    expect(helpCalls).toEqual([])
  })

  it('an attendant cannot ask, and a step that is not one is refused', async () => {
    caller = { id: 'user-bia', role: 'agent' }
    expect((await patch({ action: 'help', step: 'whatsapp' })).status).toBe(403)
    caller = { id: 'user-dona', role: 'owner' }
    expect((await patch({ action: 'help', step: 'nada' })).status).toBe(400)
    expect(helpCalls).toEqual([])
  })

  it('before migration 086 asking answers 409; a refusal from the database answers 403', async () => {
    helpMigrated = false
    expect((await patch({ action: 'help', step: 'whatsapp' })).status).toBe(409)
    helpMigrated = true
    helpError = { code: '42501', message: 'Este CRM está suspenso' }
    expect((await patch({ action: 'help', step: 'whatsapp' })).status).toBe(403)
  })
})
