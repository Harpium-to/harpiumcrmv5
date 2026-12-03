import { beforeEach, describe, expect, it, vi } from 'vitest'

// ---------------------------------------------------------------------------
// The "Fazer um teste" step over HTTP: what it is told while it waits.
//
// The real getCurrentAccount runs here; the session and the two tables the
// route reads come from a fake SSR client, which also records how the
// messages were asked for (only a customer's, only this CRM's, the last one).
// ---------------------------------------------------------------------------

type Row = Record<string, unknown>

const CRM = 'acct-clinica-sol'

let caller: { id: string; role: 'owner' | 'admin' | 'agent' | 'viewer' } | null = null
let messages: Row[] = []
let messagesError: Row | null = null
let paired: Row | null = null
let asked: { filters: [string, unknown][]; order: unknown; limit: unknown } | null = null

function fakeSsrClient() {
  return {
    auth: {
      getUser: async () => ({ data: { user: caller ? { id: caller.id } : null }, error: null }),
    },
    rpc: async (fn: string) => {
      if (fn !== 'current_account_context' || !caller) return { data: null, error: null }
      return {
        data: {
          account_id: CRM,
          account_name: 'Clínica Sol',
          role: caller.role,
          status: 'active',
          via_agency: false,
        },
        error: null,
      }
    },
    from(table: string) {
      if (table === 'messages') {
        const query = { filters: [] as [string, unknown][], order: null as unknown, limit: null as unknown }
        asked = query
        const chain = {
          select: () => chain,
          eq: (column: string, value: unknown) => {
            query.filters.push([column, value])
            return chain
          },
          order: (column: string, options: unknown) => {
            query.order = [column, options]
            return chain
          },
          limit: async (n: number) => {
            query.limit = n
            return messagesError
              ? { data: null, error: messagesError }
              : { data: messages.slice(0, n), error: null }
          },
        }
        return chain
      }
      if (table === 'uazapi_config') {
        return {
          select: () => ({
            eq: () => ({ maybeSingle: async () => ({ data: paired, error: null }) }),
          }),
        }
      }
      throw new Error(`unexpected table ${table}`)
    },
  }
}

vi.mock('@/lib/supabase/server', () => ({ createClient: async () => fakeSsrClient() }))

import { GET } from './route'

beforeEach(() => {
  caller = { id: 'user-dona', role: 'owner' }
  messages = []
  messagesError = null
  paired = null
  asked = null
  vi.spyOn(console, 'error').mockImplementation(() => {})
})

describe('GET /api/setup/test', () => {
  it('needs a session', async () => {
    caller = null
    expect((await GET()).status).toBe(401)
  })

  it('nothing arrived yet: it keeps waiting', async () => {
    const res = await GET()
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ arrived: false, conversationId: null, number: null })
    expect(res.headers.get('Cache-Control')).toBe('no-store')
  })

  it('looks only for a message a customer sent to this CRM, the last one', async () => {
    await GET()
    expect(asked?.filters).toEqual([
      ['conversations.account_id', CRM],
      ['sender_type', 'customer'],
    ])
    expect(asked?.order).toEqual(['created_at', { ascending: false }])
    expect(asked?.limit).toBe(1)
  })

  it('says it arrived, and in which conversation', async () => {
    messages = [{ conversation_id: 'conv-1' }, { conversation_id: 'conv-0' }]
    expect(await (await GET()).json()).toEqual({
      arrived: true,
      conversationId: 'conv-1',
      number: null,
    })
  })

  it('anyone in the CRM can watch the test, an attendant included', async () => {
    caller = { id: 'user-ana', role: 'viewer' }
    messages = [{ conversation_id: 'conv-1' }]
    const res = await GET()
    expect(res.status).toBe(200)
    expect((await res.json()).arrived).toBe(true)
  })

  it('gives the number paired by QR code, in digits', async () => {
    paired = { paired_phone: '+55 (63) 99999-0000', enabled: true }
    expect((await (await GET()).json()).number).toBe('5563999990000')
  })

  it('a pairing that is switched off is not a number to send the test to', async () => {
    paired = { paired_phone: '5563999990000', enabled: false }
    expect((await (await GET()).json()).number).toBeNull()
    paired = { paired_phone: null, enabled: true }
    expect((await (await GET()).json()).number).toBeNull()
  })

  it('a failed read is "nothing yet", not an error on the screen', async () => {
    messagesError = { code: '57014', message: 'timeout' }
    const res = await GET()
    expect(res.status).toBe(200)
    expect((await res.json()).arrived).toBe(false)
  })
})
