import { NextResponse } from 'next/server'
import { requireRole, toErrorResponse } from '@/lib/auth/account'
import { checkRateLimit, rateLimitResponse, RATE_LIMITS } from '@/lib/rate-limit'
import { loadAiConfig } from '@/lib/ai/config'
import { buildConversationContext } from '@/lib/ai/context'
import { withoutMediaMark } from '@/lib/ai/media-marks'
import { retrieveKnowledge } from '@/lib/ai/knowledge'
import { generateReply } from '@/lib/ai/generate'
import { buildSystemPrompt } from '@/lib/ai/defaults'
import { loadContactProfile, renderContactProfile } from '@/lib/contacts/profile'
import { findBusinessGreeting } from '@/lib/ai/greeting'
import { latestUserMessage } from '@/lib/ai/query'
import { logAiUsage } from '@/lib/ai/usage'
import { supabaseAdmin } from '@/lib/ai/admin-client'
import { AiError, type AiConfig } from '@/lib/ai/types'
import { agoraPrompt } from '@/lib/ai/agora'
import { loadActiveAgents } from '@/lib/agents/store'
import { composePrompt, escolherAgente } from '@/lib/agents/escolher'
import { parsePassagem } from '@/lib/agents/passagem'
import { channelOf } from '@/lib/channels/send-text'
import type { Agent } from '@/lib/agents/types'

/**
 * POST /api/ai/draft  (agent+)
 *
 * Body: { conversation_id }
 * Returns: { draft } — a suggested reply for the agent to edit + send.
 *
 * Uses the account's configured provider/key (BYO). Read-only: it never
 * sends or stores anything, just hands text back to the composer.
 *
 * Written in the voice of the agent that owns the conversation (or the
 * one the live reply would pick), with its prompt and model, so the
 * draft says what that agent would say; the single assistant's prompt
 * only when no agent would answer.
 */
export async function POST(request: Request) {
  try {
    const { supabase, accountId, userId } = await requireRole('agent')

    const userLimit = checkRateLimit(`ai-draft:${userId}`, RATE_LIMITS.aiDraft)
    if (!userLimit.success) return rateLimitResponse(userLimit)
    // Also cap the whole team's draws on the shared BYO provider key.
    const accountLimit = checkRateLimit(
      `ai-draft-acct:${accountId}`,
      RATE_LIMITS.aiDraftAccount,
    )
    if (!accountLimit.success) return rateLimitResponse(accountLimit)

    const body = await request.json().catch(() => null)
    const conversationId =
      body && typeof body.conversation_id === 'string' ? body.conversation_id : ''
    if (!conversationId) {
      return NextResponse.json(
        { error: 'informe conversation_id' },
        { status: 400 },
      )
    }

    // RLS scopes the SSR client to the caller's account, so a missing
    // row means "not yours / not found" either way.
    const { data: conversation, error: convErr } = await supabase
      .from('conversations')
      .select('id, contact_id, agent_id')
      .eq('id', conversationId)
      .maybeSingle()
    if (convErr) {
      console.error('[ai/draft] conversation lookup error:', convErr)
      return NextResponse.json({ error: 'Falha ao carregar a conversa' }, { status: 500 })
    }
    if (!conversation) {
      return NextResponse.json({ error: 'Conversa não encontrada' }, { status: 404 })
    }

    const config = await loadAiConfig(supabase, accountId).catch((err) => {
      // Decrypt failure — surface distinctly from "not configured".
      console.error('[ai/draft] loadAiConfig error:', err)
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

    const messages = await buildConversationContext(supabase, conversationId)
    // Nothing to draft from — a brand-new thread with no customer text
    // would otherwise produce a nonsensical reply-to-nothing.
    if (messages.length === 0) {
      return NextResponse.json(
        {
          error: 'Ainda não há mensagens para escrever uma resposta.',
          code: 'no_messages',
        },
        { status: 400 },
      )
    }

    // Ground the draft in the account's knowledge base (best-effort —
    // returns [] when there's no KB or retrieval fails).
    const knowledge = await retrieveKnowledge(
      supabase,
      accountId,
      config,
      withoutMediaMark(latestUserMessage(messages)),
    )

    // The customer as the CRM knows them (custom fields included), so
    // the draft doesn't ask again what a form already answered.
    const contactId = (conversation as { contact_id?: string | null }).contact_id
    const customerProfile = contactId
      ? renderContactProfile(
          await loadContactProfile(supabase, accountId, contactId).catch(() => null),
        )
      : null

    // The agent whose voice the draft is in (lib/agents/escolher.ts).
    let agent: Agent | null = null
    try {
      const active = await loadActiveAgents(supabase, accountId)
      if (active.length > 0) {
        agent = escolherAgente(active, {
          channel: await channelOf(conversationId, supabase),
          said: withoutMediaMark(latestUserMessage(messages)),
          ownerId: (conversation as { agent_id?: string | null }).agent_id ?? null,
        }).agent
      }
    } catch (err) {
      console.error('[ai/draft] could not pick the agent:', err)
    }

    const systemPrompt = buildSystemPrompt({
      userPrompt: composePrompt(config, agent),
      mode: 'draft',
      knowledge,
      customerProfile,
      priorGreeting: findBusinessGreeting(messages),
      capabilities: [agoraPrompt(new Date(), agent?.timezone)],
    })

    const callConfig: AiConfig =
      agent?.model && agent.model !== config.model ? { ...config, model: agent.model } : config
    const generated = await generateReply({ config: callConfig, systemPrompt, messages })
    const { usage } = generated
    const text = parsePassagem(generated.text).text

    // Record spend on the account's BYO key. Best-effort + via the
    // service role (the log has no `authenticated` INSERT policy). This
    // must not fail or delay the draft the agent is waiting on, so:
    //  - the whole thing is wrapped (constructing the admin client throws
    //    if the service-role key is unset — that must not 500 the draft);
    //  - it's fire-and-forget (`void`), not awaited, so the response
    //    isn't held for a DB round-trip.
    try {
      void logAiUsage(supabaseAdmin(), {
        accountId,
        conversationId,
        source: 'draft',
        provider: callConfig.provider,
        model: callConfig.model,
        usage,
      })
    } catch (logErr) {
      console.error('[ai/draft] usage log skipped:', logErr)
    }

    return NextResponse.json({ draft: text })
  } catch (err) {
    if (err instanceof AiError) {
      return NextResponse.json(
        { error: err.message, code: err.code },
        { status: err.status },
      )
    }
    return toErrorResponse(err)
  }
}
