import { describe, expect, it } from 'vitest'

import { parseTemplateContent, type TemplateContent } from '@/lib/agencia/templates'

import { DEFAULT_BUSINESS_HOURS } from './hours'
import {
  buildPreset,
  EMPTY_WELCOME_ANSWERS,
  isTimeZone,
  outOfOfficeAutomation,
  parsePresetSource,
  parseWelcomeAnswers,
  parseWelcomeSubmission,
  serializeWelcomeAnswers,
  type CrmFacts,
  type PresetSource,
  type WelcomeAnswers,
} from './welcome'

// A segment template shaped like the built-in ones (053).
const CLINIC: TemplateContent = {
  pipelines: [{ name: 'Pacientes', stages: [{ name: 'Novo contato' }, { name: 'Agendamento' }] }],
  tags: [{ name: 'Particular' }, { name: 'Convênio' }],
  custom_fields: [{ name: 'Convênio', type: 'text' }],
  quick_replies: [{ title: 'Endereço', text: 'Ficamos na Rua X.' }],
  automations: [
    {
      name: 'Boas-vindas ao novo paciente',
      trigger: 'first_inbound_message',
      steps: [
        { type: 'send_message', config: { text: 'Olá! Bem-vindo à clínica.' } },
        { type: 'create_deal', config: { pipeline: 'Pacientes', stage: 'Novo contato', title: 'Paciente' } },
      ],
    },
    {
      name: 'Pedido de agendamento',
      trigger: 'keyword_match',
      trigger_config: { keywords: ['agendar'] },
      steps: [{ type: 'send_message', config: { text: 'Vamos agendar!' } }],
    },
  ],
}

const source = (over: Partial<PresetSource> = {}): PresetSource => ({
  templateId: 'tpl-1',
  templateName: 'Clínica médica',
  niche: 'medical_clinic',
  fallback: false,
  content: CLINIC,
  appliedBefore: 0,
  ...over,
})

const NEW_CRM: CrmFacts = { pipelines: 0, calendars: 0, automations: [] }
const answers = (over: Partial<WelcomeAnswers> = {}): WelcomeAnswers => ({
  ...EMPTY_WELCOME_ANSWERS,
  ...over,
})

describe('parseWelcomeAnswers', () => {
  it('reads what was stored', () => {
    expect(
      parseWelcomeAnswers({
        team: 'team',
        team_size: 4,
        origins: ['quiz', 'whatsapp'],
        wants: ['ia', 'welcome'],
      }),
    ).toEqual({
      team: 'team',
      teamSize: 4,
      // In the order the question shows them.
      origins: ['whatsapp', 'quiz'],
      wants: ['welcome', 'ia'],
    })
  })

  it('reads a missing key as a skipped question', () => {
    expect(parseWelcomeAnswers({})).toEqual(EMPTY_WELCOME_ANSWERS)
    expect(parseWelcomeAnswers(null)).toEqual(EMPTY_WELCOME_ANSWERS)
    expect(parseWelcomeAnswers(['solo'])).toEqual(EMPTY_WELCOME_ANSWERS)
  })

  it('tells "nothing ticked" from "skipped"', () => {
    expect(parseWelcomeAnswers({ wants: [] }).wants).toEqual([])
    expect(parseWelcomeAnswers({}).wants).toBeNull()
  })

  it('drops what it does not know', () => {
    const a = parseWelcomeAnswers({ team: 'crowd', origins: ['tiktok', 'site'], wants: 'ia' })
    expect(a.team).toBeNull()
    expect(a.origins).toEqual(['site'])
    expect(a.wants).toBeNull()
  })

  it('keeps a team size only for a team, and only a sane one', () => {
    expect(parseWelcomeAnswers({ team: 'solo', team_size: 5 }).teamSize).toBeNull()
    expect(parseWelcomeAnswers({ team: 'team', team_size: 1 }).teamSize).toBeNull()
    expect(parseWelcomeAnswers({ team: 'team', team_size: 2.5 }).teamSize).toBeNull()
    expect(parseWelcomeAnswers({ team: 'team', team_size: '3' }).teamSize).toBeNull()
    expect(parseWelcomeAnswers({ team: 'team', team_size: 99999 }).teamSize).toBe(500)
  })

  it('stores a skipped question as no key at all, and reads it back the same', () => {
    expect(serializeWelcomeAnswers(EMPTY_WELCOME_ANSWERS)).toEqual({})
    const full = answers({ team: 'team', teamSize: 3, origins: ['site'], wants: [] })
    expect(serializeWelcomeAnswers(full)).toEqual({
      team: 'team',
      team_size: 3,
      origins: ['site'],
      wants: [],
    })
    expect(parseWelcomeAnswers(serializeWelcomeAnswers(full))).toEqual(full)
  })
})

describe('parsePresetSource', () => {
  it('reads the database answer', () => {
    const s = parsePresetSource({
      template_id: 'tpl-1',
      template_name: 'Clínica médica',
      niche: 'medical_clinic',
      fallback: false,
      content: CLINIC,
      applied_before: 2,
    })
    expect(s.templateName).toBe('Clínica médica')
    expect(s.appliedBefore).toBe(2)
    expect(s.content.pipelines[0].name).toBe('Pacientes')
  })

  it('applies nothing from a template that does not validate', () => {
    const s = parsePresetSource({ content: { pipelines: [{ name: 'Sem etapas', stages: [] }] } })
    expect(s.content.pipelines).toEqual([])
  })

  it('survives no template at all', () => {
    const s = parsePresetSource(null)
    expect(s.templateId).toBeNull()
    expect(s.appliedBefore).toBe(0)
    expect(s.content.automations).toEqual([])
  })
})

describe('buildPreset', () => {
  it('gives a new CRM the base of its segment, and no automation nobody asked for', () => {
    const p = buildPreset(source(), answers(), null, NEW_CRM)
    expect(p.content.pipelines).toEqual(CLINIC.pipelines)
    expect(p.content.tags).toEqual(CLINIC.tags)
    expect(p.content.custom_fields).toEqual(CLINIC.custom_fields)
    expect(p.content.quick_replies).toEqual(CLINIC.quick_replies)
    expect(p.content.automations).toEqual([])
    expect(p.content.calendars).toBeUndefined()
    expect(p.extras).toEqual([])
    expect(p.prepared).toBe(false)
  })

  it('never carries setores', () => {
    const withTeams = source({ content: { ...CLINIC, teams: [{ name: 'Recepção' }] } })
    expect(buildPreset(withTeams, answers(), null, NEW_CRM).content.teams).toBeUndefined()
  })

  it('does not add a second funnel to a CRM that has one', () => {
    const p = buildPreset(source(), answers(), null, { ...NEW_CRM, pipelines: 1 })
    expect(p.content.pipelines).toEqual([])
    expect(p.content.tags).toEqual(CLINIC.tags)
  })

  it('repeats nothing of the base where a template was already applied', () => {
    const p = buildPreset(source({ appliedBefore: 1 }), answers(), null, NEW_CRM)
    expect(p.prepared).toBe(true)
    expect(p.content.pipelines).toEqual([])
    expect(p.content.tags).toEqual([])
    expect(p.content.custom_fields).toEqual([])
    expect(p.content.quick_replies).toEqual([])
  })

  describe('mensagem de boas-vindas', () => {
    it("uses the segment's own greeting", () => {
      const p = buildPreset(source(), answers({ wants: ['welcome'] }), null, NEW_CRM)
      expect(p.content.automations.map((a) => a.name)).toEqual(['Boas-vindas ao novo paciente'])
    })

    it('falls back to the generic greeting, without the step that needs a tag chosen', () => {
      const bare = source({ content: { ...CLINIC, automations: [] } })
      const p = buildPreset(bare, answers({ wants: ['welcome'] }), null, NEW_CRM)
      expect(p.content.automations).toHaveLength(1)
      expect(p.content.automations[0].name).toBe('Mensagem de boas-vindas')
      expect(p.content.automations[0].steps.map((s) => s.type)).toEqual(['send_message'])
    })

    it('adds none where something already answers a first message', () => {
      const crm = {
        ...NEW_CRM,
        automations: [{ name: 'Oi da agência', trigger: 'first_inbound_message' }],
      }
      const p = buildPreset(source(), answers({ wants: ['welcome'] }), null, crm)
      expect(p.content.automations).toEqual([])
    })

    it('is still offered where the agency prepared the CRM without one', () => {
      const p = buildPreset(source({ appliedBefore: 1 }), answers({ wants: ['welcome'] }), null, NEW_CRM)
      expect(p.content.automations).toHaveLength(1)
    })
  })

  describe('aviso fora do horário', () => {
    it('follows the hours that were answered, and says them', () => {
      const p = buildPreset(source(), answers({ wants: ['out_of_office'] }), DEFAULT_BUSINESS_HOURS, NEW_CRM)
      expect(p.extras).toHaveLength(1)
      const [condition, message] = p.extras[0].steps
      expect(condition.step_config).toEqual({ subject: 'business_hours', operand: 'closed' })
      expect(message.parent_index).toBe(0)
      expect(message.branch).toBe('yes')
      expect((message.step_config as { text: string }).text).toContain('segunda a sexta, das 8h às 18h')
    })

    it('is the generic 18h–9h one when there are no hours', () => {
      const auto = outOfOfficeAutomation(null)
      expect(auto.steps[0].step_config).toEqual({ subject: 'time_of_day', operand: '18:00-09:00' })
    })

    it('is not created twice', () => {
      const crm = { ...NEW_CRM, automations: [{ name: 'fora do horário ', trigger: 'new_message_received' }] }
      const p = buildPreset(source(), answers({ wants: ['out_of_office'] }), DEFAULT_BUSINESS_HOURS, crm)
      expect(p.extras).toEqual([])
    })
  })

  it('adds the follow-up only when ticked, and only once', () => {
    expect(buildPreset(source(), answers({ wants: [] }), null, NEW_CRM).extras).toEqual([])
    const p = buildPreset(source(), answers({ wants: ['follow_up'] }), null, NEW_CRM)
    expect(p.extras.map((e) => e.key)).toEqual(['follow_up'])
    // "Cliente sem responder", not "a day after every message".
    expect(p.extras[0].trigger_type).toBe('customer_silent')
    const again = buildPreset(source(), answers({ wants: ['follow_up'] }), null, {
      ...NEW_CRM,
      automations: [{ name: 'Follow-up em 3 toques', trigger: 'customer_silent' }],
    })
    expect(again.extras).toEqual([])
    // A CRM with the old reminder gets the swap offered, not a second one.
    const old = buildPreset(source(), answers({ wants: ['follow_up'] }), null, {
      ...NEW_CRM,
      automations: [{ name: 'Lembrete de retorno', trigger: 'new_message_received' }],
    })
    expect(old.extras).toEqual([])
  })

  describe('agenda', () => {
    it('creates one with the hours that were answered', () => {
      const hours = { days: [1, 2], opens: '09:00', closes: '17:00' }
      const p = buildPreset(source(), answers({ wants: ['agenda'] }), hours, NEW_CRM)
      expect(p.content.calendars).toEqual([
        {
          name: 'Agenda',
          hours: [
            { weekday: 1, starts: '09:00', ends: '17:00' },
            { weekday: 2, starts: '09:00', ends: '17:00' },
          ],
        },
      ])
    })

    it("keeps the segment's agendas, on the company's hours", () => {
      const withAgenda = source({
        content: {
          ...CLINIC,
          calendars: [
            { name: 'Consultas', slot_minutes: 45, hours: [{ weekday: 6, starts: '08:00', ends: '12:00' }] },
          ],
        },
      })
      const p = buildPreset(withAgenda, answers({ wants: ['agenda'] }), DEFAULT_BUSINESS_HOURS, NEW_CRM)
      expect(p.content.calendars).toHaveLength(1)
      expect(p.content.calendars![0].name).toBe('Consultas')
      expect(p.content.calendars![0].slot_minutes).toBe(45)
      expect(p.content.calendars![0].hours.map((h) => h.weekday)).toEqual([1, 2, 3, 4, 5])
    })

    it("keeps the segment's own hours when the question was skipped", () => {
      const withAgenda = source({
        content: {
          ...CLINIC,
          calendars: [{ name: 'Consultas', hours: [{ weekday: 6, starts: '08:00', ends: '12:00' }] }],
        },
      })
      const p = buildPreset(withAgenda, answers({ wants: ['agenda'] }), null, NEW_CRM)
      expect(p.content.calendars![0].hours).toEqual([{ weekday: 6, starts: '08:00', ends: '12:00' }])
    })

    it('suggests segunda a sexta when nobody said the hours, or they cross midnight', () => {
      const none = buildPreset(source(), answers({ wants: ['agenda'] }), null, NEW_CRM)
      expect(none.content.calendars![0].hours).toHaveLength(5)
      const bar = { days: [5, 6], opens: '18:00', closes: '02:00' }
      const overnight = buildPreset(source(), answers({ wants: ['agenda'] }), bar, NEW_CRM)
      expect(overnight.content.calendars![0].hours[0]).toEqual({ weekday: 1, starts: '08:00', ends: '18:00' })
    })

    it('is not created where there is an agenda already, or when not ticked', () => {
      const has = buildPreset(source(), answers({ wants: ['agenda'] }), null, { ...NEW_CRM, calendars: 1 })
      expect(has.content.calendars).toBeUndefined()
      expect(buildPreset(source(), answers({ wants: ['ia'] }), null, NEW_CRM).content.calendars).toBeUndefined()
    })
  })

  describe('the AI warning', () => {
    it.each([
      [['ia', 'out_of_office'], true],
      // The follow-up writes to customers who went quiet: the AI keeps going.
      [['ia', 'follow_up'], false],
      // The greeting answers the first message only: the AI keeps going.
      [['ia', 'welcome'], false],
      [['ia'], false],
      [['out_of_office', 'follow_up'], false],
    ] as const)('for %j is %s', (wants, expected) => {
      const p = buildPreset(source(), answers({ wants: [...wants] }), DEFAULT_BUSINESS_HOURS, NEW_CRM)
      expect(p.aiWarning).toBe(expected)
    })
  })

  it('always produces content the template engine accepts', () => {
    const all = answers({ wants: ['welcome', 'out_of_office', 'follow_up', 'agenda', 'ia'] })
    for (const crm of [NEW_CRM, { ...NEW_CRM, pipelines: 1 }]) {
      for (const src of [source(), source({ content: { ...CLINIC, automations: [] } })]) {
        const p = buildPreset(src, all, DEFAULT_BUSINESS_HOURS, crm)
        const checked = parseTemplateContent(p.content)
        expect(checked.ok ? [] : checked.errors).toEqual([])
      }
    }
  })
})

describe('parseWelcomeSubmission', () => {
  const FULL = {
    company: { name: '  Clínica Sol  ', niche: 'medical_clinic' },
    timezone: 'America/Sao_Paulo',
    hours: { days: [1, 2, 3, 4, 5], opens: '08:00', closes: '18:00' },
    answers: { team: 'solo', origins: ['whatsapp'], wants: ['welcome'] },
  }

  it('reads everything that was answered', () => {
    const r = parseWelcomeSubmission(FULL)
    expect(r).toEqual({
      ok: true,
      value: {
        company: { name: 'Clínica Sol', niche: 'medical_clinic' },
        timezone: 'America/Sao_Paulo',
        hours: DEFAULT_BUSINESS_HOURS,
        answers: { team: 'solo', teamSize: null, origins: ['whatsapp'], wants: ['welcome'] },
      },
    })
  })

  it('accepts every question skipped', () => {
    expect(parseWelcomeSubmission({})).toEqual({
      ok: true,
      value: { company: null, timezone: null, hours: null, answers: EMPTY_WELCOME_ANSWERS },
    })
    expect(parseWelcomeSubmission({ company: null, timezone: null, hours: null, answers: null })).toMatchObject({
      ok: true,
    })
  })

  it('keeps the segment as it is when none was sent', () => {
    const r = parseWelcomeSubmission({ company: { name: 'Sol' } })
    expect(r.ok && r.value.company).toEqual({ name: 'Sol', niche: null })
  })

  it.each([
    ['not an object', 'x', 'Pedido inválido'],
    ['a company without a name', { company: { name: '   ' } }, 'Informe o nome da empresa'],
    ['a name too long', { company: { name: 'a'.repeat(81) } }, 'no máximo 80'],
    ['a segment that does not exist', { company: { name: 'Sol', niche: 'padaria' } }, 'Segmento inválido'],
    ['a zone that does not exist', { timezone: 'Lua/Mar' }, 'Fuso horário inválido'],
    ['a zone that is not a zone', { timezone: "x'; drop table" }, 'Fuso horário inválido'],
    ['hours that are not hours', { hours: { days: [9], opens: '08:00', closes: '18:00' } }, 'Horário de atendimento inválido'],
  ])('refuses %s', (_name, body, message) => {
    const r = parseWelcomeSubmission(body)
    expect(r.ok).toBe(false)
    expect(!r.ok && r.error).toContain(message)
  })
})

describe('isTimeZone', () => {
  it('knows real zones and nothing else', () => {
    expect(isTimeZone('America/Sao_Paulo')).toBe(true)
    expect(isTimeZone('America/Argentina/Buenos_Aires')).toBe(true)
    expect(isTimeZone('UTC')).toBe(true)
    expect(isTimeZone('America/Atlantida')).toBe(false)
    expect(isTimeZone('')).toBe(false)
    expect(isTimeZone(null)).toBe(false)
    expect(isTimeZone('A'.repeat(65))).toBe(false)
  })
})
