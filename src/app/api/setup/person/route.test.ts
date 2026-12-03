import { beforeEach, describe, expect, it, vi } from 'vitest'

// ---------------------------------------------------------------------------
// Each person's welcome over HTTP (Fase 4): what the three screens start
// from, and "I have seen it".
//
// The real getCurrentAccount runs here; the session, the person's row in
// account_members, their profile and the RPC come from a fake SSR client.
// The function's own rules (only your own row, kept at the first time) are
// tested on the real database in supabase/tests/boas-vindas-pessoa.test.ts.
// ---------------------------------------------------------------------------

type Row = Record<string, unknown>

interface Caller {
  id: string
  role: 'owner' | 'admin' | 'agent' | 'viewer'
  viaAgency?: boolean
  status?: 'active' | 'onboarding' | 'suspended'
}

const CRM = 'acct-clinica-sol'

let caller: Caller | null = null
let member: Row | null | 'before-085' = null
let profile: Row | null = null
let rpcError: Row | null = null
let rpcCalls: [string, unknown][] = []
let reads: string[] = []

function fakeSsrClient() {
  return {
    auth: {
      getUser: async () => ({ data: { user: caller ? { id: caller.id } : null }, error: null }),
    },
    rpc: async (fn: string, args: unknown) => {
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
      rpcCalls.push([fn, args])
      return rpcError ? { data: null, error: rpcError } : { data: '2026-12-03T12:00:00Z', error: null }
    },
    from(table: string) {
      reads.push(table)
      const answer = async () => {
        if (table === 'account_members') {
          return member === 'before-085'
            ? { data: null, error: { code: '42703', message: 'column account_members.welcomed_at does not exist' } }
            : { data: member, error: null }
        }
        if (table === 'profiles') return { data: profile, error: null }
        throw new Error(`unexpected table ${table}`)
      }
      const chain = { select: () => chain, eq: () => chain, maybeSingle: answer }
      return chain
    },
  }
}

vi.mock('@/lib/supabase/server', () => ({ createClient: async () => fakeSsrClient() }))

import { GET, POST } from './route'

const post = (body: unknown) =>
  POST(
    new Request('http://localhost/api/setup/person', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: typeof body === 'string' ? body : JSON.stringify(body),
    }),
  )

beforeEach(() => {
  caller = { id: 'user-bia', role: 'agent' }
  member = { role: 'agent', receives_conversations: true, welcomed_at: null, welcome_exempt: false }
  profile = { full_name: 'Bia Souza', avatar_url: null }
  rpcError = null
  rpcCalls = []
  reads = []
  vi.spyOn(console, 'error').mockImplementation(() => {})
})

describe('GET /api/setup/person', () => {
  it('a new attendant gets their name, photo, CRM and "Receber conversas"', async () => {
    const res = await GET()
    expect(res.status).toBe(200)
    expect(res.headers.get('Cache-Control')).toBe('no-store')
    expect(await res.json()).toEqual({
      available: true,
      person: {
        status: 'open',
        role: 'agent',
        userId: 'user-bia',
        crm: 'Clínica Sol',
        name: 'Bia Souza',
        avatarUrl: null,
        receives: true,
        readOnly: false,
      },
    })
  })

  it('a paused attendant sees the switch off', async () => {
    member = { role: 'agent', receives_conversations: false, welcomed_at: null, welcome_exempt: false }
    expect((await (await GET()).json()).person.receives).toBe(false)
  })

  it('a viewer has no switch: they never receive', async () => {
    caller = { id: 'user-leo', role: 'viewer' }
    member = { role: 'viewer', receives_conversations: true, welcomed_at: null, welcome_exempt: false }
    const body = await (await GET()).json()
    expect(body.person).toMatchObject({ role: 'viewer', receives: null })
  })

  it('says where the welcome stands, also when it was seen', async () => {
    member = {
      role: 'agent',
      receives_conversations: true,
      welcomed_at: '2026-12-01T10:00:00Z',
      welcome_exempt: false,
    }
    expect((await (await GET()).json()).person.status).toBe('seen')
  })

  it('a suspended CRM still shows it, read-only', async () => {
    caller = { id: 'user-bia', role: 'agent', status: 'suspended' }
    expect((await (await GET()).json()).person.readOnly).toBe(true)
  })

  it('there is none for the agency, nor before migration 085', async () => {
    caller = { id: 'user-agencia', role: 'admin', viaAgency: true }
    expect(await (await GET()).json()).toEqual({ available: false })
    expect(reads).toEqual([])

    caller = { id: 'user-bia', role: 'agent' }
    member = 'before-085'
    expect(await (await GET()).json()).toEqual({ available: false })
  })

  it('someone without a membership row gets none either', async () => {
    member = null
    expect(await (await GET()).json()).toEqual({ available: false })
  })

  it('signed out is 401', async () => {
    caller = null
    expect((await GET()).status).toBe(401)
  })
})

describe('POST /api/setup/person', () => {
  it('"seen" writes it down on the person\'s own row in this CRM', async () => {
    const res = await post({ action: 'seen' })
    expect(res.status).toBe(200)
    expect(rpcCalls).toEqual([['account_member_mark_welcomed', { p_account_id: CRM }]])
  })

  it('works in a suspended CRM too: it is the person\'s note, not the CRM\'s data', async () => {
    caller = { id: 'user-bia', role: 'agent', status: 'suspended' }
    expect((await post({ action: 'seen' })).status).toBe(200)
  })

  it('anything else is a bad request, and nothing is written', async () => {
    expect((await post({ action: 'later' })).status).toBe(400)
    expect((await post('not json')).status).toBe(400)
    expect(rpcCalls).toEqual([])
  })

  it('the agency has nothing to close', async () => {
    caller = { id: 'user-agencia', role: 'admin', viaAgency: true }
    expect((await post({ action: 'seen' })).status).toBe(200)
    expect(rpcCalls).toEqual([])
  })

  it('before migration 085 it says so', async () => {
    rpcError = { code: 'PGRST202', message: 'Could not find the function' }
    const res = await post({ action: 'seen' })
    expect(res.status).toBe(409)
    expect((await res.json()).error).toMatch(/ainda não estão disponíveis/)
  })

  it('the database\'s refusal keeps its words', async () => {
    rpcError = { code: '42501', message: 'Você não é membro deste CRM' }
    const res = await post({ action: 'seen' })
    expect(res.status).toBe(403)
    expect((await res.json()).error).toBe('Você não é membro deste CRM')
  })

  it('signed out is 401', async () => {
    caller = null
    expect((await post({ action: 'seen' })).status).toBe(401)
  })
})
