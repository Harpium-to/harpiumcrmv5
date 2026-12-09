import type {
  Automation,
  AutomationLogStepResult,
  AutomationStep,
  AutomationTriggerType,
  ConditionStepConfig,
  KeywordMatchTriggerConfig,
  InteractiveReplyTriggerConfig,
  SendMessageStepConfig,
  SendButtonsStepConfig,
  SendListStepConfig,
  SendTemplateStepConfig,
  SendWebhookStepConfig,
  TagStepConfig,
  UpdateContactFieldStepConfig,
  WaitStepConfig,
  CreateDealStepConfig,
  AssignConversationStepConfig,
  AgentHandoffStepConfig,
  MoveDealStepConfig,
  CreateTaskStepConfig,
  NotifyMemberStepConfig,
} from '@/types'
import { supabaseAdmin } from './admin-client'
import { engineSendText, engineSendTemplate, engineSendInteractive } from './meta-send'
import { validateInteractivePayload } from '@/lib/whatsapp/interactive'
import { isDeliverableUrl } from '@/lib/webhooks/ssrf'
import { contactOptedOut } from '@/lib/contacts/opt-out'
import { contactAiBlocked } from '@/lib/contacts/ai-block'
import { enqueueTask } from '@/lib/agents/tasks'
import { handoffInput, leadMatchesTrigger, type LeadEventContext } from '@/lib/leads/trigger'
import { contactVariables, loadContactProfile } from '@/lib/contacts/profile'
import { renderTemplate, usesContactVariables } from './variables'
import { transferirConversa, type TransferTarget } from '@/lib/atendimento/transferir'
import { loadCompanyHours } from '@/lib/setup/store'
import { inClockWindow, matchesBusinessHours } from './time-conditions'
import { outsideServiceWindow, proactiveLimitReached } from '@/lib/agents/limites'
import { resolveWhatsAppProvider } from '@/lib/channels/whatsapp-route'
import { SEND_STEP_TYPES } from './validate'
import {
  EVENT_TRIGGERS,
  MAX_PARK_MS,
  loopGuardBlocks,
  nextOpening,
  proactiveFreeAt,
  sendWindowOf,
  stopsOnReply,
} from './send-rules'

// ------------------------------------------------------------
// Public API
// ------------------------------------------------------------

export interface AutomationContext {
  /** Raw message text, for keyword_match + message_content conditions. */
  message_text?: string
  /** Conversation the event belongs to, if any. */
  conversation_id?: string
  /** Arbitrary variables accumulated during execution. */
  vars?: Record<string, unknown>
  /** The tag id that was added, for tag_added trigger. */
  tag_id?: string
  /** Agent the conversation was assigned to, for conversation_assigned. */
  agent_id?: string
  /** Button / list-row id the customer tapped, for interactive_reply. */
  interactive_reply_id?: string
  /** The lead that arrived, for lead_received (origin, route, tags…). */
  lead?: LeadEventContext
  /** Funnel events (093): the deal, its funnel and its stage. */
  deal_id?: string
  pipeline_id?: string
  stage_id?: string
  /** Agenda events (093): the appointment and its agenda. */
  event_id?: string
  calendar_id?: string
  starts_at?: string
}

export interface DispatchInput {
  /** Account-level tenancy key. Drives the lookup of which active
   *  automations to fire — `automations.account_id` is the tenant
   *  isolation after migration 017. Replaces the previous `userId`
   *  field; the per-automation user_id is read off each row when
   *  needed (sender identity for outbound messages, log audit). */
  accountId: string
  triggerType: AutomationTriggerType
  contactId?: string | null
  context?: AutomationContext
}

/**
 * Fire all active automations matching the given trigger for an
 * account.
 *
 * Must never throw — callers use fire-and-forget from the webhook.
 * All errors are caught and logged; per-automation failures are
 * recorded into automation_logs with status='failed'.
 */
export async function runAutomationsForTrigger(input: DispatchInput): Promise<void> {
  // A sequence starts one at a time, on one contact, with its limits
  // checked (startSequence in src/lib/api/v1/sequences.ts) — never as
  // "every manual automation of the account" from a generic dispatch.
  if (input.triggerType === 'manual') return
  try {
    const db = supabaseAdmin()

    // Tenant isolation. `contactId` can be caller-supplied (the manual
    // POST /api/automations/engine entrypoint reads it straight from the
    // request body), and every step below runs through the service-role
    // client, which bypasses RLS. So before any step can touch the
    // contact, verify it actually belongs to this account. A foreign or
    // forged id is refused silently — callers are fire-and-forget, and a
    // distinct error would leak whether a given contact UUID exists.
    if (input.contactId) {
      const { data: owned, error: ownErr } = await db
        .from('contacts')
        .select('id')
        .eq('id', input.contactId)
        .eq('account_id', input.accountId)
        .maybeSingle()
      if (ownErr) {
        console.error('[automations] contact ownership check failed:', ownErr)
        return
      }
      if (!owned) {
        console.warn('[automations] contact not in account, refusing dispatch', input.contactId)
        return
      }
      // A tag marked "IA nunca responde" (097): nothing automatic for
      // this contact (a supplier, an employee, the manager).
      if (await contactAiBlocked(db, input.accountId, input.contactId)) return
    }

    const { data: automations, error } = await db
      .from('automations')
      .select('*')
      .eq('account_id', input.accountId)
      .eq('trigger_type', input.triggerType)
      .eq('is_active', true)

    if (error) {
      console.error('[automations] fetch failed:', error)
      return
    }
    if (!automations || automations.length === 0) return

    const guarded = EVENT_TRIGGERS.includes(input.triggerType) && !!input.contactId
    for (const automation of automations as Automation[]) {
      if (!triggerMatches(automation, input.context)) continue
      if (guarded && (await recentRunsBlock(automation.id, input.contactId!))) {
        console.warn('[automations] loop guard: skipped', automation.id, input.contactId)
        continue
      }
      try {
        await executeAutomation(automation, input)
      } catch (err) {
        console.error('[automations] execute failed:', automation.id, err)
      }
    }
  } catch (err) {
    console.error('[automations] dispatch failed:', err)
  }
}

/** Has this automation run for this contact too recently (send-rules.ts)? */
async function recentRunsBlock(automationId: string, contactId: string): Promise<boolean> {
  const { data, error } = await supabaseAdmin()
    .from('automation_logs')
    .select('created_at')
    .eq('automation_id', automationId)
    .eq('contact_id', contactId)
    .gte('created_at', new Date(Date.now() - 86_400_000).toISOString())
  if (error) return false
  return loopGuardBlocks(((data ?? []) as { created_at: string }[]).map((r) => r.created_at), new Date())
}

/**
 * Run one automation for one contact, now — a sequence a person
 * started. The caller has already checked that the automation and the
 * contact belong to `input.accountId`. Runs until the end or the first
 * wait, which the scheduler resumes. Returns the log id, null when the
 * log could not be written (and then nothing ran).
 */
export async function startAutomationRun(
  automation: Automation,
  input: DispatchInput,
): Promise<string | null> {
  // The scheduler's look-back triggers come this way too: those are
  // automatic, and a tag marked "IA nunca responde" (097) stops them.
  // A sequence a person started by hand still runs.
  if (
    automation.trigger_type !== 'manual' &&
    input.contactId &&
    (await contactAiBlocked(supabaseAdmin(), automation.account_id, input.contactId))
  ) {
    return null
  }
  return executeAutomation(automation, input)
}

/**
 * Resume a run that was parked at a wait step. Called from the cron
 * endpoint after it grabs a due `automation_pending_executions` row.
 */
export async function resumePendingExecution(pending: {
  id: string
  automation_id: string
  /** Audit-only; the automation row carries account_id for tenancy. */
  user_id: string
  /** Account-scoped lookups read from the automation row, so this
   *  field is just here to mirror the row shape and keep the cron's
   *  pass-through self-documenting. */
  account_id: string
  contact_id: string | null
  log_id: string | null
  parent_step_id: string | null
  branch: 'yes' | 'no' | null
  next_step_position: number
  context: AutomationContext
}): Promise<void> {
  const db = supabaseAdmin()
  const { data: automation, error } = await db
    .from('automations')
    .select('*')
    .eq('id', pending.automation_id)
    .single()

  if (error || !automation) {
    console.error('[automations] resume: missing automation', pending.automation_id, error)
    await markPending(pending.id, 'failed')
    return
  }

  // Switched off (or paused) while this run waited: it stops here. A
  // person who turns an automation off expects every message of it to
  // stop, including the ones already on their way.
  if ((automation as Automation).is_active !== true) {
    await markPending(pending.id, 'done')
    await finalizeLog(pending.log_id, 'partial', 'Parada: a automação foi desligada.')
    return
  }

  // Set to stop when the customer replies (any trigger since 093; the
  // follow-up by default): if they wrote since the run started, it
  // ends here instead of going on.
  if (await customerRepliedSinceStart(automation as Automation, pending)) {
    await markPending(pending.id, 'done')
    await finalizeLog(pending.log_id, 'partial', 'Parada: o cliente respondeu.')
    return
  }
  // Every run stops when the contact opted out meanwhile (066).
  if (
    pending.contact_id &&
    (await contactOptedOut(db, (automation as Automation).account_id, pending.contact_id))
  ) {
    await markPending(pending.id, 'done')
    await finalizeLog(pending.log_id, 'partial', 'Parada: o contato pediu para não receber.')
    return
  }
  // …or got a tag marked "IA nunca responde" (097), unless a person
  // started this sequence by hand.
  if (
    pending.contact_id &&
    (automation as Automation).trigger_type !== 'manual' &&
    (await contactAiBlocked(db, (automation as Automation).account_id, pending.contact_id))
  ) {
    await markPending(pending.id, 'done')
    await finalizeLog(pending.log_id, 'partial', 'Parada: o contato tem uma etiqueta "IA nunca responde".')
    return
  }

  try {
    await executeStepsFrom({
      automation: automation as Automation,
      contactId: pending.contact_id,
      context: pending.context ?? {},
      parentStepId: pending.parent_step_id,
      branch: pending.branch,
      startPosition: pending.next_step_position,
      logId: pending.log_id,
      triggerEvent: 'resumed_wait',
      state: {},
      // A run resumed inside a condition's branch carries on after the
      // condition once the branch is done.
      climb: true,
    })
    await markPending(pending.id, 'done')
  } catch (err) {
    console.error('[automations] resume failed:', err)
    await markPending(pending.id, 'failed')
  }
}

/**
 * For an automation set to stop on reply (send-rules.ts `stopsOnReply`):
 * did the customer write since the run started (its log's creation)?
 * False for anything else, and when it can't tell — a failed lookup
 * never stops a run.
 */
export async function customerRepliedSinceStart(
  automation: Automation,
  pending: { contact_id: string | null; log_id: string | null },
): Promise<boolean> {
  if (!stopsOnReply(automation)) return false
  if (!pending.contact_id || !pending.log_id) return false
  const since = await runStartedAt(pending.log_id)
  if (!since) return false
  return contactWroteSince(automation.account_id, pending.contact_id, since, 'customer')
}

/** When the run behind this log started; null when it can't tell. */
async function runStartedAt(logId: string): Promise<string | null> {
  try {
    const { data: log } = await supabaseAdmin()
      .from('automation_logs')
      .select('created_at')
      .eq('id', logId)
      .maybeSingle()
    return (log as { created_at?: string } | null)?.created_at ?? null
  } catch {
    return null
  }
}

/**
 * Did the customer ('customer') or someone on the team ('agent') write
 * in any of the contact's conversations after `since`?
 */
async function contactWroteSince(
  accountId: string,
  contactId: string,
  since: string,
  sender: 'customer' | 'agent',
): Promise<boolean> {
  const db = supabaseAdmin()
  try {
    const { data: convs } = await db
      .from('conversations')
      .select('id')
      .eq('account_id', accountId)
      .eq('contact_id', contactId)
    const ids = ((convs ?? []) as { id: string }[]).map((c) => c.id)
    if (ids.length === 0) return false
    const { count } = await db
      .from('messages')
      .select('id', { count: 'exact', head: true })
      .in('conversation_id', ids)
      .eq('sender_type', sender)
      .gt('created_at', since)
    return (count ?? 0) > 0
  } catch (err) {
    console.error('[automations] reply check failed:', err)
    return false
  }
}

// ------------------------------------------------------------
// Internal execution
// ------------------------------------------------------------

async function executeAutomation(
  automation: Automation,
  input: DispatchInput,
): Promise<string | null> {
  const db = supabaseAdmin()

  const { data: log, error: logErr } = await db
    .from('automation_logs')
    .insert({
      automation_id: automation.id,
      // Tenancy: matches automation.account_id (NOT NULL post-017).
      account_id: automation.account_id,
      // Audit: keeps the historical "author of this automation"
      // pointer so logs still attribute to the right user even
      // after teammates join the account.
      user_id: automation.user_id,
      contact_id: input.contactId ?? null,
      trigger_event: input.triggerType,
      steps_executed: [],
      status: 'success',
    })
    .select()
    .single()

  if (logErr || !log) {
    console.error('[automations] cannot create log:', logErr)
    return null
  }

  await executeStepsFrom({
    automation,
    contactId: input.contactId ?? null,
    context: input.context ?? {},
    parentStepId: null,
    branch: null,
    startPosition: 0,
    logId: log.id,
    triggerEvent: input.triggerType,
    state: {},
  })

  // Atomic counter update via the SQL function from migration 007.
  // Doing this with a client-side read-modify-write raced when the
  // same automation fired for two contacts simultaneously — both
  // would read N and both write N+1, losing one count permanently.
  const { error: rpcErr } = await db.rpc('increment_automation_execution_count', {
    p_automation_id: automation.id,
  })
  if (rpcErr) {
    console.error('[automations] increment counter failed:', rpcErr)
  }
  return log.id as string
}

interface ExecuteArgs {
  automation: Automation
  contactId: string | null
  context: AutomationContext
  parentStepId: string | null
  branch: 'yes' | 'no' | null
  startPosition: number
  logId: string | null
  triggerEvent: string
  /** What this stretch of the run (start or resume, to the next wait) already knows. */
  state: RunState
  /**
   * Set on a resume: when this scope is a condition's branch and it
   * ends, the run carries on after the condition. Off in a normal run,
   * where the scope that called the branch carries on by itself.
   */
  climb?: boolean
}

/**
 * Facts read once per stretch of a run, shared by its send steps. A
 * stretch ends at a wait: after it, everything is read again.
 */
interface RunState {
  optedOut?: boolean
  provider?: string | null
  /**
   * 'reply' when the customer's message is the conversation's last
   * (we are answering), 'proactive' when ours is (we are writing to
   * someone who has not answered) — the second counts in the
   * 1-a-day / 3-a-week limit, once per stretch.
   */
  touch?: 'reply' | 'proactive'
  touchRecorded?: boolean
}

type ScopeOutcome = 'done' | 'suspended' | 'failed'

/** What the send rules say about one message (`sendGate`). */
type Gate =
  | { go: true; template?: SendTemplateStepConfig }
  | { skip: string }
  | { park: Date; why: string }

async function executeStepsFrom(args: ExecuteArgs): Promise<ScopeOutcome> {
  const db = supabaseAdmin()

  const baseQuery = db
    .from('automation_steps')
    .select('*')
    .eq('automation_id', args.automation.id)
    .gte('position', args.startPosition)
    .order('position', { ascending: true })

  const scoped =
    args.parentStepId === null
      ? baseQuery.is('parent_step_id', null)
      : baseQuery.eq('parent_step_id', args.parentStepId).eq('branch', args.branch ?? 'yes')

  const { data: steps, error: stepsErr } = await scoped

  if (stepsErr) {
    await finalizeLog(args.logId, 'failed', stepsErr.message)
    return 'failed'
  }

  const results: AutomationLogStepResult[] = []
  let outcome: ScopeOutcome = 'done'
  let errorMessage: string | null = null

  for (const step of (steps ?? []) as AutomationStep[]) {
    // `wait` is the suspension point: enqueue and stop processing this
    // scope. The cron endpoint will pick it up later.
    if (step.step_type === 'wait') {
      const cfg = step.step_config as WaitStepConfig
      await park(args, step.position + 1, new Date(Date.now() + waitMs(cfg)))
      results.push({
        step_id: step.id,
        step_type: step.step_type,
        status: 'success',
        detail: `aguardando ${cfg.amount} ${cfg.unit}`,
      })
      outcome = 'suspended'
      break
    }

    try {
      if (step.step_type === 'condition') {
        const cfg = step.step_config as ConditionStepConfig
        const taken = await evaluateCondition(cfg, args)
        results.push({
          step_id: step.id,
          step_type: 'condition',
          status: 'success',
          detail: `branch=${taken ? 'yes' : 'no'}`,
        })
        // Written before the branch writes its own, so the log reads
        // in order.
        await appendResults(args.logId, results.splice(0), null, null)
        // The branch runs at its own position 0; if it stops at a wait,
        // so does this scope (the resume carries on after it).
        const branchOutcome = await executeStepsFrom({
          ...args,
          parentStepId: step.id,
          branch: taken ? 'yes' : 'no',
          startPosition: 0,
          climb: false,
        })
        if (branchOutcome !== 'done') {
          outcome = branchOutcome
          break
        }
        continue
      }

      if (SEND_STEP_TYPES.includes(step.step_type)) {
        const gate = await sendGate(step, args)
        if ('skip' in gate) {
          results.push({ step_id: step.id, step_type: step.step_type, status: 'skipped', detail: gate.skip })
          continue
        }
        if ('park' in gate) {
          await park(args, step.position, gate.park)
          results.push({ step_id: step.id, step_type: step.step_type, status: 'success', detail: gate.why })
          outcome = 'suspended'
          break
        }
        const detail = await runStep(step, args, gate.template)
        results.push({ step_id: step.id, step_type: step.step_type, status: 'success', detail })
        await recordProactiveTouch(args)
        continue
      }

      const detail = await runStep(step, args)
      results.push({
        step_id: step.id,
        step_type: step.step_type,
        status: 'success',
        detail,
      })
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      results.push({
        step_id: step.id,
        step_type: step.step_type,
        status: 'failed',
        detail: msg,
      })
      outcome = 'failed'
      errorMessage = msg
      break
    }
  }

  // A resumed branch that finished: carry on after its condition, in
  // the scope that holds it.
  if (outcome === 'done' && args.parentStepId !== null && args.climb) {
    await appendResults(args.logId, results, null, errorMessage)
    const { data: parent } = await db
      .from('automation_steps')
      .select('parent_step_id, branch, position')
      .eq('id', args.parentStepId)
      .maybeSingle()
    const p = parent as { parent_step_id: string | null; branch: 'yes' | 'no' | null; position: number } | null
    if (!p) {
      await finalizeLog(args.logId, 'success', null)
      return 'done'
    }
    return executeStepsFrom({
      ...args,
      parentStepId: p.parent_step_id ?? null,
      branch: p.branch ?? null,
      startPosition: p.position + 1,
      climb: true,
    })
  }

  // The scope that started this stretch says how the run stands.
  if (args.parentStepId === null || args.climb) {
    const status = outcome === 'failed' ? 'failed' : outcome === 'suspended' ? 'partial' : 'success'
    await appendResults(args.logId, results, status, errorMessage)
  } else {
    // A branch of a running scope: the scope decides the status.
    await appendResults(args.logId, results, null, errorMessage)
  }
  return outcome
}

/** Leave the run to continue at `position` of this scope at `runAt`. */
async function park(args: ExecuteArgs, position: number, runAt: Date): Promise<void> {
  const { error } = await supabaseAdmin().from('automation_pending_executions').insert({
    automation_id: args.automation.id,
    // Tenancy: account_id required NOT NULL post-017.
    account_id: args.automation.account_id,
    user_id: args.automation.user_id,
    contact_id: args.contactId,
    log_id: args.logId,
    parent_step_id: args.parentStepId,
    branch: args.branch,
    next_step_position: position,
    context: args.context,
    run_at: runAt.toISOString(),
    status: 'pending',
  })
  if (error) throw new Error(`não consegui agendar a continuação: ${error.message}`)
}

const SKIP_OPTED_OUT = 'pulado: o contato pediu para não receber mensagens automáticas'
const SKIP_WINDOW =
  'pulado: fora da janela de 24 horas da API oficial, que só aceita modelo aprovado (escolha um modelo de reserva no passo)'

/**
 * The rules every automatic message follows, in order (send-rules.ts):
 * opt-out, business hours, the per-customer limit, the 24-hour window.
 * Skips are logged, never failures: the run goes on to its next step.
 */
async function sendGate(step: AutomationStep, args: ExecuteArgs): Promise<Gate> {
  const { automation, contactId, state } = args
  // runStep refuses a send without a contact, with its own message.
  if (!contactId) return { go: true }
  const db = supabaseAdmin()
  const now = new Date()

  if (state.optedOut === undefined) {
    state.optedOut = await contactOptedOut(db, automation.account_id, contactId)
  }
  if (state.optedOut) return { skip: SKIP_OPTED_OUT }

  if (sendWindowOf(automation) === 'business_hours') {
    const { hours, timezone } = await loadCompanyHours(db, automation.account_id)
    const opens = nextOpening(hours, timezone, now)
    if (!opens) return { skip: 'pulado: o horário de atendimento nunca abre' }
    if (opens.getTime() > now.getTime()) {
      return { park: opens, why: `aguardando o horário de atendimento (${opens.toISOString()})` }
    }
  }

  let conversationId: string | null = null
  try {
    conversationId = await resolveConversationId(args)
  } catch {
    // runStep says "o contato não tem conversa".
    return { go: true }
  }

  if (state.touch === undefined) {
    const { data } = await db
      .from('messages')
      .select('sender_type')
      .eq('conversation_id', conversationId)
      .order('created_at', { ascending: false })
      .limit(1)
    const last = ((data ?? []) as { sender_type?: string }[])[0]
    state.touch = last?.sender_type === 'customer' ? 'reply' : 'proactive'
  }
  if (state.touch === 'proactive' && !state.touchRecorded) {
    const { data, error } = await db
      .from('agent_proactive_sends')
      .select('sent_at')
      .eq('account_id', automation.account_id)
      .eq('contact_id', contactId)
      .gte('sent_at', new Date(now.getTime() - 7 * 86_400_000).toISOString())
    const sent = error ? [] : ((data ?? []) as { sent_at: string }[]).map((r) => String(r.sent_at))
    if (proactiveLimitReached(sent, now)) {
      const free = proactiveFreeAt(sent, now)
      if (free.getTime() - now.getTime() > MAX_PARK_MS) {
        return { skip: 'pulado: o cliente já recebeu o limite de mensagens automáticas desta semana' }
      }
      return {
        park: free,
        why: 'aguardando o limite por cliente (1 mensagem automática por dia, 3 por semana)',
      }
    }
  }

  if (step.step_type !== 'send_template') {
    if (state.provider === undefined) {
      state.provider = await resolveWhatsAppProvider(db, automation.account_id).catch(() => null)
    }
    if (state.provider === 'meta') {
      const { data } = await db
        .from('messages')
        .select('created_at')
        .eq('conversation_id', conversationId)
        .eq('sender_type', 'customer')
        .order('created_at', { ascending: false })
        .limit(1)
      const lastCustomer = ((data ?? []) as { created_at?: string }[])[0]?.created_at ?? null
      if (outsideServiceWindow(lastCustomer, now)) {
        const fallback =
          step.step_type === 'send_message'
            ? (step.step_config as SendMessageStepConfig).fallback_template
            : undefined
        if (fallback?.template_name) return { go: true, template: fallback }
        return { skip: SKIP_WINDOW }
      }
    }
  }

  return { go: true }
}

/** A proactive stretch that sent something counts once in the limit. */
async function recordProactiveTouch(args: ExecuteArgs): Promise<void> {
  const { state } = args
  if (state.touch !== 'proactive' || state.touchRecorded || !args.contactId) return
  state.touchRecorded = true
  const { error } = await supabaseAdmin().from('agent_proactive_sends').insert({
    account_id: args.automation.account_id,
    contact_id: args.contactId,
    automation_id: args.automation.id,
  })
  if (error) console.error('[automations] could not count the proactive send:', error.message)
}

async function runStep(
  step: AutomationStep,
  args: ExecuteArgs,
  /** Past the 24-hour window: the approved template that goes instead. */
  fallback?: SendTemplateStepConfig,
): Promise<string> {
  const db = supabaseAdmin()

  switch (step.step_type) {
    case 'send_message': {
      const cfg = step.step_config as SendMessageStepConfig
      if (!args.contactId) throw new Error('Enviar mensagem precisa de um contato')
      if (fallback) {
        const id = await sendTemplate(fallback, args)
        return `fora da janela de 24h: modelo de reserva "${fallback.template_name}" enviado (${id})`
      }
      const text = await interpolate(cfg.text, args, { closeGaps: true })
      if (!text.trim()) throw new Error('Enviar mensagem está sem texto')
      const conversationId = await resolveConversationId(args)
      const { whatsapp_message_id } = await engineSendText({
        accountId: args.automation.account_id,
        userId: args.automation.user_id,
        conversationId,
        contactId: args.contactId,
        text,
      })
      return `sent via Meta (${whatsapp_message_id})`
    }

    case 'send_buttons':
    case 'send_list': {
      const payload = step.step_config as SendButtonsStepConfig | SendListStepConfig
      if (!args.contactId) throw new Error(`${step.step_type} precisa de um contato`)
      // Validate against Meta's limits before the network call so a bad
      // payload surfaces as a clear failed-step detail rather than a raw
      // Meta 400 mid-conversation.
      const check = validateInteractivePayload(payload)
      if (!check.ok) throw new Error(check.error)
      const conversationId = await resolveConversationId(args)
      const { whatsapp_message_id } = await engineSendInteractive({
        accountId: args.automation.account_id,
        userId: args.automation.user_id,
        conversationId,
        contactId: args.contactId,
        payload,
      })
      return `interactive sent via Meta (${whatsapp_message_id})`
    }

    case 'send_template': {
      const cfg = step.step_config as SendTemplateStepConfig
      if (!args.contactId) throw new Error('Enviar modelo precisa de um contato')
      const id = await sendTemplate(cfg, args)
      return `template sent via Meta (${id})`
    }

    case 'add_tag': {
      // contact_tags has no account_id column; cross-tenant protection for
      // the attacker-supplied contactId comes from the ownership guard in
      // runAutomationsForTrigger.
      const cfg = step.step_config as TagStepConfig
      if (!args.contactId || !cfg.tag_id) throw new Error('Adicionar etiqueta precisa do contato e da etiqueta')
      await db
        .from('contact_tags')
        .upsert(
          { contact_id: args.contactId, tag_id: cfg.tag_id },
          { onConflict: 'contact_id,tag_id', ignoreDuplicates: true },
        )
      return `tag ${cfg.tag_id} added`
    }

    case 'remove_tag': {
      // See add_tag: tenant scoping relies on the runAutomationsForTrigger
      // ownership guard, since contact_tags carries no account_id.
      const cfg = step.step_config as TagStepConfig
      if (!args.contactId || !cfg.tag_id) throw new Error('Remover etiqueta precisa do contato e da etiqueta')
      await db
        .from('contact_tags')
        .delete()
        .eq('contact_id', args.contactId)
        .eq('tag_id', cfg.tag_id)
      return `tag ${cfg.tag_id} removed`
    }

    case 'assign_conversation': {
      const cfg = step.step_config as AssignConversationStepConfig
      if (!args.contactId) throw new Error('Atribuir conversa precisa de um contato')
      const target = assignTarget(cfg)
      if (!target) return 'no agent resolved'

      // Every conversation of the contact (WhatsApp, Instagram) ends up
      // with the same person: the one that fired the automation (or the
      // most recent) is distributed, the others follow it.
      const { data: convs, error: convErr } = await db
        .from('conversations')
        .select('id')
        .eq('account_id', args.automation.account_id)
        .eq('contact_id', args.contactId)
        .order('last_message_at', { ascending: false, nullsFirst: false })
      if (convErr) throw new Error(`falha ao buscar as conversas: ${convErr.message}`)
      const ids = (convs ?? []).map((c) => c.id as string)
      if (ids.length === 0) return 'contact has no conversation'
      const fromCtx = args.context.conversation_id
      if (fromCtx && ids.includes(fromCtx)) {
        ids.splice(ids.indexOf(fromCtx), 1)
        ids.unshift(fromCtx)
      }

      // A "Conversa atribuída" automation that assigns again must not
      // set itself (or another one) off in a loop.
      const fireIntegrations = args.triggerEvent !== 'conversation_assigned'
      const first = await transferirConversa(db, {
        conversationId: ids[0],
        target,
        source: 'automacao',
        fireIntegrations,
      })
      if (!first.ok) {
        return first.reason === 'nobody_available'
          ? 'ninguém disponível para receber'
          : `não atribuída (${first.reason ?? 'erro'})`
      }
      if (first.toUserId) {
        for (const id of ids.slice(1)) {
          await transferirConversa(db, {
            conversationId: id,
            target: { kind: 'pessoa', userId: first.toUserId },
            source: 'automacao',
            fireIntegrations: false,
          })
        }
      }
      return first.toUserId ? `assigned to ${first.toUserId}` : 'na fila do setor'
    }

    case 'update_contact_field': {
      const cfg = step.step_config as UpdateContactFieldStepConfig
      if (!args.contactId) throw new Error('Atualizar campo precisa de um contato')
      // Resolve workflow variables ({{ vars.* }}, {{ message.text }}) so custom
      // values can be populated dynamically from the triggering context.
      const value = await interpolate(cfg.value, args)

      // Custom fields are encoded as `custom:<custom_field_id>`; anything else
      // is a built-in contact column.
      if (cfg.field.startsWith('custom:')) {
        const customFieldId = cfg.field.slice('custom:'.length)
        if (!customFieldId) {
          return `field ${cfg.field} not writable from automations`
        }
        // Defense in depth: the service-role client bypasses RLS, so confirm
        // the field definition belongs to this account before writing.
        const { data: field } = await db
          .from('custom_fields')
          .select('id')
          .eq('id', customFieldId)
          .eq('account_id', args.automation.account_id)
          .maybeSingle()
        if (!field) {
          return `field ${cfg.field} not writable from automations`
        }
        // Upsert on the table's UNIQUE(contact_id, custom_field_id) so repeated
        // runs overwrite rather than duplicate. Tenancy is enforced above and,
        // for the contact side, by the entry-point ownership guard.
        await db
          .from('contact_custom_values')
          .upsert(
            { contact_id: args.contactId, custom_field_id: customFieldId, value },
            { onConflict: 'contact_id,custom_field_id' },
          )
        return `custom field updated`
      }

      const allowed = new Set(['name', 'email', 'company'])
      if (!allowed.has(cfg.field)) {
        return `field ${cfg.field} not writable from automations`
      }
      // Defense in depth: scope the service-role write to the account so
      // a future caller that skips the entry-point ownership guard still
      // cannot write across tenants.
      await db
        .from('contacts')
        .update({ [cfg.field]: value, updated_at: new Date().toISOString() })
        .eq('id', args.contactId)
        .eq('account_id', args.automation.account_id)
      return `${cfg.field} updated`
    }

    case 'create_deal': {
      const cfg = step.step_config as CreateDealStepConfig
      if (!cfg.pipeline_id || !cfg.stage_id) throw new Error('Criar negócio precisa do funil e da etapa')
      // One open card per contact per funnel. The inbound webhooks
      // already open a deal on a contact's first message (see
      // lib/deals/first-contact.ts) before automations run, so a
      // "first message → create deal" automation — the niche templates
      // ship one — would otherwise put the same person in twice.
      if (args.contactId) {
        const { data: open, error: openErr } = await db
          .from('deals')
          .select('id')
          .eq('account_id', args.automation.account_id)
          .eq('contact_id', args.contactId)
          .eq('pipeline_id', cfg.pipeline_id)
          .eq('status', 'open')
          .limit(1)
        if (openErr) throw new Error(`falha ao buscar negócios do contato: ${openErr.message}`)
        if (open && open.length > 0) return 'deal skipped: contact already has an open deal in this pipeline'
      }
      // Match the account's configured default currency rather than
      // the static `deals.currency` DB default — keeps automation-
      // created deals consistent with the one-currency-per-account
      // rule (issue #218). Fall back to USD if the row is somehow
      // missing the value (pre-021 forks).
      const { data: acct } = await db
        .from('accounts')
        .select('default_currency')
        .eq('id', args.automation.account_id)
        .maybeSingle()
      await db.from('deals').insert({
        // Tenancy + audit, same split as automation_logs above.
        account_id: args.automation.account_id,
        user_id: args.automation.user_id,
        pipeline_id: cfg.pipeline_id,
        stage_id: cfg.stage_id,
        contact_id: args.contactId,
        title: await interpolate(cfg.title, args, { closeGaps: true }),
        value: cfg.value ?? 0,
        currency: acct?.default_currency ?? 'USD',
        status: 'open',
      })
      return 'deal created'
    }

    case 'send_webhook': {
      const cfg = step.step_config as SendWebhookStepConfig
      if (!cfg.url) throw new Error('Enviar webhook precisa de uma URL')
      // SSRF guard: the URL and headers are account-controlled and the
      // server makes the request, so refuse any destination that resolves
      // to a private / loopback / link-local / reserved address. Mirrors
      // the webhook_endpoints delivery path (see lib/webhooks/deliver.ts).
      if (!(await isDeliverableUrl(cfg.url))) {
        throw new Error('Enviar webhook: destino não permitido')
      }
      const body = cfg.body_template
        ? await interpolate(cfg.body_template, args)
        : JSON.stringify(args.context)
      const res = await fetch(cfg.url, {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...(cfg.headers ?? {}) },
        body,
        // Do NOT follow redirects — a public URL could 3xx-bounce to an
        // internal address, defeating the guard above. Bound the request
        // so a hung/slow internal host can't tie up the runner.
        redirect: 'manual',
        signal: AbortSignal.timeout(10_000),
      })
      if (!res.ok) throw new Error(`o webhook respondeu ${res.status}`)
      return `webhook ${res.status}`
    }

    case 'close_conversation': {
      if (!args.contactId) throw new Error('Fechar conversa precisa de um contato')
      await db
        .from('conversations')
        .update({ status: 'closed', updated_at: new Date().toISOString() })
        .eq('account_id', args.automation.account_id)
        .eq('contact_id', args.contactId)
      return 'conversation closed'
    }

    case 'agent_handoff': {
      const cfg = step.step_config as AgentHandoffStepConfig
      if (!args.contactId) throw new Error('Passar para agente de IA precisa de um contato')
      const accountId = args.automation.account_id
      // An AI agent writes to the customer on its own: the 066 opt-out
      // stops it here, before anything is queued.
      if (await contactOptedOut(db, accountId, args.contactId)) {
        return 'o contato pediu para não receber mensagens automáticas; não foi passado ao agente'
      }
      const role = (cfg.role ?? '').trim() || 'sdr'
      const { data: agent } = await db
        .from('agents')
        .select('id')
        .eq('account_id', accountId)
        .eq('role', role)
        .eq('is_active', true)
        .limit(1)
        .maybeSingle()
      if (!agent) throw new Error(`nenhum agente de IA ativo com a função "${role}"`)

      const { data: contact } = await db
        .from('contacts')
        .select('name')
        .eq('id', args.contactId)
        .eq('account_id', accountId)
        .maybeSingle()
      const lead = args.context.lead
      const who = (contact as { name?: string } | null)?.name ?? lead?.nome ?? 'contato'
      const task = await enqueueTask(db, {
        accountId,
        targetRole: role,
        kind: 'outreach',
        title: lead
          ? `Lead recebido (${lead.origem ?? lead.source}): ${who}`
          : `Abordar ${who}`,
        input: handoffInput(lead, cfg.instruction),
        contactId: args.contactId,
        conversationId: args.context.conversation_id ?? null,
        // A fresh lead goes ahead of routine work in the agent's queue.
        priority: lead ? 10 : 0,
        dedupeKey: `handoff:${args.automation.id}:${lead?.lead_id ?? args.contactId}`,
      })
      return task ? `passado ao agente (${role})` : 'já estava na fila do agente'
    }

    case 'move_deal': {
      const cfg = step.step_config as MoveDealStepConfig
      if (!cfg.pipeline_id || !cfg.stage_id) throw new Error('Mover negócio precisa do funil e da etapa')
      if (!args.contactId) throw new Error('Mover negócio precisa de um contato')
      const accountId = args.automation.account_id
      // The service role bypasses RLS: the funnel must be this CRM's and
      // the stage that funnel's.
      const { data: pipe } = await db
        .from('pipelines')
        .select('id')
        .eq('id', cfg.pipeline_id)
        .eq('account_id', accountId)
        .maybeSingle()
      const { data: stage } = await db
        .from('pipeline_stages')
        .select('id')
        .eq('id', cfg.stage_id)
        .eq('pipeline_id', cfg.pipeline_id)
        .maybeSingle()
      if (!pipe || !stage) throw new Error('Mover negócio: o funil ou a etapa não existe mais neste CRM')
      const { data: deals, error: dealsErr } = await db
        .from('deals')
        .select('id, stage_id')
        .eq('account_id', accountId)
        .eq('contact_id', args.contactId)
        .eq('pipeline_id', cfg.pipeline_id)
        .eq('status', 'open')
        .order('updated_at', { ascending: false })
        .limit(5)
      if (dealsErr) throw new Error(`falha ao buscar os negócios do contato: ${dealsErr.message}`)
      const open = (deals ?? []) as { id: string; stage_id: string }[]
      // The deal that set the automation off, when it is in this funnel.
      const deal = open.find((d) => d.id === args.context.deal_id) ?? open[0]
      if (!deal) return 'o contato não tem negócio aberto neste funil'
      if (deal.stage_id === cfg.stage_id) return 'o negócio já estava nesta etapa'
      const { error } = await db
        .from('deals')
        .update({ stage_id: cfg.stage_id, updated_at: new Date().toISOString() })
        .eq('id', deal.id)
        .eq('account_id', accountId)
      if (error) throw new Error(`não consegui mover o negócio: ${error.message}`)
      return `negócio ${deal.id} movido`
    }

    case 'create_task': {
      const cfg = step.step_config as CreateTaskStepConfig
      if (!args.contactId) throw new Error('Criar tarefa precisa de um contato')
      const title = (await interpolate(cfg.title ?? '', args, { closeGaps: true })).trim().slice(0, 200)
      if (!title) throw new Error('Criar tarefa está sem título')
      const accountId = args.automation.account_id
      let assignee: string | null = null
      if (cfg.assignee === 'specific') {
        assignee = (await membersAmong(accountId, cfg.user_id ? [cfg.user_id] : []))[0] ?? null
        if (!assignee) throw new Error('Criar tarefa: a pessoa escolhida não é mais da equipe')
      } else {
        assignee = (await conversationOwner(args)) ?? (await accountOwner(accountId))
      }
      const days = Number.isFinite(Number(cfg.due_in_days)) ? Math.max(0, Math.round(Number(cfg.due_in_days))) : 0
      const { error } = await db.from('contact_tasks').insert({
        account_id: accountId,
        contact_id: args.contactId,
        title,
        due_at: new Date(Date.now() + days * 86_400_000).toISOString(),
        assigned_to: assignee,
        created_by: args.automation.user_id,
      })
      if (error) throw new Error(`não consegui criar a tarefa: ${error.message}`)
      return `tarefa criada${assignee ? ` para ${assignee}` : ''}`
    }

    case 'notify_member': {
      const cfg = step.step_config as NotifyMemberStepConfig
      const text = (await interpolate(cfg.text ?? '', args, { closeGaps: true })).trim().slice(0, 200)
      if (!text) throw new Error('Avisar alguém está sem texto')
      const accountId = args.automation.account_id
      let recipients: string[] = []
      if (cfg.target === 'specific') {
        recipients = await membersAmong(accountId, cfg.user_id ? [cfg.user_id] : [])
        if (recipients.length === 0) throw new Error('Avisar alguém: a pessoa escolhida não é mais da equipe')
      } else if (cfg.target === 'conversation_owner') {
        const owner = await conversationOwner(args)
        recipients = owner ? [owner] : await accountAdmins(accountId)
      } else {
        recipients = await accountAdmins(accountId)
      }
      if (recipients.length === 0) return 'ninguém para avisar'
      let conversationId: string | null = null
      try {
        conversationId = args.contactId ? await resolveConversationId(args) : null
      } catch {
        conversationId = null
      }
      const { error } = await db.from('notifications').insert(
        recipients.map((userId) => ({
          account_id: accountId,
          user_id: userId,
          type: 'automacao',
          conversation_id: conversationId,
          contact_id: args.contactId,
          title: text,
          body: `Automação: ${args.automation.name}`,
        })),
      )
      if (error) throw new Error(`não consegui avisar: ${error.message}`)
      return `aviso para ${recipients.length} ${recipients.length === 1 ? 'pessoa' : 'pessoas'}`
    }

    default:
      return `unknown step: ${step.step_type}`
  }
}

/** Send an approved template (API oficial) to the run's contact; its Meta id. */
async function sendTemplate(cfg: SendTemplateStepConfig, args: ExecuteArgs): Promise<string> {
  if (!args.contactId) throw new Error('Enviar modelo precisa de um contato')
  if (!cfg.template_name) throw new Error('Enviar modelo precisa do nome do modelo')
  const conversationId = await resolveConversationId(args)
  // Meta templates use positional {{1}}, {{2}}, … placeholders, so
  // we MUST emit params in strict numeric order. Lexicographic sort
  // of "1", "2", …, "10" yields "1", "10", "2", … which silently
  // scrambles every template with ≥10 variables.
  const params = cfg.variables
    ? Object.keys(cfg.variables)
        .sort((a, b) => {
          const na = Number(a)
          const nb = Number(b)
          const aNum = Number.isFinite(na)
          const bNum = Number.isFinite(nb)
          if (aNum && bNum) return na - nb
          if (aNum) return -1
          if (bNum) return 1
          return a.localeCompare(b)
        })
        .map((k) => String(cfg.variables![k]))
    : []
  const { whatsapp_message_id } = await engineSendTemplate({
    accountId: args.automation.account_id,
    userId: args.automation.user_id,
    conversationId,
    contactId: args.contactId,
    templateName: cfg.template_name,
    language: cfg.language,
    params,
  })
  return whatsapp_message_id
}

/** Of these user ids, the ones on this CRM's team. */
async function membersAmong(accountId: string, userIds: string[]): Promise<string[]> {
  if (userIds.length === 0) return []
  const { data } = await supabaseAdmin()
    .from('account_members')
    .select('user_id')
    .eq('account_id', accountId)
    .in('user_id', userIds)
  return ((data ?? []) as { user_id: string }[]).map((r) => r.user_id)
}

/** The CRM's owner and admins. */
async function accountAdmins(accountId: string): Promise<string[]> {
  const { data } = await supabaseAdmin()
    .from('account_members')
    .select('user_id, role')
    .eq('account_id', accountId)
    .in('role', ['owner', 'admin'])
  return ((data ?? []) as { user_id: string }[]).map((r) => r.user_id)
}

async function accountOwner(accountId: string): Promise<string | null> {
  const { data } = await supabaseAdmin()
    .from('accounts')
    .select('owner_user_id')
    .eq('id', accountId)
    .maybeSingle()
  return ((data as { owner_user_id?: string | null } | null)?.owner_user_id as string | undefined) ?? null
}

/** Who has the run's conversation now, if anyone. */
async function conversationOwner(args: ExecuteArgs): Promise<string | null> {
  if (!args.contactId) return null
  let conversationId: string
  try {
    conversationId = await resolveConversationId(args)
  } catch {
    return null
  }
  const { data } = await supabaseAdmin()
    .from('conversations')
    .select('assigned_agent_id')
    .eq('id', conversationId)
    .eq('account_id', args.automation.account_id)
    .maybeSingle()
  return ((data as { assigned_agent_id?: string | null } | null)?.assigned_agent_id as string | undefined) ?? null
}

// ------------------------------------------------------------
// Helpers
// ------------------------------------------------------------

/**
 * Pick the conversation a send-type step should use. Prefer the id the
 * webhook handed us (it's the one that just got the inbound message);
 * fall back to the contact's conversation for resumed/wait paths and
 * manual engine POSTs. Throws if none exists — send steps have
 * no meaningful target without a conversation.
 */
async function resolveConversationId(args: ExecuteArgs): Promise<string> {
  const fromCtx = args.context.conversation_id
  if (fromCtx) return fromCtx
  if (!args.contactId) throw new Error('não consegui achar a conversa: sem contato')
  // WhatsApp first (the automations write there), then the most recent.
  const { data, error } = await supabaseAdmin()
    .from('conversations')
    .select('id, channel')
    .eq('account_id', args.automation.account_id)
    .eq('contact_id', args.contactId)
    .order('last_message_at', { ascending: false, nullsFirst: false })
    .limit(5)
  if (error) throw new Error(`falha ao buscar a conversa: ${error.message}`)
  const rows = (data ?? []) as { id: string; channel?: string | null }[]
  const pick = rows.find((r) => (r.channel ?? 'whatsapp') === 'whatsapp') ?? rows[0]
  if (!pick?.id) throw new Error('o contato não tem conversa')
  // Kept for the run's next steps (and its resume, through the context).
  args.context.conversation_id = pick.id
  return pick.id
}

export function triggerMatches(automation: Automation, ctx: AutomationContext | undefined): boolean {
  if (automation.trigger_type === 'keyword_match') {
    const cfg = automation.trigger_config as KeywordMatchTriggerConfig
    if (!cfg?.keywords || cfg.keywords.length === 0) return false
    const text = (ctx?.message_text ?? '').toString()
    if (!text) return false
    const haystack = cfg.case_sensitive ? text : text.toLowerCase()
    return cfg.keywords.some((raw) => {
      const k = cfg.case_sensitive ? raw : raw.toLowerCase()
      return cfg.match_type === 'exact' ? haystack === k : haystack.includes(k)
    })
  }

  // Match on the tapped button / list-row id (exact). Lets multi-step
  // menus be chained: automation A sends buttons, automation B fires on
  // the reply id and sends the next step.
  if (automation.trigger_type === 'interactive_reply') {
    const cfg = automation.trigger_config as InteractiveReplyTriggerConfig
    const replyId = ctx?.interactive_reply_id
    if (!replyId || !Array.isArray(cfg?.reply_ids) || cfg.reply_ids.length === 0) {
      return false
    }
    return cfg.reply_ids.includes(replyId)
  }

  // A received lead: origin, route and tag filters (all must match).
  if (automation.trigger_type === 'lead_received') {
    return leadMatchesTrigger(automation.trigger_config, ctx?.lead)
  }

  // Events from the database (093): an empty filter matches any.
  const cfg = (automation.trigger_config ?? {}) as Record<string, unknown>
  const same = (key: string, value: unknown) => {
    const want = typeof cfg[key] === 'string' ? (cfg[key] as string) : ''
    return !want || want === value
  }
  switch (automation.trigger_type) {
    case 'tag_added':
      // Before 093 nothing fired it; an automation without a tag never matches.
      return typeof cfg.tag_id === 'string' && !!cfg.tag_id && cfg.tag_id === ctx?.tag_id
    case 'deal_stage_entered':
      return !!cfg.stage_id && same('stage_id', ctx?.stage_id) && same('pipeline_id', ctx?.pipeline_id)
    case 'deal_won':
    case 'deal_lost':
      return same('pipeline_id', ctx?.pipeline_id)
    case 'appointment_booked':
    case 'appointment_no_show':
      return same('calendar_id', ctx?.calendar_id)
    default:
      return true
  }
}

async function evaluateCondition(cfg: ConditionStepConfig, args: ExecuteArgs): Promise<boolean> {
  const db = supabaseAdmin()
  switch (cfg.subject) {
    case 'tag_presence': {
      if (!args.contactId || !cfg.operand) return false
      // contact_tags has no account_id column (its RLS keys off the parent
      // contact), so tenant scoping here relies on the contact-ownership
      // guard in runAutomationsForTrigger.
      const { count } = await db
        .from('contact_tags')
        .select('id', { count: 'exact', head: true })
        .eq('contact_id', args.contactId)
        .eq('tag_id', cfg.operand)
      return (count ?? 0) > 0
    }
    case 'contact_field': {
      if (!args.contactId || !cfg.operand) return false
      // Scope to the account so the condition can't be turned into a
      // cross-tenant read oracle via the service-role client.
      const { data } = await db
        .from('contacts')
        .select(cfg.operand)
        .eq('id', args.contactId)
        .eq('account_id', args.automation.account_id)
        .maybeSingle()
      const v = (data as Record<string, unknown> | null)?.[cfg.operand]
      return v != null && String(v) === String(cfg.value ?? '')
    }
    case 'message_content': {
      const text = (args.context.message_text ?? '').toString()
      return text.toLowerCase().includes((cfg.value ?? '').toLowerCase())
    }
    case 'time_of_day': {
      // operand form "HH:mm-HH:mm" — true if now is within that window
      // (supports over-midnight ranges like "18:00-09:00"), on the
      // company's clock: the server's runs in UTC.
      const { timezone } = await loadCompanyHours(db, args.automation.account_id)
      return inClockWindow(cfg.operand, timezone, new Date())
    }
    case 'business_hours': {
      // operand "closed" | "open", against the hours the company gave
      // in the welcome (account_setup, 084).
      const { hours, timezone } = await loadCompanyHours(db, args.automation.account_id)
      return matchesBusinessHours(cfg.operand, hours, timezone, new Date())
    }
    case 'customer_replied':
    case 'team_replied': {
      // Since this run started (its log). operand "no" asks the opposite.
      if (!args.contactId || !args.logId) return false
      const since = await runStartedAt(args.logId)
      if (!since) return false
      const wrote = await contactWroteSince(
        args.automation.account_id,
        args.contactId,
        since,
        cfg.subject === 'customer_replied' ? 'customer' : 'agent',
      )
      return cfg.operand === 'no' ? !wrote : wrote
    }
    default:
      return false
  }
}

function waitMs(cfg: WaitStepConfig): number {
  const unitMs = cfg.unit === 'days' ? 86_400_000 : cfg.unit === 'hours' ? 3_600_000 : 60_000
  return Math.max(1_000, cfg.amount * unitMs)
}

/**
 * Fill `{{ message.text }}`, `{{ vars.* }}`, `{{ contato.* }}` and
 * `{{ campo.* }}` (lib/automations/variables.ts). The contact is read
 * only when the text uses it, and fresh each time: an earlier step may
 * have just filled a field.
 */
async function interpolate(
  s: string,
  args: ExecuteArgs,
  options: { closeGaps?: boolean } = {},
): Promise<string> {
  let contact: Record<string, string> = {}
  if (args.contactId && usesContactVariables(s)) {
    try {
      const profile = await loadContactProfile(
        supabaseAdmin(),
        args.automation.account_id,
        args.contactId,
      )
      contact = contactVariables(profile)
    } catch (err) {
      console.error('[automations] could not read the contact for variables:', err)
    }
  }
  return renderTemplate(
    s,
    { messageText: String(args.context.message_text ?? ''), vars: args.context.vars, contact },
    options,
  )
}

async function appendResults(
  logId: string | null,
  newItems: AutomationLogStepResult[],
  status: 'success' | 'partial' | 'failed' | null,
  errorMessage: string | null,
) {
  if (!logId) return
  const db = supabaseAdmin()
  const { data: existing } = await db
    .from('automation_logs')
    .select('steps_executed, status')
    .eq('id', logId)
    .single()
  const merged = [
    ...((existing?.steps_executed as AutomationLogStepResult[] | undefined) ?? []),
    ...newItems,
  ]
  const update: Record<string, unknown> = { steps_executed: merged }
  // Only overwrite status on the outermost scope — nested branches pass null.
  if (status !== null) {
    update.status = status
  }
  if (errorMessage) update.error_message = errorMessage
  await db.from('automation_logs').update(update).eq('id', logId)
}

async function finalizeLog(
  logId: string | null,
  status: 'success' | 'partial' | 'failed',
  errorMessage: string | null,
) {
  if (!logId) return
  await supabaseAdmin()
    .from('automation_logs')
    .update({ status, error_message: errorMessage })
    .eq('id', logId)
}

async function markPending(id: string, status: 'done' | 'failed') {
  await supabaseAdmin()
    .from('automation_pending_executions')
    .update({ status })
    .eq('id', id)
}

/**
 * Where an "Atribuir conversa" step sends the conversation:
 *   round_robin — the CRM-wide rotation (076): online first, fair turns;
 *   specific    — one person;
 *   team        — a setor, whose own rule picks the person (077).
 * Null when the step is missing what its mode needs.
 */
export function assignTarget(cfg: AssignConversationStepConfig | null | undefined): TransferTarget | null {
  const mode = cfg?.mode ?? 'round_robin'
  if (mode === 'specific') {
    return cfg?.agent_id ? { kind: 'pessoa', userId: cfg.agent_id } : null
  }
  if (mode === 'team') {
    return cfg?.team_id ? { kind: 'setor', teamId: cfg.team_id } : null
  }
  return { kind: 'rodizio' }
}
