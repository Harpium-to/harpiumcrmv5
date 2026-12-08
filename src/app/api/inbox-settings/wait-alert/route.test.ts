import { beforeEach, describe, expect, it, vi } from 'vitest'

import { memoryDb, type MemoryDb } from '@/lib/testing/memory-supabase'

// ---------------------------------------------------------------------------
// The "sem resposta" rule over HTTP (099): an admin saves it, everything it
// names must be this CRM's, a typed number becomes an "Equipe" contact, and
// turning it on with the official API gets the notice template going.
// ---------------------------------------------------------------------------

const CRM = 'acct-1'
const TEAM = '00000000-0000-4000-8000-00000000aaaa'
const TAG = '00000000-0000-4000-8000-00000000bbbb'
const BOB = '00000000-0000-4000-8000-0000000000b2'
const OTHER = '00000000-0000-4000-8000-0000000000ff'

const h = vi.hoisted(() => ({
  ctx: {} as Record<string, unknown>,
  mem: null as MemoryDb | null,
  provider: 'uazapi' as string | null,
  ensureTemplate: vi.fn(),
  ensureContact: vi.fn(),
}))

vi.mock('@/lib/auth/account', async () => {
  const { NextResponse } = await import('next/server')
  class ForbiddenError extends Error {}
  return {
    getCurrentAccount: async () => ({ ...h.ctx, supabase: h.mem!.client }),
    requireRole: async () => {
      if (h.ctx.role !== 'admin' && h.ctx.role !== 'owner') throw new ForbiddenError('Só admin')
      return { ...h.ctx, supabase: h.mem!.client }
    },
    toErrorResponse: (err: unknown) =>
      NextResponse.json({ error: String(err) }, { status: err instanceof ForbiddenError ? 403 : 500 }),
  }
})
vi.mock('@/lib/automations/admin-client', () => ({ supabaseAdmin: () => h.mem!.client }))
vi.mock('@/lib/channels/whatsapp-route', () => ({ resolveWhatsAppProvider: async () => h.provider }))
vi.mock('@/lib/atendimento/aviso-modelo', async (orig) => ({
  ...(await orig<typeof import('@/lib/atendimento/aviso-modelo')>()),
  ensureAlertTemplate: (...a: unknown[]) => h.ensureTemplate(...a),
}))
vi.mock('@/lib/atendimento/contato-equipe', () => ({
  ensureTeamContact: (...a: unknown[]) => h.ensureContact(...a),
}))

import { GET, PUT } from './route'

const put = (rule: unknown) =>
  PUT(
    new Request('https://crm.test/api/inbox-settings/wait-alert', {
      method: 'PUT',
      body: JSON.stringify({ rule }),
    }),
  )

const RULE = {
  enabled: true,
  levels: [
    { minutes: 15, to: { kind: 'responsavel' } },
    { minutes: 60, to: { kind: 'gestores' } },
  ],
  business_hours_only: true,
  show_excerpt: true,
}

const stored = () => h.mem!.rows('inbox_settings').find((r) => r.account_id === CRM)?.wait_alert

beforeEach(() => {
  h.ctx = { userId: 'admin-1', accountId: CRM, role: 'admin', status: 'active' }
  h.provider = 'uazapi'
  h.ensureTemplate.mockReset().mockResolvedValue({ status: 'PENDING', category: 'Utility', rejectionReason: null, error: null })
  h.ensureContact.mockReset().mockResolvedValue('contact-1')
  h.mem = memoryDb({
    seed: {
      inbox_settings: [],
      teams: [{ id: TEAM, account_id: CRM }],
      tags: [{ id: TAG, account_id: CRM }],
      account_members: [{ account_id: CRM, user_id: BOB }],
    },
    unique: { inbox_settings: [(r) => String(r.account_id)] },
  })
})

describe('/api/inbox-settings/wait-alert', () => {
  it('GET: null while it was never set', async () => {
    const res = await GET()
    expect(await res.json()).toEqual({ available: true, rule: null })
  })

  it('PUT: an admin saves the rule, and GET reads it back', async () => {
    const res = await put(RULE)
    expect(res.status).toBe(200)
    const saved = stored() as typeof RULE & { since?: string }
    expect(saved).toMatchObject(RULE)
    expect(await (await GET()).json()).toEqual({ available: true, rule: saved })
  })

  it('turning it on stamps "since"; editing while on keeps it; the caller cannot set it', async () => {
    const before = Date.now()
    const on = (await (await put({ ...RULE, since: '2020-01-01T00:00:00.000Z' })).json()) as { rule: { since: string } }
    expect(Date.parse(on.rule.since)).toBeGreaterThanOrEqual(before - 1000)

    // Already on since 08/12: an edit keeps that moment.
    h.mem!.rows('inbox_settings')[0].wait_alert = { ...RULE, since: '2026-12-08T12:00:00.000Z' }
    const edit = (await (await put({ ...RULE, show_excerpt: false })).json()) as { rule: { since: string } }
    expect(edit.rule.since).toBe('2026-12-08T12:00:00.000Z')

    // Off: no "since"; on again: a new one.
    const off = (await (await put({ ...RULE, enabled: false })).json()) as { rule: { since?: string } }
    expect(off.rule.since).toBeUndefined()
    h.mem!.rows('inbox_settings')[0].wait_alert = { ...RULE, enabled: false }
    const again = (await (await put(RULE)).json()) as { rule: { since: string } }
    expect(Date.parse(again.rule.since)).toBeGreaterThanOrEqual(before - 1000)
  })

  it('refuses an agent', async () => {
    h.ctx.role = 'agent'
    expect((await put(RULE)).status).toBe(403)
    expect(stored()).toBeUndefined()
  })

  it('refuses a rule the database would refuse, saying why', async () => {
    const res = await put({ ...RULE, levels: [{ minutes: 2, to: { kind: 'gestores' } }] })
    expect(res.status).toBe(400)
    expect((await res.json()).error).toMatch(/5 min/)
  })

  it('accepts only this CRM\'s setores, tags and people', async () => {
    const ok = await put({
      ...RULE,
      levels: [{ minutes: 15, to: { kind: 'pessoas', user_ids: [BOB] } }],
      scope: { assigned: 'todas', team_ids: [TEAM], skip_tag_ids: [TAG] },
    })
    expect(ok.status).toBe(200)

    for (const bad of [
      { ...RULE, scope: { team_ids: [OTHER] } },
      { ...RULE, scope: { skip_tag_ids: [OTHER] } },
      { ...RULE, levels: [{ minutes: 15, to: { kind: 'pessoas', user_ids: [OTHER] } }] },
    ]) {
      expect((await put(bad)).status).toBe(400)
    }
  })

  it('a typed number: saved with 55 and tagged "Equipe"', async () => {
    const res = await put({ ...RULE, levels: [{ minutes: 15, to: { kind: 'numero', phone: '(11) 99999-1234' } }] })
    expect(res.status).toBe(200)
    expect((stored() as { levels: { to: { phone: string } }[] }).levels[0].to.phone).toBe('5511999991234')
    expect(h.ensureContact).toHaveBeenCalledWith(h.mem!.client, {
      accountId: CRM,
      phone: '5511999991234',
      name: 'Avisos da equipe',
    })
  })

  it('turned on with the official API, the template is created now', async () => {
    h.provider = 'meta'
    const res = await put(RULE)
    expect((await res.json()).template).toMatchObject({ status: 'PENDING' })
    expect(h.ensureTemplate).toHaveBeenCalledTimes(1)

    // Off, or on UAZAPI: no template.
    h.ensureTemplate.mockClear()
    await put({ ...RULE, enabled: false })
    h.provider = 'uazapi'
    await put(RULE)
    expect(h.ensureTemplate).not.toHaveBeenCalled()
  })
})
