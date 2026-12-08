import { beforeEach, describe, expect, it, vi } from 'vitest'

// ---------------------------------------------------------------------
// POST /api/contacts/avatars: the Inbox asks for the pictures of the
// conversations it shows. The rules of asking live in
// lib/contacts/avatar (own tests). Pinned here: only this CRM's
// contacts, 20 at most, nothing without UAZAPI, nothing in a suspended
// CRM.
// ---------------------------------------------------------------------

const A = '11111111-1111-4111-8111-111111111111'
const B = '22222222-2222-4222-8222-222222222222'
const OTHER = '33333333-3333-4333-8333-333333333333'

let status: 'active' | 'suspended' = 'active'
let cfg: Record<string, unknown> | null
/** Contacts this person can read in their CRM (RLS). */
let visible: string[]
let asked: string[][]

vi.mock('@/lib/auth/account', () => ({
  getCurrentAccount: vi.fn(async () => ({
    accountId: 'acc-1',
    status,
    supabase: {
      from: () => ({
        select: () => ({
          eq: (_c: string, account: string) => ({
            in: async (_col: string, ids: string[]) => ({
              data: account === 'acc-1' ? ids.filter((id) => visible.includes(id)).map((id) => ({ id })) : [],
              error: null,
            }),
          }),
        }),
      }),
    },
  })),
  toErrorResponse: (err: unknown) => new Response(JSON.stringify({ error: String(err) }), { status: 500 }),
}))
vi.mock('@/lib/automations/admin-client', () => ({ supabaseAdmin: () => ({}) }))
vi.mock('@/lib/uazapi/config', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/uazapi/config')>()),
  getUazapiConfig: vi.fn(async () => cfg),
}))
vi.mock('@/lib/whatsapp/encryption', () => ({ decrypt: (v: string) => `plain:${v}` }))
vi.mock('@/lib/contacts/avatar', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/contacts/avatar')>()),
  refreshContactAvatars: vi.fn(async (_admin: unknown, _acc: string, fontes: { kind: string; srv: { token: string } }[], ids: string[]) => {
    expect(fontes).toEqual([{ kind: 'uazapi', srv: { baseUrl: 'https://uaz.example', token: 'plain:enc' } }])
    asked.push(ids)
    return new Map(ids.filter((id) => id === A).map((id) => [id, `https://storage/${id}.jpg`]))
  }),
}))

import { POST } from './route'

const call = (body: unknown) =>
  POST(
    new Request('http://localhost/api/contacts/avatars', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    }),
  )

beforeEach(() => {
  status = 'active'
  cfg = { enabled: true, status: 'connected', base_url: 'https://uaz.example', instance_token: 'enc' }
  visible = [A, B]
  asked = []
})

describe('POST /api/contacts/avatars', () => {
  it('asks only about this CRM\'s contacts, and answers with the new pictures', async () => {
    const res = await call({ ids: [A, B, OTHER, 'not-an-id', A] })
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ available: true, photos: { [A]: `https://storage/${A}.jpg` } })
    expect(asked).toEqual([[A, B]])
  })

  it('20 at a time', async () => {
    const many = Array.from({ length: 30 }, (_, i) => `${String(i).padStart(8, '0')}-1111-4111-8111-111111111111`)
    visible = many
    await call({ ids: many })
    expect(asked[0]).toHaveLength(20)
  })

  it('without UAZAPI there is nothing to ask through', async () => {
    cfg = null
    expect(await (await call({ ids: [A] })).json()).toEqual({ available: false, photos: {} })
    cfg = { enabled: false, status: 'connected', base_url: 'https://uaz.example', instance_token: 'enc' }
    expect(await (await call({ ids: [A] })).json()).toEqual({ available: false, photos: {} })
    expect(asked).toEqual([])
  })

  it('nor through a phone that is not paired', async () => {
    cfg = { enabled: true, status: 'disconnected', base_url: 'https://uaz.example', instance_token: 'enc' }
    expect(await (await call({ ids: [A] })).json()).toEqual({ available: false, photos: {} })
    expect(asked).toEqual([])
  })

  it('a suspended CRM saves nothing', async () => {
    status = 'suspended'
    expect(await (await call({ ids: [A] })).json()).toEqual({ available: true, photos: {} })
    expect(asked).toEqual([])
  })

  it('refuses a request without ids', async () => {
    expect((await call({})).status).toBe(400)
    expect((await call({ ids: 'x' })).status).toBe(400)
  })
})
