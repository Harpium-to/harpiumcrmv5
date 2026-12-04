import { beforeEach, describe, expect, it, vi } from 'vitest'

// ---------------------------------------------------------------------
// /api/conversations/[id]/contexto: what the Inbox shows about who the
// person is (088). The rules (situation, when to read again, the
// prompt) live in lib/contexto with their own tests. Pinned here: GET
// spends nothing and says who may ask for a reading; POST reads only
// when due unless forced, needs the CRM's AI, logs the use, and never
// reads a conversation of another CRM.
// ---------------------------------------------------------------------

let role: 'owner' | 'agent' | 'viewer' = 'agent'
let status: 'active' | 'suspended' = 'active'
let visible: boolean
let aiRow: { is_active: boolean; api_key: string | null } | null
let config: Record<string, unknown> | null
let estado: { situacao: string; dados: string; contexto: unknown; ler: boolean }
let reads: number
let logged: { source: string }[]

const supabase = {
  from: (table: string) => ({
    select: () => ({
      eq: () => ({
        maybeSingle: async () =>
          table === 'conversations'
            ? { data: visible ? { id: 'conv-1', contact_id: 'ct-1' } : null, error: null }
            : { data: aiRow, error: null },
      }),
    }),
  }),
}

vi.mock('@/lib/auth/account', () => {
  class ForbiddenError extends Error {}
  const ctx = () => ({ supabase, accountId: 'acc-1', userId: 'u-1', role, status })
  return {
    getCurrentAccount: vi.fn(async () => ctx()),
    requireRole: vi.fn(async () => {
      if (status === 'suspended' || role === 'viewer') throw new ForbiddenError('não')
      return ctx()
    }),
    toErrorResponse: (err: unknown) =>
      new Response(JSON.stringify({ error: String(err) }), {
        status: err instanceof ForbiddenError ? 403 : 500,
      }),
  }
})
vi.mock('@/lib/ai/admin-client', () => ({ supabaseAdmin: () => ({ admin: true }) }))
vi.mock('@/lib/ai/config', () => ({ loadAiConfig: vi.fn(async () => config) }))
vi.mock('@/lib/ai/usage', () => ({
  logAiUsage: vi.fn(async (_db: unknown, args: { source: string }) => {
    logged.push(args)
  }),
}))
vi.mock('@/lib/contexto/servidor', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/contexto/servidor')>()),
  estadoDoContexto: vi.fn(async () => estado),
  lerConversa: vi.fn(async () => {
    reads += 1
    return {
      dados: 'negociacao',
      usage: { promptTokens: 10, completionTokens: 5, totalTokens: 15 },
      contexto: {
        situacao: 'cliente',
        situacao_dados: 'negociacao',
        assunto: 'Pede a segunda via do boleto',
        historico: 'Matriculou em 12/10.',
        como_tratar: 'É aluna: suporte.',
        ultima_mensagem_em: '2026-12-03T12:00:00Z',
        gerado_em: '2026-12-03T12:01:00Z',
      },
    }
  }),
}))

import { GET, POST } from './route'

const params = { params: Promise.resolve({ id: 'conv-1' }) }
const get = () => GET(new Request('http://localhost/api/conversations/conv-1/contexto'), params)
const post = (body: unknown = {}) =>
  POST(
    new Request('http://localhost/api/conversations/conv-1/contexto', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    }),
    params,
  )

beforeEach(() => {
  role = 'agent'
  status = 'active'
  visible = true
  aiRow = { is_active: true, api_key: 'enc' }
  config = { provider: 'openai', model: 'gpt', apiKey: 'k', systemPrompt: null }
  estado = { situacao: 'negociacao', dados: 'negociacao', contexto: null, ler: true }
  reads = 0
  logged = []
})

describe('GET', () => {
  it('shows the situation and says the conversation should be read', async () => {
    const res = await get()
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({
      situacao: 'negociacao',
      dados: 'negociacao',
      contexto: null,
      pode_ler: true,
      ler: true,
      contact_id: 'ct-1',
      etiqueta_sugerida: null,
    })
    expect(reads).toBe(0)
  })

  it('without the CRM’s AI, the data situation alone', async () => {
    aiRow = { is_active: false, api_key: 'enc' }
    expect(await (await get()).json()).toMatchObject({ situacao: 'negociacao', pode_ler: false, ler: false })
    aiRow = null
    expect(await (await get()).json()).toMatchObject({ pode_ler: false })
  })

  it('a viewer or a suspended CRM sees it but does not ask for readings', async () => {
    role = 'viewer'
    expect(await (await get()).json()).toMatchObject({ pode_ler: false, ler: false })
    role = 'agent'
    status = 'suspended'
    expect(await (await get()).json()).toMatchObject({ pode_ler: false, ler: false })
  })

  it('a conversation of another CRM is not found', async () => {
    visible = false
    expect((await get()).status).toBe(404)
  })
})

describe('POST', () => {
  it('reads, stores and logs the use as "context"', async () => {
    const res = await post()
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({
      situacao: 'cliente',
      dados: 'negociacao',
      contexto: {
        situacao: 'cliente',
        assunto: 'Pede a segunda via do boleto',
        historico: 'Matriculou em 12/10.',
        como_tratar: 'É aluna: suporte.',
        gerado_em: '2026-12-03T12:01:00Z',
      },
      pode_ler: true,
      ler: false,
      contact_id: 'ct-1',
      etiqueta_sugerida: null,
    })
    expect(reads).toBe(1)
    expect(logged.map((l) => l.source)).toEqual(['context'])
  })

  it('does not pay again when nothing changed — unless "Atualizar"', async () => {
    estado = { ...estado, ler: false }
    expect((await post()).status).toBe(200)
    expect(reads).toBe(0)
    await post({ force: true })
    expect(reads).toBe(1)
  })

  it('needs the CRM’s AI', async () => {
    config = null
    const res = await post({ force: true })
    expect(res.status).toBe(400)
    expect((await res.json()).code).toBe('ai_not_configured')
    expect(reads).toBe(0)
  })

  it('a viewer or a suspended CRM cannot ask for a reading', async () => {
    role = 'viewer'
    expect((await post({ force: true })).status).toBe(403)
    role = 'agent'
    status = 'suspended'
    expect((await post({ force: true })).status).toBe(403)
    expect(reads).toBe(0)
  })

  it('never reads a conversation of another CRM', async () => {
    visible = false
    expect((await post({ force: true })).status).toBe(404)
    expect(reads).toBe(0)
  })
})
