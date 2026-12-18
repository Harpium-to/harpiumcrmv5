import { supabaseAdmin } from './admin-client'
import { loadAiConfig } from './config'
import { buildConversationContext } from './context'
import { withoutMediaMark } from './media-marks'
import { retrieveKnowledge } from './knowledge'
import { generateReply } from './generate'
import { buildSystemPrompt } from './defaults'
import { loadContactProfile, renderContactProfile } from '@/lib/contacts/profile'
import { contactAiBlocked } from '@/lib/contacts/ai-block'
import { findBusinessGreeting } from './greeting'
import {
  DEFAULT_HANDOFF_NOTICE,
  buildHandoffNote,
  buildHandoffSummary,
  type HandoffReason,
} from './handoff'
import { describeReplyFailure } from './reply-failure'
import { IaDesligadaError } from './ia-desligada'
import { logAiUsage } from './usage'
import { buildWebTools, webPrompt, withSources, WEB_TOOL_ID } from './web-tools'
import {
  AGUARDE_PADRAO,
  CONECTORES_TOOL_ID,
  conectoresPrompt,
  consultaParaMensagem,
  parseConsultaMarker,
  type ConectorParaIa,
  type ConsultaFeita,
} from '@/lib/conectores/marcador'
import { conectoresParaIa, criarPedido, dispararPedido } from '@/lib/conectores/pedidos'
import { latestUserMessage } from './query'
import type { AiConfig, AiUsage } from './types'
import { accountHasAgents, loadActiveAgents } from '@/lib/agents/store'
import { acceptsContact, agentsForChannel, pickAgent } from '@/lib/agents/routing'
import { atendeAgora } from '@/lib/agents/horario-conversas'
import { agoraPrompt } from './agora'
import { composePrompt } from '@/lib/agents/escolher'
import { colegasParaPassar, parsePassagem, passagemPrompt, resolvePassagem } from '@/lib/agents/passagem'
import {
  finishAgentRun,
  recordInstantRun,
  recordSkippedRun,
  startAgentRun,
  type RunHandle,
  type StartRunArgs,
} from '@/lib/agents/runtime'
import type { Agent } from '@/lib/agents/types'
import {
  effectiveHandoff,
  loadHandoffContext,
  resolveHandoffTarget,
  teamFromCode,
  teamsPrompt,
  type HandoffContext,
} from '@/lib/atendimento/destino'
import { transferirConversa } from '@/lib/atendimento/transferir'
import { channelOf, sendChannelText } from '@/lib/channels/send-text'
import { prepareTyping, TYPING_REFRESH_MS } from '@/lib/channels/typing'
import {
  claimPendingReply,
  closePendingReply,
  deliveryFor,
  describeStop,
  holdPendingReply,
  openPendingReply,
  reasonToStop,
  runReasonFor,
  sendParts,
  waitTyping,
} from './pending-replies'
import { SPLIT_REPLY_PROMPT, splitReply } from './reply-parts'
import { checkRateLimit, RATE_LIMITS } from '@/lib/rate-limit'
import {
  decisaoPrompt,
  ficaQuieto,
  parseDecisao,
  soConfirmacao,
  type Intencao,
} from './decisao'
import { reactToLastCustomerMessage } from '@/lib/channels/reaction'
import { createScheduledMessage } from '@/lib/scheduled/messages'
import { decide, toAutonomy, type ApprovalReason } from '@/lib/agents/autonomy'
import { requestApproval } from '@/lib/agents/approvals'
import { recallMemory, rememberFact } from '@/lib/agents/memory'
import {
  MEMORY_MARKER_PROMPT,
  extractMemoryMarkers,
  memoryPromptBlock,
} from '@/lib/agents/memory-marker'
import { refreshGoogleBusy } from '@/lib/agenda/google-busy'
import { processGoogleCalendarSync } from '@/lib/agenda/google-sync'
import {
  agendaPrompt,
  bookForAi,
  BOOKING_FALLBACK,
  describeSlot,
  loadAgendaForAi,
  parseBookingMarker,
  type AgendaForAi,
} from '@/lib/agenda/ai'
import { retomarIaSeEquipeSumiu } from './retomar-ia'

interface DispatchArgs {
  /** Tenancy key — drives config, contact, and whatsapp_config lookups. */
  accountId: string
  conversationId: string
  contactId: string
  /** The account's WhatsApp config owner, used for the outbound send's
   *  audit columns (mirrors how the flow runner passes it through). */
  configOwnerUserId: string
  /**
   * A system lookup this agent asked for on its previous turn, now
   * done (Fase 5, lib/conectores/executar.ts): the agent answers from
   * it. No new inbound came; the transcript ends on the holding
   * message, and the result goes in as a system note.
   */
  consulta?: ConsultaFeita
  /**
   * This turn was passed on by another agent ([[AGENTE Nome]],
   * lib/agents/passagem.ts): the agent now stamped on the thread
   * answers the same message, and may not pass it on again.
   */
  passadaPor?: string
}

/**
 * AI auto-reply for a freshly-arrived inbound message.
 *
 * Invoked from the WhatsApp webhook's `after()` block, only when no
 * deterministic flow consumed the message (flows win). Mirrors the flow
 * runner's contract: it owns its try/catch and NEVER throws — a failing
 * or slow LLM call must not affect the webhook's 200 to Meta.
 *
 * TWO MODES, ONE PATH — chosen per channel
 *   A thread whose channel (`conversations.channel`) is covered by at
 *   least one *active* agent runs in agent mode: the message is routed
 *   to one of those agents, its persona, model, reply cap and handoff
 *   target are used, and every decision — including the decision not
 *   to answer — is written to `agent_runs` for the live monitor. An
 *   agent covers the channels ticked on it, and an empty list covers
 *   none (see `speaksOn`).
 *
 *   A CRM that never created an agent keeps the original
 *   single-assistant behaviour exactly, gated on
 *   `ai_configs.auto_reply_enabled`. Once a CRM has agents (on or
 *   off), that switch is not read at all: a thread no active agent
 *   covers — every agent off, or an Instagram DM on an account whose
 *   agents are all WhatsApp-only — gets no AI. An agent's own
 *   `is_active` is its switch, and the agents screen is the one place
 *   that says whether the AI answers.
 *
 * Eligibility gates (any → no reply):
 *   - AI off for the account, or nobody to answer
 *   - a human agent is assigned (they own the thread)
 *   - auto-reply was disabled for this conversation (prior handoff)
 *   - the per-conversation reply cap is reached — which is itself a
 *     handoff, not a silent stop: the first message past the cap
 *     pauses the bot and routes the thread to a human with a note
 *   - there's nothing to reply to
 *
 * The 24h WhatsApp session window is inherently open here — we're
 * reacting to a customer message that just landed — so no separate
 * window check is needed.
 */
/**
 * What the AI did with an inbound message — what the arrival rule
 * (lib/atendimento/chegada.ts) needs to know:
 *   off      — no AI answers this channel of this CRM
 *   no_route — there are agents, and none of them claims this message
 *   engaged  — anything else: it answered, handed off, or stood down on
 *              purpose (a person owns the thread, it is paused, a cap…)
 */
export type AiDispatchOutcome = 'off' | 'no_route' | 'engaged'

export async function dispatchInboundToAiReply(
  args: DispatchArgs,
): Promise<AiDispatchOutcome> {
  let outcome: AiDispatchOutcome = 'engaged'
  await runAutoReply(args, (o) => {
    outcome = o
  })
  return outcome
}

async function runAutoReply(
  args: DispatchArgs,
  report: (outcome: AiDispatchOutcome) => void,
): Promise<void> {
  const { accountId, conversationId, contactId, configOwnerUserId } = args

  try {
    const db = supabaseAdmin()

    const config = await loadAiConfig(db, accountId)
    if (!config) {
      report('off')
      return
    }

    // The whole team, if there is one. Which of it may answer *this*
    // thread depends on the thread's channel, narrowed below.
    let team: Agent[] = []
    try {
      team = await loadActiveAgents(db, accountId)
    } catch (err) {
      // A missing `agents` table (migration 044 not applied yet) must
      // degrade to the single-assistant path, not take auto-reply down.
      console.error('[ai auto-reply] could not load agents:', err)
    }
    // The single assistant answers only for a CRM that never created an
    // agent. Once there are agents, the agents screen is the only
    // switch: with every agent off, nobody answers, whatever
    // `auto_reply_enabled` was left at (see `accountHasAgents`). An
    // active agent means agents exist, so the count is read only when
    // none is on and the old switch is.
    let assistantOn = false
    if (team.length === 0 && config.autoReplyEnabled) {
      try {
        assistantOn = !(await accountHasAgents(db, accountId))
      } catch (err) {
        // Fails closed: a reply nobody wanted cannot be taken back.
        console.error('[ai auto-reply] could not count agents:', err)
        assistantOn = false
      }
    }

    // Nobody could answer on any channel — skip the thread reads.
    if (team.length === 0 && !assistantOn) {
      report('off')
      return
    }

    const { data: conv, error: convErr } = await db
      .from('conversations')
      .select(
        'assigned_agent_id, ai_autoreply_disabled, ai_reply_count, agent_id, needs_human_since',
      )
      .eq('id', conversationId)
      .maybeSingle()
    if (convErr || !conv) return

    // Agent mode is decided per channel: the agents that speak on this
    // thread's channel, and only them, are the team for it. With none,
    // the thread falls back to the single assistant and its switch.
    //
    // The channel is read on its own (`channelOf`) rather than in the
    // select above so a database without migration 047 degrades to
    // WhatsApp instead of failing the whole read.
    const agents =
      team.length > 0
        ? agentsForChannel(team, await channelOf(conversationId, db))
        : []
    const agentMode = agents.length > 0
    if (!agentMode && !assistantOn) {
      report('off')
      return
    }

    // A tag marked "IA nunca responde" (097): a supplier, an employee,
    // the manager answering a CRM alert. No AI for them, whatever the
    // agents' audiences say; the arrival rule hands it to people.
    if (await contactAiBlocked(db, accountId, contactId)) {
      report('off')
      return
    }

    const messages = await buildConversationContext(db, conversationId)
    if (messages.length === 0) return
    const inbound = latestUserMessage(messages)
    // What the customer said, without "[áudio]" / "[foto]": what agent
    // keywords, the knowledge base and memory are matched against.
    const said = withoutMediaMark(inbound)

    // ---- Who answers ----
    //
    // Routing happens before the eligibility gates, not after, so that
    // a message nobody answers still names the agent that *would*
    // have. "Why didn't the sales agent reply to this?" is the whole
    // reason the run log exists, and it is unanswerable if the gates
    // return before anyone is identified.
    let agent: Agent | null = null
    let matchedKeyword: string | null = null
    // The agents that may take this thread right now (channel, tags,
    // shift): who this agent can pass the conversation to.
    let equipe: Agent[] = []

    if (agentMode) {
      // Who may take this contact at all, by its tags (090): an agent
      // for "Cliente" only never sees a lead, and the other way round.
      // Before the owner check, so a contact who loses the tag leaves
      // the agent that had the thread.
      let eligible = agents
      if (agents.some((a) => a.audienceMode !== 'todos')) {
        const contactTags = await loadContactTagIds(db, contactId)
        eligible = agents.filter((a) => acceptsContact(a, contactTags))
      }
      // Who is on shift for customers now (107): a business-hours agent
      // steps aside at night, the "plantão" agent steps aside by day.
      // Before the owner check, so the thread moves between them.
      const agora = new Date()
      eligible = eligible.filter((a) => atendeAgora(a, agora))
      equipe = eligible

      // A thread sticks to the agent that already owns it. Re-routing
      // every turn would let "quero comprar" land on sales and the
      // follow-up "quanto custa?" land somewhere else mid-conversation.
      // `agents` is already narrowed to this channel, so an owner that
      // no longer speaks on it is not found and the thread re-routes.
      const owner = conv.agent_id
        ? eligible.find((a) => a.id === conv.agent_id)
        : undefined

      if (owner) {
        agent = owner
      } else {
        const route = pickAgent(eligible, said)
        if (!route) {
          // Nobody claims it — the arrival rule decides who gets it.
          report('no_route')
          return
        }
        agent = route.agent
        matchedKeyword = route.matchedKeyword
      }
    }

    /** Close out a routed-but-not-answered message in the monitor. */
    const skip = async (reason: string) => {
      if (!agent) return
      const runArgs: StartRunArgs & { reason: string } = {
        accountId,
        agent,
        conversationId,
        contactId,
        matchedKeyword,
        inbound,
        reason,
      }
      await recordSkippedRun(db, runArgs)
    }

    /**
     * Who receives a handed-off conversation, and the setores the AI may
     * name. Loaded once, on first need (the prompt or a handoff), and
     * best-effort: without it the handoff still pauses the bot and
     * leaves the note, as before.
     */
    let handoffCtxPromise: Promise<HandoffContext | null> | null = null
    const getHandoffCtx = () =>
      (handoffCtxPromise ??= loadHandoffContext(db, {
        accountId,
        accountUserId: config.handoffAgentId,
        agentId: agent?.id ?? null,
        agentUserId: agent?.handoffAgentId ?? null,
      }).catch((err) => {
        console.error('[ai auto-reply] could not load the handoff settings:', err)
        return null
      }))

    /**
     * Stop auto-replying on this thread and hand it to a human: (a)
     * pause the bot here (sticky until someone hits "Resume AI") and
     * leave a short internal note so whoever picks it up has context,
     * then (b) give the conversation to whoever should take it — the
     * setor the AI chose, the agent's or the account's "Passar para",
     * the entry setor, or nobody (the shared queue). The transfer goes
     * through the one path (lib/atendimento/transferir.ts), which
     * records it and notifies the person who receives it.
     *
     * The pause only lands while the bot is still on
     * (`ai_autoreply_disabled = false`), so two inbounds racing past
     * the cap — or a human hitting "Take over" mid-generation — hand
     * off once, not twice. Returns whether *this* call flipped it.
     */
    const handOff = async (
      reason: HandoffReason,
      replyCount: number,
      chosenTeamCode: string | null = null,
    ): Promise<boolean> => {
      const { data, error } = await db
        .from('conversations')
        .update({
          ai_autoreply_disabled: true,
          ai_handoff_summary: buildHandoffSummary({
            messages,
            replyCount,
            reason,
          }),
        })
        .eq('id', conversationId)
        .eq('ai_autoreply_disabled', false)
        .select('id')
      if (error) {
        console.error('[ai auto-reply] handoff update failed:', error)
        return false
      }
      const flipped = Array.isArray(data) && data.length > 0
      // Never stomp an existing human assignment.
      if (!flipped || conv.assigned_agent_id) return flipped

      try {
        const ctx = await getHandoffCtx()
        const settings = effectiveHandoff(
          ctx?.agent ?? (agent ? { mode: null, teamId: null, userId: agent.handoffAgentId } : null),
          ctx?.account ?? { mode: null, teamId: null, userId: config.handoffAgentId },
          (ctx?.teams.length ?? 0) > 0,
        )
        const target = resolveHandoffTarget({
          settings,
          chosenTeamId: teamFromCode(chosenTeamCode, ctx?.teams ?? [])?.id ?? null,
          entryTeamId: ctx?.entryTeamId ?? null,
          activeTeamIds: (ctx?.teams ?? []).map((t) => t.id),
        })
        if (target) {
          await transferirConversa(db, {
            conversationId,
            target,
            source: 'ia',
            note: buildHandoffNote({ messages, reason }),
            onlyIfUnassigned: true,
          })
        }
      } catch (err) {
        // The bot is paused and the note is there: the conversation is
        // in the shared queue, which is where it would be without a target.
        console.error('[ai auto-reply] handoff transfer failed:', err)
      }
      return true
    }

    /**
     * Tell the customer the team takes it from here — a silent handoff
     * left them writing to nobody. Call it only after `handOff` landed,
     * so a human who took over meanwhile is never talked over. It does
     * not claim a reply slot: it is the bot's last word on this thread,
     * not another turn. Returns what the monitor should record.
     */
    const sendHandoffNotice = async (
      notice: string,
    ): Promise<
      { status: 'handoff'; output: string } | { status: 'failed'; reason: string }
    > => {
      try {
        await sendChannelText({
          accountId,
          userId: configOwnerUserId,
          conversationId,
          contactId,
          text: notice,
          aiGenerated: true,
          aiAgentName: agent?.name ?? null,
        })
        return { status: 'handoff', output: notice }
      } catch (err) {
        if (err instanceof IaDesligadaError) return { status: 'failed', reason: 'ia_desligada' }
        // The thread is paused either way. Record why the customer got
        // nothing, so the inbox banner can say it and what to fix.
        console.error('[ai auto-reply] handoff notice failed:', err)
        return { status: 'failed', reason: describeReplyFailure(err) }
      }
    }

    /**
     * The reply budget is spent: hand off instead of going quiet.
     *
     * The settings screen promises exactly this ("ao atingir o limite,
     * pausa e direciona a conversa com uma nota"), and the old
     * behaviour — record a skip and return — left the customer
     * unanswered with nobody told. Only the first message past the cap
     * gets here: the handoff sets `ai_autoreply_disabled`, so later
     * ones stop at the `handed_off` gate above.
     *
     * `run` is the open run when the cap was discovered at the atomic
     * claim (after generating); null when the cheap pre-check caught it.
     * A reply generated before losing the claim is dropped: the customer
     * gets the neutral notice instead.
     */
    const handOffAtCap = async (
      replyCount: number,
      run: RunHandle | null,
      usage: AiUsage | null = null,
    ) => {
      const flipped = await handOff('reply_cap', replyCount)
      // Lost the race to another path that already paused the bot (or
      // the write failed): this message is simply over the cap, and
      // whoever paused it speaks now.
      let outcome:
        | { status: 'handoff' | 'skipped'; reason: string; output?: string }
        | { status: 'failed'; reason: string }
      if (!flipped) {
        outcome = { status: 'skipped', reason: 'reply_cap_reached' }
      } else {
        const sent = await sendHandoffNotice(DEFAULT_HANDOFF_NOTICE)
        // Keep the cap reason on a handoff: the banner titles it
        // "limit reached" from it.
        outcome =
          sent.status === 'handoff' ? { ...sent, reason: 'reply_cap_reached' } : sent
      }
      if (run) {
        await finishAgentRun(db, run, { ...outcome, usage })
      } else if (agent) {
        await recordInstantRun(db, {
          accountId,
          agent,
          conversationId,
          contactId,
          matchedKeyword,
          inbound,
          ...outcome,
        })
      }
    }

    /** Same as the cap, for the anti-loop rule (090). */
    const handOffAtLoop = async (
      replyCount: number,
      run: RunHandle | null,
      usage: AiUsage | null = null,
    ) => {
      const flipped = await handOff('reply_loop', replyCount)
      const outcome:
        | { status: 'handoff' | 'skipped'; reason: string; output?: string }
        | { status: 'failed'; reason: string } = !flipped
        ? { status: 'skipped', reason: 'reply_loop_detected' }
        : await sendHandoffNotice(DEFAULT_HANDOFF_NOTICE).then((sent) =>
            sent.status === 'handoff' ? { ...sent, reason: 'reply_loop_detected' } : sent,
          )
      if (run) {
        await finishAgentRun(db, run, { ...outcome, usage })
      } else if (agent) {
        await recordInstantRun(db, {
          accountId,
          agent,
          conversationId,
          contactId,
          matchedKeyword,
          inbound,
          ...outcome,
        })
      }
    }

    /** What the last message is about, on the conversation (101). Best-effort. */
    const saveIntencao = async (intencao: Intencao | null) => {
      if (!intencao) return
      const { error } = await db
        .from('conversations')
        .update({ ia_intencao: intencao, ia_intencao_em: new Date().toISOString() })
        .eq('id', conversationId)
      // 42703 / PGRST204: a database without 101 — nothing to keep it in.
      if (error && error.code !== '42703' && error.code !== 'PGRST204') {
        console.error('[ai auto-reply] could not save the intent:', error)
      }
    }

    /** "Encerrar": the subject is over. A customer writing reopens it. */
    const encerrar = async () => {
      const { error } = await db
        .from('conversations')
        .update({ status: 'closed', updated_at: new Date().toISOString() })
        .eq('id', conversationId)
        .eq('status', 'open')
      if (error) console.error('[ai auto-reply] could not close the conversation:', error)
    }

    /**
     * Nothing to answer ("ok", "obrigado", 👍): send nothing, keep the
     * thread with the AI, spend no reply of the cap. An agent set to
     * "reagir" puts a 👍 on the customer's message instead. Returns
     * what the monitor records.
     */
    const ficarQuieto = async (
      fechar: boolean,
    ): Promise<{ status: 'skipped'; reason: string }> => {
      let reason = 'nada_a_responder'
      if (agent?.nadaAResponder === 'reagir') {
        const reacted = await reactToLastCustomerMessage(db, {
          accountId,
          conversationId,
          actorUserId: configOwnerUserId,
          emoji: '👍',
        })
        if (reacted) reason = 'reagiu'
      }
      if (fechar) {
        await encerrar()
        reason = reason === 'reagiu' ? 'reagiu_e_encerrou' : 'encerrou'
      }
      return { status: 'skipped', reason }
    }

    /**
     * "Retomar depois": a follow-up the scheduler sends in
     * `agent.retomarHoras`, only if the customer has not written by
     * then (scheduled_messages, only_if_no_reply). One at a time per
     * contact: a pending one is left as it is.
     */
    const agendarRetomada = async (texto: string) => {
      if (!agent?.retomarHoras) return
      try {
        const { count } = await db
          .from('scheduled_messages')
          .select('id', { count: 'exact', head: true })
          .eq('account_id', accountId)
          .eq('contact_id', contactId)
          .eq('status', 'scheduled')
          .eq('only_if_no_reply', true)
        if ((count ?? 0) > 0) return
        await createScheduledMessage(db, accountId, contactId, configOwnerUserId, {
          text: texto,
          quickReplyId: null,
          sendAt: new Date(Date.now() + agent.retomarHoras * 3_600_000).toISOString(),
          onlyIfNoReply: true,
        }, { agentId: agent.id })
      } catch (err) {
        console.error('[ai auto-reply] could not schedule the follow-up:', err)
      }
    }

    // ---- Eligibility ----

    // Deterministic, user-configured responders win over the LLM — the
    // caller already excludes messages a Flow consumed. Message-level
    // automations (`new_message_received` / `keyword_match`) are
    // dispatched independently for this same inbound and may send their
    // own reply, so if the account has any active one we stand down to
    // avoid double-texting the customer. (Relationship triggers like
    // `first_inbound_message` don't count — they're not per-message
    // auto-responders.)
    const { data: autoResponders } = await db
      .from('automations')
      .select('id')
      .eq('account_id', accountId)
      .eq('is_active', true)
      .in('trigger_type', ['new_message_received', 'keyword_match'])
      .limit(1)
    if (autoResponders && autoResponders.length > 0) {
      await skip('automation_owns_message')
      return
    }

    if (conv.assigned_agent_id) {
      await skip('human_assigned') // a human owns this thread
      return
    }
    if (conv.ai_autoreply_disabled) {
      // Handed off / turned off here. Back on by itself when the team
      // has been quiet in it for 12 hours (retomar-ia.ts).
      const voltou = await retomarIaSeEquipeSumiu(
        db,
        conversationId,
        (conv as { needs_human_since?: string | null }).needs_human_since ?? null,
      )
      if (!voltou) {
        await skip('handed_off')
        return
      }
      conv.ai_autoreply_disabled = false
      conv.ai_reply_count = 0
    }

    // "ok", "obrigado", 👍 after an answer that asked nothing: nothing
    // to say, and no need to ask the model (docs/plano-agente-autonomo.md,
    // Fase 1). Before the cap, so a thanks never turns into a handoff.
    if (soConfirmacao(messages)) {
      await saveIntencao('agradecimento')
      const outcome = await ficarQuieto(false)
      if (agent) {
        await recordInstantRun(db, {
          accountId,
          agent,
          conversationId,
          contactId,
          matchedKeyword,
          inbound,
          ...outcome,
        })
      }
      return
    }

    // In agent mode the cap is the agent's own — a chatty support bot
    // and a two-reply sales bot are different budgets.
    const maxReplies = agent
      ? agent.maxRepliesPerConversation
      : config.autoReplyMaxPerConversation
    // Cheap early-out; the authoritative cap check is the atomic claim
    // below (this read can race a concurrent inbound). Reaching it is a
    // handoff, not a silent skip — see `handOffAtCap`.
    if (maxReplies !== null && conv.ai_reply_count >= maxReplies) {
      await handOffAtCap(conv.ai_reply_count, null)
      return
    }

    // Account-wide throttle on the shared BYO key. The per-conversation
    // cap bounds one thread; this bounds a burst across many threads (a
    // marketing blast landing 200 replies at once) so we never run the
    // owner's key past the provider's rate limit. Over the limit → skip
    // the auto-reply; the inbound still sits in the inbox for a human.
    const acctLimit = checkRateLimit(
      `ai-autoreply:${accountId}`,
      RATE_LIMITS.aiAutoReplyAccount,
    )
    if (!acctLimit.success) {
      console.warn(
        `[ai auto-reply] account ${accountId} hit the per-account rate limit — skipping this inbound.`,
      )
      await skip('rate_limited')
      return
    }

    // ---- Generate ----

    // Open the run before the provider call so the monitor can show the
    // agent as busy while it thinks, and so a call that never returns
    // still leaves a trace.
    const run = agent
      ? await startAgentRun(db, {
          accountId,
          agent,
          conversationId,
          contactId,
          matchedKeyword,
          inbound,
        })
      : null

    // How this reply goes out (090): split, held for a few seconds,
    // "digitando…" meanwhile. Its row is what the inbox shows as
    // "escrevendo…", and opening it replaces an older reply still
    // writing or waiting on this conversation. null on a database
    // without 090: the reply then goes straight out, as before.
    const delivery = deliveryFor(config, agent)
    const pendingSince = new Date().toISOString()
    const pendingId = await openPendingReply(db, {
      accountId,
      conversationId,
      contactId,
      agentId: agent?.id ?? null,
      agentName: agent?.name ?? null,
      senderUserId: configOwnerUserId,
      runId: run?.id ?? null,
    })
    const typing =
      pendingId && delivery.showTyping
        ? await prepareTyping(db, { accountId, conversationId })
        : null
    if (typing) void typing(TYPING_REFRESH_MS)

    try {
      // Ground the reply in the account's knowledge base (best-effort).
      const knowledge = await retrieveKnowledge(db, accountId, config, said)

      // The agenda, for an agent that was handed the "Agenda" tool
      // (lib/agenda/ai.ts). The single assistant has no tools, so it
      // is never told about scheduling. Best-effort: a problem reading
      // the agenda must cost the customer nothing but that topic.
      let scheduling: {
        agenda: AgendaForAi
        needsApproval: boolean
        reason: ApprovalReason | null
      } | null = null
      if (agent) {
        const verdict = decide(
          {
            autonomy: toAutonomy(agent.autonomy),
            tools: agent.tools,
            requireApprovalFor: agent.requireApprovalFor,
          },
          'schedule_meeting',
        )
        if (verdict.allowed) {
          try {
            // What the professionals have in Google Agenda (071), read
            // again if more than a minute old, so it is never offered.
            await refreshGoogleBusy(db, { accountId, maxAgeMs: 60_000 })
            const agenda = await loadAgendaForAi(db, accountId, contactId, new Date())
            if (agenda) {
              scheduling = {
                agenda,
                needsApproval: verdict.needsApproval,
                reason: verdict.needsApproval ? verdict.reason : null,
              }
            }
          } catch (err) {
            console.error('[ai auto-reply] could not load the agenda:', err)
          }
        }
      }

      // The whole customer: what a lead answered lives in its custom
      // fields. Best-effort — without it the reply still goes out.
      let customerProfile: string | null = null
      try {
        customerProfile = renderContactProfile(
          await loadContactProfile(db, accountId, contactId),
        )
      } catch (err) {
        console.error('[ai auto-reply] could not read the contact profile:', err)
      }

      // The setores, when the AI may choose where a handoff goes
      // (lib/atendimento/destino.ts). Best-effort, like the agenda.
      let teamsBlock: string | null = null
      const handoffCtx = await getHandoffCtx()
      if (handoffCtx && handoffCtx.teams.length > 0) {
        const settings = effectiveHandoff(handoffCtx.agent, handoffCtx.account, true)
        if (settings.mode === 'ia_escolhe') teamsBlock = teamsPrompt(handoffCtx.teams)
      }

      // What the agents learned about this customer and the operation
      // (082, Fase 0): read before replying, and the agent may ask to
      // remember more with a marker (memory-marker.ts). Best-effort.
      let memoryBlock: string | null = null
      if (agent) {
        try {
          memoryBlock = memoryPromptBlock(
            await recallMemory(db, { accountId, agentId: agent.id, contactId, query: said || inbound, limit: 6 }),
          )
        } catch (err) {
          console.error('[ai auto-reply] could not recall memory:', err)
        }
      }

      // "Pesquisar na web" (Fase 4): only on Claude, which runs the
      // search itself; an OpenAI CRM just doesn't search.
      const webSites = agent?.sitesPesquisa ?? []
      const webOn = !!agent && agent.tools.includes(WEB_TOOL_ID) && config.provider === 'anthropic'

      // "Consultar sistemas" (Fase 5): the CRM's authorised, read-only
      // lookups. Not offered on the turn that answers from one, so a
      // lookup never chains into another.
      const conectores: ConectorParaIa[] =
        agent && !args.consulta && agent.tools.includes(CONECTORES_TOOL_ID)
          ? await conectoresParaIa(db, accountId)
          : []

      // Who else on the team could take this thread now, so the agent
      // can pass a subject that is another's (lib/agents/passagem.ts).
      // Not on a turn that was itself passed on: one hop per message.
      const colegas =
        agent && !args.passadaPor && !args.consulta ? colegasParaPassar(agent, equipe) : []
      const passagemBlock = passagemPrompt(colegas)

      const capabilities = [
        // The date, with the next days worked out (lib/ai/agora.ts).
        agoraPrompt(new Date(), agent?.timezone),
        passagemBlock,
        webOn ? webPrompt(webSites) : null,
        conectores.length > 0 ? conectoresPrompt(conectores) : null,
        scheduling
          ? agendaPrompt(scheduling.agenda, { needsApproval: scheduling.needsApproval })
          : null,
        teamsBlock,
        memoryBlock,
        agent ? MEMORY_MARKER_PROMPT : null,
        delivery.splitReplies ? SPLIT_REPLY_PROMPT : null,
        decisaoPrompt({ retomarHoras: agent?.retomarHoras ?? null }),
      ].filter((c): c is string => !!c)

      const systemPrompt = buildSystemPrompt({
        userPrompt: composePrompt(config, agent),
        mode: 'auto_reply',
        knowledge,
        customerProfile,
        priorGreeting: findBusinessGreeting(messages),
        capabilities: capabilities.length > 0 ? capabilities : undefined,
      })

      // An agent may run on its own model (a cheap one for the FAQ, a
      // stronger one for sales) while still using the account's key.
      const callConfig: AiConfig =
        agent?.model && agent.model !== config.model
          ? { ...config, model: agent.model }
          : config

      const generated = await generateReply({
        config: callConfig,
        systemPrompt,
        // A lookup's result is the last turn, marked as the system's.
        messages: args.consulta ? [...messages, consultaParaMensagem(args.consulta)] : messages,
        serverTools: webOn ? buildWebTools(callConfig.model, webSites) : undefined,
      })
      const { usage } = generated
      // [[AGENTE Nome]]: the subject is another agent's. The thread is
      // stamped with it and it answers this same message now; this
      // agent's words, if any, are dropped. A name that is nobody's is
      // just taken out of the text.
      const passagem = parsePassagem(generated.text)
      const alvo = colegas.length > 0 ? resolvePassagem(passagem.alvo, colegas) : null
      if (agent && alvo) {
        void logAiUsage(db, {
          accountId,
          conversationId,
          source: 'auto_reply',
          provider: callConfig.provider,
          model: callConfig.model,
          usage,
        })
        await closePendingReply(db, pendingId, 'dropped', { reason: 'passou_para_agente' })
        const { error: stampErr } = await db
          .from('conversations')
          .update({ agent_id: alvo.id })
          .eq('id', conversationId)
        if (stampErr) console.error('[ai auto-reply] could not pass the thread:', stampErr)
        if (run) {
          await finishAgentRun(db, run, {
            status: 'skipped',
            reason: 'passou_para_agente',
            output: `Passou para ${alvo.name}`,
            usage,
          })
        }
        if (!stampErr) {
          await runAutoReply({ ...args, passadaPor: agent.id }, report)
        }
        return
      }
      // A [[HANDOFF]] alongside a marker that named nobody still hands off.
      const handoff = generated.handoff
      // Memory markers never reach the customer; what they hold is kept
      // for the next conversation (any agent of this CRM reads it).
      const remembered = extractMemoryMarkers(passagem.text)
      if (agent && remembered.facts.length > 0) {
        for (const fact of remembered.facts) {
          await rememberFact(db, {
            accountId,
            agentId: agent.id,
            contactId,
            scope: 'contact',
            kind: 'fact',
            content: fact,
          })
        }
      }
      // What it decided (Fase 1): stay quiet, close, follow up later,
      // and what the message is about. Never reaches the customer.
      const decisao = parseDecisao(remembered.text)
      await saveIntencao(decisao.intencao)
      // A booking marker never reaches the customer, whether or not
      // this agent may book.
      const parsedBooking = parseBookingMarker(decisao.text)
      const { booking } = parsedBooking
      // A lookup marker never reaches the customer either. With one, the
      // reply is the holding message and the lookup follows the send.
      const parsedConsulta = parseConsultaMarker(
        parsedBooking.text,
        conectores.map((c) => c.slug),
      )
      const pedido = parsedConsulta.consulta
        ? {
            conector: conectores.find((c) => c.slug === parsedConsulta.consulta!.slug)!,
            entrada: parsedConsulta.consulta.entrada,
          }
        : null
      const replyText = pedido ? parsedConsulta.text || AGUARDE_PADRAO : parsedConsulta.text
      // An answer built on a web search says where it came from.
      const text = withSources(replyText, generated.sources)

      /**
       * Act on the agent's request to book, and return what the
       * customer should read: the agent's own words when the booking
       * (or the reservation a person will approve) went through, a
       * plain sentence when it did not — its words would then be a
       * promise nobody kept.
       */
      const settleBooking = async (reply: string): Promise<string> => {
        if (!booking || !scheduling || !agent) return reply
        const outcome = await bookForAi(db, {
          accountId,
          contactId,
          agenda: scheduling.agenda,
          request: booking,
          needsApproval: scheduling.needsApproval,
          agentName: agent.name,
        })
        if (outcome.status === 'booked' || outcome.status === 'pending') {
          // Into the professional's Google Agenda, if this agenda writes
          // there (069). Never throws; the scheduler retries if it fails.
          await processGoogleCalendarSync(db, { eventId: outcome.eventId })
        }
        if (outcome.status === 'booked') return reply
        if (outcome.status !== 'pending') return BOOKING_FALLBACK[outcome.status]

        // Held as pending: ask a person. The request points at the
        // appointment, and the database keeps the two in step (067).
        const { data: who } = await db
          .from('contacts')
          .select('name, phone')
          .eq('id', contactId)
          .maybeSingle()
        const customer =
          (who as { name?: string | null; phone?: string | null } | null)?.name?.trim() ||
          (who as { phone?: string | null } | null)?.phone ||
          'o cliente'
        await requestApproval(db, {
          accountId,
          agentId: agent.id,
          agentName: agent.name,
          taskId: null,
          contactId,
          kind: 'schedule_meeting',
          summary:
            outcome.calendar && outcome.slot
              ? `Marcar ${customer} com ${outcome.calendar.name}: ${describeSlot(outcome.calendar, outcome.slot)}. O horário já está reservado.`
              : `Marcar ${customer}. O horário já está reservado.`,
          payload: {
            event_id: outcome.eventId,
            calendar_name: outcome.calendar?.name ?? null,
            starts_at: outcome.slot?.start.toISOString() ?? null,
            conversation_id: conversationId,
            reason: scheduling.reason,
          },
        })
        return reply
      }

      // Record token spend on the account's BYO key. Fire-and-forget so
      // it never adds latency to the customer-facing send: `logAiUsage`
      // swallows its own errors, so the floating promise can't reject.
      // Logged regardless of handoff — the provider call happened
      // either way.
      void logAiUsage(db, {
        accountId,
        conversationId,
        source: 'auto_reply',
        provider: callConfig.provider,
        model: callConfig.model,
        usage,
      })

      if (!handoff && !booking && !pedido && ficaQuieto({ ...decisao, text })) {
        // Nothing to answer: no message, no handoff, no reply spent.
        await closePendingReply(db, pendingId, 'dropped', { reason: 'nada_a_responder' })
        const outcome = await ficarQuieto(decisao.encerrar)
        if (decisao.retomar) await agendarRetomada(decisao.retomar)
        if (run) await finishAgentRun(db, run, { ...outcome, usage })
        return
      }

      if (handoff || !text) {
        // The model can't (or shouldn't) answer — stop auto-replying on
        // this thread and hand it to a human (see `handOff`).
        await closePendingReply(db, pendingId, 'dropped', { reason: 'passou_para_pessoa' })
        const flipped = await handOff(
          'model',
          conv.ai_reply_count ?? 0,
          generated.handoffTeam ?? null,
        )
        if (!flipped) {
          // Someone paused the bot while the model was thinking (a
          // human hit "Take over") — it was already handed off, and the
          // human now speaks for the business.
          if (run) {
            await finishAgentRun(db, run, {
              status: 'skipped',
              reason: 'handed_off',
              usage,
            })
          }
          return
        }

        // The model's own words when it wrote any ("o Marcelo monta sua
        // proposta"), a neutral default otherwise.
        const outcome = await sendHandoffNotice(text || DEFAULT_HANDOFF_NOTICE)
        if (run) {
          await finishAgentRun(db, run, { ...outcome, usage })
        }
        return
      }

      // ---- Hold, then take the reply (090) ----
      //
      // The written reply waits `delaySeconds` ("Envia em 5 s" in the
      // inbox, with Cancelar / Assumir), unless it books a time: a slot
      // can go meanwhile, so that one is settled and sent now. Then it
      // is taken for sending — only one taker wins, so a cancel, a
      // newer message or the scheduler can never race the send — and
      // dropped if a person stepped in while it waited.
      if (pendingId) {
        // A booking (the slot can go) and a lookup's holding message
        // (the customer is waiting on it) go out now.
        const waitSeconds = booking || pedido ? 0 : delivery.delaySeconds
        if (waitSeconds > 0) {
          const held = await holdPendingReply(
            db,
            pendingId,
            delivery.splitReplies ? splitReply(text) : [text],
            new Date(Date.now() + waitSeconds * 1000),
          )
          if (held) await waitTyping(typing, waitSeconds * 1000)
        }
        const taken = await claimPendingReply(db, pendingId)
        if (!taken.ok) {
          // Cancelled, taken over or replaced while it waited.
          if (run) {
            await finishAgentRun(db, run, {
              status: 'skipped',
              reason: await describeStop(db, taken.reason, taken.by),
              output: text,
              usage,
            })
          }
          return
        }
        const stop = await reasonToStop(db, conversationId, pendingSince)
        if (stop) {
          await closePendingReply(db, pendingId, 'dropped', { reason: stop })
          if (run) {
            await finishAgentRun(db, run, {
              status: 'skipped',
              reason: runReasonFor(stop),
              output: text,
              usage,
            })
          }
          return
        }
      }

      // Atomically claim a reply slot: the cap check + increment happen
      // in one UPDATE, so concurrent inbounds can never overshoot the
      // cap. If another inbound just took the last slot, `claimed` is
      // false and we skip the send. (We consume a slot slightly before
      // the send lands — fail-safe: under-reply rather than
      // over-reply.)
      const { claim, error: claimErr } = await claimReply(db, conversationId, maxReplies)
      if (claimErr) {
        // A real error here (vs. losing the cap race) is almost always a
        // deploy issue — e.g. `claim_ai_reply_slot` not EXECUTE-able by
        // the service role, or the migration not applied. Log it loudly:
        // a silent return makes "auto-reply never fires" undiagnosable.
        console.error('[ai auto-reply] claim_ai_reply_slot failed:', claimErr)
        await closePendingReply(db, pendingId, 'failed', { error: 'claim_slot_failed' })
        if (run) {
          await finishAgentRun(db, run, {
            status: 'failed',
            reason: 'claim_slot_failed',
            usage,
          })
        }
        return
      }
      if (claim !== 'ok') {
        await closePendingReply(db, pendingId, 'dropped', { reason: 'limite' })
      }
      if (claim === 'loop') {
        // Replies are coming faster than a person types: most likely
        // a robot answering ours. Stop here and call someone (090).
        await handOffAtLoop(conv.ai_reply_count, run, usage)
        return
      }
      if (claim !== 'ok') {
        // Lost the per-conversation cap race: another inbound took the
        // last slot while this one was generating. The budget is spent
        // either way, so this is the same handoff as the pre-check.
        await handOffAtCap(maxReplies ?? conv.ai_reply_count, run, usage)
        return
      }

      // After the reply slot is claimed, so a reply that will not be
      // sent never leaves a booking behind.
      const reply = await settleBooking(text)
      // One message, or up to four when the agent writes in parts.
      const split = delivery.splitReplies ? splitReply(reply) : []
      const parts = split.length > 0 ? split : [reply]

      await sendParts({
        accountId,
        userId: configOwnerUserId,
        conversationId,
        contactId,
        parts,
        typing,
        agentName: agent?.name ?? null,
      })
      await closePendingReply(db, pendingId, 'sent', { parts })
      if (pedido && agent) {
        // The holding message is out: queue the lookup and start it in
        // its own call. The scheduler starts it if this call fails.
        const pedidoId = await criarPedido(db, {
          accountId,
          conectorId: pedido.conector.id,
          conversationId,
          contactId,
          agentId: agent.id,
          senderUserId: configOwnerUserId,
          entrada: pedido.entrada,
        })
        if (pedidoId) await dispararPedido(pedidoId, 'consultar')
      }
      if (decisao.encerrar && !pedido) await encerrar()
      if (decisao.retomar && !pedido) await agendarRetomada(decisao.retomar)

      if (agent) {
        // Stamp the thread so the next inbound stays with this agent,
        // and so the inbox can show who is answering. Best-effort: the
        // customer already has their reply, and a failed stamp only
        // costs a re-route next turn.
        await db
          .from('conversations')
          .update({ agent_id: agent.id })
          .eq('id', conversationId)
      }
      if (run) {
        await finishAgentRun(db, run, {
          status: 'replied',
          output: parts.join('\n\n'),
          usage,
        })
      }
    } catch (err) {
      // The AI was switched off while this reply was on its way: not a
      // failure, a stop. Nothing went, and nothing should.
      if (err instanceof IaDesligadaError) {
        await closePendingReply(db, pendingId, 'dropped', { reason: 'ia_pausada' })
        if (run) {
          await finishAgentRun(db, run, { status: 'skipped', reason: 'ia_desligada' })
        }
        return
      }
      // The provider call (or the send) blew up. Close the run as
      // failed so it doesn't sit in the monitor as perpetually
      // `running`, then rethrow into the outer handler which owns the
      // "never throw" contract.
      //
      // The reason leads with a stable code (`whatsapp_not_in_allowed_
      // list: (#131030) …`) so the inbox banner can tell the operator,
      // in their language, that the customer got nothing and what to
      // fix — the raw text alone only ever reached the monitor.
      await closePendingReply(db, pendingId, 'failed', { error: describeReplyFailure(err) })
      if (run) {
        await finishAgentRun(db, run, {
          status: 'failed',
          reason: describeReplyFailure(err),
        })
      }
      throw err
    }
  } catch (err) {
    console.error('[ai auto-reply] dispatch failed:', err)
  }
}

/** The contact's tag ids; none when they cannot be read. */
async function loadContactTagIds(
  db: ReturnType<typeof supabaseAdmin>,
  contactId: string,
): Promise<string[]> {
  const { data, error } = await db.from('contact_tags').select('tag_id').eq('contact_id', contactId)
  if (error) {
    console.error('[ai auto-reply] could not read the contact tags:', error)
    return []
  }
  return ((data ?? []) as { tag_id: string }[]).map((r) => r.tag_id)
}

/**
 * Claim one reply: the cap (when there is one) and the anti-loop rule,
 * in one atomic step (`claim_ai_reply`, 090). A database without 090
 * falls back to the old cap-only claim, where "no cap" is a high one.
 */
export async function claimReply(
  db: ReturnType<typeof supabaseAdmin>,
  conversationId: string,
  maxReplies: number | null,
): Promise<{ claim: 'ok' | 'cap' | 'loop' | 'missing'; error: unknown }> {
  const { data, error } = await db.rpc('claim_ai_reply', {
    p_conversation_id: conversationId,
    p_max_replies: maxReplies,
  })
  if (!error) {
    const claim = data === 'ok' || data === 'cap' || data === 'loop' ? data : 'missing'
    return { claim, error: null }
  }
  const code = (error as { code?: string }).code
  if (code !== 'PGRST202' && code !== '42883') return { claim: 'missing', error }
  const old = await db.rpc('claim_ai_reply_slot', {
    conversation_id: conversationId,
    max_replies: maxReplies ?? 1000,
  })
  if (old.error) return { claim: 'missing', error: old.error }
  return { claim: old.data === true ? 'ok' : 'cap', error: null }
}
