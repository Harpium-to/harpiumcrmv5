import { NextResponse } from 'next/server'
import type { SupabaseClient } from '@supabase/supabase-js'
import {
  getCurrentAccount,
  requireRole,
  toErrorResponse,
} from '@/lib/auth/account'
import { checkRateLimit, rateLimitResponse, RATE_LIMITS } from '@/lib/rate-limit'
import { encrypt, decrypt } from '@/lib/whatsapp/encryption'
import { validateAiCredentials } from '@/lib/ai/validate'
import { embedTexts } from '@/lib/ai/embeddings'
import { AiError, type AiProvider } from '@/lib/ai/types'
import { clampDelaySeconds } from '@/lib/ai/reply-parts'

function bad(message: string) {
  return NextResponse.json({ error: message }, { status: 400 })
}

/**
 * The channels the account's active agents speak on, merged.
 *
 * The dispatcher runs a thread in agent mode only when an active agent
 * covers its channel (`agentsForChannel`), so the inbox needs the same
 * answer per thread. One merged list is enough because an empty
 * `channels` means "no channel" (`speaksOn`): no single agent can stand
 * for "every channel", which a union could not express.
 *
 * A read error (e.g. the `agents` table not migrated yet) degrades to
 * an empty list — no agent mode anywhere, like the dispatcher does —
 * never to a failed config read.
 */
async function agentsSummary(
  supabase: SupabaseClient,
  accountId: string,
): Promise<{ channels: string[]; hasAgents: boolean }> {
  try {
    const { data, error } = await supabase
      .from('agents')
      .select('channels, is_active')
      .eq('account_id', accountId)
    if (error) {
      console.error('[ai/config GET] agents lookup error:', error)
      return { channels: [], hasAgents: false }
    }
    const rows = (data ?? []) as { channels: string[] | null; is_active: boolean | null }[]
    const merged = new Set<string>()
    for (const row of rows) {
      if (row.is_active !== true) continue
      for (const channel of row.channels ?? []) merged.add(channel)
    }
    return { channels: [...merged], hasAgents: rows.length > 0 }
  } catch (err) {
    console.error('[ai/config GET] agents lookup threw:', err)
    return { channels: [], hasAgents: false }
  }
}

/**
 * GET /api/ai/config
 *
 * Any member may read the config so the inbox/settings can reflect
 * whether AI is set up. The encrypted key is NEVER returned — only a
 * `has_key` flag; the settings form shows a masked placeholder.
 *
 * `agent_channels` lists the channels covered by at least one active
 * agent. A thread on one of them is answered through the agents, which
 * ignore `auto_reply_enabled` (see `dispatchInboundToAiReply`).
 * `has_agents` says whether the CRM created any agent, on or off: with
 * agents, a thread no active agent covers gets no AI at all; only a CRM
 * without agents falls back to that switch. The inbox banner needs all
 * three to know whether the bot is live on the thread in front of it.
 */
export async function GET() {
  try {
    const { supabase, accountId } = await getCurrentAccount()

    // `api_key` is selected only to derive `has_key` — it is stripped
    // out below and never returned to the client. handoff_mode /
    // handoff_team_id come from 077; a database without them gets the
    // old columns.
    const BASE =
      'provider, model, system_prompt, is_active, auto_reply_enabled, auto_reply_max_per_conversation, handoff_agent_id, api_key, embeddings_api_key'
    // Newest first: with how replies are delivered (090), with the
    // handoff (077), then the original columns.
    const read = (columns: string) =>
      supabase.from('ai_configs').select(columns).eq('account_id', accountId).maybeSingle()
    let { data, error } = await read(
      `${BASE}, handoff_mode, handoff_team_id, split_replies, reply_delay_seconds, show_typing`,
    )
    if (error && (error.code === '42703' || error.code === 'PGRST204')) {
      ;({ data, error } = await read(`${BASE}, handoff_mode, handoff_team_id`))
    }
    if (error && (error.code === '42703' || error.code === 'PGRST204')) {
      ;({ data, error } = await read(BASE))
    }

    if (error) {
      console.error('[ai/config GET] fetch error:', error)
      return NextResponse.json(
        { error: 'Falha ao carregar a configuração de IA' },
        { status: 500 },
      )
    }

    if (!data) return NextResponse.json({ configured: false, agent_channels: [], has_agents: false })
    // The keys are selected only to derive the has_* flags; neither is
    // returned to the client.
    const { api_key, embeddings_api_key, ...safe } = data as unknown as Record<string, unknown>
    const agents = await agentsSummary(supabase, accountId)
    return NextResponse.json({
      configured: true,
      has_key: !!api_key,
      has_embeddings_key: !!embeddings_api_key,
      agent_channels: agents.channels,
      has_agents: agents.hasAgents,
      ...safe,
    })
  } catch (err) {
    return toErrorResponse(err)
  }
}

/**
 * POST /api/ai/config  (admin+)
 *
 * Upsert the account's AI config. Validates the key with the provider
 * before persisting (mirrors the WhatsApp config verifying with Meta
 * first), then stores the key AES-256-GCM-encrypted. When `api_key` is
 * omitted the existing stored key is reused (the form sends it only
 * when the user re-enters it).
 */
export async function POST(request: Request) {
  try {
    const { supabase, accountId, userId } = await requireRole('admin')

    const limit = checkRateLimit(`ai-config:${userId}`, RATE_LIMITS.adminAction)
    if (!limit.success) return rateLimitResponse(limit)

    const body = await request.json().catch(() => null)
    if (!body || typeof body !== 'object') return bad('Corpo da requisição inválido')

    const provider = body.provider as AiProvider
    if (provider !== 'openai' && provider !== 'anthropic') {
      return bad('o provedor precisa ser "openai" ou "anthropic"')
    }
    const model = typeof body.model === 'string' ? body.model.trim() : ''
    if (!model) return bad('informe o modelo')

    const systemPrompt =
      typeof body.system_prompt === 'string' && body.system_prompt.trim()
        ? body.system_prompt.trim()
        : null
    const isActive = body.is_active === true
    const autoReplyEnabled = body.auto_reply_enabled === true

    // null = "Sem limite" (090); the anti-loop rule still applies.
    let maxPer: number | null = null
    if (body.auto_reply_max_per_conversation !== null && body.auto_reply_max_per_conversation !== '') {
      const n = Number(body.auto_reply_max_per_conversation)
      maxPer = Number.isFinite(n) ? Math.min(20, Math.max(1, Math.floor(n))) : null
    }

    // Handoff routing target for auto-reply. A non-empty string must be a
    // member of this account (else the conversation would be assigned to a
    // stranger); an empty string / null means "leave unassigned" (the
    // shared queue). Absent → left unchanged on update below.
    const rawHandoff =
      typeof body.handoff_agent_id === 'string' ? body.handoff_agent_id.trim() : ''
    const handoffProvided = 'handoff_agent_id' in body
    let handoffAgentId: string | null = null
    if (rawHandoff) {
      // A teammate of this CRM who answers chats (account_members, 049):
      // never a viewer, never agency staff who are only "inside" it.
      const { data: member } = await supabase
        .from('account_members')
        .select('user_id, role')
        .eq('account_id', accountId)
        .eq('user_id', rawHandoff)
        .maybeSingle()
      if (!member || (member as { role: string }).role === 'viewer') {
        return bad('Escolha uma pessoa da equipe que atende conversas')
      }
      handoffAgentId = rawHandoff
    }

    // "Quando passar para uma pessoa" (077). Absent → unchanged.
    const handoffModeProvided = 'handoff_mode' in body
    const handoffMode =
      body.handoff_mode === null || body.handoff_mode === undefined
        ? null
        : String(body.handoff_mode)
    if (handoffMode !== null && !['ia_escolhe', 'setor', 'pessoa', 'fila'].includes(handoffMode)) {
      return bad('Escolha para onde a IA passa as conversas')
    }
    const rawTeam = typeof body.handoff_team_id === 'string' ? body.handoff_team_id.trim() : ''
    let handoffTeamId: string | null = null
    if (handoffMode === 'setor') {
      if (!rawTeam) return bad('Escolha o setor')
      const { data: team } = await supabase
        .from('teams')
        .select('id')
        .eq('account_id', accountId)
        .eq('id', rawTeam)
        .maybeSingle()
      if (!team) return bad('Esse setor não existe neste CRM')
      handoffTeamId = rawTeam
    }
    if (handoffMode === 'pessoa' && !handoffAgentId) return bad('Escolha a pessoa')

    const rawKey = typeof body.api_key === 'string' ? body.api_key.trim() : ''

    // Embeddings key (optional, for semantic KB search): a non-empty
    // string sets/replaces it; an explicit null clears it; absent leaves
    // it unchanged. The form only sends it when the admin edits it.
    const rawEmbeddingsKey =
      typeof body.embeddings_api_key === 'string'
        ? body.embeddings_api_key.trim()
        : ''
    const clearEmbeddingsKey = body.embeddings_api_key === null

    // Reuse the stored key when the form didn't send a fresh one.
    const { data: existing } = await supabase
      .from('ai_configs')
      .select('id, provider, model, api_key')
      .eq('account_id', accountId)
      .maybeSingle()

    let apiKeyPlain: string
    if (rawKey) {
      apiKeyPlain = rawKey
    } else if (existing?.api_key) {
      try {
        apiKeyPlain = decrypt(existing.api_key)
      } catch {
        return bad('A chave de API guardada não pôde ser decifrada — informe a chave de novo.')
      }
    } else {
      return bad('api_key is required')
    }

    // Only spend a provider round-trip when the credentials that affect
    // reachability actually changed. A save that just flips a toggle or
    // edits the system prompt on an existing, already-validated config
    // skips the call — no wasted token/latency on the account's key.
    const credentialsChanged =
      !existing ||
      rawKey !== '' ||
      provider !== existing.provider ||
      model !== existing.model

    if (credentialsChanged) {
      try {
        await validateAiCredentials({
          provider,
          model,
          apiKey: apiKeyPlain,
          systemPrompt,
          isActive,
          autoReplyEnabled,
          autoReplyMaxPerConversation: maxPer,
          splitReplies: false,
          replyDelaySeconds: 0,
          showTyping: false,
          handoffAgentId: null,
          embeddingsApiKey: null,
        })
      } catch (err) {
        if (err instanceof AiError) {
          return NextResponse.json(
            { error: err.message, code: err.code },
            { status: 400 },
          )
        }
        console.error('[ai/config POST] validation error:', err)
        return bad('Não consegui validar a chave de API com o provedor.')
      }
    }

    // Validate a new embeddings key before storing (a cheap 1-input
    // embed), same "verify before save" discipline as the chat key.
    if (rawEmbeddingsKey) {
      try {
        await embedTexts(rawEmbeddingsKey, ['ping'])
      } catch (err) {
        if (err instanceof AiError) {
          return NextResponse.json(
            { error: `Chave de embeddings: ${err.message}`, code: err.code },
            { status: 400 },
          )
        }
        console.error('[ai/config POST] embeddings validation error:', err)
        return bad('Não consegui validar a chave de embeddings.')
      }
    }

    const encryptedKey = rawKey ? encrypt(rawKey) : null
    const shared: Record<string, unknown> = {
      provider,
      model,
      system_prompt: systemPrompt,
      is_active: isActive,
      auto_reply_enabled: autoReplyEnabled,
      auto_reply_max_per_conversation: maxPer,
    }
    // Only touch the handoff target when the form actually sent the field,
    // so a partial save (e.g. flipping a toggle) doesn't wipe it.
    if (handoffProvided) shared.handoff_agent_id = handoffAgentId
    if (handoffModeProvided) {
      shared.handoff_mode = handoffMode
      shared.handoff_team_id = handoffTeamId
    }
    // How replies are delivered (090), only when the form sent them.
    if ('split_replies' in body) shared.split_replies = body.split_replies === true
    if ('show_typing' in body) shared.show_typing = body.show_typing === true
    if ('reply_delay_seconds' in body) {
      shared.reply_delay_seconds = clampDelaySeconds(body.reply_delay_seconds)
    }
    if (rawEmbeddingsKey) {
      shared.embeddings_api_key = encrypt(rawEmbeddingsKey)
    } else if (clearEmbeddingsKey) {
      shared.embeddings_api_key = null
    }

    if (existing) {
      const { error: upErr } = await supabase
        .from('ai_configs')
        .update(encryptedKey ? { ...shared, api_key: encryptedKey } : shared)
        .eq('account_id', accountId)
      if (upErr) {
        console.error('[ai/config POST] update error:', upErr)
        return NextResponse.json(
          { error: 'Falha ao salvar a configuração de IA' },
          { status: 500 },
        )
      }
    } else {
      const { error: insErr } = await supabase.from('ai_configs').insert({
        account_id: accountId,
        created_by: userId,
        api_key: encryptedKey, // guaranteed non-null: rawKey required when no existing row
        ...shared,
      })
      if (insErr) {
        console.error('[ai/config POST] insert error:', insErr)
        return NextResponse.json(
          { error: 'Falha ao salvar a configuração de IA' },
          { status: 500 },
        )
      }
    }

    return NextResponse.json({ success: true })
  } catch (err) {
    return toErrorResponse(err)
  }
}

/**
 * DELETE /api/ai/config  (admin+)
 *
 * Removes the account's AI config (turns everything off and forgets the
 * key). Also used to recover from a corrupted encrypted key.
 */
export async function DELETE() {
  try {
    const { supabase, accountId } = await requireRole('admin')
    const { error } = await supabase
      .from('ai_configs')
      .delete()
      .eq('account_id', accountId)
    if (error) {
      console.error('[ai/config DELETE] error:', error)
      return NextResponse.json(
        { error: 'Falha ao excluir a configuração de IA' },
        { status: 500 },
      )
    }
    return NextResponse.json({ success: true })
  } catch (err) {
    return toErrorResponse(err)
  }
}
