import { beforeEach, describe, expect, it, vi } from 'vitest'

// ---------------------------------------------------------------------
// "Melhorar texto" na caixa de entrada: devolve a mesma mensagem sem
// erros, registra o custo como rascunho e não envia nem guarda nada.
// ---------------------------------------------------------------------

class Forbidden extends Error {
  status = 403
}

const h = vi.hoisted(() => ({
  role: 'agent' as 'agent' | 'viewer',
  config: { provider: 'anthropic', model: 'claude-haiku-4-5', apiKey: 'sk' } as Record<string, unknown> | null,
  generate: vi.fn(),
  log: vi.fn(),
}))

vi.mock('@/lib/auth/account', () => ({
  requireRole: vi.fn(async () => {
    if (h.role === 'viewer') throw new Forbidden('Sem permissão')
    return { supabase: 'user-client', accountId: 'acc-1', userId: 'user-1' }
  }),
  toErrorResponse: (err: unknown) =>
    new Response(JSON.stringify({ error: String(err) }), { status: err instanceof Forbidden ? 403 : 500 }),
}))
vi.mock('@/lib/ai/admin-client', () => ({ supabaseAdmin: () => 'admin-client' }))
vi.mock('@/lib/rate-limit', () => ({
  checkRateLimit: () => ({ success: true }),
  rateLimitResponse: () => new Response(null, { status: 429 }),
  RATE_LIMITS: { aiDraft: {}, aiDraftAccount: {} },
}))
vi.mock('@/lib/ai/usage', () => ({ logAiUsage: h.log }))
vi.mock('@/lib/ai/config', () => ({ loadAiConfig: async () => h.config }))
vi.mock('@/lib/ai/generate', () => ({ generateReply: h.generate }))

const { POST } = await import('./route')

function call(body: unknown) {
  return POST(
    new Request('http://localhost/api/ai/reescrever', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    }),
  )
}

const usage = { promptTokens: 120, completionTokens: 20, totalTokens: 140 }

beforeEach(() => {
  vi.clearAllMocks()
  h.role = 'agent'
  h.config = { provider: 'anthropic', model: 'claude-haiku-4-5', apiKey: 'sk' }
  h.generate.mockResolvedValue({ text: '"Oi, tudo bem? Você pode vir amanhã às 10h?"', handoff: false, usage })
})

describe('POST /api/ai/reescrever', () => {
  it('devolve o texto reescrito e registra o custo como rascunho', async () => {
    const res = await call({ text: ' oi tudo bem vc pode vir amanha as 10 ', conversation_id: 'conv-1' })
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ text: 'Oi, tudo bem? Você pode vir amanhã às 10h?' })
    const args = h.generate.mock.calls[0][0]
    expect(args.messages).toEqual([
      { role: 'user', content: '<texto>\noi tudo bem vc pode vir amanha as 10\n</texto>' },
    ])
    expect(args.systemPrompt).toContain('não invente nada')
    expect(h.log).toHaveBeenCalledWith('admin-client', expect.objectContaining({
      accountId: 'acc-1',
      conversationId: 'conv-1',
      source: 'draft',
      usage,
    }))
  })

  it('recusa texto vazio ou longo demais sem chamar a IA', async () => {
    expect((await call({ text: '   ' })).status).toBe(400)
    expect((await call({ text: 'a '.repeat(1500) })).status).toBe(400)
    expect(h.generate).not.toHaveBeenCalled()
  })

  it('avisa quando a IA não está configurada', async () => {
    h.config = null
    const res = await call({ text: 'oi tudo bem com voce' })
    expect(res.status).toBe(400)
    expect((await res.json()).code).toBe('ai_not_configured')
  })

  it('quem só visualiza não usa', async () => {
    h.role = 'viewer'
    expect((await call({ text: 'oi tudo bem com voce' })).status).toBe(403)
  })
})
