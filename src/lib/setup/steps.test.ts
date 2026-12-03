import { describe, expect, it } from 'vitest'

import { DEFAULT_PIPELINE_NAME, DEFAULT_PIPELINE_STAGES } from '@/lib/deals/default-pipeline'

import {
  applySetupAction,
  computeSetup,
  EMPTY_SETUP_STATE,
  funnelCustomized,
  isDefaultPipeline,
  parseSetupAction,
  parseSetupSignals,
  parseSetupState,
  type SetupSignals,
  type SetupState,
  type SetupStepId,
  type SetupViewer,
} from './steps'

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
