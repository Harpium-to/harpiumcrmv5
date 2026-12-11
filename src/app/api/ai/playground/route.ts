import { NextResponse } from 'next/server'
import { requireRole, toErrorResponse } from '@/lib/auth/account'
import { checkRateLimit, rateLimitResponse, RATE_LIMITS } from '@/lib/rate-limit'
import { loadAiConfig } from '@/lib/ai/config'
import { retrieveKnowledge } from '@/lib/ai/knowledge'
import { generateReply } from '@/lib/ai/generate'
import { buildSystemPrompt } from '@/lib/ai/defaults'
import { DEFAULT_HANDOFF_NOTICE } from '@/lib/ai/handoff'
import {
  effectiveHandoff,
  loadHandoffContext,
  resolveHandoffTarget,
  teamFromCode,
  teamsPrompt,
} from '@/lib/atendimento/destino'
import { latestUserMessage } from '@/lib/ai/query'
import { logAiUsage } from '@/lib/ai/usage'
import { AiError, type AiConfig, type ChatMessage } from '@/lib/ai/types'
import { agoraPrompt } from '@/lib/ai/agora'
import { accountHasAgents, loadActiveAgents } from '@/lib/agents/store'
import { composePrompt, escolherAgente } from '@/lib/agents/escolher'
import { colegasParaPassar, parsePassagem, passagemPrompt, resolvePassagem } from '@/lib/agents/passagem'
import type { Agent } from '@/lib/agents/types'

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

// Keep the tested transcript bounded, mirroring the live context window.
const MAX_TURNS = 20

/**
 * POST /api/ai/playground  (agent+)
 *
 * Test-chat with the account's agents WITHOUT touching WhatsApp. Runs the
 * same path the auto-reply bot uses — the agent the live reply would
 * pick (WhatsApp, on shift now, the one that answered the last turn
 * keeps the thread), its prompt and model, the knowledge base, the date
 * block and the pass to another agent — so what you see here is what a
 * real customer would get. A CRM that never created an agent tests its
 * single assistant, as before. Reads the config even when the
 * master switch is off (requireActive:false) so you can try it before
 * going live. Stateless: the client sends the running transcript each
 * turn, and `agent_id`, the agent that answered the last one.
 */
export async function POST(request: Request) {
  try {
    const { supabase, accountId, userId } = await requireRole('agent')

    const limit = checkRateLimit(`ai-playground:${userId}`, RATE_LIMITS.aiDraft)
    if (!limit.success) return rateLimitResponse(limit)

    const body = await request.json().catch(() => null)
    const rawMessages = Array.isArray(body?.messages) ? body.messages : null
    if (!rawMessages) {
      return NextResponse.json({ error: 'informe as mensagens' }, { status: 400 })
    }

    const messages: ChatMessage[] = rawMessages
      .filter(
        (m: unknown): m is ChatMessage =>
          !!m &&
          typeof m === 'object' &&
          ((m as ChatMessage).role === 'user' ||
            (m as ChatMessage).role === 'assistant') &&
          typeof (m as ChatMessage).content === 'string' &&
          (m as ChatMessage).content.trim().length > 0,
      )
      .slice(-MAX_TURNS)

    if (messages.length === 0) {
      return NextResponse.json(
        { error: 'Mande uma mensagem para testar o agente.' },
        { status: 400 },
      )
    }

    const config = await loadAiConfig(supabase, accountId, {
      requireActive: false,
    }).catch((err) => {
      console.error('[ai/playground] loadAiConfig error:', err)
      throw new AiError('A chave de API guardada não pôde ser decifrada.', {
        code: 'key_decrypt_failed',
        status: 400,
      })
    })
    if (!config) {
      return NextResponse.json(
        {
          error: 'Nenhum agente configurado ainda. Adicione a chave do provedor em Configuração.',
          code: 'ai_not_configured',
        },
        { status: 400 },
      )
    }

    const said = latestUserMessage(messages)
    const ownerId =
      typeof body?.agent_id === 'string' && UUID_RE.test(body.agent_id) ? body.agent_id : null

    // The team, as the live reply sees it (lib/ai/auto-reply.ts).
    let active: Agent[] = []
    try {
      active = await loadActiveAgents(supabase, accountId)
    } catch (err) {
      console.error('[ai/playground] could not load agents:', err)
    }
    let agent: Agent | null = null
    let equipe: Agent[] = []
    if (active.length > 0) {
      ;({ agent, equipe } = escolherAgente(active, { channel: 'whatsapp', said, ownerId }))
      if (!agent) {
        return NextResponse.json({
          reply: '',
          handoff: false,
          handoff_to: null,
          no_agent:
            'Nenhum agente responderia esta mensagem agora: nenhum está no horário de atender no WhatsApp, ou nenhuma palavra-chave bateu e não há agente padrão.',
        })
      }
    } else if (await accountHasAgents(supabase, accountId).catch(() => true)) {
      return NextResponse.json({
        reply: '',
        handoff: false,
        handoff_to: null,
        no_agent: 'Todos os agentes estão desligados: ninguém responderia. Ligue um agente para testar.',
      })
    }

    const knowledge = await retrieveKnowledge(supabase, accountId, config, said)

    /** One agent's answer, built as the live reply builds it. */
    const answer = async (who: Agent | null, colegas: Agent[]) => {
      // The setores, as the live auto-reply gives them to the AI when it
      // may choose (lib/atendimento/destino.ts), so the test shows where
      // the conversation would go.
      const handoffCtx = await loadHandoffContext(supabase, {
        accountId,
        accountUserId: config.handoffAgentId,
        agentId: who?.id ?? null,
        agentUserId: who?.handoffAgentId ?? null,
      }).catch(() => null)
      const settings = effectiveHandoff(
        handoffCtx?.agent ?? null,
        handoffCtx?.account ?? { mode: null, teamId: null, userId: config.handoffAgentId },
        (handoffCtx?.teams.length ?? 0) > 0,
      )
      const teamsBlock =
        handoffCtx && settings.mode === 'ia_escolhe' ? teamsPrompt(handoffCtx.teams) : null
      const capabilities = [
        agoraPrompt(new Date(), who?.timezone),
        passagemPrompt(colegas),
        teamsBlock,
      ].filter((c): c is string => !!c)

      const systemPrompt = buildSystemPrompt({
        userPrompt: composePrompt(config, who),
        mode: 'auto_reply',
        knowledge,
        capabilities,
      })
      const callConfig: AiConfig =
        who?.model && who.model !== config.model ? { ...config, model: who.model } : config
      const generated = await generateReply({ config: callConfig, systemPrompt, messages })
      // A test costs what a real reply costs, so it counts (Custos, 094).
      void logAiUsage(supabase, {
        accountId,
        conversationId: null,
        source: 'playground',
        provider: callConfig.provider,
        model: callConfig.model,
        usage: generated.usage,
      })
      return { generated, settings, handoffCtx }
    }

    let colegas = agent ? colegasParaPassar(agent, equipe) : []
    let result = await answer(agent, colegas)
    // [[AGENTE Nome]]: the other agent answers the same message (one hop).
    let passedFrom: string | null = null
    const passagem = parsePassagem(result.generated.text)
    const alvo = resolvePassagem(passagem.alvo, colegas)
    if (agent && alvo) {
      passedFrom = agent.name
      agent = alvo
      colegas = []
      result = await answer(agent, colegas)
    }
    const { generated, settings, handoffCtx } = result
    const { handoff, handoffTeam } = generated
    const text = parsePassagem(generated.text).text

    // Same rule as the live auto-reply: an empty answer is a handoff, and
    // a handoff always tells the customer something.
    const handedOff = handoff || !text
    let handoffTo: string | null = null
    if (handedOff) {
      const target = resolveHandoffTarget({
        settings,
        chosenTeamId: teamFromCode(handoffTeam ?? null, handoffCtx?.teams ?? [])?.id ?? null,
        entryTeamId: handoffCtx?.entryTeamId ?? null,
        activeTeamIds: (handoffCtx?.teams ?? []).map((t) => t.id),
      })
      if (target?.kind === 'setor') {
        handoffTo = `setor ${handoffCtx?.teams.find((t) => t.id === target.teamId)?.name ?? ''}`.trim()
      } else if (target?.kind === 'pessoa') {
        const { data: p } = await supabase
          .from('profiles')
          .select('full_name')
          .eq('user_id', target.userId)
          .maybeSingle()
        handoffTo = (p as { full_name: string | null } | null)?.full_name || 'a pessoa escolhida'
      } else {
        handoffTo = 'fila geral'
      }
    }
    return NextResponse.json({
      reply: text || (handedOff ? DEFAULT_HANDOFF_NOTICE : ''),
      handoff: handedOff,
      handoff_to: handoffTo,
      agent_id: agent?.id ?? null,
      agent_name: agent?.name ?? null,
      passed_from: passedFrom,
    })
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
