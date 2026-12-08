import { beforeEach, describe, expect, it, vi } from 'vitest'

// ---------------------------------------------------------------------
// The "só fotos" webhook (102): it records the connection state and
// nothing else — a message that shows up is dropped, never ingested.
// ---------------------------------------------------------------------

let row: Record<string, unknown> | null
let updates: Record<string, unknown>[]

vi.mock('@/lib/automations/admin-client', () => ({
  supabaseAdmin: () => ({
    from: (table: string) => {
      expect(table).toBe('foto_leitores')
      return {
        select: () => ({
          eq: () => ({ maybeSingle: async () => ({ data: row, error: null }) }),
        }),
        update: (patch: Record<string, unknown>) => ({
          eq: async () => {
            updates.push(patch)
            return { error: null }
          },
        }),
      }
    },
  }),
}))
vi.mock('@/lib/whatsapp/encryption', () => ({ decrypt: (v: string) => `plain:${v}` }))

import { POST } from './route'

const call = (body: unknown, token = 'hook') =>
  POST(new Request('http://localhost/x', { method: 'POST', body: JSON.stringify(body) }), {
    params: Promise.resolve({ token }),
  })

beforeEach(() => {
  row = { id: 'r1', instance_token: 'enc', escopo: 'crm' }
  updates = []
})

describe('POST /api/fotos/leitor/webhook/[token]', () => {
  it('records the connection state', async () => {
    const res = await call({ EventType: 'connection', token: 'plain:enc', instance: { status: 'connected' } })
    expect(res.status).toBe(200)
    expect(updates).toHaveLength(1)
    expect(updates[0]).toMatchObject({ status: 'connected' })
  })

  it('drops messages: they come through the official API', async () => {
    const res = await call({ EventType: 'messages', token: 'plain:enc', message: { text: 'oi' } })
    expect(await res.json()).toEqual({ ok: true, ignored: true })
    expect(updates).toEqual([])
  })

  it('refuses another instance\'s token, and an unknown path', async () => {
    expect((await call({ EventType: 'connection', token: 'other', instance: { status: 'connected' } })).status).toBe(404)
    row = null
    expect((await call({ EventType: 'connection', instance: { status: 'connected' } })).status).toBe(404)
    expect(updates).toEqual([])
  })
})
