import { beforeEach, describe, expect, it, vi } from 'vitest'

// ---------------------------------------------------------------------
// Speaking in Automações (plano IA áudio, Fase 4): the recording comes
// back as text for the box, its cost is logged, nothing is stored.
// ---------------------------------------------------------------------

class Forbidden extends Error {
  status = 403
}

const h = vi.hoisted(() => ({
  role: 'agent' as 'agent' | 'viewer',
  key: 'sk-openai' as string | null,
  transcribe: vi.fn(),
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
vi.mock('@/lib/ai/transcricao', async (orig) => ({
  ...(await orig<typeof import('@/lib/ai/transcricao')>()),
  loadTranscribeKey: async () => (h.key ? { provider: 'openai', key: h.key } : null),
  transcribeAudio: h.transcribe,
}))

const { POST } = await import('./route')

function call(audio: Blob | null) {
  const form = new FormData()
  if (audio) form.set('audio', audio, 'fala.ogg')
  return POST(new Request('http://localhost/api/ai/transcrever-fala', { method: 'POST', body: form }))
}

const fala = () => new Blob([new Uint8Array([79, 103, 103, 83, 1, 2, 3])], { type: 'audio/ogg' })

beforeEach(() => {
  vi.clearAllMocks()
  h.role = 'agent'
  h.key = 'sk-openai'
  h.transcribe.mockResolvedValue({
    text: ' se o cliente não responder o orçamento em 2 dias, manda um lembrete ',
    usage: { promptTokens: 40, completionTokens: 20, totalTokens: 60 },
  })
})

describe('POST /api/ai/transcrever-fala', () => {
  it('turns what was said into text for the box, and logs its cost as "Áudio em texto"', async () => {
    const res = await call(fala())
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({
      text: 'se o cliente não responder o orçamento em 2 dias, manda um lembrete',
    })
    expect(h.transcribe).toHaveBeenCalledWith({ provider: 'openai', key: 'sk-openai' }, {
      bytes: expect.any(Uint8Array),
      mimeType: 'audio/ogg',
    })
    expect(h.log).toHaveBeenCalledWith('admin-client', {
      accountId: 'acc-1',
      conversationId: null,
      source: 'transcription',
      provider: 'openai',
      model: 'gpt-4o-mini-transcribe',
      usage: { promptTokens: 40, completionTokens: 20, totalTokens: 60 },
    })
  })

  it('without the CRM OpenAI key, says where to put it', async () => {
    h.key = null
    const res = await call(fala())
    expect(res.status).toBe(400)
    expect(await res.json()).toMatchObject({ code: 'no_key' })
    expect(h.transcribe).not.toHaveBeenCalled()
  })

  it('refuses no recording, something that is not audio, and a recording past the limit', async () => {
    expect((await call(null)).status).toBe(400)
    expect((await call(new Blob(['oi'], { type: 'text/plain' }))).status).toBe(400)
    expect((await call(new Blob([new Uint8Array(6 * 1024 * 1024)], { type: 'audio/ogg' }))).status).toBe(413)
    expect(h.transcribe).not.toHaveBeenCalled()
  })

  it('OpenAI failing, or nothing said, comes back as an error and puts nothing in the box', async () => {
    h.transcribe.mockResolvedValueOnce(null)
    expect((await call(fala())).status).toBe(502)
    h.transcribe.mockResolvedValueOnce({ text: '   ', usage: null })
    expect((await call(fala())).status).toBe(422)
  })

  it('a reader (viewer) cannot use it', async () => {
    h.role = 'viewer'
    expect((await call(fala())).status).toBe(403)
  })
})
