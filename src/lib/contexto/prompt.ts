import { messageText } from '@/lib/ai/context'

import { isSituacao, type Situacao } from './situacao'

// ============================================================
// What the AI is asked when it reads a conversation for whoever
// answers (Fase 2), and how its answer is read back.
//
// It gets the CRM's data on the contact (deals won, lost and open
// included), the team's latest notes and the last 30 messages with
// their dates, and answers one JSON object: the situation, what the
// person wants now, their history and how to treat them.
// ============================================================

/** Messages the AI reads. */
export const MENSAGENS_LIDAS = 30
/** Team notes on the contact it reads, newest first. */
export const NOTAS_LIDAS = 5

export const LIMITES = { assunto: 140, historico: 240, como_tratar: 200 } as const

const SOBRE_EMPRESA_MAX = 1500
const NOTA_MAX = 300
const MENSAGEM_MAX = 500

export interface MensagemLida {
  sender_type: string
  content_type?: string | null
  content_text: string | null
  template_name?: string | null
  interactive_payload?: unknown
  created_at: string
}

export interface NotaLida {
  note_text: string
  created_at: string | null
}

const SEM_TEXTO: Record<string, string> = {
  image: '[imagem]',
  audio: '[áudio]',
  video: '[vídeo]',
  document: '[documento]',
  location: '[localização]',
}

function clip(s: string, max: number): string {
  const one = s.replace(/\s+/g, ' ').trim()
  return one.length > max ? `${one.slice(0, max - 1)}…` : one
}

/** "12/10 14:03", in Brasília time. */
function quando(iso: string | null): string {
  if (!iso) return ''
  const t = new Date(iso)
  if (Number.isNaN(t.getTime())) return ''
  return t.toLocaleString('pt-BR', {
    timeZone: 'America/Sao_Paulo',
    day: '2-digit',
    month: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  }).replace(',', '')
}

/** The conversation as lines, oldest first: "[12/10 14:03] Cliente: oi". */
export function transcricao(
  mensagens: MensagemLida[],
  modelos: Map<string, string> = new Map(),
): string {
  const linhas: string[] = []
  for (const m of mensagens) {
    const texto = messageText(m as Parameters<typeof messageText>[0], modelos) ??
      SEM_TEXTO[m.content_type ?? ''] ??
      null
    if (!texto) continue
    const quem = m.sender_type === 'customer' ? 'Cliente' : 'Empresa'
    const em = quando(m.created_at)
    linhas.push(`${em ? `[${em}] ` : ''}${quem}: ${clip(texto, MENSAGEM_MAX)}`)
  }
  return linhas.join('\n')
}

const SITUACAO_DOS_DADOS: Record<Situacao, string> = {
  cliente: 'cliente (tem negócio ganho)',
  negociacao: 'negociacao (tem negócio aberto)',
  quer_ser_cliente: 'quer_ser_cliente (chegou como lead, sem negócio)',
  nao_fechou: 'nao_fechou (só negócios perdidos)',
  outro_assunto: 'outro_assunto',
  sem_historico: 'sem_historico (nenhum negócio nem lead)',
}

export function instrucoes(situacaoDados: Situacao): string {
  return [
    'Você ajuda quem atende o WhatsApp de uma empresa. Leia os dados do CRM e a conversa e diga, em português do Brasil, quem é a pessoa e o que ela quer agora.',
    '',
    'O mesmo WhatsApp atende vendas e quem já comprou. Situações possíveis:',
    '- cliente: já comprou ou usa o serviço (aluno, paciente, cliente ativo);',
    '- negociacao: está negociando uma compra;',
    '- quer_ser_cliente: quer comprar ou saber como funciona e ainda não negociou;',
    '- nao_fechou: negociou antes e não fechou;',
    '- outro_assunto: fornecedor, candidato a vaga, engano, assunto pessoal;',
    '- sem_historico: ainda não dá para saber.',
    '',
    `Pelos dados do CRM, a situação é: ${SITUACAO_DOS_DADOS[situacaoDados]}. Siga os dados, a não ser que a conversa mostre outra coisa. Exemplo: tem negócio aberto, mas a pessoa fala como aluna e pede a segunda via do boleto: é cliente.`,
    '',
    'Responda só com um objeto JSON, sem nada antes ou depois:',
    '{"situacao": "...", "assunto": "...", "historico": "...", "como_tratar": "..."}',
    `- assunto: uma frase curta com o que a pessoa quer agora (até ${LIMITES.assunto} caracteres). Exemplo: "Quer remarcar a aula experimental".`,
    `- historico: uma ou duas frases com o que já aconteceu com ela: compras, negociações, atendimentos, com datas quando houver (até ${LIMITES.historico} caracteres).`,
    `- como_tratar: uma sugestão curta de como responder (até ${LIMITES.como_tratar} caracteres). Exemplo: "É aluna: tratar como suporte, não oferecer matrícula".`,
    'Não invente nada que não esteja nos dados nem na conversa. Sem dados de histórico, diga que é o primeiro contato.',
  ].join('\n')
}

/** The one message the AI reads: data, notes, the business, the conversation. */
export function pedido(args: {
  perfil: string | null
  notas: NotaLida[]
  sobreEmpresa: string | null
  conversa: string
}): string {
  const partes: string[] = []
  if (args.sobreEmpresa?.trim()) {
    partes.push(
      `Sobre a empresa (instruções do assistente dela, só para entender o negócio):\n${clip(args.sobreEmpresa, SOBRE_EMPRESA_MAX)}`,
    )
  }
  partes.push(`Dados do CRM sobre a pessoa:\n${args.perfil ?? 'Nenhum além do telefone.'}`)
  if (args.notas.length > 0) {
    partes.push(
      `Notas da equipe (mais nova primeiro):\n${args.notas
        .map((n) => {
          const dia = n.created_at ? quando(n.created_at).split(' ')[0] : ''
          return `- ${dia ? `${dia}: ` : ''}${clip(n.note_text, NOTA_MAX)}`
        })
        .join('\n')}`,
    )
  }
  partes.push(`Conversa (da mais antiga para a mais nova):\n${args.conversa}`)
  return partes.join('\n\n')
}

export interface ContextoLido {
  situacao: Situacao
  assunto: string | null
  historico: string | null
  como_tratar: string | null
}

function campo(v: unknown, max: number): string | null {
  if (typeof v !== 'string') return null
  const t = v.replace(/\s+/g, ' ').trim()
  if (!t) return null
  return t.length > max ? `${t.slice(0, max - 1)}…` : t
}

/**
 * The AI's answer as a context, or null when it isn't the JSON asked
 * for. A situation it made up becomes the data's.
 */
export function lerResposta(raw: string, situacaoDados: Situacao): ContextoLido | null {
  const inicio = raw.indexOf('{')
  const fim = raw.lastIndexOf('}')
  if (inicio < 0 || fim <= inicio) return null
  let obj: unknown
  try {
    obj = JSON.parse(raw.slice(inicio, fim + 1))
  } catch {
    return null
  }
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return null
  const o = obj as Record<string, unknown>
  const lido: ContextoLido = {
    situacao: isSituacao(o.situacao) ? o.situacao : situacaoDados,
    assunto: campo(o.assunto, LIMITES.assunto),
    historico: campo(o.historico, LIMITES.historico),
    como_tratar: campo(o.como_tratar, LIMITES.como_tratar),
  }
  if (!lido.assunto && !lido.historico && !lido.como_tratar) return null
  return lido
}
