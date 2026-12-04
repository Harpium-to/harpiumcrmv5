import { NextResponse } from 'next/server'

import { getCurrentAccount, requireRole, toErrorResponse } from '@/lib/auth/account'
import { hasMinRole } from '@/lib/auth/roles'
import { supabaseAdmin } from '@/lib/ai/admin-client'
import { loadAiConfig } from '@/lib/ai/config'
import { logAiUsage } from '@/lib/ai/usage'
import { AiError } from '@/lib/ai/types'
import {
  estadoDoContexto,
  lerConversa,
  RespostaInvalidaError,
  SemMensagensError,
  type EstadoDoContexto,
} from '@/lib/contexto/servidor'
import { situacaoExibida } from '@/lib/contexto/situacao'
import { checkRateLimit, rateLimitResponse, RATE_LIMITS } from '@/lib/rate-limit'

type Params = { params: Promise<{ id: string }> }

/**
 * GET /api/conversations/[id]/contexto  (any member)
 *
 * Who the person is, for whoever answers (088): the situation (from
 * deals and leads, or the AI's reading), the stored reading, whether
 * this person may ask for one (`pode_ler`: the CRM's AI is on, they
 * answer conversations, the CRM isn't suspended) and whether it should
 * be read now (`ler`). Spends nothing.
 *
 * POST /api/conversations/[id]/contexto  (agent+)
 *
 * Body: { force?: boolean }. Reads the conversation with the CRM's AI
 * and stores it. Without `force` it reads only when `ler` would be
 * true (two people opening the same conversation don't pay twice);
 * "Atualizar" sends `force`.
 */
export async function GET(_request: Request, { params }: Params) {
  try {
    const { supabase, accountId, role, status } = await getCurrentAccount()
    const { id } = await params
    const conversation = await conversa(supabase, id)
    if (conversation instanceof Response) return conversation

    const [estado, ia] = await Promise.all([
      estadoDoContexto(supabase, { accountId, conversationId: id, contactId: conversation.contact_id }),
      iaLigada(supabase, accountId),
    ])
    const podeLer = ia && status !== 'suspended' && hasMinRole(role, 'agent')
    return NextResponse.json({
      ...resposta(estado, podeLer),
      ...(await sugestao(supabase, conversation.contact_id, estado.contexto?.etiqueta_sugerida_id)),
    })
  } catch (err) {
    return toErrorResponse(err)
  }
}

export async function POST(request: Request, { params }: Params) {
  try {
    const { supabase, accountId, userId } = await requireRole('agent')

    const userLimit = checkRateLimit(`ai-contexto:${userId}`, RATE_LIMITS.aiDraft)
    if (!userLimit.success) return rateLimitResponse(userLimit)
    const accountLimit = checkRateLimit(`ai-contexto-acct:${accountId}`, RATE_LIMITS.aiDraftAccount)
    if (!accountLimit.success) return rateLimitResponse(accountLimit)

    const { id } = await params
    const body = (await request.json().catch(() => null)) as { force?: unknown } | null
    const force = body?.force === true

    const conversation = await conversa(supabase, id)
    if (conversation instanceof Response) return conversation

    if (!force) {
      const estado = await estadoDoContexto(supabase, {
        accountId,
        conversationId: id,
        contactId: conversation.contact_id,
      })
      if (!estado.ler) {
        return NextResponse.json({
          ...resposta(estado, true),
          ...(await sugestao(supabase, conversation.contact_id, estado.contexto?.etiqueta_sugerida_id)),
        })
      }
    }

    const config = await loadAiConfig(supabase, accountId).catch((err) => {
      console.error('[contexto] loadAiConfig error:', err)
      throw new AiError('A chave de API guardada não pôde ser decifrada.', {
        code: 'key_decrypt_failed',
        status: 400,
      })
    })
    if (!config) {
      return NextResponse.json(
        {
          error: 'O assistente de IA não está configurado. Ative em Agentes › Configuração.',
          code: 'ai_not_configured',
        },
        { status: 400 },
      )
    }

    const admin = supabaseAdmin()
    const { contexto, dados, usage } = await lerConversa(supabase, admin, {
      accountId,
      conversationId: id,
      contactId: conversation.contact_id,
      userId,
      config,
    })

    // Spend on the CRM's own key; never fails or delays the answer.
    try {
      void logAiUsage(admin, {
        accountId,
        conversationId: id,
        source: 'context',
        provider: config.provider,
        model: config.model,
        usage,
      })
    } catch (logErr) {
      console.error('[contexto] usage log skipped:', logErr)
    }

    return NextResponse.json({
      ...resposta(
        {
          situacao: situacaoExibida(dados, {
            situacao: contexto.situacao,
            situacaoDados: contexto.situacao_dados,
          }),
          dados,
          contexto,
          ler: false,
        },
        true,
      ),
      ...(await sugestao(supabase, conversation.contact_id, contexto.etiqueta_sugerida_id)),
    })
  } catch (err) {
    if (err instanceof SemMensagensError) {
      return NextResponse.json({ error: err.message, code: 'no_messages' }, { status: 400 })
    }
    if (err instanceof RespostaInvalidaError) {
      return NextResponse.json({ error: err.message, code: 'bad_answer' }, { status: 502 })
    }
    if (err instanceof AiError) {
      return NextResponse.json({ error: err.message, code: err.code }, { status: err.status })
    }
    return toErrorResponse(err)
  }
}

type Db = Awaited<ReturnType<typeof getCurrentAccount>>['supabase']

/** The conversation, through RLS: missing means "not yours / not found". */
async function conversa(
  supabase: Db,
  id: string,
): Promise<{ id: string; contact_id: string | null } | Response> {
  const { data, error } = await supabase
    .from('conversations')
    .select('id, contact_id')
    .eq('id', id)
    .maybeSingle()
  if (error) {
    console.error('[contexto] conversation lookup error:', error)
    return NextResponse.json({ error: 'Falha ao carregar a conversa' }, { status: 500 })
  }
  if (!data) return NextResponse.json({ error: 'Conversa não encontrada' }, { status: 404 })
  return data as { id: string; contact_id: string | null }
}

/** The CRM's AI is set up and on (without decrypting the key). */
async function iaLigada(supabase: Db, accountId: string): Promise<boolean> {
  const { data } = await supabase
    .from('ai_configs')
    .select('is_active, api_key')
    .eq('account_id', accountId)
    .maybeSingle()
  const row = data as { is_active?: boolean; api_key?: string | null } | null
  return Boolean(row?.is_active && row.api_key)
}

/**
 * The tag the reading suggests (090), unless the contact already has
 * it: `{ contact_id, etiqueta_sugerida: { id, name, color } | null }`.
 */
async function sugestao(supabase: Db, contactId: string | null, tagId: string | null | undefined) {
  const vazio = { contact_id: contactId, etiqueta_sugerida: null }
  if (!contactId || !tagId) return vazio
  const [tag, tem] = await Promise.all([
    supabase.from('tags').select('id, name, color').eq('id', tagId).maybeSingle(),
    supabase.from('contact_tags').select('id').eq('contact_id', contactId).eq('tag_id', tagId).limit(1),
  ])
  if (tag.error || !tag.data || tem.error || (tem.data ?? []).length > 0) return vazio
  return {
    contact_id: contactId,
    etiqueta_sugerida: tag.data as { id: string; name: string; color: string },
  }
}

function resposta(estado: EstadoDoContexto, podeLer: boolean) {
  const c = estado.contexto
  return {
    situacao: estado.situacao,
    dados: estado.dados,
    contexto: c
      ? {
          situacao: c.situacao,
          assunto: c.assunto,
          historico: c.historico,
          como_tratar: c.como_tratar,
          gerado_em: c.gerado_em,
        }
      : null,
    pode_ler: podeLer,
    ler: podeLer && estado.ler,
  }
}
