import { describe, expect, it } from 'vitest'

import { DEFAULT_PIPELINE_NAME, DEFAULT_PIPELINE_STAGES } from '@/lib/deals/default-pipeline'

import {
  applySetupAction,
  computeSetup,
  EMPTY_SETUP_STATE,
  funnelCustomized,
  isDefaultPipeline,
  nextInlineStepId,
  parseSetupAction,
  parseSetupSignals,
  parseSetupState,
  type SetupSignals,
  type SetupState,
  type SetupStepId,
  type SetupViewer,
} from './steps'
import { EMPTY_WELCOME_ANSWERS, type WelcomeAnswers, type WelcomeStatus } from './welcome'

const DEFAULT_FUNNEL = {
  name: DEFAULT_PIPELINE_NAME,
  stages: DEFAULT_PIPELINE_STAGES.map((s) => s.name),
}

/** A CRM the owner has just walked into: one member, nothing else. */
const NEW: SetupSignals = {
  whatsappConnected: false,
  instagramConnected: false,
  pipelines: 0,
  singlePipeline: null,
  dealsMoved: false,
  members: 1,
  pendingInvites: 0,
  customerMessage: false,
  activeAutomations: 0,
  hasLeads: false,
  leadSourceOn: false,
  calendarReady: false,
  aiReady: false,
  quickReplies: 0,
  teams: 0,
}

/** Every essential really done. */
const READY: SetupSignals = {
  ...NEW,
  whatsappConnected: true,
  pipelines: 1,
  singlePipeline: { name: 'Pacientes', stages: ['Chegou', 'Agendou', 'Veio'] },
  members: 2,
  customerMessage: true,
}

const OWNER: SetupViewer = { role: 'owner', viaAgency: false }
const ADMIN: SetupViewer = { role: 'admin', viaAgency: false }
const AGENT: SetupViewer = { role: 'agent', viaAgency: false }
const VIEWER: SetupViewer = { role: 'viewer', viaAgency: false }
const AGENCY_READ: SetupViewer = { role: 'viewer', viaAgency: true }
const AGENCY_FULL: SetupViewer = { role: 'admin', viaAgency: true }

const state = (over: Partial<SetupState> = {}): SetupState => ({ ...EMPTY_SETUP_STATE, ...over })
const ids = (s: { steps: { id: SetupStepId }[] }) => s.steps.map((x) => x.id)
const statusOf = (s: ReturnType<typeof computeSetup>, id: SetupStepId) =>
  s.steps.find((x) => x.id === id)?.status

describe('a brand-new CRM', () => {
  const s = computeSetup(NEW, state(), OWNER)

  it('shows 0 of 4 and the card', () => {
    expect({ done: s.done, total: s.total }).toEqual({ done: 0, total: 4 })
    expect(s.showCard).toBe(true)
    expect(s.complete).toBe(false)
    expect(s.resolved).toBe(false)
  })

  it('lists the essentials first, in the order a CRM is set up', () => {
    expect(s.steps.filter((x) => x.group === 'essencial').map((x) => x.id)).toEqual([
      'whatsapp',
      'funil',
      'equipe',
      'teste',
    ])
    expect(s.steps.every((x) => x.status === 'pending')).toBe(true)
  })

  it('adds up the time the pending essentials take', () => {
    expect(s.minutesLeft).toBe(5 + 3 + 2 + 2)
  })

  it('each step points at the screen that does the job', () => {
    const href = Object.fromEntries(s.steps.map((x) => [x.id, x.href]))
    expect(href).toMatchObject({
      whatsapp: '/settings?tab=whatsapp',
      funil: '/pipelines',
      equipe: '/settings?tab=members',
      teste: '/inbox',
      ia: '/agents?tab=setup',
    })
  })

  it('the test waits for WhatsApp, and stops waiting once it is connected', () => {
    expect(s.steps.find((x) => x.id === 'teste')?.waitsFor).toBe('whatsapp')
    const connected = computeSetup({ ...NEW, whatsappConnected: true }, state(), OWNER)
    expect(connected.steps.find((x) => x.id === 'teste')?.waitsFor).toBeNull()
  })

  it('leaves setores out while there is nobody to split the work with', () => {
    expect(ids(s)).not.toContain('setores')
    expect(ids(computeSetup({ ...NEW, members: 3 }, state(), OWNER))).toContain('setores')
    // Already created (an agency template does it): shown, and done.
    const withTeams = computeSetup({ ...NEW, teams: 2 }, state(), OWNER)
    expect(statusOf(withTeams, 'setores')).toBe('done')
  })
})

describe('steps tick themselves from the CRM', () => {
  it('connecting WhatsApp marks the step with nobody clicking anything', () => {
    const s = computeSetup({ ...NEW, whatsappConnected: true }, state(), OWNER)
    expect(statusOf(s, 'whatsapp')).toBe('done')
    expect({ done: s.done, total: s.total }).toEqual({ done: 1, total: 4 })
  })

  it('Instagram alone does not tick the WhatsApp step', () => {
    const s = computeSetup({ ...NEW, instagramConnected: true }, state(), OWNER)
    expect(statusOf(s, 'whatsapp')).toBe('pending')
  })

  it('a second member or an invitation still out ticks the team', () => {
    expect(statusOf(computeSetup({ ...NEW, members: 2 }, state(), OWNER), 'equipe')).toBe('done')
    expect(statusOf(computeSetup({ ...NEW, pendingInvites: 1 }, state(), OWNER), 'equipe')).toBe(
      'done',
    )
  })

  it('the recommended steps tick too, and never count', () => {
    const s = computeSetup(
      {
        ...NEW,
        activeAutomations: 2,
        leadSourceOn: true,
        calendarReady: true,
        aiReady: true,
        quickReplies: 4,
      },
      state(),
      OWNER,
    )
    for (const id of ['automacoes', 'leads', 'agenda', 'ia', 'respostas'] as const) {
      expect(statusOf(s, id)).toBe('done')
    }
    expect({ done: s.done, total: s.total }).toEqual({ done: 0, total: 4 })
  })

  it('a lead that arrived counts as leads being received', () => {
    expect(statusOf(computeSetup({ ...NEW, hasLeads: true }, state(), OWNER), 'leads')).toBe('done')
  })
})

describe('the funnel step', () => {
  const seeded: SetupSignals = { ...NEW, pipelines: 1, singlePipeline: DEFAULT_FUNNEL }

  it('recognises the funnel the CRM seeds on its own', () => {
    expect(isDefaultPipeline(DEFAULT_FUNNEL)).toBe(true)
    expect(isDefaultPipeline({ ...DEFAULT_FUNNEL, name: 'Vendas' })).toBe(false)
    expect(
      isDefaultPipeline({ ...DEFAULT_FUNNEL, stages: [...DEFAULT_FUNNEL.stages, 'Perdido'] }),
    ).toBe(false)
    expect(
      isDefaultPipeline({ ...DEFAULT_FUNNEL, stages: [...DEFAULT_FUNNEL.stages].reverse() }),
    ).toBe(false)
  })

  it('the seeded default alone is not done: nobody looked at it yet', () => {
    const s = computeSetup(seeded, state(), OWNER)
    expect(statusOf(s, 'funil')).toBe('pending')
    expect(s.steps.find((x) => x.id === 'funil')?.canConfirm).toBe(true)
  })

  it('"já está bom assim" makes it done', () => {
    const s = computeSetup(seeded, state({ confirmed: ['funil'] }), OWNER)
    expect(statusOf(s, 'funil')).toBe('done')
    expect(s.steps.find((x) => x.id === 'funil')?.canConfirm).toBe(false)
  })

  it('there is nothing to accept before a funnel exists', () => {
    const s = computeSetup(NEW, state({ confirmed: ['funil'] }), OWNER)
    expect(statusOf(s, 'funil')).toBe('pending')
    expect(s.steps.find((x) => x.id === 'funil')?.canConfirm).toBe(false)
  })

  it('a funnel someone set up is done on its own — an agency template included', () => {
    const clinic: SetupSignals = {
      ...NEW,
      pipelines: 1,
      singlePipeline: { name: 'Pacientes', stages: ['Chegou', 'Agendou', 'Veio'] },
    }
    expect(funnelCustomized(clinic)).toBe(true)
    expect(statusOf(computeSetup(clinic, state(), OWNER), 'funil')).toBe('done')
    expect(funnelCustomized({ ...NEW, pipelines: 2, singlePipeline: null })).toBe(true)
    expect(funnelCustomized(seeded)).toBe(false)
  })

  it('the default in real use is done: a CRM that has worked with it for months', () => {
    const s = computeSetup({ ...seeded, dealsMoved: true }, state(), OWNER)
    expect(statusOf(s, 'funil')).toBe('done')
  })
})

describe('leaving steps for later', () => {
  it('a skipped essential leaves the count and stops asking', () => {
    const s = computeSetup(NEW, state({ skipped: ['equipe'] }), OWNER)
    expect(statusOf(s, 'equipe')).toBe('skipped')
    expect({ done: s.done, total: s.total }).toEqual({ done: 0, total: 3 })
    expect(s.minutesLeft).toBe(5 + 3 + 2)
  })

  it('a step that got done is done, whatever was said before', () => {
    const s = computeSetup({ ...NEW, members: 2 }, state({ skipped: ['equipe'] }), OWNER)
    expect(statusOf(s, 'equipe')).toBe('done')
  })

  it('someone working alone finishes by skipping the team: the card goes, the CRM is not "complete"', () => {
    const solo: SetupSignals = { ...READY, members: 1 }
    const s = computeSetup(solo, state({ skipped: ['equipe'] }), OWNER)
    expect(s.resolved).toBe(true)
    expect(s.complete).toBe(false)
    expect(s.showCard).toBe(false)
    expect({ done: s.done, total: s.total }).toEqual({ done: 3, total: 3 })
  })

  it('declining everything is allowed and takes the card away', () => {
    const s = computeSetup(
      NEW,
      state({ skipped: ['whatsapp', 'funil', 'equipe', 'teste'] }),
      OWNER,
    )
    expect(s.resolved).toBe(true)
    expect(s.showCard).toBe(false)
    expect(s.total).toBe(0)
  })
})

describe('when the card shows', () => {
  it('an old CRM with everything done never sees it', () => {
    const s = computeSetup(READY, state(), OWNER)
    expect(s.complete).toBe(true)
    expect(s.showCard).toBe(false)
    expect({ done: s.done, total: s.total }).toEqual({ done: 4, total: 4 })
  })

  it('an old CRM still missing an essential sees it', () => {
    expect(computeSetup({ ...READY, whatsappConnected: false }, state(), OWNER).showCard).toBe(true)
  })

  it('hidden means hidden, and the steps are still there for the help page', () => {
    const s = computeSetup(NEW, state({ hiddenAt: '2026-12-03T12:00:00Z' }), OWNER)
    expect(s.hidden).toBe(true)
    expect(s.showCard).toBe(false)
    expect(s.steps.length).toBeGreaterThan(0)
  })

  it('once the essentials were done it does not come back if WhatsApp drops later', () => {
    const s = computeSetup(
      { ...READY, whatsappConnected: false },
      state({ essentialsDoneAt: '2026-12-01T10:00:00Z' }),
      OWNER,
    )
    expect(s.complete).toBe(false)
    expect(s.showCard).toBe(false)
    expect(s.completedAt).toBe('2026-12-01T10:00:00Z')
  })
})

describe('who sees what', () => {
  it('owner and admin see every step and can manage the list', () => {
    for (const who of [OWNER, ADMIN]) {
      const s = computeSetup({ ...NEW, members: 3 }, state(), who)
      expect(s.steps).toHaveLength(10)
      expect(s.canManage).toBe(true)
      expect(s.showCard).toBe(true)
    }
  })

  it('an attendant sees no admin step and no card', () => {
    const s = computeSetup({ ...NEW, members: 3 }, state(), AGENT)
    expect(ids(s)).toEqual(['teste', 'respostas'])
    expect(s.showCard).toBe(false)
    expect(s.canManage).toBe(false)
    expect({ done: s.done, total: s.total }).toEqual({ done: 0, total: 1 })
  })

  it('a viewer sees only the test', () => {
    const s = computeSetup(NEW, state(), VIEWER)
    expect(ids(s)).toEqual(['teste'])
    expect(s.showCard).toBe(false)
  })

  it('"complete" is about the CRM, not about who is asking', () => {
    expect(computeSetup(READY, state(), VIEWER).complete).toBe(true)
    expect(computeSetup(NEW, state(), VIEWER).complete).toBe(false)
    // The attendant's one essential is done, the CRM's are not.
    const s = computeSetup({ ...NEW, customerMessage: true }, state(), AGENT)
    expect({ done: s.done, total: s.total }).toEqual({ done: 1, total: 1 })
    expect(s.complete).toBe(false)
  })

  it('the agency inside a CRM sees it all; read-only consent cannot change it', () => {
    const read = computeSetup(NEW, state(), AGENCY_READ)
    expect(read.steps).toHaveLength(9)
    expect(read.showCard).toBe(true)
    expect(read.canManage).toBe(false)

    const full = computeSetup(NEW, state(), AGENCY_FULL)
    expect(full.showCard).toBe(true)
    expect(full.canManage).toBe(true)
  })
})

describe('reading the database’s answer', () => {
  it('maps account_setup_signals() to the app’s names', () => {
    expect(
      parseSetupSignals({
        whatsapp_connected: true,
        instagram_connected: false,
        pipelines: 1,
        single_pipeline: { name: 'Funil de vendas', stages: ['Novo lead', 'Ganho'] },
        deals_moved: true,
        members: 3,
        pending_invites: 1,
        customer_message: true,
        active_automations: 2,
        has_leads: true,
        lead_source_on: false,
        calendar_ready: true,
        ai_ready: false,
        quick_replies: 5,
        teams: 1,
      }),
    ).toEqual({
      whatsappConnected: true,
      instagramConnected: false,
      pipelines: 1,
      singlePipeline: { name: 'Funil de vendas', stages: ['Novo lead', 'Ganho'] },
      dealsMoved: true,
      members: 3,
      pendingInvites: 1,
      customerMessage: true,
      activeAutomations: 2,
      hasLeads: true,
      leadSourceOn: false,
      calendarReady: true,
      aiReady: false,
      quickReplies: 5,
      teams: 1,
    })
  })

  it('anything missing or odd reads as "not there", never as done', () => {
    for (const raw of [null, undefined, 'x', {}, { whatsapp_connected: 'true', members: -2 }]) {
      const s = parseSetupSignals(raw)
      expect(s.whatsappConnected).toBe(false)
      expect(s.members).toBe(0)
      expect(s.singlePipeline).toBeNull()
    }
    expect(
      parseSetupSignals({ single_pipeline: { name: 'F', stages: ['A', 3, null, 'B'] } })
        .singlePipeline,
    ).toEqual({ name: 'F', stages: ['A', 'B'] })
  })

  it('no row is the empty state', () => {
    expect(parseSetupState(null)).toEqual(EMPTY_SETUP_STATE)
    expect(parseSetupState(undefined)).toEqual(EMPTY_SETUP_STATE)
  })

  it('drops step ids it does not know, repeats, and confirmations that mean nothing', () => {
    expect(
      parseSetupState({
        skipped: ['equipe', 'equipe', 'passo-antigo', 7],
        confirmed: ['funil', 'whatsapp'],
        hidden_at: '2026-12-03T12:00:00Z',
        essentials_done_at: null,
      }),
    ).toEqual({
      skipped: ['equipe'],
      // Only review steps can be confirmed by hand.
      confirmed: ['funil'],
      hiddenAt: '2026-12-03T12:00:00Z',
      essentialsDoneAt: null,
      // Read without the welcome columns (084 not applied yet).
      welcome: EMPTY_SETUP_STATE.welcome,
    })
  })

  describe('with the welcome columns (084)', () => {
    it('a CRM with no row yet is a new one, waiting for its owner', () => {
      expect(parseSetupState(null, true).welcome).toEqual({
        status: 'open',
        answers: EMPTY_WELCOME_ANSWERS,
      })
    })

    it('reads where the welcome stands', () => {
      const status = (row: Record<string, unknown>) => parseSetupState(row, true).welcome.status
      expect(status({})).toBe('open')
      expect(status({ welcome_later_at: '2026-12-03T12:00:00Z' })).toBe('later')
      expect(status({ welcome_exempt: true })).toBe('exempt')
      expect(status({ welcome_done_at: '2026-12-03T12:00:00Z' })).toBe('done')
    })

    it('a CRM from before the welcome stays exempt even after "Configurar depois"', () => {
      const row = { welcome_exempt: true, welcome_later_at: '2026-12-03T12:00:00Z' }
      expect(parseSetupState(row, true).welcome.status).toBe('exempt')
    })

    it('done wins: an exempt CRM that answered has answered', () => {
      const row = {
        welcome_exempt: true,
        welcome_done_at: '2026-12-03T12:00:00Z',
        welcome_answers: { team: 'solo', wants: ['ia'] },
      }
      expect(parseSetupState(row, true).welcome).toEqual({
        status: 'done',
        answers: { team: 'solo', teamSize: null, origins: null, wants: ['ia'] },
      })
    })
  })
})

// ------------------------------------------------------------
// Fase 2: the welcome questions
// ------------------------------------------------------------

const welcome = (
  status: WelcomeStatus,
  answers: Partial<WelcomeAnswers> = {},
): Partial<SetupState> => ({
  welcome: { status, answers: { ...EMPTY_WELCOME_ANSWERS, ...answers } },
})

describe('the welcome as the first step', () => {
  it('a new CRM starts with "Conferir os dados da empresa": 0 of 5', () => {
    const s = computeSetup(NEW, state(welcome('open')), OWNER)
    expect(s.steps[0]).toMatchObject({ id: 'empresa', status: 'pending', href: '/boas-vindas' })
    expect({ done: s.done, total: s.total }).toEqual({ done: 0, total: 5 })
  })

  it('"Configurar depois" leaves it in the list, still to do', () => {
    const s = computeSetup(NEW, state(welcome('later')), OWNER)
    expect(statusOf(s, 'empresa')).toBe('pending')
    expect(s.showCard).toBe(true)
  })

  it('answering ticks it', () => {
    const s = computeSetup(NEW, state(welcome('done')), OWNER)
    expect(statusOf(s, 'empresa')).toBe('done')
    expect(s.done).toBe(1)
  })

  it('a CRM is not complete while the questions are open', () => {
    expect(computeSetup(READY, state(welcome('later')), OWNER).complete).toBe(false)
    expect(computeSetup(READY, state(welcome('done')), OWNER).complete).toBe(true)
  })

  it('can be left for later like any other essential', () => {
    const s = computeSetup(READY, state({ ...welcome('later'), skipped: ['empresa'] }), OWNER)
    expect(statusOf(s, 'empresa')).toBe('skipped')
    expect(s.resolved).toBe(true)
    expect(s.complete).toBe(false)
  })

  it('CRMs from before the welcome keep the list they had', () => {
    const s = computeSetup(NEW, state(welcome('exempt')), OWNER)
    expect(ids(s)).not.toContain('empresa')
    expect(s.total).toBe(4)
    expect(computeSetup(READY, state(welcome('exempt')), OWNER).complete).toBe(true)
  })

  it('without migration 084 there is no such step', () => {
    expect(ids(computeSetup(NEW, state(), OWNER))).not.toContain('empresa')
  })

  it('is a step for the owner and the administrators', () => {
    const st = state(welcome('open'))
    expect(ids(computeSetup(NEW, st, ADMIN))).toContain('empresa')
    expect(ids(computeSetup(NEW, st, AGENT))).not.toContain('empresa')
    expect(ids(computeSetup(NEW, st, VIEWER))).not.toContain('empresa')
    // The agency sees every step: checking the setup is why it came.
    expect(ids(computeSetup(NEW, st, AGENCY_READ))).toContain('empresa')
  })
})

describe('opening the welcome by itself', () => {
  const open = (viewer: SetupViewer, status: WelcomeStatus = 'open') =>
    computeSetup(NEW, state(welcome(status)), viewer).welcome.autoOpen

  it("happens on the owner's first entry", () => {
    expect(open(OWNER)).toBe(true)
  })

  it('never for an administrator, an attendant or the agency', () => {
    expect(open(ADMIN)).toBe(false)
    expect(open(AGENT)).toBe(false)
    expect(open(AGENCY_FULL)).toBe(false)
    expect(open({ role: 'owner', viaAgency: true })).toBe(false)
  })

  it('never twice: not after "Configurar depois", not after answering', () => {
    expect(open(OWNER, 'later')).toBe(false)
    expect(open(OWNER, 'done')).toBe(false)
  })

  it('never in a CRM that existed before the welcome, or without 084', () => {
    expect(open(OWNER, 'exempt')).toBe(false)
    expect(open(OWNER, 'unavailable')).toBe(false)
  })

  it('never in a suspended CRM, where nothing could be saved', () => {
    expect(open({ ...OWNER, readOnly: true })).toBe(false)
  })

  it('tells the screens where the welcome stands', () => {
    expect(computeSetup(NEW, state(welcome('later')), OWNER).welcome.status).toBe('later')
  })
})

describe('the answers hide the steps that do not apply', () => {
  const after = (answers: Partial<WelcomeAnswers>, signals: SetupSignals = NEW) =>
    computeSetup(signals, state(welcome('done', answers)), OWNER)

  it('a question that was skipped hides nothing', () => {
    expect(ids(after({}))).toEqual([
      'empresa',
      'whatsapp',
      'funil',
      'equipe',
      'teste',
      'automacoes',
      'leads',
      'agenda',
      'ia',
      'respostas',
    ])
  })

  it('answers count only once the welcome is finished', () => {
    const st = state(welcome('later', { team: 'solo', wants: [], origins: [] }))
    expect(ids(computeSetup(NEW, st, OWNER))).toEqual(
      expect.arrayContaining(['equipe', 'automacoes', 'leads', 'agenda', 'ia']),
    )
  })

  describe('"Quem atende?"', () => {
    it('"Só eu" drops the team step, and the CRM is 0 of 4 again', () => {
      const s = after({ team: 'solo' })
      expect(ids(s)).not.toContain('equipe')
      expect(s.total).toBe(4) // empresa (done), whatsapp, funil, teste
    })

    it('"Só eu" can be complete without anyone invited', () => {
      const alone = { ...READY, members: 1 }
      expect(after({ team: 'solo' }, alone).complete).toBe(true)
      expect(after({}, alone).complete).toBe(false)
    })

    it('but someone who said "Só eu" and invited anyway sees it done', () => {
      expect(statusOf(after({ team: 'solo' }, { ...NEW, pendingInvites: 1 }), 'equipe')).toBe('done')
    })

    it('a team of three or more is offered setores before the people arrive', () => {
      expect(ids(after({ team: 'team', teamSize: 3 }))).toContain('setores')
      expect(ids(after({ team: 'team', teamSize: 2 }))).not.toContain('setores')
      expect(ids(after({ team: 'team' }))).not.toContain('setores')
    })
  })

  describe('"De onde chegam seus clientes?"', () => {
    it('only WhatsApp and Instagram: no leads step', () => {
      expect(ids(after({ origins: ['whatsapp', 'instagram'] }))).not.toContain('leads')
      expect(ids(after({ origins: [] }))).not.toContain('leads')
    })

    it.each(['site', 'meta_ads', 'quiz'] as const)('%s keeps the leads step', (origin) => {
      expect(ids(after({ origins: ['whatsapp', origin] }))).toContain('leads')
    })

    it('a CRM that already receives leads keeps the step, done', () => {
      const s = after({ origins: ['whatsapp'] }, { ...NEW, hasLeads: true })
      expect(statusOf(s, 'leads')).toBe('done')
    })
  })

  describe('"O que o CRM pode fazer sozinho?"', () => {
    it('nothing ticked: no automations, agenda or AI step', () => {
      const shown = ids(after({ wants: [] }))
      expect(shown).not.toContain('automacoes')
      expect(shown).not.toContain('agenda')
      expect(shown).not.toContain('ia')
      // Quick replies are for people, not for the CRM alone.
      expect(shown).toContain('respostas')
    })

    it.each(['welcome', 'out_of_office', 'follow_up'] as const)(
      '%s keeps the automations step',
      (want) => {
        const shown = ids(after({ wants: [want] }))
        expect(shown).toContain('automacoes')
        expect(shown).not.toContain('agenda')
        expect(shown).not.toContain('ia')
      },
    )

    it('agenda and AI each keep their own step', () => {
      expect(ids(after({ wants: ['agenda'] }))).toContain('agenda')
      expect(ids(after({ wants: ['ia'] }))).toContain('ia')
    })

    it('what is already working stays in the list, done', () => {
      const working = { ...NEW, activeAutomations: 1, calendarReady: true, aiReady: true }
      const s = after({ wants: [] }, working)
      expect(statusOf(s, 'automacoes')).toBe('done')
      expect(statusOf(s, 'agenda')).toBe('done')
      expect(statusOf(s, 'ia')).toBe('done')
    })
  })
})

describe('what a person can ask of the list', () => {
  it('accepts the five actions', () => {
    expect(parseSetupAction({ action: 'skip', step: 'equipe' })).toEqual({
      type: 'skip',
      step: 'equipe',
    })
    expect(parseSetupAction({ action: 'resume', step: 'equipe' })).toEqual({
      type: 'resume',
      step: 'equipe',
    })
    expect(parseSetupAction({ action: 'confirm', step: 'funil' })).toEqual({
      type: 'confirm',
      step: 'funil',
    })
    expect(parseSetupAction({ action: 'hide' })).toEqual({ type: 'hide' })
    expect(parseSetupAction({ action: 'show' })).toEqual({ type: 'show' })
  })

  it('refuses the rest', () => {
    for (const body of [
      null,
      'skip',
      {},
      { action: 'skip' },
      { action: 'skip', step: 'nada' },
      { action: 'done', step: 'whatsapp' },
      // WhatsApp is connected or it is not: nobody declares it done.
      { action: 'confirm', step: 'whatsapp' },
    ]) {
      expect(parseSetupAction(body)).toBeNull()
    }
  })

  const NOW = '2026-12-03T15:00:00.000Z'

  it('skip and resume undo each other, without repeats', () => {
    let st = applySetupAction(state(), { type: 'skip', step: 'equipe' }, NOW)
    st = applySetupAction(st, { type: 'skip', step: 'equipe' }, NOW)
    expect(st.skipped).toEqual(['equipe'])
    st = applySetupAction(st, { type: 'resume', step: 'equipe' }, NOW)
    expect(st.skipped).toEqual([])
  })

  it('confirming a step takes it out of "left for later"', () => {
    const st = applySetupAction(
      state({ skipped: ['funil', 'equipe'] }),
      { type: 'confirm', step: 'funil' },
      NOW,
    )
    expect(st).toMatchObject({ confirmed: ['funil'], skipped: ['equipe'] })
  })

  it('hide keeps the first moment it was hidden; show brings the card back', () => {
    const hidden = applySetupAction(state(), { type: 'hide' }, NOW)
    expect(hidden.hiddenAt).toBe(NOW)
    expect(applySetupAction(hidden, { type: 'hide' }, '2027-01-01T00:00:00.000Z').hiddenAt).toBe(NOW)
    expect(applySetupAction(hidden, { type: 'show' }, NOW).hiddenAt).toBeNull()
  })

  it('never touches the input', () => {
    const before = state({ skipped: ['equipe'] })
    applySetupAction(before, { type: 'skip', step: 'teste' }, NOW)
    expect(before.skipped).toEqual(['equipe'])
  })
})

describe('doing a step without leaving the list (Fase 3)', () => {
  const inline = (s: ReturnType<typeof computeSetup>) =>
    s.steps.filter((x) => x.inline).map((x) => x.id)
  const SEEDED: SetupSignals = { ...NEW, pipelines: 1, singlePipeline: DEFAULT_FUNNEL }
  const CONNECTED: SetupSignals = { ...SEEDED, whatsappConnected: true }

  it('a new CRM connects WhatsApp and invites right in the list', () => {
    // No funnel to review yet, and nothing to test before WhatsApp.
    expect(inline(computeSetup(NEW, state(), OWNER))).toEqual(['whatsapp', 'equipe'])
  })

  it('the funnel is reviewed here once there is one to accept', () => {
    expect(inline(computeSetup(SEEDED, state(), OWNER))).toEqual(['whatsapp', 'funil', 'equipe'])
  })

  it('the test is done here once WhatsApp is connected', () => {
    const s = computeSetup(CONNECTED, state(), OWNER)
    expect(s.steps.find((x) => x.id === 'teste')).toMatchObject({ inline: true, waitsFor: null })
    expect(computeSetup(SEEDED, state(), OWNER).steps.find((x) => x.id === 'teste')).toMatchObject({
      inline: false,
      waitsFor: 'whatsapp',
    })
  })

  it('no other step is done in the list', () => {
    const all = computeSetup(CONNECTED, state(), OWNER)
    expect(inline(all).every((id) => ['whatsapp', 'funil', 'equipe', 'teste'].includes(id))).toBe(true)
    expect(all.steps.filter((x) => x.group === 'recomendado').some((x) => x.inline)).toBe(false)
  })

  it('an administrator does them too, and so does the agency with full access', () => {
    expect(inline(computeSetup(SEEDED, state(), ADMIN))).toEqual(['whatsapp', 'funil', 'equipe'])
    expect(inline(computeSetup(SEEDED, state(), AGENCY_FULL))).toEqual(['whatsapp', 'funil', 'equipe'])
  })

  it('who cannot change the CRM only watches the test', () => {
    for (const viewer of [AGENT, VIEWER]) {
      expect(inline(computeSetup(CONNECTED, state(), viewer))).toEqual(['teste'])
    }
    // The agency on read-only consent sees every step and writes none.
    expect(inline(computeSetup(CONNECTED, state(), AGENCY_READ))).toEqual(['teste'])
    expect(inline(computeSetup(SEEDED, state(), AGENCY_READ))).toEqual([])
  })

  it('a suspended CRM saves nothing, so nothing that writes opens in place', () => {
    const s = computeSetup(CONNECTED, state(), { ...OWNER, readOnly: true })
    expect(inline(s)).toEqual(['teste'])
  })

  it('the funnel to review goes with the list, for who may accept it', () => {
    expect(computeSetup(SEEDED, state(), OWNER).funnel).toEqual(DEFAULT_FUNNEL)
    expect(computeSetup(SEEDED, state(), AGENCY_FULL).funnel).toEqual(DEFAULT_FUNNEL)
    expect(computeSetup(NEW, state(), OWNER).funnel).toBeNull()
    for (const viewer of [AGENT, VIEWER, AGENCY_READ]) {
      expect(computeSetup(SEEDED, state(), viewer).funnel).toBeNull()
    }
  })

  describe('where the list goes after a step is finished', () => {
    const next = (signals: SetupSignals, st: SetupState = state(), viewer = OWNER) =>
      nextInlineStepId(computeSetup(signals, st, viewer).steps)

    it('walks the essentials in order: WhatsApp, funnel, team, test', () => {
      expect(next(SEEDED)).toBe('whatsapp')
      expect(next(CONNECTED)).toBe('funil')
      expect(next(CONNECTED, state({ confirmed: ['funil'] }))).toBe('equipe')
      expect(next({ ...CONNECTED, pendingInvites: 1 }, state({ confirmed: ['funil'] }))).toBe('teste')
    })

    it('skips what was left for later and what needs another screen', () => {
      expect(next(SEEDED, state({ skipped: ['whatsapp'] }))).toBe('funil')
      // No funnel to accept: the funnel step is a link, so it is passed over.
      expect(next({ ...NEW, whatsappConnected: true })).toBe('equipe')
    })

    it('never opens a step that waits for another', () => {
      // WhatsApp left for later: the test cannot be done here.
      const st = state({ skipped: ['whatsapp'], confirmed: ['funil'] })
      expect(next({ ...SEEDED, pendingInvites: 1 }, st)).toBeNull()
    })

    it('is nothing when the essentials are done', () => {
      expect(next(READY)).toBeNull()
    })

    it('an attendant is taken to the test and nowhere else', () => {
      expect(next(CONNECTED, state(), AGENT)).toBe('teste')
      expect(next(SEEDED, state(), AGENT)).toBeNull()
    })
  })
})

describe("each person's own welcome rides on the list (Fase 4)", () => {
  it('a new attendant or viewer is taken to it', () => {
    expect(computeSetup(NEW, state(), { ...AGENT, person: 'open' }).person).toEqual({
      status: 'open',
      autoOpen: true,
    })
    expect(computeSetup(NEW, state(), { ...VIEWER, person: 'open' }).person.autoOpen).toBe(true)
  })

  it('the owner gets the questions instead, never both', () => {
    const s = computeSetup(NEW, state(), { ...OWNER, person: 'open' })
    expect(s.person.autoOpen).toBe(false)
  })

  it('no status reads as none: the list does not depend on 085', () => {
    expect(computeSetup(NEW, state(), AGENT).person).toEqual({ status: 'unavailable', autoOpen: false })
  })

  it('does not change what the list shows', () => {
    const without = computeSetup(NEW, state(), AGENT)
    const withIt = computeSetup(NEW, state(), { ...AGENT, person: 'open' })
    expect(withIt.steps).toEqual(without.steps)
    expect(withIt.showCard).toBe(without.showCard)
  })
})

describe('asking the agency for help (Fase 5)', () => {
  const help = { available: true, asked: ['whatsapp'] as SetupStepId[] }

  it("the CRM's owner and administrators may ask, and see what they asked", () => {
    expect(computeSetup(NEW, EMPTY_SETUP_STATE, { ...OWNER, help }).help).toEqual({
      canAsk: true,
      asked: ['whatsapp'],
    })
    expect(computeSetup(NEW, EMPTY_SETUP_STATE, { ...ADMIN, help }).help.canAsk).toBe(true)
  })

  it('nobody else, not in a suspended CRM, and not before migration 086', () => {
    expect(computeSetup(NEW, EMPTY_SETUP_STATE, { ...AGENT, help }).help.canAsk).toBe(false)
    expect(
      computeSetup(NEW, EMPTY_SETUP_STATE, { role: 'admin', viaAgency: true, help }).help.canAsk,
    ).toBe(false)
    expect(computeSetup(NEW, EMPTY_SETUP_STATE, { ...OWNER, readOnly: true, help }).help.canAsk).toBe(
      false,
    )
    expect(computeSetup(NEW, EMPTY_SETUP_STATE, OWNER).help).toEqual({ canAsk: false, asked: [] })
  })

  it('"help" is an action on any step, and leaves the list as it was', () => {
    expect(parseSetupAction({ action: 'help', step: 'ia' })).toEqual({ type: 'help', step: 'ia' })
    expect(parseSetupAction({ action: 'help', step: 'nada' })).toBeNull()
    const state: SetupState = { ...EMPTY_SETUP_STATE, skipped: ['equipe'] }
    expect(applySetupAction(state, { type: 'help', step: 'whatsapp' }, '2026-12-03T12:00:00Z')).toBe(
      state,
    )
  })
})
