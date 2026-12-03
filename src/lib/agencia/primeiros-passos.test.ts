import { describe, expect, it } from 'vitest'

import { withSetupAlerts } from './panel'
import {
  computeSetupProgress,
  readyToActivate,
  setupStepLabel,
  type SetupProgress,
} from './primeiros-passos'

// The first steps as the agency reads them (Fase 5, 086). The rules are
// the list's own (src/lib/setup/steps.test.ts); here, what one
// agencia_setup_progress() row turns into on the panel.

const NEW = {
  whatsapp_connected: false,
  instagram_connected: false,
  pipelines: 0,
  single_pipeline: null,
  deals_moved: false,
  members: 1,
  pending_invites: 0,
  customer_message: false,
  active_automations: 0,
  has_leads: false,
  lead_source_on: false,
  calendar_ready: false,
  ai_ready: false,
  quick_replies: 0,
  teams: 0,
}

const READY = {
  ...NEW,
  whatsapp_connected: true,
  pipelines: 2,
  members: 2,
  customer_message: true,
}

const row = (over: Record<string, unknown> = {}) => ({
  account_id: 'crm-1',
  signals: NEW,
  setup: {
    skipped: [],
    confirmed: [],
    hidden_at: null,
    essentials_done_at: null,
    welcome_answers: {},
    welcome_done_at: '2026-12-01T10:00:00Z',
    welcome_later_at: null,
    welcome_exempt: false,
  },
  help: [],
  ...over,
})

describe('a CRM on the agency panel', () => {
  it('counts like the client\'s own list and says where it stopped', () => {
    const p = computeSetupProgress(row())
    expect(p.accountId).toBe('crm-1')
    expect(p.done).toBe(1) // the welcome questions
    expect(p.total).toBeGreaterThanOrEqual(4)
    expect(p.stoppedAt).toBe('whatsapp')
    expect(p.complete).toBe(false)
  })

  it('a step left for later is counted apart and is not where it stopped', () => {
    const p = computeSetupProgress(
      row({ setup: { ...row().setup, skipped: ['whatsapp'] } }),
    )
    expect(p.skipped).toBe(1)
    expect(p.stoppedAt).not.toBe('whatsapp')
  })

  it('a CRM with every essential done is ready to be "Ativo", if it is still in implantação', () => {
    const p = computeSetupProgress(
      row({ signals: READY, setup: { ...row().setup, essentials_done_at: '2026-12-02T09:00:00Z' } }),
    )
    expect(p.complete).toBe(true)
    expect(p.stoppedAt).toBeNull()
    expect(p.completedAt).toBe('2026-12-02T09:00:00Z')
    expect(readyToActivate('onboarding', p)).toBe(true)
    expect(readyToActivate('active', p)).toBe(false)
    expect(readyToActivate('onboarding', computeSetupProgress(row()))).toBe(false)
    expect(readyToActivate('onboarding', null)).toBe(false)
  })

  it('a CRM without a list row yet reads as a fresh list', () => {
    const p = computeSetupProgress(row({ setup: null }))
    expect(p.stoppedAt).toBe('empresa')
    expect(p.done).toBe(0)
  })

  it('reads the open requests, and drops what is not one', () => {
    const p = computeSetupProgress(
      row({
        help: [
          { id: 'h1', step: 'whatsapp', requested_by: 'u1', created_at: '2026-12-03T10:00:00Z' },
          { id: 'h2', step: 'not-a-step', requested_by: 'u1', created_at: '2026-12-03T10:00:00Z' },
          { id: 'h3', step: 'ia', requested_by: null, created_at: '2026-12-03T11:00:00Z' },
          'nonsense',
        ],
      }),
    )
    expect(p.help).toEqual([
      { id: 'h1', step: 'whatsapp', requestedBy: 'u1', createdAt: '2026-12-03T10:00:00Z' },
      { id: 'h3', step: 'ia', requestedBy: null, createdAt: '2026-12-03T11:00:00Z' },
    ])
  })

  it('names a step as the client reads it', () => {
    expect(setupStepLabel('whatsapp')).toBe('Conectar o WhatsApp')
    expect(setupStepLabel('ia')).toBe('Colocar a IA para responder')
  })
})

describe('the first steps in the alerts', () => {
  const progress = (over: Partial<SetupProgress> = {}): SetupProgress => ({
    ...computeSetupProgress(row()),
    ...over,
  })
  const stalled = { kind: 'onboarding_stalled' as const, label: 'Em implantação há 20 dias', priority: 2 }

  it('"Em implantação há X dias" says where the CRM stopped', () => {
    expect(withSetupAlerts([stalled], progress())).toEqual([
      { ...stalled, label: 'Em implantação há 20 dias · parou em Conectar o WhatsApp' },
    ])
  })

  it('a request for help comes before everything else', () => {
    const one = withSetupAlerts([stalled], progress({ help: [{ id: 'h', step: 'ia', requestedBy: null, createdAt: 'x' }] }))
    expect(one[0]).toEqual({ kind: 'help_request', label: 'Pediu ajuda: Colocar a IA para responder', priority: 0 })
    const two = withSetupAlerts(
      [],
      progress({
        help: [
          { id: 'a', step: 'ia', requestedBy: null, createdAt: 'x' },
          { id: 'b', step: 'equipe', requestedBy: null, createdAt: 'y' },
        ],
      }),
    )
    expect(two).toEqual([{ kind: 'help_request', label: 'Pediu ajuda em 2 passos', priority: 0 }])
  })

  it('without the first steps (before 086) the alerts are as they were', () => {
    expect(withSetupAlerts([stalled], null)).toEqual([stalled])
  })
})
