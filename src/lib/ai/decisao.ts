import type { ChatMessage } from './types'

// ============================================================
// The agent decides what to do with a customer message
// (docs/plano-agente-autonomo.md, Fase 1).
//
// Until now an auto-reply could only write or hand off, and an empty
// answer counted as "I can't help" — so "ok" after a booking got a
// "Qualquer dúvida, estou à disposição!" and a slot of the reply cap.
// The model now says what it decided with markers, the same way it
// asks to book, remember or hand off; they are cut out before anything
// is sent:
//
//   [[SEM_RESPOSTA]]        nothing to answer: stay quiet (or react 👍)
//   [[ENCERRAR]]            the subject is over: close the conversation
//   [[INTENCAO preco]]      what the last message is about (one word)
//   [[RETOMAR: texto]]      a follow-up, sent later only if the customer
//                           has not written by then (only when the agent
//                           has "Retomar depois" on)
//
// `soConfirmacao` settles the obvious cases ("ok", "obrigado", 👍)
// without calling the model at all.
// ============================================================

/** What a customer message is about. Stored on the conversation (101). */
export const INTENCOES = [
  'pergunta',
  'preco',
  'agendamento',
  'compra',
  'suporte',
  'reclamacao',
  'confirmacao',
  'agradecimento',
  'despedida',
  'outro',
] as const

export type Intencao = (typeof INTENCOES)[number]

export const INTENCAO_LABEL: Record<Intencao, string> = {
  pergunta: 'Pergunta',
  preco: 'Preço',
  agendamento: 'Agendamento',
  compra: 'Quer comprar',
  suporte: 'Suporte',
  reclamacao: 'Reclamação',
  confirmacao: 'Confirmação',
  agradecimento: 'Agradecimento',
  despedida: 'Despedida',
  outro: 'Outro',
}

export function isIntencao(v: unknown): v is Intencao {
  return typeof v === 'string' && (INTENCOES as readonly string[]).includes(v)
}

/** What to do when there is nothing to answer (agents.quando_nada_a_responder, 101). */
export type NadaAResponder = 'quieto' | 'reagir'

export function toNadaAResponder(v: unknown): NadaAResponder {
  return v === 'reagir' ? 'reagir' : 'quieto'
}

/** "Retomar depois" waits at least / at most this many hours. Under 24 h:
 *  the official API only takes a free text inside the 24-hour window. */
export const RETOMAR_MIN_HORAS = 1
export const RETOMAR_MAX_HORAS = 23

/** Hours for "Retomar depois", or null (off). Pure. */
export function toRetomarHoras(v: unknown): number | null {
  if (v === null || v === undefined || v === '') return null
  const n = Math.round(Number(v))
  if (!Number.isFinite(n)) return null
  if (n < RETOMAR_MIN_HORAS) return null
  return Math.min(n, RETOMAR_MAX_HORAS)
}

export interface Decisao {
  /** The reply text with every decision marker cut out. */
  text: string
  /** [[SEM_RESPOSTA]]: nothing to send. */
  semResposta: boolean
  /** [[ENCERRAR]]: close the conversation after this turn. */
  encerrar: boolean
  intencao: Intencao | null
  /** [[RETOMAR: …]]: the follow-up text, when the model wrote one. */
  retomar: string | null
}

const SEM_RESPOSTA = /\[\[\s*SEM[_\s-]*RESPOSTA\s*\]\]/gi
const ENCERRAR = /\[\[\s*ENCERRAR\s*\]\]/gi
const INTENCAO = /\[\[\s*INTEN[CÇ][AÃ]O\s*:?\s*([^\]]*?)\s*\]\]/gi
const RETOMAR = /\[\[\s*RETOMAR\s*:?\s*([^\]]*?)\s*\]\]/gi
/** A marker of ours the model started and never closed, at the very end. */
const OPEN_TAIL = /\[\[\s*(SEM|ENCERR|INTEN|RETOM)[^\]]*$/i

function normalizeWord(s: string): string {
  return s
    .toLowerCase()
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z]/g, '')
}

/** Cut the decision markers out of the model's text. Pure. */
export function parseDecisao(raw: string): Decisao {
  let semResposta = false
  let encerrar = false
  let intencao: Intencao | null = null
  let retomar: string | null = null

  let text = raw
    .replace(SEM_RESPOSTA, () => {
      semResposta = true
      return ''
    })
    .replace(ENCERRAR, () => {
      encerrar = true
      return ''
    })
    .replace(INTENCAO, (_m, word: string) => {
      const w = normalizeWord(word)
      if (intencao === null && isIntencao(w)) intencao = w
      return ''
    })
    .replace(RETOMAR, (_m, body: string) => {
      const clean = body.trim().slice(0, 600)
      if (clean && retomar === null) retomar = clean
      return ''
    })
    .replace(OPEN_TAIL, '')

  text = text.replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim()
  return { text, semResposta, encerrar, intencao, retomar }
}

/** Intents that, with no text written, mean "nothing to answer". */
const QUIET_INTENTS: ReadonlySet<Intencao> = new Set(['agradecimento', 'confirmacao', 'despedida'])

/**
 * Whether this turn ends in silence: the model said so, or wrote
 * nothing while classifying the message as a thanks, an "ok" or a
 * goodbye. An empty answer with any other intent is still "I can't
 * help", as before — that one goes to a person.
 */
export function ficaQuieto(d: Decisao): boolean {
  if (d.semResposta) return true
  return !d.text && d.intencao !== null && QUIET_INTENTS.has(d.intencao)
}

/**
 * The section of the auto-reply prompt that teaches the decision.
 * `retomarHoras` is the agent's "Retomar depois" (null = off).
 */
export function decisaoPrompt(opts: { retomarHoras: number | null }): string {
  const lines = [
    'Antes de escrever, decida se a última mensagem do cliente precisa de resposta.',
    '- Precisa quando há uma pergunta, um pedido, uma dúvida, uma objeção ou algo a avançar na conversa. Nesse caso, responda normalmente.',
    '- Não precisa quando o cliente só confirmou, agradeceu, se despediu ou mandou um emoji ("ok", "obrigado", "blz", "👍", "até mais") e não ficou nada pendente do seu lado. Nesse caso escreva apenas [[SEM_RESPOSTA]] e nada mais. Não mande "qualquer dúvida estou à disposição", "por nada" ou outra mensagem só para fechar.',
    '- Se você fez uma pergunta e o cliente respondeu "ok" ou "sim", isso é uma resposta à sua pergunta: continue a conversa a partir dela.',
    '- Nunca use [[SEM_RESPOSTA]] se houver qualquer pergunta do cliente sem resposta.',
    '- Quando o assunto terminou de verdade (o pedido foi atendido, o horário foi marcado, o cliente se despediu), acrescente [[ENCERRAR]] no fim, com ou sem uma última mensagem curta.',
    `- Sempre escreva, numa linha própria no fim, [[INTENCAO x]] com o assunto da última mensagem do cliente, onde x é uma destas palavras: ${INTENCOES.join(', ')}.`,
  ]
  if (opts.retomarHoras) {
    lines.push(
      `- Se o cliente disse que vai pensar, ver ou te avisar depois, acrescente [[RETOMAR: uma mensagem curta e gentil para retomar o assunto]]. Ela é enviada em ${opts.retomarHoras} h, só se o cliente não escrever antes.`,
    )
  }
  lines.push('Essas marcações entre [[ ]] nunca chegam ao cliente.')
  return lines.join('\n')
}

// ------------------------------------------------------------
// The obvious cases, without the model
// ------------------------------------------------------------

/** Words that, alone, only acknowledge. Accents and case are ignored. */
const ACK_WORDS = new Set([
  'ok', 'okay', 'okk', 'okok', 'oki', 'certo', 'certinho', 'blz', 'beleza', 'belezinha',
  'valeu', 'vlw', 'obrigado', 'obrigada', 'obrigadao', 'obg', 'obgd', 'brigado', 'brigada',
  'grato', 'grata', 'agradeco', 'muito', 'mto', 'mt', 'show', 'top', 'perfeito', 'perfeita',
  'combinado', 'fechado', 'ta', 'tá', 'bom', 'otimo', 'otima', 'legal', 'massa', 'joia',
  'entendi', 'entendido', 'certeza', 'sim', 'tranquilo', 'tranks', 'thanks', 'thank', 'you',
  'gracias', 'de', 'nada', 'tudo', 'bem', 'isso', 'ai', 'kk', 'kkk', 'kkkk', 'haha', 'rs',
  'amem', 'deus', 'abencoe', 'tchau', 'ate', 'mais', 'logo', 'abraco', 'abracos', 'bjs', 'beijos',
  'e', 'pra', 'voce', 'vc', 'tb', 'tbm', 'tambem', 'demais', 'super', 'ótimo',
])

/** Some of these words are only an acknowledgement next to a real one. */
const FILLER_ONLY = new Set(['muito', 'mto', 'mt', 'bom', 'tudo', 'bem', 'de', 'e', 'pra', 'voce', 'vc', 'tb', 'tbm', 'tambem', 'demais', 'super', 'isso', 'ai', 'ate', 'mais', 'logo', 'you', 'thank', 'deus', 'sim', 'nada'])

const EMOJI = /\p{Extended_Pictographic}/u

/** Whether one customer message only acknowledges ("ok", "obrigado!", "👍🙏"). Pure. */
export function soAgradece(text: string): boolean {
  const t = text.trim()
  if (!t || t.length > 60) return false
  if (t.includes('?')) return false
  // Emoji and punctuation only.
  const withoutEmoji = t.replace(/[\p{Extended_Pictographic}‍️\s.,!;:]/gu, '')
  if (!withoutEmoji) return EMOJI.test(t)
  const words = t
    .toLowerCase()
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[\p{Extended_Pictographic}‍️]/gu, ' ')
    .split(/[^a-z]+/)
    .filter(Boolean)
  if (words.length === 0 || words.length > 6) return false
  if (!words.every((w) => ACK_WORDS.has(w))) return false
  // "tudo bem" alone is a greeting that may open a conversation; a real
  // acknowledgement has at least one word that means it.
  return words.some((w) => !FILLER_ONLY.has(w))
}

/**
 * Whether the customer's latest turn is only an acknowledgement of an
 * answer the business already gave — safe to leave without a reply
 * without asking the model. Pure.
 *
 * All of these must hold:
 *   - the business spoke before (a first "ok" goes to the model);
 *   - the business's last message asked nothing (a "?" anywhere: then
 *     "ok" answers it);
 *   - every customer message after it only acknowledges.
 */
export function soConfirmacao(messages: ChatMessage[]): boolean {
  let lastAssistant = -1
  for (let i = messages.length - 1; i >= 0; i--) {
    if (messages[i].role === 'assistant') {
      lastAssistant = i
      break
    }
  }
  if (lastAssistant < 0) return false
  if (messages[lastAssistant].content.includes('?')) return false
  const after = messages.slice(lastAssistant + 1)
  if (after.length === 0) return false
  return after.every((m) => m.role === 'user' && soAgradece(m.content))
}
