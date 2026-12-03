import { describe, expect, it } from 'vitest'

import { computeSetup, EMPTY_SETUP_STATE, type SetupSignals } from '@/lib/setup/steps'

import { describeSetup, setupAttention } from './primeiros-passos'
import { SETUP_QUESTION } from './setup-question'
import { ALL_TOOLS } from './tools'

// Harpi and the first steps (Fase 5): the badge's line and the answer
// to "o que falta configurar?", from the list's own rules.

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
const READY: SetupSignals = { ...NEW, whatsappConnected: true, pipelines: 2, members: 2, customerMessage: true }

describe('the badge', () => {
  it('counts what is left while the Painel shows the list, and asks the question', () => {
    const setup = computeSetup(NEW, EMPTY_SETUP_STATE, { role: 'owner', viaAgency: false })
    const item = setupAttention(setup)
    expect(item).toMatchObject({ kind: 'passos', prompt: SETUP_QUESTION })
    expect(item!.count).toBe(setup.total - setup.done)
    expect(item!.label).toMatch(/^Faltam \d passos para o CRM ficar pronto$/)
  })

  it('says nothing to an attendant, for a hidden list, or once it is ready', () => {
    expect(setupAttention(computeSetup(NEW, EMPTY_SETUP_STATE, { role: 'agent', viaAgency: false }))).toBeNull()
    expect(
      setupAttention(
        computeSetup(NEW, { ...EMPTY_SETUP_STATE, hiddenAt: '2026-12-03T10:00:00Z' }, { role: 'owner', viaAgency: false }),
      ),
    ).toBeNull()
    expect(setupAttention(computeSetup(READY, EMPTY_SETUP_STATE, { role: 'owner', viaAgency: false }))).toBeNull()
    expect(setupAttention(null)).toBeNull()
  })
})

describe('"o que falta configurar?"', () => {
  it('lists every step in words, with the why and the screen only for what is left', () => {
    const setup = computeSetup(NEW, EMPTY_SETUP_STATE, {
      role: 'owner',
      viaAgency: false,
      help: { available: true, asked: ['whatsapp'] },
    })
    const out = describeSetup(setup) as {
      disponivel: boolean
      essenciais: string
      passos: { passo: string; situacao: string; tela?: string; por_que?: string; ajuda_da_agencia_pedida?: boolean }[]
      pedir_ajuda?: string
    }
    expect(out.disponivel).toBe(true)
    expect(out.essenciais).toBe(`${setup.done} de ${setup.total} prontos`)
    const whatsapp = out.passos.find((p) => p.passo === 'Conectar o WhatsApp')!
    expect(whatsapp).toMatchObject({ situacao: 'falta', tela: '/settings?tab=whatsapp', ajuda_da_agencia_pedida: true })
    expect(whatsapp.por_que).toBeTruthy()
    expect(out.pedir_ajuda).toContain('Pedir ajuda da agência')
  })

  it('before migration 083 it says there is no list', () => {
    expect(describeSetup(null)).toMatchObject({ disponivel: false })
  })

  it('is a read tool anyone in the CRM can use', () => {
    const tool = ALL_TOOLS.find((t) => t.name === 'primeiros_passos')!
    expect(tool).toMatchObject({ risk: 'leitura', minRole: 'viewer' })
  })
})
