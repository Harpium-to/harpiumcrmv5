// ============================================================
// "Próxima ação" in the conversation's context card (C7): what to do
// next with this person, from the CRM's own data (no AI, no cost), and
// a button that does it.
//
//   followup  the team wrote last and the customer went quiet for a
//             day — a reminder for tomorrow at 9h;
//   negocio   someone who wants to be a customer, with no open deal;
//   horario   the CRM has an agenda and nothing is booked.
// ============================================================

import type { Situacao } from './situacao'

export type AcaoKind = 'followup' | 'negocio' | 'horario'

export interface ProximaAcaoInput {
  situacao: Situacao
  temNegocioAberto: boolean
  temHorarioMarcado: boolean
  /** The CRM has an active agenda the person may book in. */
  agendaDisponivel: boolean
  /** Who wrote the conversation's last message. */
  ultimaDe: 'customer' | 'team' | null
  ultimaEm: string | null
  /** An open task already tied to this conversation (or contact). */
  temTarefaAberta: boolean
  now: Date
}

export interface Acao {
  kind: AcaoKind
  motivo: string
}

/** A quiet day before suggesting the follow-up. */
export const FOLLOWUP_AFTER_MS = 24 * 60 * 60 * 1000

const QUER_NEGOCIO: readonly Situacao[] = ['quer_ser_cliente', 'sem_historico', 'nao_fechou']
const QUER_HORARIO: readonly Situacao[] = ['quer_ser_cliente', 'negociacao', 'cliente']

/** At most two, the most urgent first. */
export function proximasAcoes(i: ProximaAcaoInput): Acao[] {
  const out: Acao[] = []

  if (i.ultimaDe === 'team' && i.ultimaEm && !i.temTarefaAberta) {
    const quiet = i.now.getTime() - Date.parse(i.ultimaEm)
    if (quiet >= FOLLOWUP_AFTER_MS) {
      const dias = Math.floor(quiet / FOLLOWUP_AFTER_MS)
      out.push({
        kind: 'followup',
        motivo: dias === 1 ? 'O cliente não responde há 1 dia.' : `O cliente não responde há ${dias} dias.`,
      })
    }
  }

  if (!i.temNegocioAberto && i.ultimaDe !== null && QUER_NEGOCIO.includes(i.situacao)) {
    out.push({
      kind: 'negocio',
      motivo:
        i.situacao === 'nao_fechou'
          ? 'Voltou a conversar depois de um negócio perdido.'
          : 'Ainda não há negócio aberto para esta pessoa.',
    })
  }

  if (i.agendaDisponivel && !i.temHorarioMarcado && QUER_HORARIO.includes(i.situacao)) {
    out.push({ kind: 'horario', motivo: 'Nenhum horário marcado.' })
  }

  return out.slice(0, 2)
}

// ------------------------------------------------------------
// The card's buttons open the side panel's own flows (the deal form,
// the free-slots dialog), which listen for this.
// ------------------------------------------------------------

export const PROXIMA_ACAO_EVENT = 'harpium:proxima-acao'

export interface ProximaAcaoDetail {
  acao: 'negocio' | 'horario'
  contactId: string
  /** Set by whoever opened it; still false means nobody could. */
  handled: boolean
}

/** True when the side panel took it. */
export function pedirAcao(acao: ProximaAcaoDetail['acao'], contactId: string): boolean {
  const detail: ProximaAcaoDetail = { acao, contactId, handled: false }
  window.dispatchEvent(new CustomEvent<ProximaAcaoDetail>(PROXIMA_ACAO_EVENT, { detail }))
  return detail.handled
}
