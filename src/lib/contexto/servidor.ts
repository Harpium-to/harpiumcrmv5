import type { SupabaseClient } from '@supabase/supabase-js'

import { loadTemplateBodies } from '@/lib/ai/context'
import { generateReply } from '@/lib/ai/generate'
import type { AiConfig, AiUsage } from '@/lib/ai/types'
import { loadContactProfile, renderContactProfile } from '@/lib/contacts/profile'

import { isMissingColumn } from '@/lib/auth/account-context'

import {
  ETIQUETAS_MAX,
  instrucoes,
  lerResposta,
  MENSAGENS_LIDAS,
  NOTAS_LIDAS,
  pedido,
  transcricao,
  type ContextoLido,
  type MensagemLida,
} from './prompt'
import {
  isSituacao,
  precisaLer,
  situacaoExibida,
  situacaoPelosDados,
  type ContextoGuardado,
  type Situacao,
} from './situacao'

// ============================================================
// The context of one conversation, server side (088): what the data
// says, what the AI read, whether it should read again — and the
// reading itself, on the CRM's own AI key.
//
// Reads go through the caller's RLS-scoped client; the reading is
// stored with the service role (nobody writes it from the browser).
// ============================================================

export interface ContextoSalvo extends ContextoGuardado {
  assunto: string | null
  historico: string | null
  como_tratar: string | null
  gerado_em: string
  /** The CRM tag the AI suggests for the person (090). */
  etiqueta_sugerida_id?: string | null
}

/** What the Inbox shows, and whether it should ask for a reading. */
export interface EstadoDoContexto {
  /** The situation to show: the AI's, unless the data changed since. */
  situacao: Situacao
  /** What the deals and leads say. */
  dados: Situacao
  contexto: ContextoSalvo | null
  /** The conversation should be read (again) now. */
  ler: boolean
}

const COLUNAS =
  'situacao, situacao_dados, assunto, historico, como_tratar, ultima_mensagem_em, gerado_em'
/** With the suggested tag (090). */
const COLUNAS_090 = `${COLUNAS}, etiqueta_sugerida_id`

/** Deals and leads of the contact → its situation. */
export async function situacaoDoContato(
  db: SupabaseClient,
  accountId: string,
  contactId: string | null,
): Promise<Situacao> {
  if (!contactId) return 'sem_historico'
  const [deals, leads] = await Promise.all([
    db
      .from('deals')
      .select('status')
      .eq('account_id', accountId)
      .eq('contact_id', contactId)
      .limit(200),
    db.from('leads').select('id').eq('account_id', accountId).eq('contact_id', contactId).limit(1),
  ])
  if (deals.error) throw deals.error
  const st = ((deals.data ?? []) as { status: string | null }[]).map((d) => d.status)
  return situacaoPelosDados({
    ganho: st.includes('won'),
    aberto: st.includes('open'),
    perdido: st.includes('lost'),
    lead: !leads.error && (leads.data ?? []).length > 0,
  })
}

export async function contextoSalvo(
  db: SupabaseClient,
  conversationId: string,
): Promise<ContextoSalvo | null> {
  const read = (columns: string) =>
    db.from('conversation_contexts').select(columns).eq('conversation_id', conversationId).maybeSingle()
  let { data, error } = await read(COLUNAS_090)
  if (error && isMissingColumn(error)) ({ data, error } = await read(COLUNAS))
  if (error) throw error
  const row = data as unknown as ContextoSalvo | null
  if (!row || !isSituacao(row.situacao) || !isSituacao(row.situacao_dados)) return null
  return row
}

/**
 * Where the context of the conversation stands, and whether it should
 * be read now (see `precisaLer`).
 */
export async function estadoDoContexto(
  db: SupabaseClient,
  args: { accountId: string; conversationId: string; contactId: string | null; agora?: number },
): Promise<EstadoDoContexto> {
  const [dados, contexto, ultima] = await Promise.all([
    situacaoDoContato(db, args.accountId, args.contactId),
    contextoSalvo(db, args.conversationId),
    db
      .from('messages')
      .select('created_at')
      .eq('conversation_id', args.conversationId)
      .eq('sender_type', 'customer')
      .order('created_at', { ascending: false })
      .limit(1),
  ])
  if (ultima.error) throw ultima.error
  const ultimaDoCliente =
    ((ultima.data ?? []) as { created_at: string }[])[0]?.created_at ?? null

  let depois: { sender_type: string; created_at: string; interactive_reply_id?: string | null }[] = []
  if (
    contexto?.ultima_mensagem_em &&
    ultimaDoCliente &&
    Date.parse(ultimaDoCliente) > Date.parse(contexto.ultima_mensagem_em)
  ) {
    const { data, error } = await db
      .from('messages')
      .select('sender_type, created_at, interactive_reply_id')
      .eq('conversation_id', args.conversationId)
      .gte('created_at', contexto.ultima_mensagem_em)
      .order('created_at', { ascending: true })
      .limit(500)
    if (error) throw error
    depois = (data ?? []) as typeof depois
  }

  return {
    situacao: situacaoExibida(
      dados,
      contexto ? { situacao: contexto.situacao, situacaoDados: contexto.situacao_dados } : null,
    ),
    dados,
    contexto,
    ler: precisaLer({ contexto, dados, ultimaDoCliente, depois, agora: args.agora }),
  }
}

export class SemMensagensError extends Error {
  constructor() {
    super('Ainda não há mensagens do cliente para ler.')
  }
}

export class RespostaInvalidaError extends Error {
  constructor() {
    super('A IA não respondeu no formato esperado. Tente de novo.')
  }
}

/**
 * Read the conversation with the CRM's AI and store what it says.
 * Throws `SemMensagensError` when the customer wrote nothing yet,
 * `RespostaInvalidaError` when the AI's answer can't be read, and
 * `AiError` on a provider failure. Returns the stored context and the
 * provider's usage (for ai_usage_log).
 */
export async function lerConversa(
  db: SupabaseClient,
  admin: SupabaseClient,
  args: {
    accountId: string
    conversationId: string
    contactId: string | null
    userId: string | null
    config: AiConfig
  },
): Promise<{ contexto: ContextoSalvo; dados: Situacao; usage: AiUsage | null }> {
  const ler = (colunas: string) =>
    db
      .from('messages')
      .select(colunas)
      .eq('conversation_id', args.conversationId)
      .order('created_at', { ascending: false })
      .limit(MENSAGENS_LIDAS)
  const COLUNAS = 'sender_type, content_type, content_text, template_name, interactive_payload, created_at'
  // Com a 095, o áudio entra pelo que a pessoa falou.
  let { data: msgs, error } = await ler(`${COLUNAS}, transcript, transcript_error`)
  if (error && (error.code === '42703' || /transcript/.test(error.message ?? ''))) {
    ;({ data: msgs, error } = await ler(COLUNAS))
  }
  if (error) throw error
  const mensagens = ((msgs ?? []) as unknown as MensagemLida[]).reverse()
  if (!mensagens.some((m) => m.sender_type === 'customer')) throw new SemMensagensError()

  const [modelos, perfil, notas, etiquetas] = await Promise.all([
    loadTemplateBodies(
      db,
      args.conversationId,
      mensagens as Parameters<typeof loadTemplateBodies>[2],
    ).catch(() => new Map<string, string>()),
    args.contactId
      ? loadContactProfile(db, args.accountId, args.contactId).catch(() => null)
      : Promise.resolve(null),
    args.contactId ? notasDoContato(db, args.accountId, args.contactId) : Promise.resolve([]),
    etiquetasDoCrm(db, args.accountId),
  ])
  const dados: Situacao = perfil?.situacao ?? 'sem_historico'

  const { text, usage } = await generateReply({
    config: args.config,
    systemPrompt: instrucoes(
      dados,
      etiquetas.map((e) => e.name),
    ),
    messages: [
      {
        role: 'user',
        content: pedido({
          perfil: renderContactProfile(perfil),
          notas,
          sobreEmpresa: args.config.systemPrompt,
          conversa: transcricao(mensagens, modelos),
        }),
      },
    ],
  })
  const lido: ContextoLido | null = lerResposta(
    text,
    dados,
    etiquetas.map((e) => e.name),
  )
  if (!lido) throw new RespostaInvalidaError()

  const { etiqueta, ...leitura } = lido
  const contexto: ContextoSalvo = {
    ...leitura,
    situacao_dados: dados,
    ultima_mensagem_em: mensagens[mensagens.length - 1]?.created_at ?? null,
    gerado_em: new Date().toISOString(),
    etiqueta_sugerida_id: etiqueta ? (etiquetas.find((e) => e.name === etiqueta)?.id ?? null) : null,
  }
  const save = (row: Record<string, unknown>) =>
    admin.from('conversation_contexts').upsert(row, { onConflict: 'conversation_id' })
  const row = {
    conversation_id: args.conversationId,
    account_id: args.accountId,
    ...contexto,
    gerado_por: args.userId,
  }
  let { error: saveErr } = await save(row)
  if (saveErr && isMissingColumn(saveErr)) {
    // A database without 090: the reading is kept, the suggestion not.
    const { etiqueta_sugerida_id: _semColuna, ...sem } = row
    void _semColuna
    ;({ error: saveErr } = await save(sem))
  }
  if (saveErr) throw saveErr
  return { contexto, dados, usage }
}

/** The CRM's tags, for the AI to suggest one (090). Best-effort. */
async function etiquetasDoCrm(
  db: SupabaseClient,
  accountId: string,
): Promise<{ id: string; name: string }[]> {
  const { data, error } = await db
    .from('tags')
    .select('id, name')
    .eq('account_id', accountId)
    .order('name')
    .limit(ETIQUETAS_MAX)
  if (error) return []
  return ((data ?? []) as { id: string; name: string | null }[])
    .filter((t) => t.name?.trim())
    .map((t) => ({ id: t.id, name: (t.name as string).trim() }))
}

async function notasDoContato(db: SupabaseClient, accountId: string, contactId: string) {
  const { data } = await db
    .from('contact_notes')
    .select('note_text, created_at')
    .eq('account_id', accountId)
    .eq('contact_id', contactId)
    .order('created_at', { ascending: false })
    .limit(NOTAS_LIDAS)
  return ((data ?? []) as { note_text: string | null; created_at: string | null }[])
    .filter((n) => n.note_text?.trim())
    .map((n) => ({ note_text: n.note_text as string, created_at: n.created_at }))
}
