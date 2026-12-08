import { beforeEach, describe, expect, it, vi } from 'vitest'

import { CRM_UNIQUE_KEYS, memoryDb, type MemoryDb, type Row } from '@/lib/testing/memory-supabase'

const h = vi.hoisted(() => ({ send: vi.fn() }))

vi.mock('./aviso-equipe', () => ({
  sendTeamAlert: (...a: unknown[]) => h.send(...a),
}))

import { processarAvisosSemResposta, refusalOutcome, resolveRecipients, type WaitTeam } from './aviso-sem-resposta'
import { DEFAULT_WAIT_ALERT_RULE, type WaitAlertRule } from './regra-espera'

const ACC = 'acc-1'
const ALICE = 'user-alice' // owner, tested number
const MIA = 'user-mia' // admin, number not tested
const BOB = 'user-bob' // agent, tested number
const CAROL = 'user-carol' // agent, no number
const SITE = 'https://crm.example.com'

// Tuesday 2026-12-08, 12:00 in São Paulo.
const NOW = new Date('2026-12-08T15:00:00Z')
const ago = (minutes: number) => new Date(NOW.getTime() - minutes * 60_000).toISOString()

interface Conv {
  id: string
  contact_name: string
  assigned_agent_id: string | null
  assigned_name: string | null
  wait_started_at: string
  still_waiting: boolean
}

let mem: MemoryDb
let convs: Conv[]
let rule: WaitAlertRule
let manager: string | null

function conv(id: string, minutes: number, assigned: string | null = BOB): Conv {
  const c: Conv = {
    id,
    contact_name: `Cliente ${id}`,
    assigned_agent_id: assigned,
    assigned_name: assigned ? `Nome ${assigned}` : null,
    wait_started_at: ago(minutes),
    still_waiting: true,
  }
  convs.push(c)
  return c
}

const marksOf = (id: string) => mem.rows('wait_alerts').filter((m) => m.conversation_id === id)

function setup() {
  convs = []
  rule = structuredClone(DEFAULT_WAIT_ALERT_RULE)
  manager = null
  mem = memoryDb({
    seed: {
      account_members: [
        { account_id: ACC, user_id: ALICE, role: 'owner' },
        { account_id: ACC, user_id: MIA, role: 'admin' },
        { account_id: ACC, user_id: BOB, role: 'agent' },
        { account_id: ACC, user_id: CAROL, role: 'agent' },
      ],
      member_alert_whatsapp: [
        { account_id: ACC, user_id: ALICE, phone: '5511911110000', verified_at: '2026-12-01T00:00:00Z' },
        { account_id: ACC, user_id: MIA, phone: '5511922220000', verified_at: null },
        { account_id: ACC, user_id: BOB, phone: '5511933330000', verified_at: '2026-12-01T00:00:00Z' },
      ],
      wait_alerts: [],
      notifications: [],
    },
    unique: {
      ...CRM_UNIQUE_KEYS,
      wait_alerts: [(r: Row) => `${r.conversation_id}|${r.wait_started_at}|${r.level}|${r.recipient}`],
    },
  })

  // The two RPCs, as 099 answers them, over the in-memory rows.
  const rpc = vi.fn(async (fn: string) => {
    if (fn === 'wait_alert_candidates') {
      const data = convs
        .filter((c) => c.still_waiting)
        .map((c) => ({
          conversation_id: c.id,
          account_id: ACC,
          contact_id: `contact-${c.id}`,
          contact_name: c.contact_name,
          contact_phone: null,
          assigned_agent_id: c.assigned_agent_id,
          assigned_name: c.assigned_name,
          team_id: null,
          team_name: null,
          wait_started_at: c.wait_started_at,
          last_customer_text: 'Oi?',
          rule,
          hours: null,
          timezone: 'America/Sao_Paulo',
          crm_name: 'Clínica Sorriso',
          manager_user_id: manager,
          marked_levels: [
            ...new Set(
              marksOf(c.id)
                .filter((m) => m.wait_started_at === c.wait_started_at)
                .map((m) => m.level as number),
            ),
          ],
        }))
        .filter((c) => rule.enabled && c.marked_levels.length < rule.levels.length)
      return { data, error: null }
    }
    if (fn === 'wait_alert_pending') {
      const data = mem
        .rows('wait_alerts')
        .filter((m) => m.whatsapp === 'pending')
        .map((m) => {
          const c = convs.find((x) => x.id === m.conversation_id)!
          return {
            ...m,
            created_at: (m.test_created_at as string | undefined) ?? NOW.toISOString(),
            still_waiting: c.still_waiting && c.wait_started_at === m.wait_started_at,
            rule_on: rule.enabled,
            show_excerpt: rule.show_excerpt !== false,
            contact_name: c.contact_name,
            contact_phone: null,
            assigned_name: c.assigned_name,
            team_name: null,
            last_customer_text: 'Oi?',
            crm_name: 'Clínica Sorriso',
          }
        })
      return { data, error: null }
    }
    return { data: null, error: { code: 'PGRST202', message: `unknown ${fn}` } }
  })
  Object.assign(mem.client, { rpc })
}

const run = () => processarAvisosSemResposta(mem.client, { now: NOW, site: SITE })

let alertSeq = 0
beforeEach(() => {
  setup()
  alertSeq = 0
  h.send.mockReset()
  h.send.mockImplementation(async () => ({ ok: true, alertId: `alert-${++alertSeq}`, provider: 'uazapi', externalId: 'x' }))
})

describe('processarAvisosSemResposta', () => {
  it('level 1: the owner of the conversation gets the bell and one WhatsApp', async () => {
    conv('c1', 30)
    const r = await run()

    expect(marksOf('c1')).toEqual([
      expect.objectContaining({ level: 1, recipient: `user:${BOB}`, phone: '5511933330000', whatsapp: 'sent', team_alert_id: 'alert-1' }),
    ])
    expect(mem.rows('notifications')).toEqual([
      expect.objectContaining({ user_id: BOB, type: 'cliente_esperando', conversation_id: 'c1', title: 'Cliente esperando resposta' }),
    ])
    expect(h.send).toHaveBeenCalledTimes(1)
    const args = h.send.mock.calls[0][1]
    expect(args).toMatchObject({ accountId: ACC, phone: '5511933330000', userId: BOB, kind: 'sem_resposta', linkQuery: 'c=c1' })
    expect(args.text).toContain('Cliente c1 está esperando há 30 min.')
    expect(args.text).toContain(`${SITE}/inbox?c=c1`)
    expect(r).toMatchObject({ marked: 1, bells: 1, sent: 1 })
  })

  it('never warns twice for the same level and wait', async () => {
    conv('c1', 30)
    await run()
    const again = await run()
    expect(again).toMatchObject({ marked: 0, bells: 0, sent: 0 })
    expect(h.send).toHaveBeenCalledTimes(1)
    expect(mem.rows('notifications')).toHaveLength(1)
  })

  it('two passes at once: only one of them warns', async () => {
    conv('c1', 30)
    const [a, b] = await Promise.all([run(), run()])
    expect(a.marked + b.marked).toBe(1)
    expect(mem.rows('notifications')).toHaveLength(1)
  })

  it('nobody has it: the gestores (owner and admins) instead', async () => {
    conv('c1', 30, null)
    await run()
    const who = marksOf('c1').map((m) => m.recipient).sort()
    expect(who).toEqual([`user:${ALICE}`, `user:${MIA}`])
    // Mia's number was never tested: the bell only.
    expect(marksOf('c1').find((m) => m.user_id === MIA)?.whatsapp).toBe('none')
    expect(h.send).toHaveBeenCalledTimes(1)
    expect(h.send.mock.calls[0][1].phone).toBe('5511911110000')
    expect(mem.rows('notifications').map((n) => n.user_id).sort()).toEqual([ALICE, MIA])
  })

  it('someone without a number gets the bell only', async () => {
    conv('c1', 30, CAROL)
    await run()
    expect(marksOf('c1')).toEqual([expect.objectContaining({ user_id: CAROL, whatsapp: 'none', phone: null })])
    expect(h.send).not.toHaveBeenCalled()
    expect(mem.rows('notifications')).toHaveLength(1)
  })

  it('level 2 goes to the gestores once its time passed; both levels at once ring one bell each', async () => {
    conv('c1', 90, ALICE)
    await run()
    const marks = marksOf('c1').map((m) => `${m.level}:${m.recipient}`).sort()
    expect(marks).toEqual([`1:user:${ALICE}`, `2:user:${ALICE}`, `2:user:${MIA}`])
    // Alice is in both levels: one bell, the higher one.
    const bells = mem.rows('notifications')
    expect(bells.filter((n) => n.user_id === ALICE)).toEqual([
      expect.objectContaining({ title: 'Cliente ainda sem resposta' }),
    ])
    // And one WhatsApp line for the conversation, not two.
    expect(h.send).toHaveBeenCalledTimes(1)
    expect(h.send.mock.calls[0][1].linkQuery).toBe('c=c1')
  })

  it('several conversations for one number go in one message', async () => {
    conv('c1', 30)
    conv('c2', 45)
    await run()
    expect(h.send).toHaveBeenCalledTimes(1)
    const args = h.send.mock.calls[0][1]
    expect(args.linkQuery).toBe('filtro=sem-resposta')
    expect(args.text).toMatch(/^⏰ Clínica Sorriso · 2 clientes sem resposta\n• Cliente c2: 45 min/)
    expect(mem.rows('wait_alerts').every((m) => m.whatsapp === 'sent')).toBe(true)
  })

  it('counts only the opening hours: a message from the night is not late at 8h05', async () => {
    // Tuesday 08:05 in São Paulo; the customer wrote at 23:00.
    const at = new Date('2026-12-08T11:05:00Z')
    convs.push({
      id: 'c1',
      contact_name: 'Cliente c1',
      assigned_agent_id: BOB,
      assigned_name: 'Bob',
      wait_started_at: '2026-12-08T02:00:00.000Z',
      still_waiting: true,
    })
    expect((await processarAvisosSemResposta(mem.client, { now: at, site: SITE })).marked).toBe(0)
    // On the clock it is 9 h: level 1 (Bob) and level 2 (Alice and Mia).
    rule.business_hours_only = false
    expect((await processarAvisosSemResposta(mem.client, { now: at, site: SITE })).marked).toBe(3)
  })

  it('inside the 10-minute gap the notice waits and joins the next one', async () => {
    h.send.mockResolvedValueOnce({ ok: false, reason: 'intervalo', retryAt: ago(-5) })
    conv('c1', 30)
    const first = await run()
    expect(first.waiting).toBe(1)
    expect(marksOf('c1')[0].whatsapp).toBe('pending')

    conv('c2', 20)
    await run()
    expect(h.send).toHaveBeenCalledTimes(2)
    expect(h.send.mock.calls[1][1].linkQuery).toBe('filtro=sem-resposta')
    expect(mem.rows('wait_alerts').every((m) => m.whatsapp === 'sent')).toBe(true)
  })

  it('a customer answered meanwhile is dropped from the notice', async () => {
    h.send.mockResolvedValueOnce({ ok: false, reason: 'intervalo' })
    const c1 = conv('c1', 30)
    await run()
    c1.still_waiting = false
    const r = await run()
    expect(marksOf('c1')[0]).toMatchObject({ whatsapp: 'skipped', reason: 'respondida' })
    expect(r.skipped).toBe(1)
    expect(h.send).toHaveBeenCalledTimes(1)
  })

  it('a pending notice too old is dropped; so is one whose rule was turned off', async () => {
    h.send.mockResolvedValue({ ok: false, reason: 'intervalo' })
    conv('c1', 30)
    await run()
    marksOf('c1')[0].test_created_at = ago(3 * 60)
    await run()
    expect(marksOf('c1')[0]).toMatchObject({ whatsapp: 'skipped', reason: 'expirou' })

    conv('c2', 30)
    await run()
    rule.enabled = false
    await run()
    expect(marksOf('c2')[0]).toMatchObject({ whatsapp: 'skipped', reason: 'desligado' })
  })

  it('past the hourly cap, or without an approved template: the bell only', async () => {
    h.send.mockResolvedValueOnce({ ok: false, reason: 'teto' })
    conv('c1', 30)
    await run()
    expect(marksOf('c1')[0]).toMatchObject({ whatsapp: 'skipped', reason: 'teto' })

    h.send.mockResolvedValueOnce({ ok: false, reason: 'template_not_ready' })
    conv('c2', 30, ALICE)
    await run()
    expect(marksOf('c2')[0]).toMatchObject({ whatsapp: 'skipped', reason: 'template_not_ready' })
    expect(mem.rows('notifications')).toHaveLength(2)
  })

  it('a send that failed is recorded with why', async () => {
    h.send.mockResolvedValueOnce({ ok: false, reason: 'send_failed', detail: 'timeout' })
    conv('c1', 30)
    const r = await run()
    expect(marksOf('c1')[0]).toMatchObject({ whatsapp: 'failed', reason: 'send_failed: timeout' })
    expect(r.failed).toBe(1)
  })

  it('a typed number gets the WhatsApp, with no bell', async () => {
    rule.levels = [{ minutes: 15, to: { kind: 'numero', phone: '5511944440000' } }]
    conv('c1', 30)
    await run()
    expect(marksOf('c1')).toEqual([
      expect.objectContaining({ recipient: 'phone:5511944440000', user_id: null, whatsapp: 'sent' }),
    ])
    expect(mem.rows('notifications')).toHaveLength(0)
    expect(h.send.mock.calls[0][1]).toMatchObject({ phone: '5511944440000', userId: null })
  })

  it('the setor deadline (level 0): sent even with the rule off, as "passou do prazo"', async () => {
    rule.enabled = false
    const c = conv('c1', 30)
    mem.rows('wait_alerts').push({
      id: 'mark-prazo',
      account_id: ACC,
      conversation_id: 'c1',
      wait_started_at: c.wait_started_at,
      level: 0,
      recipient: `user:${BOB}`,
      user_id: BOB,
      phone: '5511933330000',
      whatsapp: 'pending',
    })
    const r = await run()
    expect(r.sent).toBe(1)
    const args = h.send.mock.calls[0][1]
    expect(args).toMatchObject({ kind: 'prazo_setor', phone: '5511933330000', linkQuery: 'c=c1' })
    expect(args.text.split('\n')[0]).toBe('⏰ Clínica Sorriso · passou do prazo do setor')
    expect(marksOf('c1')[0]).toMatchObject({ whatsapp: 'sent' })
  })

  it('the deadline and the rule for the same number: one message, one line per conversation', async () => {
    const c = conv('c1', 30)
    mem.rows('wait_alerts').push({
      id: 'mark-prazo',
      account_id: ACC,
      conversation_id: 'c1',
      wait_started_at: c.wait_started_at,
      level: 0,
      recipient: `user:${BOB}`,
      user_id: BOB,
      phone: '5511933330000',
      whatsapp: 'pending',
    })
    await run()
    expect(h.send).toHaveBeenCalledTimes(1)
    const args = h.send.mock.calls[0][1]
    expect(args.kind).toBe('sem_resposta')
    expect(args.linkQuery).toBe('c=c1')
    expect(args.text.split('\n')[0]).toBe('⏰ Clínica Sorriso · passou do prazo do setor')
    expect(mem.rows('wait_alerts').every((m) => m.whatsapp === 'sent')).toBe(true)
  })

  it('without 099 it does nothing, quietly', async () => {
    Object.assign(mem.client, {
      rpc: async () => ({ data: null, error: { code: 'PGRST202', message: 'Could not find the function wait_alert_candidates' } }),
    })
    const err = vi.spyOn(console, 'error').mockImplementation(() => {})
    expect(await run()).toEqual({ marked: 0, bells: 0, sent: 0, skipped: 0, failed: 0, waiting: 0 })
    expect(err).not.toHaveBeenCalled()
    err.mockRestore()
  })
})

describe('resolveRecipients', () => {
  const team: WaitTeam = {
    members: new Map([
      [ALICE, 'owner'],
      [MIA, 'admin'],
      [BOB, 'agent'],
    ]),
    numbers: new Map(),
  }
  const row = { assigned_agent_id: BOB, manager_user_id: 'user-agency' }

  it('responsavel: whoever has it; gone from the team → the gestores', () => {
    expect(resolveRecipients({ kind: 'responsavel' }, row, team).users).toEqual([BOB])
    expect(resolveRecipients({ kind: 'responsavel' }, { ...row, assigned_agent_id: 'gone' }, team).users).toEqual([
      ALICE,
      MIA,
    ])
  })

  it('pessoas: only who is still in the team; nobody left → the gestores', () => {
    expect(resolveRecipients({ kind: 'pessoas', user_ids: [BOB, 'gone'] }, row, team).users).toEqual([BOB])
    expect(resolveRecipients({ kind: 'pessoas', user_ids: ['gone'] }, row, team).users).toEqual([ALICE, MIA])
  })

  it('gestor_agencia: the agency manager; none → the gestores', () => {
    expect(resolveRecipients({ kind: 'gestor_agencia' }, row, team).users).toEqual(['user-agency'])
    expect(resolveRecipients({ kind: 'gestor_agencia' }, { ...row, manager_user_id: null }, team).users).toEqual([
      ALICE,
      MIA,
    ])
  })

  it('numero: the number, nobody in the team', () => {
    expect(resolveRecipients({ kind: 'numero', phone: '5511944440000' }, row, team)).toEqual({
      users: [],
      phones: ['5511944440000'],
    })
  })
})

describe('refusalOutcome', () => {
  it('waits on the gap, fails on a failed send, skips the rest', () => {
    expect(refusalOutcome('intervalo')).toBe('wait')
    expect(refusalOutcome('send_failed')).toBe('failed')
    expect(refusalOutcome('teto')).toBe('skipped')
    expect(refusalOutcome('not_connected')).toBe('skipped')
  })
})
