import pt from '../../../messages/pt.json'
import {
  computeSetup,
  type SetupStepId,
  type SetupSummary,
  type SetupViewer,
} from '@/lib/setup/steps'
import { loadSetup, loadSetupHelp } from '@/lib/setup/store'

import type { AttentionItem } from './attention'
import { SETUP_QUESTION } from './setup-question'
import type { ToolContext } from './types'

// ============================================================
// Harpi and the first steps (docs/plano-primeiros-passos.md, Fase 5).
//
//   the badge   "Faltam 2 passos para o CRM ficar pronto", for whoever
//               the Painel shows the list to — tapping it asks
//   the tool    "o que falta configurar?", answered from the same list,
//               with the same rules (src/lib/setup/steps.ts)
//
// Harpi speaks Portuguese, so the words come from messages/pt.json —
// the very titles the list shows.
// ============================================================

const STEPS = pt.Setup.steps as Record<SetupStepId, { title: string; why: string }>

/** The list where the person stands. Null before 083, or on a failed read. */
export async function loadSetupFor(ctx: ToolContext): Promise<SetupSummary | null> {
  const [data, help] = await Promise.all([
    loadSetup(ctx.db, ctx.accountId),
    loadSetupHelp(ctx.db, ctx.accountId),
  ])
  if (!data) return null
  const viewer: SetupViewer = {
    role: ctx.role,
    viaAgency: ctx.viaAgency,
    readOnly: ctx.readOnly,
    help,
  }
  return computeSetup(data.signals, data.state, viewer)
}

/**
 * The badge's line: only while the Painel still shows the list to this
 * person (not hidden, not finished, not left for later), so Harpi never
 * nags about what the person already set aside.
 */
export function setupAttention(setup: SetupSummary | null): AttentionItem | null {
  if (!setup?.showCard) return null
  const left = setup.total - setup.done
  if (left <= 0) return null
  return {
    kind: 'passos',
    count: left,
    label:
      left === 1
        ? 'Falta 1 passo para o CRM ficar pronto'
        : `Faltam ${left} passos para o CRM ficar pronto`,
    prompt: SETUP_QUESTION,
  }
}

const SITUACAO = { done: 'feito', pending: 'falta', skipped: 'deixado para depois' } as const

/** What the tool hands the model: the list, in words. */
export function describeSetup(setup: SetupSummary | null) {
  if (!setup) {
    return { disponivel: false, aviso: 'A lista de primeiros passos ainda não existe neste CRM.' }
  }
  const asked = new Set(setup.help.asked)
  return {
    disponivel: true,
    essenciais: `${setup.done} de ${setup.total} prontos`,
    essenciais_prontos: setup.complete,
    passos: setup.steps.map((s) => {
      const pending = s.status === 'pending'
      return {
        passo: STEPS[s.id]?.title ?? s.id,
        tipo: s.group === 'essencial' ? 'essencial' : 'recomendado',
        situacao: SITUACAO[s.status],
        minutos: pending ? s.minutes : undefined,
        por_que: pending ? STEPS[s.id]?.why : undefined,
        tela: pending ? s.href : undefined,
        depois_de: s.waitsFor ? (STEPS[s.waitsFor]?.title ?? s.waitsFor) : undefined,
        ajuda_da_agencia_pedida: asked.has(s.id) ? true : undefined,
      }
    }),
    lista: '/dashboard#primeiros-passos',
    pedir_ajuda: setup.help.canAsk
      ? 'Em cada passo pendente da lista (no Painel) há "Pedir ajuda da agência": a agência recebe o pedido e entra em contato.'
      : undefined,
  }
}
