import type { SupabaseClient } from '@supabase/supabase-js'

import { isMissingTable } from '@/lib/auth/account-context'
import { preview } from '@/lib/agents/runtime'
import { sendChannelText } from '@/lib/channels/send-text'
import { TYPING_REFRESH_MS, type ShowTyping } from '@/lib/channels/typing'
import type { Agent } from '@/lib/agents/types'
import type { AiConfig } from './types'
import { describeReplyFailure } from './reply-failure'
import { IaDesligadaError } from './ia-desligada'
import { typingMs } from './reply-parts'

// ============================================================
// AI replies on their way (090, Fases 3 e 4).
//
// One `ai_pending_replies` row follows each reply:
//
//   writing  → the model is thinking ("Vendas está escrevendo…")
//   waiting  → the text is ready and goes at `send_at`; a person can
//              still cancel it, or take the conversation
//   sending  → claimed by whoever sends it (the AI's own call, or the
//              scheduler when that call was cut short)
//   sent | cancelled | replaced | dropped | failed
//
// A newer customer message replaces the reply still writing or
// waiting: the new one is written with everything they said, so three
// quick messages get one answer, not three.
//
// The inbox reads the row in real time; only the server writes it.
// Nothing here throws on the bookkeeping: a failed write must never
// cost the customer their reply.
// ============================================================

export type PendingStatus =
  | 'writing'
  | 'waiting'
  | 'sending'
  | 'sent'
  | 'cancelled'
  | 'replaced'
  | 'dropped'
  | 'failed'

/** Why a reply did not go, as stored in `cancel_reason`. */
export type PendingStopReason =
  | 'nova_mensagem' // a newer customer message replaced it
  | 'pessoa' // someone hit Cancelar
  | 'assumir' // someone hit Assumir
  | 'pessoa_respondeu' // someone answered meanwhile
  | 'pessoa_assumiu' // someone took the conversation meanwhile
  | 'ia_pausada' // the AI was paused on the conversation meanwhile
  | 'limite' // the reply cap or the anti-loop rule stopped it
  | 'passou_para_pessoa' // the model handed off instead
  | 'passou_para_agente' // the agent passed the thread to another agent (107)
  | 'interrompido' // the server call ended before it finished
  | 'nada_a_responder' // the agent decided nothing needed an answer (101)

export interface DeliverySettings {
  splitReplies: boolean
  delaySeconds: number
  showTyping: boolean
}

/** The agent's way of replying, or the single assistant's. */
export function deliveryFor(config: AiConfig, agent: Agent | null): DeliverySettings {
  const src = agent ?? config
  return {
    splitReplies: src.splitReplies,
    delaySeconds: Math.max(0, Math.min(30, Math.round(src.replyDelaySeconds || 0))),
    showTyping: src.showTyping,
  }
}

export interface OpenPendingArgs {
  accountId: string
  conversationId: string
  contactId: string
  agentId: string | null
  agentName: string | null
  senderUserId: string
  runId: string | null
}

/**
 * Open a reply ("escrevendo…"), replacing the ones still writing or
 * waiting on this conversation. Returns its id, or null on a database
 * without 090 (the reply then goes straight out, as before).
 */
export async function openPendingReply(
  db: SupabaseClient,
  args: OpenPendingArgs,
): Promise<string | null> {
  try {
    const replaced = await db
      .from('ai_pending_replies')
      .update({ status: 'replaced', cancel_reason: 'nova_mensagem' })
      .eq('conversation_id', args.conversationId)
      .in('status', ['writing', 'waiting'])
      .select('run_id')
    if (replaced.error) {
      if (!isMissingTable(replaced.error)) {
        console.error('[pending replies] could not replace older replies:', replaced.error)
      }
      return null
    }
    // Their runs end here too, in case their call is gone; one still
    // alive closes its own the same way when it wakes up.
    for (const row of (replaced.data ?? []) as { run_id: string | null }[]) {
      await closeRunById(db, row.run_id, { status: 'skipped', reason: 'replaced_by_newer_message' })
    }
    const { data, error } = await db
      .from('ai_pending_replies')
      .insert({
        account_id: args.accountId,
        conversation_id: args.conversationId,
        contact_id: args.contactId,
        agent_id: args.agentId,
        agent_name: args.agentName,
        sender_user_id: args.senderUserId,
        run_id: args.runId,
        status: 'writing',
      })
      .select('id')
      .single()
    if (error) {
      console.error('[pending replies] could not open a reply:', error)
      return null
    }
    return (data as { id: string }).id
  } catch (err) {
    console.error('[pending replies] could not open a reply:', err)
    return null
  }
}

/**
 * Hold the written reply until `sendAt`. False when it is no longer
 * writing (replaced or cancelled meanwhile): it must not go.
 */
export async function holdPendingReply(
  db: SupabaseClient,
  id: string,
  parts: string[],
  sendAt: Date,
): Promise<boolean> {
  const { data, error } = await db
    .from('ai_pending_replies')
    .update({ status: 'waiting', parts, send_at: sendAt.toISOString() })
    .eq('id', id)
    .eq('status', 'writing')
    .select('id')
  if (error) {
    console.error('[pending replies] could not hold a reply:', error)
    // Bookkeeping failed, not the reply: let it go now.
    return true
  }
  return Array.isArray(data) && data.length > 0
}

/**
 * Take a reply to send it (writing/waiting → sending). Only one taker
 * wins, so the AI's own call and the scheduler never both send.
 * `ok: false` carries why it may not go.
 */
export async function claimPendingReply(
  db: SupabaseClient,
  id: string,
): Promise<
  | { ok: true }
  | { ok: false; status: PendingStatus | null; reason: string | null; by: string | null }
> {
  const { data, error } = await db
    .from('ai_pending_replies')
    .update({ status: 'sending' })
    .eq('id', id)
    .in('status', ['writing', 'waiting'])
    .select('id')
  if (error) {
    console.error('[pending replies] could not claim a reply:', error)
    return { ok: true }
  }
  if (Array.isArray(data) && data.length > 0) return { ok: true }
  const { data: row } = await db
    .from('ai_pending_replies')
    .select('status, cancel_reason, cancelled_by')
    .eq('id', id)
    .maybeSingle()
  const r = row as {
    status?: PendingStatus
    cancel_reason?: string | null
    cancelled_by?: string | null
  } | null
  return {
    ok: false,
    status: r?.status ?? null,
    reason: r?.cancel_reason ?? null,
    by: r?.cancelled_by ?? null,
  }
}

/** Close a reply. Best-effort. */
export async function closePendingReply(
  db: SupabaseClient,
  id: string | null,
  status: Extract<PendingStatus, 'sent' | 'dropped' | 'failed' | 'cancelled'>,
  extra: { parts?: string[]; reason?: PendingStopReason; error?: string } = {},
): Promise<void> {
  if (!id) return
  try {
    const patch: Record<string, unknown> = { status }
    if (extra.parts) patch.parts = extra.parts
    if (extra.reason) patch.cancel_reason = extra.reason
    if (extra.error) patch.error = extra.error.slice(0, 500)
    if (status === 'sent') patch.sent_at = new Date().toISOString()
    const { error } = await db
      .from('ai_pending_replies')
      .update(patch)
      .eq('id', id)
      .in('status', ['writing', 'waiting', 'sending'])
    if (error) throw error
  } catch (err) {
    console.error('[pending replies] could not close a reply:', err)
  }
}

/**
 * Whether a held reply should still go: not when a person took the
 * conversation, paused the AI on it, or answered the customer after
 * the reply started. Returns the reason to stop, or null to go.
 */
export async function reasonToStop(
  db: SupabaseClient,
  conversationId: string,
  since: string,
): Promise<PendingStopReason | null> {
  const { data: conv } = await db
    .from('conversations')
    .select('assigned_agent_id, ai_autoreply_disabled')
    .eq('id', conversationId)
    .maybeSingle()
  const c = conv as { assigned_agent_id?: string | null; ai_autoreply_disabled?: boolean } | null
  if (c?.assigned_agent_id) return 'pessoa_assumiu'
  if (c?.ai_autoreply_disabled) return 'ia_pausada'
  const { data: answered } = await db
    .from('messages')
    .select('id')
    .eq('conversation_id', conversationId)
    .eq('sender_type', 'agent')
    .gt('created_at', since)
    .limit(1)
  if (Array.isArray(answered) && answered.length > 0) return 'pessoa_respondeu'
  return null
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))

/** Wait `ms`, keeping "digitando…" up on the way when there is one. */
export async function waitTyping(typing: ShowTyping | null, ms: number): Promise<void> {
  let left = ms
  while (left > 0) {
    const step = Math.min(left, TYPING_REFRESH_MS)
    // Never awaited: a slow gateway must not stretch the wait.
    if (typing) void typing(step)
    await sleep(step)
    left -= step
  }
}

/**
 * Send the parts of a reply one after the other, with a typing pause
 * before each one after the first. Throws on the first failed send
 * (what went before stays sent).
 */
export async function sendParts(args: {
  accountId: string
  userId: string
  conversationId: string
  contactId: string
  parts: string[]
  typing: ShowTyping | null
  /** Off for the scheduler's leftovers: they are late already. */
  pauses?: boolean
  /** The agent that wrote it, for the inbox's AI badge (108). */
  agentName?: string | null
}): Promise<void> {
  const { parts, typing, pauses = true } = args
  for (let i = 0; i < parts.length; i++) {
    if (i > 0) await waitTyping(typing, pauses ? typingMs(parts[i]) : 800)
    await sendChannelText({
      accountId: args.accountId,
      userId: args.userId,
      conversationId: args.conversationId,
      contactId: args.contactId,
      text: parts[i],
      aiGenerated: true,
      aiAgentName: args.agentName,
    })
  }
}

/** The run in the monitor, closed by id (the cancel route, the scheduler). */
export async function closeRunById(
  db: SupabaseClient,
  runId: string | null,
  args: { status: 'replied' | 'skipped' | 'failed'; reason?: string | null; output?: string | null },
): Promise<void> {
  if (!runId) return
  try {
    const { error } = await db
      .from('agent_runs')
      .update({
        status: args.status,
        reason: args.reason ?? null,
        output_preview: preview(args.output),
        finished_at: new Date().toISOString(),
      })
      .eq('id', runId)
      .eq('status', 'running')
    if (error) throw error
  } catch (err) {
    console.error('[pending replies] could not close the run:', err)
  }
}

/** How the monitor names a reply that did not go. */
export function runReasonFor(reason: string | null | undefined): string {
  switch (reason) {
    case 'nova_mensagem':
      return 'replaced_by_newer_message'
    case 'pessoa':
      return 'cancelled_by_person'
    case 'assumir':
      return 'taken_over_by_person'
    case 'pessoa_respondeu':
    case 'pessoa_assumiu':
      return 'human_assigned'
    case 'ia_pausada':
      return 'handed_off'
    default:
      return reason || 'cancelled'
  }
}

/**
 * The monitor's reason for a reply that did not go, with the person
 * who stopped it when there is one ("cancelled_by_person: Ana").
 */
export async function describeStop(
  db: SupabaseClient,
  reason: string | null | undefined,
  byUserId: string | null | undefined,
): Promise<string> {
  const code = runReasonFor(reason)
  if (!byUserId) return code
  try {
    const { data } = await db
      .from('profiles')
      .select('full_name, email')
      .eq('id', byUserId)
      .maybeSingle()
    const p = data as { full_name?: string | null; email?: string | null } | null
    const who = p?.full_name?.trim() || p?.email || null
    return who ? `${code}: ${who}` : code
  } catch {
    return code
  }
}

// ------------------------------------------------------------
// The scheduler's sweep
// ------------------------------------------------------------

/** A waiting reply its own call should have sent by now. */
const LATE_AFTER_MS = 30_000
/** A reply still writing or sending this long is not coming back. */
const STUCK_AFTER_MS = 5 * 60_000

interface LateRow {
  id: string
  account_id: string
  conversation_id: string
  contact_id: string | null
  agent_id: string | null
  agent_name?: string | null
  sender_user_id: string | null
  run_id: string | null
  parts: string[] | null
  created_at: string
}

type ClaimFn = (
  db: SupabaseClient,
  conversationId: string,
  maxReplies: number | null,
) => Promise<{ claim: 'ok' | 'cap' | 'loop' | 'missing'; error: unknown }>

/**
 * Send what an AI call left waiting when it was cut short, and close
 * what will never finish. Run from the automations cron; never throws.
 * `claim` is the auto-reply's own reply claim (cap + anti-loop).
 */
export async function sweepPendingReplies(
  db: SupabaseClient,
  claim: ClaimFn,
  opts: { now?: Date; limit?: number } = {},
): Promise<{ sent: number; dropped: number; failed: number }> {
  const out = { sent: 0, dropped: 0, failed: 0 }
  const now = opts.now ?? new Date()
  try {
    const stuckBefore = new Date(now.getTime() - STUCK_AFTER_MS).toISOString()
    // Thinking or sending for five minutes: the call died. A half-sent
    // reply is not sent again (the customer may have part of it).
    const { data: stuck, error: stuckErr } = await db
      .from('ai_pending_replies')
      .update({ status: 'failed', cancel_reason: 'interrompido' })
      .in('status', ['writing', 'sending'])
      .lt('updated_at', stuckBefore)
      .select('id, run_id')
    if (stuckErr) {
      if (!isMissingTable(stuckErr)) console.error('[pending replies] sweep failed:', stuckErr)
      return out
    }
    for (const row of (stuck ?? []) as { id: string; run_id: string | null }[]) {
      out.failed++
      await closeRunById(db, row.run_id, { status: 'failed', reason: 'interrupted' })
    }

    const { data: late } = await db
      .from('ai_pending_replies')
      .select('id, account_id, conversation_id, contact_id, agent_id, agent_name, sender_user_id, run_id, parts, created_at')
      .eq('status', 'waiting')
      .lt('send_at', new Date(now.getTime() - LATE_AFTER_MS).toISOString())
      .order('send_at', { ascending: true })
      .limit(opts.limit ?? 20)

    for (const row of (late ?? []) as LateRow[]) {
      const taken = await claimPendingReply(db, row.id)
      if (!taken.ok) continue
      const parts = (row.parts ?? []).filter((p) => p.trim())
      if (parts.length === 0 || !row.contact_id || !row.sender_user_id) {
        await closePendingReply(db, row.id, 'dropped')
        await closeRunById(db, row.run_id, { status: 'skipped', reason: 'interrupted' })
        out.dropped++
        continue
      }
      const stop = await reasonToStop(db, row.conversation_id, row.created_at)
      if (stop) {
        await closePendingReply(db, row.id, 'dropped', { reason: stop })
        await closeRunById(db, row.run_id, { status: 'skipped', reason: runReasonFor(stop) })
        out.dropped++
        continue
      }
      // The same budget as a reply sent on time.
      const maxReplies = await capFor(db, row)
      const claimed = await claim(db, row.conversation_id, maxReplies)
      if (claimed.error || claimed.claim !== 'ok') {
        await closePendingReply(db, row.id, 'dropped', { reason: 'limite' })
        await closeRunById(db, row.run_id, {
          status: 'skipped',
          reason: claimed.claim === 'loop' ? 'reply_loop_detected' : 'reply_cap_reached',
        })
        out.dropped++
        continue
      }
      try {
        await sendParts({
          accountId: row.account_id,
          userId: row.sender_user_id,
          conversationId: row.conversation_id,
          contactId: row.contact_id,
          parts,
          typing: null,
          pauses: false,
          agentName: row.agent_name ?? null,
        })
        await closePendingReply(db, row.id, 'sent', { parts })
        if (row.agent_id) {
          await db.from('conversations').update({ agent_id: row.agent_id }).eq('id', row.conversation_id)
        }
        await closeRunById(db, row.run_id, { status: 'replied', output: parts.join('\n\n') })
        out.sent++
      } catch (err) {
        if (err instanceof IaDesligadaError) {
          // Switched off while it waited: it never goes.
          await closePendingReply(db, row.id, 'dropped', { reason: 'ia_pausada' })
          await closeRunById(db, row.run_id, { status: 'skipped', reason: 'ia_desligada' })
          out.dropped++
          continue
        }
        const reason = describeReplyFailure(err)
        await closePendingReply(db, row.id, 'failed', { error: reason })
        await closeRunById(db, row.run_id, { status: 'failed', reason })
        out.failed++
      }
    }
  } catch (err) {
    console.error('[pending replies] sweep failed:', err)
  }
  return out
}

/** The reply cap that applies to a late reply: its agent's, or the CRM's. */
async function capFor(db: SupabaseClient, row: LateRow): Promise<number | null> {
  if (row.agent_id) {
    const { data } = await db
      .from('agents')
      .select('max_replies_per_conversation')
      .eq('id', row.agent_id)
      .maybeSingle()
    return (data as { max_replies_per_conversation?: number | null } | null)?.max_replies_per_conversation ?? null
  }
  const { data } = await db
    .from('ai_configs')
    .select('auto_reply_max_per_conversation')
    .eq('account_id', row.account_id)
    .maybeSingle()
  return (data as { auto_reply_max_per_conversation?: number | null } | null)?.auto_reply_max_per_conversation ?? null
}
