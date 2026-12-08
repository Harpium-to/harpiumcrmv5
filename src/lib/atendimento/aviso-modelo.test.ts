import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { memoryDb, type MemoryDb } from '@/lib/testing/memory-supabase'
import { extractVariableIndices, validateTemplatePayload } from '@/lib/whatsapp/template-validators'

const h = vi.hoisted(() => ({
  provider: 'meta' as 'uazapi' | 'meta' | null,
  submit: vi.fn(),
}))

vi.mock('@/lib/channels/whatsapp-route', () => ({
  resolveWhatsAppProvider: async () => h.provider,
}))
vi.mock('@/lib/whatsapp/encryption', () => ({ decrypt: (v: string) => `plain:${v}` }))
vi.mock('@/lib/whatsapp/meta-api', () => ({
  META_API_BASE: 'https://graph.test/v1',
  submitMessageTemplate: (...a: unknown[]) => h.submit(...a),
}))

import { alertTemplatePayload, ensureAlertTemplate, oneLine, siteUrl } from './aviso-modelo'

const ACC = 'acc-1'
let mem: MemoryDb

beforeEach(() => {
  h.provider = 'meta'
  h.submit.mockReset().mockResolvedValue({ id: 'meta-t1', status: 'PENDING', category: 'UTILITY' })
  mem = memoryDb({
    seed: {
      message_templates: [],
      whatsapp_config: [{ account_id: ACC, waba_id: 'waba-1', access_token: 'enc' }],
    },
  })
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

describe('the notice template', () => {
  it('passes the same checks as a template made by hand', () => {
    expect(() => validateTemplatePayload(alertTemplatePayload('https://crm.harpium.com.br'))).not.toThrow()
  })

  it('never ends the body in a variable (Meta refuses it)', () => {
    const body = alertTemplatePayload('https://crm.x').body_text
    expect(extractVariableIndices(body)).toEqual([1, 2])
    expect(body.trimEnd()).not.toMatch(/\}\}$/)
    expect(body.trimStart()).not.toMatch(/^\{\{/)
  })

  it('links the button to the inbox of this CRM', () => {
    const [button] = alertTemplatePayload('https://crm.x').buttons ?? []
    expect(button).toMatchObject({ type: 'URL', url: 'https://crm.x/inbox?{{1}}' })
  })
})

describe('oneLine and siteUrl', () => {
  it('flattens line breaks and long spaces and cuts long text', () => {
    expect(oneLine('Maria\n\nespera\t há     20 min ')).toBe('Maria espera há 20 min')
    const cut = oneLine('x'.repeat(50), 10)
    expect(cut).toHaveLength(10)
    expect(cut.endsWith('…')).toBe(true)
  })

  it('uses the given origin, then the site setting, then the CRM address', () => {
    expect(siteUrl('https://a.test/')).toBe('https://a.test')
    vi.stubEnv('NEXT_PUBLIC_SITE_URL', 'https://b.test//')
    expect(siteUrl()).toBe('https://b.test')
    vi.stubEnv('NEXT_PUBLIC_SITE_URL', '')
    expect(siteUrl()).toBe('https://crm.harpium.com.br')
  })
})

describe('ensureAlertTemplate', () => {
  const run = () => ensureAlertTemplate(mem.client, { accountId: ACC, actorUserId: 'admin-1', site: 'https://crm.x' })

  it('is not needed off the official API', async () => {
    h.provider = 'uazapi'
    expect(await run()).toEqual({ status: 'not_needed' })
    expect(h.submit).not.toHaveBeenCalled()
  })

  it('creates it once and sends it to Meta for approval', async () => {
    const state = await run()
    expect(state).toMatchObject({ status: 'PENDING', category: 'Utility', rejectionReason: null })
    expect(h.submit).toHaveBeenCalledTimes(1)
    expect(h.submit.mock.calls[0][0]).toMatchObject({ wabaId: 'waba-1', accessToken: 'plain:enc' })
    const [row] = mem.rows('message_templates')
    expect(row).toMatchObject({
      account_id: ACC,
      user_id: 'admin-1',
      name: 'aviso_cliente_sem_resposta',
      language: 'pt_BR',
      status: 'PENDING',
      meta_template_id: 'meta-t1',
    })
  })

  it('keeps an approved one as it is', async () => {
    mem.rows('message_templates').push({
      id: 't1',
      account_id: ACC,
      name: 'aviso_cliente_sem_resposta',
      language: 'pt_BR',
      status: 'APPROVED',
      category: 'Utility',
      created_at: '2026-12-08T10:00:00Z',
    })
    expect(await run()).toMatchObject({ status: 'APPROVED' })
    expect(h.submit).not.toHaveBeenCalled()
    expect(mem.rows('message_templates')).toHaveLength(1)
  })

  it('asks Meta about a pending one and keeps the answer', async () => {
    mem.rows('message_templates').push({
      id: 't1',
      account_id: ACC,
      name: 'aviso_cliente_sem_resposta',
      language: 'pt_BR',
      status: 'PENDING',
      meta_template_id: 'meta-t1',
      created_at: '2026-12-08T10:00:00Z',
    })
    const fetchMock = vi.fn<(url: string) => Promise<Response>>(async () =>
      new Response(JSON.stringify({ id: 'meta-t1', status: 'REJECTED', category: 'MARKETING', rejected_reason: 'INVALID_FORMAT' })),
    )
    vi.stubGlobal('fetch', fetchMock)
    expect(await run()).toMatchObject({ status: 'REJECTED', category: 'Marketing', rejectionReason: 'INVALID_FORMAT' })
    expect(String(fetchMock.mock.calls[0][0])).toContain('https://graph.test/v1/meta-t1?fields=')
    expect(mem.rows('message_templates')[0]).toMatchObject({ status: 'REJECTED', rejection_reason: 'INVALID_FORMAT' })
  })

  it('adopts the one Meta already has when the name is taken', async () => {
    h.submit.mockRejectedValueOnce(new Error('Message template already exists'))
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        new Response(
          JSON.stringify({
            data: [{ id: 'meta-old', name: 'aviso_cliente_sem_resposta', language: 'pt_BR', status: 'APPROVED', category: 'UTILITY' }],
          }),
        ),
      ),
    )
    expect(await run()).toMatchObject({ status: 'APPROVED' })
    expect(mem.rows('message_templates')[0]).toMatchObject({ meta_template_id: 'meta-old', status: 'APPROVED' })
  })

  it('keeps a refusal at submission as a draft with the reason', async () => {
    h.submit.mockRejectedValueOnce(new Error('Erro na API da Meta: 400'))
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ data: [] }))))
    expect(await run()).toMatchObject({ status: 'DRAFT', error: 'Erro na API da Meta: 400' })
    // A draft never reached Meta, so the next call tries again.
    h.submit.mockResolvedValueOnce({ id: 'meta-t2', status: 'PENDING' })
    expect(await run()).toMatchObject({ status: 'PENDING' })
    expect(mem.rows('message_templates')).toHaveLength(1)
  })

  it('says what is missing when the WhatsApp has no WABA id', async () => {
    mem = memoryDb({ seed: { message_templates: [], whatsapp_config: [{ account_id: ACC, access_token: 'enc' }] } })
    expect(await run()).toMatchObject({ status: 'missing' })
    expect(h.submit).not.toHaveBeenCalled()
  })
})
