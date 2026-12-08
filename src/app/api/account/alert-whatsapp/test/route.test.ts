import { beforeEach, describe, expect, it, vi } from 'vitest'

import { memoryDb, type MemoryDb } from '@/lib/testing/memory-supabase'

// ---------------------------------------------------------------------------
// "Enviar teste" over HTTP (098): who may test which number, the wait for
// Meta's approval, and a sent test marking the number as tested. The send
// itself is tested in src/lib/atendimento/aviso-equipe.test.ts.
// ---------------------------------------------------------------------------

const CRM = 'acct-1'

const h = vi.hoisted(() => ({
  ctx: { userId: 'admin-1', accountId: 'acct-1', role: 'admin', status: 'active' } as Record<string, unknown>,
  mem: null as MemoryDb | null,
  template: { status: 'not_needed' } as Record<string, unknown>,
  send: vi.fn(),
  ensureContact: vi.fn(),
}))

vi.mock('@/lib/auth/account', async () => {
  const { NextResponse } = await import('next/server')
  return {
    getCurrentAccount: async () => h.ctx,
    toErrorResponse: (err: unknown) => NextResponse.json({ error: String(err) }, { status: 500 }),
  }
})
vi.mock('@/lib/automations/admin-client', () => ({ supabaseAdmin: () => h.mem!.client }))
vi.mock('@/lib/atendimento/aviso-modelo', async (orig) => ({
  ...(await orig<typeof import('@/lib/atendimento/aviso-modelo')>()),
  ensureAlertTemplate: async () => h.template,
  siteUrl: () => 'https://crm.test',
}))
vi.mock('@/lib/atendimento/contato-equipe', () => ({
  ensureTeamContact: (...a: unknown[]) => h.ensureContact(...a),
}))
vi.mock('@/lib/atendimento/aviso-equipe', async (orig) => ({
  ...(await orig<typeof import('@/lib/atendimento/aviso-equipe')>()),
  sendTeamAlert: (...a: unknown[]) => h.send(...a),
}))

import { POST } from './route'

const post = (body?: unknown) =>
  POST(
    new Request('https://crm.test/api/account/alert-whatsapp/test', {
      method: 'POST',
      body: body === undefined ? undefined : JSON.stringify(body),
    }),
  )

beforeEach(() => {
  h.ctx = { userId: 'admin-1', accountId: CRM, role: 'admin', status: 'active' }
  h.template = { status: 'not_needed' }
  h.send.mockReset().mockResolvedValue({ ok: true, alertId: 'a1', provider: 'uazapi', externalId: 'x' })
  h.ensureContact.mockReset().mockResolvedValue('contact-1')
  h.mem = memoryDb({
    seed: {
      account_members: [
        { account_id: CRM, user_id: 'admin-1' },
        { account_id: CRM, user_id: 'agent-1' },
      ],
      member_alert_whatsapp: [
        { account_id: CRM, user_id: 'admin-1', phone: '5511999991234', verified_at: null },
        { account_id: CRM, user_id: 'agent-1', phone: '5511988887777', verified_at: null },
      ],
      accounts: [{ id: CRM, name: 'Clínica Sorriso' }],
      profiles: [{ user_id: 'agent-1', full_name: 'Bruno Lima' }],
    },
  })
})

const saved = (user: string) =>
  h.mem!.rows('member_alert_whatsapp').find((r) => r.user_id === user && r.account_id === CRM)

describe('POST /api/account/alert-whatsapp/test', () => {
  it('sends the test to the caller and marks the number as tested', async () => {
    const res = await post()
    expect(res.status).toBe(200)
    expect(await res.json()).toMatchObject({ sent: true, provider: 'uazapi' })
    expect(h.send.mock.calls[0][1]).toMatchObject({
      accountId: CRM,
      phone: '5511999991234',
      userId: 'admin-1',
      kind: 'teste',
      crmName: 'Clínica Sorriso',
      minGapSeconds: 60,
    })
    expect(saved('admin-1')?.verified_at).toBeTruthy()
  })

  it('sample: a made-up "cliente sem resposta" notice, as the real ones look (099)', async () => {
    const res = await post({ sample: true })
    expect(res.status).toBe(200)
    const args = h.send.mock.calls[0][1]
    expect(args).toMatchObject({ kind: 'teste', linkQuery: 'filtro=sem-resposta' })
    expect(args.text).toMatch(/^⏰ Clínica Sorriso · cliente sem resposta/)
    expect(args.text).toContain('Maria (exemplo) está esperando há 20 min.')
    expect(args.text).toContain('https://crm.test/inbox?filtro=sem-resposta')
    expect(args.text).not.toContain('c=exemplo')
    expect(args.text).toContain('(Este é um aviso de teste.)')
    expect(saved('admin-1')?.verified_at).toBeTruthy()
  })

  it('lets an admin test a teammate, and greets the teammate by name', async () => {
    const res = await post({ user_id: 'agent-1' })
    expect(res.status).toBe(200)
    expect(h.send.mock.calls[0][1].text).toContain('Oi, Bruno!')
    expect(h.ensureContact).toHaveBeenCalledWith(h.mem!.client, {
      accountId: CRM,
      phone: '5511988887777',
      name: 'Bruno Lima',
    })
    expect(saved('agent-1')?.verified_at).toBeTruthy()
  })

  it('refuses an agent testing someone else', async () => {
    h.ctx = { ...h.ctx, userId: 'agent-1', role: 'agent' }
    const res = await post({ user_id: 'admin-1' })
    expect(res.status).toBe(403)
    expect(h.send).not.toHaveBeenCalled()
  })

  it('asks to save a number first', async () => {
    h.mem!.rows('member_alert_whatsapp').splice(0)
    const res = await post()
    expect(res.status).toBe(400)
    expect(h.send).not.toHaveBeenCalled()
  })

  it('waits for Meta to approve the template, without sending', async () => {
    h.template = { status: 'PENDING', category: 'Utility', rejectionReason: null, error: null }
    const res = await post()
    expect(res.status).toBe(409)
    const json = await res.json()
    expect(json).toMatchObject({ sent: false, reason: 'template_not_ready' })
    expect(json.error).toContain('aprovando')
    expect(h.send).not.toHaveBeenCalled()
    expect(saved('admin-1')?.verified_at).toBeNull()
  })

  it('leaves the number untested when the WhatsApp did not send', async () => {
    h.send.mockResolvedValueOnce({ ok: false, reason: 'send_failed', detail: 'desconectado' })
    const res = await post()
    expect(res.status).toBe(502)
    expect((await res.json()).error).toContain('desconectado')
    expect(saved('admin-1')?.verified_at).toBeNull()
  })

  it('says to wait after a test a moment ago', async () => {
    h.send.mockResolvedValueOnce({ ok: false, reason: 'intervalo', retryAt: '2026-12-08T12:01:00Z' })
    const res = await post()
    expect(res.status).toBe(429)
    expect(await res.json()).toMatchObject({ reason: 'intervalo', retry_at: '2026-12-08T12:01:00Z' })
  })

  it('does nothing in a suspended CRM', async () => {
    h.ctx = { ...h.ctx, status: 'suspended' }
    expect((await post()).status).toBe(403)
    expect(h.send).not.toHaveBeenCalled()
  })
})
