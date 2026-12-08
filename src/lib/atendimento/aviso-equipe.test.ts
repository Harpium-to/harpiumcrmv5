import { beforeEach, describe, expect, it, vi } from 'vitest'

import { memoryDb, type MemoryDb } from '@/lib/testing/memory-supabase'

const h = vi.hoisted(() => ({
  provider: 'uazapi' as 'uazapi' | 'meta' | 'evolution' | null,
  sendText: vi.fn(),
  sendTemplate: vi.fn(),
  noteOrigin: vi.fn(),
}))

vi.mock('@/lib/channels/whatsapp-route', () => ({
  resolveWhatsAppProvider: async () => h.provider,
}))
vi.mock('@/lib/channels/unofficial-send', () => ({
  sendUnofficialTextToPhone: (...a: unknown[]) => h.sendText(...a),
}))
vi.mock('@/lib/whatsapp/meta-api', () => ({
  sendTemplateMessage: (...a: unknown[]) => h.sendTemplate(...a),
}))
vi.mock('@/lib/whatsapp/encryption', () => ({ decrypt: (v: string) => `plain:${v}` }))
vi.mock('@/lib/custos/whatsapp', () => ({
  noteSendOrigin: (...a: unknown[]) => h.noteOrigin(...a),
}))

import { sendTeamAlert, testAlertContent, type TeamAlertArgs } from './aviso-equipe'

const ACC = 'acc-1'

function args(over: Partial<TeamAlertArgs> = {}): TeamAlertArgs {
  return {
    accountId: ACC,
    phone: '+55 11 99999-1234',
    userId: 'user-1',
    kind: 'teste',
    text: 'Aviso em texto',
    crmName: 'Clínica Sorriso',
    summary: 'Maria Souza\nespera há 20 min',
    linkQuery: 'c=conv-1',
    ...over,
  }
}

let mem: MemoryDb
let claim: ReturnType<typeof vi.fn>

function setup(seed: Record<string, Record<string, unknown>[]> = {}) {
  mem = memoryDb({ seed: { team_alerts: [], ...seed } })
  claim = vi.fn(async (_fn: string, p: Record<string, unknown>) => {
    const id = `alert-${mem.rows('team_alerts').length + 1}`
    mem.rows('team_alerts').push({ id, account_id: p.p_account, phone: p.p_phone, status: 'pending' })
    return { data: { id }, error: null }
  })
  Object.assign(mem.client, { rpc: claim })
}

const alertRow = (id: string) => mem.rows('team_alerts').find((r) => r.id === id)

beforeEach(() => {
  h.provider = 'uazapi'
  h.sendText.mockReset().mockResolvedValue({ externalId: 'uaz-1' })
  h.sendTemplate.mockReset().mockResolvedValue({ messageId: 'wamid.1' })
  h.noteOrigin.mockReset()
  setup()
})

describe('sendTeamAlert', () => {
  it('refuses a phone without country and area code, before taking a slot', async () => {
    const r = await sendTeamAlert(mem.client, args({ phone: '9999-1234' }))
    expect(r).toEqual({ ok: false, reason: 'bad_phone' })
    expect(claim).not.toHaveBeenCalled()
  })

  it('says when the CRM has no WhatsApp connected', async () => {
    h.provider = null
    expect(await sendTeamAlert(mem.client, args())).toEqual({ ok: false, reason: 'not_connected' })
  })

  it('UAZAPI: takes a slot, sends the text to the digits and records it as sent', async () => {
    const r = await sendTeamAlert(mem.client, args({ minGapSeconds: 60, hourlyCap: 5, actorId: 'admin-1' }))
    expect(r).toEqual({ ok: true, alertId: 'alert-1', provider: 'uazapi', externalId: 'uaz-1' })
    expect(claim).toHaveBeenCalledWith('team_alert_claim', {
      p_account: ACC,
      p_user: 'user-1',
      p_phone: '5511999991234',
      p_kind: 'teste',
      p_min_gap_seconds: 60,
      p_hourly_cap: 5,
      p_actor: 'admin-1',
    })
    expect(h.sendText).toHaveBeenCalledWith(mem.client, 'uazapi', ACC, '5511999991234', 'Aviso em texto')
    expect(alertRow('alert-1')).toMatchObject({ status: 'sent', provider: 'uazapi', external_id: 'uaz-1' })
    // UAZAPI is not billed per message.
    expect(h.noteOrigin).not.toHaveBeenCalled()
  })

  it('uses the default limits: 10 minutes per number, 20 per hour', async () => {
    await sendTeamAlert(mem.client, args())
    expect(claim.mock.calls[0][1]).toMatchObject({ p_min_gap_seconds: 600, p_hourly_cap: 20 })
  })

  it('does not send when the number got one too recently', async () => {
    claim.mockResolvedValueOnce({ data: { refused: 'intervalo', retry_at: '2026-12-08T12:10:00Z' }, error: null })
    const r = await sendTeamAlert(mem.client, args())
    expect(r).toEqual({ ok: false, reason: 'intervalo', retryAt: '2026-12-08T12:10:00Z' })
    expect(h.sendText).not.toHaveBeenCalled()
  })

  it('sends nothing without the history table (098 missing)', async () => {
    claim.mockResolvedValueOnce({ data: null, error: { message: 'function team_alert_claim does not exist' } })
    const r = await sendTeamAlert(mem.client, args())
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.reason).toBe('no_history')
    expect(h.sendText).not.toHaveBeenCalled()
  })

  it('records a failed send with its reason and frees nothing else', async () => {
    h.sendText.mockRejectedValueOnce(new Error('UAZAPI desconectada'))
    const r = await sendTeamAlert(mem.client, args())
    expect(r).toEqual({ ok: false, reason: 'send_failed', detail: 'UAZAPI desconectada' })
    expect(alertRow('alert-1')).toMatchObject({ status: 'failed', error: 'UAZAPI desconectada' })
  })

  it('official API: waits for the approved template, without taking a slot', async () => {
    h.provider = 'meta'
    setup({
      message_templates: [
        {
          id: 't1',
          account_id: ACC,
          name: 'aviso_cliente_sem_resposta',
          language: 'pt_BR',
          status: 'PENDING',
          created_at: '2026-12-08T10:00:00Z',
        },
      ],
    })
    const r = await sendTeamAlert(mem.client, args())
    expect(r).toMatchObject({ ok: false, reason: 'template_not_ready', template: { status: 'PENDING' } })
    expect(claim).not.toHaveBeenCalled()
    expect(h.sendTemplate).not.toHaveBeenCalled()
  })

  it('official API: sends the template with the CRM, a one-line summary and the link, and notes the cost', async () => {
    h.provider = 'meta'
    setup({
      message_templates: [
        {
          id: 't1',
          account_id: ACC,
          name: 'aviso_cliente_sem_resposta',
          language: 'pt_BR',
          status: 'APPROVED',
          body_text: 'Aviso de atendimento do CRM {{1}}: {{2}}\n\nToque…',
          buttons: [{ type: 'URL', text: 'Abrir no CRM', url: 'https://crm.harpium.com.br/inbox?{{1}}' }],
          created_at: '2026-12-08T10:00:00Z',
        },
      ],
      whatsapp_config: [{ account_id: ACC, phone_number_id: 'pn-1', access_token: 'enc' }],
    })
    const r = await sendTeamAlert(mem.client, args())
    expect(r).toEqual({ ok: true, alertId: 'alert-1', provider: 'meta', externalId: 'wamid.1' })
    const call = h.sendTemplate.mock.calls[0][0]
    expect(call).toMatchObject({
      phoneNumberId: 'pn-1',
      accessToken: 'plain:enc',
      to: '5511999991234',
      templateName: 'aviso_cliente_sem_resposta',
      language: 'pt_BR',
      messageParams: {
        body: ['Clínica Sorriso', 'Maria Souza espera há 20 min'],
        buttonParams: { 0: 'c=conv-1' },
      },
    })
    expect(call.template.id).toBe('t1')
    expect(h.noteOrigin).toHaveBeenCalledWith(ACC, 'wamid.1', 'aviso')
    expect(h.sendText).not.toHaveBeenCalled()
  })
})

describe('testAlertContent', () => {
  it('greets by first name and links to the inbox', () => {
    const c = testAlertContent({ crmName: 'Clínica Sorriso', personName: 'Ana Paula', site: 'https://crm.x' })
    expect(c.text).toContain('Teste de aviso · Clínica Sorriso')
    expect(c.text).toContain('Oi, Ana!')
    expect(c.text).toContain('https://crm.x/inbox')
    expect(c.summary).not.toMatch(/\n/)
    expect(c.linkQuery).toBe('aviso=teste')
  })
})
