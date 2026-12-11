import { NextResponse } from 'next/server'
import { supabaseAdmin } from '@/lib/automations/admin-client'
import { resumePendingExecution } from '@/lib/automations/engine'
import type { AutomationContext } from '@/lib/automations/engine'
import { emitTaskReminders } from '@/lib/tasks/reminders'
import { emitSnoozeReturns } from '@/lib/inbox/adiadas'
import { transcribePending } from '@/lib/ai/transcricao'
import { processScheduledMessages } from '@/lib/scheduled/messages'
import { processCalendarNotifications } from '@/lib/agenda/messages'
import { extendCalendarSeries } from '@/lib/agenda/series'
import { refreshGoogleBusy } from '@/lib/agenda/google-busy'
import { processGoogleCalendarSync } from '@/lib/agenda/google-sync'
import { resolvePublicOrigin } from '@/lib/http/base-url'
import { sweepQuizVisits } from '@/lib/quiz/sweep'
import { applyProspectingBrakes } from '@/lib/bulk/prospect-brake'
import { runPendingExtractions } from '@/lib/extractor/run'
import { cleanUpUnusedResults } from '@/lib/extractor/store'
import { processRoutines } from '@/lib/assistente/routines'
import { processarAtendimento } from '@/lib/atendimento/chegada'
import { processarAvisosSemResposta } from '@/lib/atendimento/aviso-sem-resposta'
import { processarRadar } from '@/lib/radar'
import { processarCustos } from '@/lib/custos'
import { processarAgentes } from '@/lib/agents/motor'
import { sweepPendingReplies } from '@/lib/ai/pending-replies'
import { claimReply } from '@/lib/ai/auto-reply'
import { processAutomationEvents, processLookBackTriggers } from '@/lib/automations/scheduler'
import { scanSuggestions } from '@/lib/automations/suggestions'
import { processarFotosNoturnas } from '@/lib/fotos/noturno'
import { processarPedidosParados } from '@/lib/conectores/executar'

// Harpi's routines call the AI from here (one model call per step), so
// this tick may take longer than the bookkeeping above.
export const maxDuration = 60

/**
 * Time the routines may use, counted from the start of the request.
 * Kept under the 30 s an external pinger (cron-job.org) waits, so the
 * job never shows as failed; a run that needs more continues next tick.
 */
const ROUTINES_DEADLINE_MS = 25_000
/**
 * The nightly catch-up of contact pictures (102), last: only between
 * 1h and 6h, a few per CRM per tick, still under the pinger's 30 s.
 */
const FOTOS_DEADLINE_MS = 28_000
/** "Cliente sem resposta" (099): the bell and the WhatsApp notices. */
const WAIT_ALERTS_BUDGET_MS = 6_000
/** The Radar's share of the tick (the rest is the routines'). */
const RADAR_BUDGET_MS = 8_000
/**
 * The lead extractor's share: no new slice starts after it (the one
 * running finishes); the jobs left go on next tick.
 */
const EXTRACTOR_BUDGET_MS = 5_000
/**
 * Costs (lote B): the dollar, Meta's cost report and the budgets,
 * counted from the start of the request. Mostly nothing is due.
 */
const CUSTOS_DEADLINE_MS = 12_000
/**
 * The automations' events and look-back triggers (093), counted from
 * the start of the request: after the waits that came due, before the
 * agents.
 */
const AUTOMATIONS_DEADLINE_MS = 16_000
/**
 * The AI agents' engine (rounds + work queue), counted from the start
 * of the request. Before the routines: agents talk to customers, the
 * routines only report to the team. What doesn't fit runs next tick.
 */
const AGENTS_DEADLINE_MS = 22_000

/**
 * Drain due `automation_pending_executions` rows. Meant to be hit
 * on a schedule (Vercel Cron / external pinger) — requires a shared
 * secret via the `x-cron-secret` header to match
 * `AUTOMATION_CRON_SECRET`.
 *
 * The claim step (status = 'running') serves as a simple lock so
 * overlapping invocations don't double-process rows. Best-effort
 * only; expensive SELECT ... FOR UPDATE is avoided in favor of a
 * two-step UPDATE-by-id.
 *
 * The same tick also sends the reminders of tasks that came due
 * (migration 060, src/lib/tasks/reminders.ts) and the messages
 * scheduled for contacts (migration 064, src/lib/scheduled/messages.ts),
 * and the agenda's confirmations and reminders (migration 067,
 * src/lib/agenda/messages.ts), and keeps the agenda and Google Agenda
 * in step both ways (migrations 069 and 071, src/lib/agenda/google-sync.ts
 * and google-busy.ts), and sends the quiz visits that left a contact
 * and stopped as partial leads (migration 072, src/lib/quiz/sweep.ts),
 * so they need no scheduler job of their own.
 * They run first and never throw: nothing about them can hold the
 * automations back.
 */
export async function GET(request: Request) {
  const expected = process.env.AUTOMATION_CRON_SECRET
  if (!expected) {
    return NextResponse.json({ error: 'agendador não configurado' }, { status: 503 })
  }
  const supplied = request.headers.get('x-cron-secret')
  if (supplied !== expected) {
    return NextResponse.json({ error: 'Não autorizado' }, { status: 401 })
  }

  const startedAt = Date.now()
  const admin = supabaseAdmin()
  const task_reminders = await emitTaskReminders(admin)
  // Prospecting sends that tripped the brake stop before anything goes (073).
  const prospect_brakes = await applyProspectingBrakes(admin)
  // Conversations someone snoozed whose time came (095).
  const snooze_returns = await emitSnoozeReturns(admin)
  const scheduled_messages = await processScheduledMessages(admin)
  const agenda_messages = await processCalendarNotifications(admin)
  // Repeating appointments (089) keep their next 12 weeks on the agenda.
  const agenda_series = await extendCalendarSeries(admin)
  const google_agenda = await processGoogleCalendarSync(admin, {
    crmUrl: resolvePublicOrigin(request, 'automations cron'),
  })
  // And what is in Google back into the CRM (071).
  const google_busy = await refreshGoogleBusy(admin)
  // Quiz visits that left a contact and stopped, and leads to retry (072).
  const quiz_visits = await sweepQuizVisits(admin)
  // AI replies whose own call was cut short while they waited (090).
  const ai_replies = await sweepPendingReplies(admin, claimReply)
  // System lookups an agent asked for whose own call never came or
  // never answered (103): start or answer them, each in its own call.
  const conectores = await processarPedidosParados(admin, {
    origin: resolvePublicOrigin(request, 'automations cron'),
  })
  // Received audio as text, in CRMs that turned it on (095).
  const transcriptions = await transcribePending(admin).catch((err) => {
    console.error('[cron] transcriptions failed:', err)
    return null
  })
  // Lead extractions nobody is watching, and old unused results (073).
  const lead_extractions = await runPendingExtractions(admin, { deadline: Date.now() + EXTRACTOR_BUDGET_MS })
  const extractor_cleanup = await cleanUpUnusedResults(admin)
  // Setor deadlines and queues (078): warn or pass on what is late,
  // hand queued conversations to whoever of the setor came online.
  const atendimento = await processarAtendimento(admin).catch((err) => {
    console.error('[cron] atendimento failed:', err)
    return { alerted: 0, moved: 0 }
  })
  // The Radar (079+): the daily ledger, anomalies, chances, the weekly
  // digest. Its own slice of the tick; what does not fit runs next time.
  // Customers waiting past their CRM's "sem resposta" rule (099): the
  // bell, and WhatsApp from the CRM's own number to who has to answer.
  const sem_resposta = await processarAvisosSemResposta(admin, {
    site: resolvePublicOrigin(request, 'automations cron'),
    deadline: Date.now() + WAIT_ALERTS_BUDGET_MS,
  }).catch((err) => {
    console.error('[cron] sem resposta failed:', err)
    return null
  })
  const radar = await processarRadar(admin, { deadline: Date.now() + RADAR_BUDGET_MS }).catch((err) => {
    console.error('[cron] radar failed:', err)
    return null
  })

  const custos = await processarCustos(admin, { deadline: startedAt + CUSTOS_DEADLINE_MS })

  const { data: due, error } = await admin
    .from('automation_pending_executions')
    .select('*')
    .eq('status', 'pending')
    .lte('run_at', new Date().toISOString())
    .order('run_at', { ascending: true })
    .limit(50)

  if (error) return NextResponse.json({ error: error.message }, { status: 500 })

  let processed = 0
  for (const row of due ?? []) {
    const { data: claim } = await admin
      .from('automation_pending_executions')
      .update({ status: 'running' })
      .eq('id', row.id)
      .eq('status', 'pending')
      .select('id')
      .maybeSingle()
    if (!claim) continue

    await resumePendingExecution({
      id: row.id as string,
      automation_id: row.automation_id as string,
      // account_id is NOT NULL on automation_pending_executions
      // post-017; the engine uses it for tenant-scoped lookups.
      account_id: row.account_id as string,
      user_id: row.user_id as string,
      contact_id: (row.contact_id as string | null) ?? null,
      log_id: (row.log_id as string | null) ?? null,
      parent_step_id: (row.parent_step_id as string | null) ?? null,
      branch: (row.branch as 'yes' | 'no' | null) ?? null,
      next_step_position: row.next_step_position as number,
      context: (row.context as AutomationContext) ?? {},
    })
    processed++
  }

  // What happened in the CRM (a tag, a deal, the agenda…) and what
  // went quiet, stood still or came due (093).
  const automationsDeadline = startedAt + AUTOMATIONS_DEADLINE_MS
  const automation_events = await processAutomationEvents(admin, { deadline: automationsDeadline }).catch((err) => {
    console.error('[cron] automation events failed:', err)
    return null
  })
  const automation_lookback = await processLookBackTriggers(admin, { deadline: automationsDeadline }).catch((err) => {
    console.error('[cron] automation look-back failed:', err)
    return null
  })
  // Once a week per CRM: what it could automate (A4).
  const automation_suggestions = await scanSuggestions(admin, { deadline: automationsDeadline }).catch((err) => {
    console.error('[cron] automation suggestions failed:', err)
    return null
  })

  const agentes = await processarAgentes(admin, { deadline: startedAt + AGENTS_DEADLINE_MS })
  const routines = await processRoutines(admin, { deadline: startedAt + ROUTINES_DEADLINE_MS })
  const fotos = await processarFotosNoturnas(admin, { deadline: startedAt + FOTOS_DEADLINE_MS })
  return NextResponse.json({ processed, automation_events, automation_lookback, automation_suggestions, task_reminders, prospect_brakes, snooze_returns, transcriptions, scheduled_messages, agenda_messages, agenda_series, google_agenda, google_busy, quiz_visits, ai_replies, lead_extractions, extractor_cleanup, atendimento, sem_resposta, radar, custos, agentes, routines, fotos, conectores })
}
