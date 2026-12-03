import { beforeEach, describe, expect, it, vi } from 'vitest'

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
/** null = the migration is not applied. */
let migrated = true
let row: Row | null = null
let upserts: Row[] = []
let refuseWrites = false

function fakeSsrClient() {
  return {
    auth: {
      getUser: async () => ({ data: { user: caller ? { id: caller.id } : null }, error: null }),
    },
    rpc: async (fn: string) => {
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
      if (fn === 'account_setup_signals') {
        return migrated
          ? { data: signals, error: null }
          : { data: null, error: { code: 'PGRST202', message: 'function not found' } }
      }
      return { data: null, error: null }
    },
    from(table: string) {
      if (table !== 'account_setup') throw new Error(`unexpected table ${table}`)
      return {
        select: () => ({
          eq: () => ({
            maybeSingle: async () =>
              migrated
                ? { data: row, error: null }
                : { data: null, error: { code: 'PGRST205', message: 'table not found' } },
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
  row = null
  upserts = []
  refuseWrites = false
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
