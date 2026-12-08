import { describe, expect, it } from 'vitest'

import { DEFAULT_BUSINESS_HOURS } from '@/lib/setup/hours'

import {
  DEFAULT_WAIT_ALERT_RULE,
  dueLevels,
  formatWait,
  parseWaitAlertRule,
  waitBell,
  waitedMinutes,
  waitNotice,
  type WaitItem,
} from './regra-espera'

const U1 = '00000000-0000-4000-8000-0000000000a1'
const T1 = '00000000-0000-4000-8000-00000000aaaa'
const SITE = 'https://crm.harpium.com.br'

describe('parseWaitAlertRule', () => {
  it('accepts the suggested rule as it is', () => {
    expect(parseWaitAlertRule(DEFAULT_WAIT_ALERT_RULE)).toEqual({ rule: DEFAULT_WAIT_ALERT_RULE })
  })

  it('keeps only what each kind uses, and the digits of a number', () => {
    const r = parseWaitAlertRule({
      enabled: true,
      levels: [
        { minutes: 10, to: { kind: 'responsavel', user_ids: [U1], phone: '5511999991234' } },
        { minutes: 30, to: { kind: 'numero', phone: '+55 (11) 99999-1234' } },
      ],
      extra: 'x',
    })
    expect(r).toEqual({
      rule: {
        enabled: true,
        levels: [
          { minutes: 10, to: { kind: 'responsavel' } },
          { minutes: 30, to: { kind: 'numero', phone: '5511999991234' } },
        ],
      },
    })
  })

  it('keeps a valid "since" (the server\'s), drops a bad one', () => {
    const ok = parseWaitAlertRule({ ...DEFAULT_WAIT_ALERT_RULE, since: '2026-12-08T12:00:00.000Z' })
    expect('rule' in ok && ok.rule.since).toBe('2026-12-08T12:00:00.000Z')
    const bad = parseWaitAlertRule({ ...DEFAULT_WAIT_ALERT_RULE, since: 'ontem' })
    expect('rule' in bad && bad.rule.since).toBeUndefined()
  })

  it('reads the scope and drops repeated ids', () => {
    const r = parseWaitAlertRule({
      ...DEFAULT_WAIT_ALERT_RULE,
      scope: { assigned: 'sem_responsavel', team_ids: [T1, T1], skip_tag_ids: [] },
    })
    expect('rule' in r && r.rule.scope).toEqual({ assigned: 'sem_responsavel', team_ids: [T1], skip_tag_ids: [] })
  })

  it.each([
    ['nothing', null],
    ['no levels', { enabled: true, levels: [] }],
    ['three levels', { enabled: true, levels: [1, 2, 3].map((i) => ({ minutes: i * 10, to: { kind: 'gestores' } })) }],
    ['under 5 min', { enabled: true, levels: [{ minutes: 4, to: { kind: 'gestores' } }] }],
    ['over a day', { enabled: true, levels: [{ minutes: 1441, to: { kind: 'gestores' } }] }],
    ['not increasing', { enabled: true, levels: [{ minutes: 30, to: { kind: 'gestores' } }, { minutes: 20, to: { kind: 'gestores' } }] }],
    ['fractional', { enabled: true, levels: [{ minutes: 7.5, to: { kind: 'gestores' } }] }],
    ['unknown kind', { enabled: true, levels: [{ minutes: 15, to: { kind: 'todos' } }] }],
    ['pessoas empty', { enabled: true, levels: [{ minutes: 15, to: { kind: 'pessoas', user_ids: [] } }] }],
    ['pessoas not ids', { enabled: true, levels: [{ minutes: 15, to: { kind: 'pessoas', user_ids: ['ana'] } }] }],
    ['numero short', { enabled: true, levels: [{ minutes: 15, to: { kind: 'numero', phone: '99991234' } }] }],
    ['bad scope', { enabled: true, levels: [{ minutes: 15, to: { kind: 'gestores' } }], scope: { assigned: 'x' } }],
    ['enabled missing', { levels: [{ minutes: 15, to: { kind: 'gestores' } }] }],
    ['flag not boolean', { enabled: true, levels: [{ minutes: 15, to: { kind: 'gestores' } }], show_excerpt: 'sim' }],
  ])('refuses %s', (_name, raw) => {
    expect('error' in parseWaitAlertRule(raw)).toBe(true)
  })
})

describe('waitedMinutes and dueLevels', () => {
  // Tuesday 2026-12-08: the customer wrote at 23:00 the night before.
  const since = new Date('2026-12-08T02:00:00Z')
  const now = new Date('2026-12-08T11:20:00Z') // 08:20 in São Paulo

  it('counts only the opening hours by default', () => {
    expect(waitedMinutes({}, DEFAULT_BUSINESS_HOURS, 'America/Sao_Paulo', since, now)).toBe(20)
  })

  it('counts the clock when the rule says so', () => {
    expect(waitedMinutes({ business_hours_only: false }, DEFAULT_BUSINESS_HOURS, null, since, now)).toBe(560)
  })

  it('a level is due once its time passed and it has no mark', () => {
    const rule = DEFAULT_WAIT_ALERT_RULE
    expect(dueLevels(rule, 14, [])).toEqual([])
    expect(dueLevels(rule, 15, [])).toEqual([1])
    expect(dueLevels(rule, 60, [1])).toEqual([2])
    expect(dueLevels(rule, 90, [])).toEqual([1, 2])
    expect(dueLevels(rule, 90, [1, 2])).toEqual([])
  })
})

describe('formatWait', () => {
  it.each([
    [0, 'menos de 1 min'],
    [1, '1 min'],
    [45, '45 min'],
    [60, '1 h'],
    [80, '1 h 20 min'],
    [24 * 60, '1 dia'],
    [24 * 60 + 90, '1 dia e 1 h'],
    [3 * 24 * 60, '3 dias'],
  ])('%i → %s', (m, text) => {
    expect(formatWait(m)).toBe(text)
  })
})

const item = (over: Partial<WaitItem> = {}): WaitItem => ({
  conversationId: 'conv-1',
  contactName: 'Maria Souza',
  contactPhone: '5511988887777',
  assignedName: 'Ana Paula',
  teamName: 'Agendamento',
  lastCustomerText: 'Vocês têm horário\namanhã de manhã?',
  waitedMinutes: 80,
  ...over,
})

describe('waitNotice', () => {
  it('one conversation: who, how long, owner, setor, last message and its link', () => {
    const n = waitNotice({ crmName: 'Clínica Sorriso', site: SITE, items: [item()], showExcerpt: true })
    expect(n.text).toBe(
      '⏰ Clínica Sorriso · cliente sem resposta\n\n' +
        'Maria Souza está esperando há 1 h 20 min.\n' +
        'Responsável: Ana Paula · Setor: Agendamento\n' +
        'Última mensagem: "Vocês têm horário amanhã de manhã?"\n\n' +
        `Abrir a conversa: ${SITE}/inbox?c=conv-1`,
    )
    expect(n.linkQuery).toBe('c=conv-1')
    expect(n.summary).not.toMatch(/\n/)
    expect(n.summary).toContain('Maria Souza está sem resposta há 1 h 20 min')
  })

  it('hides the message when the rule says so; says when nobody has it', () => {
    const n = waitNotice({
      crmName: 'Clínica Sorriso',
      site: SITE,
      items: [item({ assignedName: null, teamName: null, contactName: null })],
      showExcerpt: false,
    })
    expect(n.text).not.toContain('Última mensagem')
    expect(n.text).toContain('Sem responsável')
    expect(n.text).toContain('+55 (11) 98888-7777 está esperando')
  })

  it('several conversations: one message, longest wait first, up to 5 and "e mais N"', () => {
    const items = Array.from({ length: 7 }, (_, i) =>
      item({ conversationId: `c${i}`, contactName: `Cliente ${i}`, waitedMinutes: 20 + i, assignedName: i % 2 ? 'Carlos Lima' : null }),
    )
    const n = waitNotice({ crmName: 'Clínica Sorriso', site: SITE, items, showExcerpt: true })
    const lines = n.text.split('\n')
    expect(lines[0]).toBe('⏰ Clínica Sorriso · 7 clientes sem resposta')
    expect(lines[1]).toBe('• Cliente 6: 26 min (sem responsável)')
    expect(lines[2]).toBe('• Cliente 5: 25 min (Carlos)')
    expect(lines[6]).toBe('• e mais 2')
    expect(n.text.endsWith(`Ver todas: ${SITE}/inbox?filtro=sem-resposta`)).toBe(true)
    expect(n.linkQuery).toBe('filtro=sem-resposta')
    expect(n.summary).toMatch(/^7 clientes sem resposta: Cliente 6 \(26 min\)/)
    expect(n.summary).toMatch(/e mais 2$/)
  })
})

describe('waitNotice for the setor deadline (100)', () => {
  it('one conversation: says it passed the setor\'s deadline', () => {
    const n = waitNotice({ crmName: 'Clínica Sorriso', site: SITE, items: [item({ overdue: true })], showExcerpt: true })
    expect(n.text.split('\n')[0]).toBe('⏰ Clínica Sorriso · passou do prazo do setor')
    expect(n.text).toContain('Responsável: Ana Paula · Setor: Agendamento')
    expect(n.summary).toMatch(/^passou do prazo do setor · Maria Souza está sem resposta há 1 h 20 min/)
  })

  it('in a group, the line of an overdue conversation says so', () => {
    const n = waitNotice({
      crmName: 'Clínica Sorriso',
      site: SITE,
      items: [item({ conversationId: 'a', overdue: true }), item({ conversationId: 'b', contactName: 'João', waitedMinutes: 20 })],
      showExcerpt: true,
    })
    expect(n.text).toContain('• Maria Souza: 1 h 20 min (Ana) · passou do prazo')
    expect(n.text).toContain('• João: 20 min (Ana)\n')
  })
})

describe('waitBell', () => {
  it('says the second level is "ainda sem resposta"', () => {
    expect(waitBell(item(), 1).title).toBe('Cliente esperando resposta')
    expect(waitBell(item(), 2).title).toBe('Cliente ainda sem resposta')
    expect(waitBell(item(), 1).body).toBe(
      'Maria Souza está esperando há 1 h 20 min. Responsável: Ana Paula · Agendamento',
    )
  })
})
