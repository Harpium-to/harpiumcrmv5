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
} from '@/types'
import { supabaseAdmin } from './admin-client'
import { engineSendText, engineSendTemplate, engineSendInteractive } from './meta-send'
import { validateInteractivePayload } from '@/lib/whatsapp/interactive'
import { isDeliverableUrl } from '@/lib/webhooks/ssrf'
import { contactOptedOut } from '@/lib/contacts/opt-out'
import { enqueueTask } from '@/lib/agents/tasks'
import { handoffInput, leadMatchesTrigger, type LeadEventContext } from '@/lib/leads/trigger'
import { contactVariables, loadContactProfile } from '@/lib/contacts/profile'
import { renderTemplate, usesContactVariables } from './variables'
import { transferirConversa, type TransferTarget } from '@/lib/atendimento/transferir'
import { loadCompanyHours } from '@/lib/setup/store'
import { inClockWindow, matchesBusinessHours } from './time-conditions'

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

    for (const automation of automations as Automation[]) {
      if (!triggerMatches(automation, input.context)) continue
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

  // A sequence set to stop when the customer replies (Fase 5): if they
  // wrote since the run started, it ends here instead of going on.
  if (await customerRepliedSinceStart(automation as Automation, pending)) {
    await markPending(pending.id, 'done')
    await finalizeLog(pending.log_id, 'partial', 'Parada: o cliente respondeu.')
    return
  }
  // A sequence also stops when the contact opted out meanwhile (066) —
  // and so does a lead nurture started by lead_received.
  if (
    ['manual', 'lead_received'].includes((automation as Automation).trigger_type) &&
    pending.contact_id &&
    (await contactOptedOut(db, (automation as Automation).account_id, pending.contact_id))
  ) {
    await markPending(pending.id, 'done')
    await finalizeLog(pending.log_id, 'partial', 'Parada: o contato pediu para não receber.')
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
    })
    await markPending(pending.id, 'done')
  } catch (err) {
    console.error('[automations] resume failed:', err)
    await markPending(pending.id, 'failed')
  }
}

/**
 * For a sequence with `stop_on_reply`: did the customer write since the
 * run started (its log's creation)? False for anything else, and when
 * it can't tell — a failed lookup never stops a run.
 */
export async function customerRepliedSinceStart(
  automation: Automation,
  pending: { contact_id: string | null; log_id: string | null },
): Promise<boolean> {
  const cfg = (automation.trigger_config ?? {}) as { stop_on_reply?: unknown }
  if (automation.trigger_type !== 'manual' || cfg.stop_on_reply !== true) return false
  if (!pending.contact_id || !pending.log_id) return false
  const db = supabaseAdmin()
  try {
    const { data: log } = await db
      .from('automation_logs')
      .select('created_at')
      .eq('id', pending.log_id)
      .maybeSingle()
    const since = (log as { created_at?: string } | null)?.created_at
    if (!since) return false
    const { data: convs } = await db
      .from('conversations')
      .select('id')
      .eq('account_id', automation.account_id)
      .eq('contact_id', pending.contact_id)
    const ids = ((convs ?? []) as { id: string }[]).map((c) => c.id)
    if (ids.length === 0) return false
    const { count } = await db
      .from('messages')
      .select('id', { count: 'exact', head: true })
      .in('conversation_id', ids)
      .eq('sender_type', 'customer')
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
}

async function executeStepsFrom(args: ExecuteArgs): Promise<void> {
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
    return
  }
  if (!steps || steps.length === 0) {
    if (args.parentStepId === null && args.logId) {
      await finalizeLog(args.logId, 'success', null)
    }
    return
  }

  const results: AutomationLogStepResult[] = []
  let status: 'success' | 'partial' | 'failed' = 'success'
  let errorMessage: string | null = null

  for (const step of steps as AutomationStep[]) {
    // `wait` is the suspension point: enqueue and stop processing this
    // scope. The cron endpoint will pick it up later.
    if (step.step_type === 'wait') {
      const cfg = step.step_config as WaitStepConfig
      const ms = waitMs(cfg)
      await db.from('automation_pending_executions').insert({
        automation_id: args.automation.id,
        // Tenancy: account_id required NOT NULL post-017.
        account_id: args.automation.account_id,
        user_id: args.automation.user_id,
        contact_id: args.contactId,
        log_id: args.logId,
        parent_step_id: args.parentStepId,
        branch: args.branch,
        next_step_position: step.position + 1,
        context: args.context,
        run_at: new Date(Date.now() + ms).toISOString(),
        status: 'pending',
      })
      results.push({
        step_id: step.id,
        step_type: step.step_type,
        status: 'success',
        detail: `aguardando ${cfg.amount} ${cfg.unit}`,
      })
      status = 'partial'
      await appendResults(args.logId, results, status, errorMessage)
      return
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
        // Recurse into the chosen branch at position 0 (children use their
        // own ordering within the branch scope).
        await executeStepsFrom({
          ...args,
          parentStepId: step.id,
          branch: taken ? 'yes' : 'no',
          startPosition: 0,
          logId: args.logId,
        })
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
      status = 'failed'
      errorMessage = msg
      break
    }
  }

  if (args.parentStepId === null) {
    await appendResults(args.logId, results, status, errorMessage)
  } else {
    // Nested branch — just append results; parent scope decides final status.
    await appendResults(args.logId, results, null, errorMessage)
  }
}

async function runStep(step: AutomationStep, args: ExecuteArgs): Promise<string> {
  const db = supabaseAdmin()

  switch (step.step_type) {
    case 'send_message': {
      const cfg = step.step_config as SendMessageStepConfig
      if (!args.contactId) throw new Error('Enviar mensagem precisa de um contato')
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
      return `template sent via Meta (${whatsapp_message_id})`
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

    default:
      return `unknown step: ${step.step_type}`
  }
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
  const { data, error } = await supabaseAdmin()
    .from('conversations')
    .select('id')
    .eq('account_id', args.automation.account_id)
    .eq('contact_id', args.contactId)
    .maybeSingle()
  if (error) throw new Error(`falha ao buscar a conversa: ${error.message}`)
  if (!data?.id) throw new Error('o contato não tem conversa')
  return data.id as string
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

  return true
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
