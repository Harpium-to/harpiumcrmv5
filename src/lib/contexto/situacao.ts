// ============================================================
// Who is on the other side of a conversation: a customer, someone
// negotiating, someone who wants to be one, someone who didn't close,
// or another subject (supplier, wrong number, personal).
//
// Many CRMs use one WhatsApp number for sales and for customer
// success, so whoever answers needs this before the first word
// (docs/plano-contexto-atendimento.md).
//
// Two sources:
//  - the CRM's own data, free and instant (Fase 1): deals and leads;
//  - the AI reading the conversation (Fase 2, migration 088), which
//    may confirm or correct it — and the only one that can say
//    "Outro assunto".
// ============================================================

export const SITUACOES = [
  'cliente',
  'negociacao',
  'quer_ser_cliente',
  'nao_fechou',
  'outro_assunto',
  'sem_historico',
] as const

export type Situacao = (typeof SITUACOES)[number]

export function isSituacao(v: unknown): v is Situacao {
  return typeof v === 'string' && (SITUACOES as readonly string[]).includes(v)
}

/** What the CRM's data says about one contact. */
export interface DadosDoContato {
  /** Some deal of the contact was won. */
  ganho: boolean
  /** Some deal is still open. */
  aberto: boolean
  /** Some deal was lost. */
  perdido: boolean
  /** A lead of the contact arrived (form, quiz, Meta, site…). */
  lead: boolean
}

/**
 * The situation from data alone:
 * won deal → Cliente; open deal → Em negociação; only lost deals →
 * Não fechou; a lead with no deal → Quer ser cliente; else Sem
 * histórico. A customer who opens a new deal is still a customer.
 */
export function situacaoPelosDados(d: DadosDoContato): Situacao {
  if (d.ganho) return 'cliente'
  if (d.aberto) return 'negociacao'
  if (d.perdido) return 'nao_fechou'
  if (d.lead) return 'quer_ser_cliente'
  return 'sem_historico'
}

/** The AI's reading, as stored with the data it was made from (088). */
export interface SituacaoDaIa {
  situacao: Situacao
  /** The data situation when the AI read the conversation. */
  situacaoDados: Situacao
}

/**
 * The situation to show. The AI's wins — it read the conversation —
 * unless the data changed since (a deal was won or lost after it
 * read): then the data's, until the context is read again.
 */
export function situacaoExibida(dados: Situacao, ia: SituacaoDaIa | null): Situacao {
  if (ia && ia.situacaoDados === dados) return ia.situacao
  return dados
}

// ------------------------------------------------------------
// When the stored context is out of date (Fase 2)
// ------------------------------------------------------------

/** A customer coming back after this long starts a new subject. */
export const VOLTA_MS = 6 * 60 * 60 * 1000
/** Opening a conversation reads it by itself only while it is recent. */
export const AUTO_MAX_IDADE_MS = 7 * 24 * 60 * 60 * 1000

/** Button replies and bursts read again, but no more often than this (090). */
export const RELER_MIN_MS = 10 * 60 * 1000
/** New customer messages since the reading that make it worth reading again. */
export const RELER_MENSAGENS = 3

export interface MensagemDoTempo {
  sender_type: string
  created_at: string
  /** Set when the customer tapped a button or a list row. */
  interactive_reply_id?: string | null
}

export interface ContextoGuardado {
  situacao: Situacao
  situacao_dados: Situacao
  /** The newest message the AI read. */
  ultima_mensagem_em: string | null
  /** When it was read. */
  gerado_em?: string | null
}

/**
 * Whether the conversation should be read (again) by itself:
 *  - never read, and the customer wrote something;
 *  - the data changed since it was read (a deal won, lost, opened);
 *  - the customer came back after 6 hours without messages;
 *  - the customer tapped a button ("Já sou cliente") or sent 3 messages
 *    since, at most once every 10 minutes (090).
 * `depois` are the messages from the last one read on (that one
 * included, when it is still there), oldest first.
 * Opening an old conversation reads nothing by itself (the button
 * still does): only those with a customer message in the last 7 days.
 */
export function precisaLer(args: {
  contexto: ContextoGuardado | null
  dados: Situacao
  /** Newest customer message of the conversation, or null. */
  ultimaDoCliente: string | null
  depois: MensagemDoTempo[]
  agora?: number
}): boolean {
  const { contexto, dados, ultimaDoCliente, depois } = args
  if (!ultimaDoCliente) return false
  const agora = args.agora ?? Date.now()
  if (agora - Date.parse(ultimaDoCliente) > AUTO_MAX_IDADE_MS) return false
  if (!contexto) return true
  if (contexto.situacao_dados !== dados) return true
  const lido = contexto.ultima_mensagem_em ? Date.parse(contexto.ultima_mensagem_em) : 0
  let anterior = lido
  const emOrdem = depois
    .map((m) => ({ sender_type: m.sender_type, t: Date.parse(m.created_at) }))
    .filter((m) => !Number.isNaN(m.t))
    .sort((a, b) => a.t - b.t)
  for (const m of emOrdem) {
    const t = m.t
    if (t <= lido) {
      anterior = Math.max(anterior, t)
      continue
    }
    if (m.sender_type === 'customer' && anterior > 0 && t - anterior >= VOLTA_MS) return true
    anterior = t
  }

  // What the customer said since: a button tapped, or a few messages,
  // can change who they are ("Já sou cliente" right after "Oi").
  const novas = depois.filter(
    (m) => m.sender_type === 'customer' && Date.parse(m.created_at) > lido,
  )
  const botao = novas.some((m) => !!m.interactive_reply_id)
  if (!botao && novas.length < RELER_MENSAGENS) return false
  const lidoEm = contexto.gerado_em ? Date.parse(contexto.gerado_em) : 0
  return !lidoEm || Number.isNaN(lidoEm) || agora - lidoEm >= RELER_MIN_MS
}
