// ============================================================
// Telling the customer about their appointment (migration 067, Fase 2).
//
// Three messages, each turned on per agenda by an admin: a confirmation
// when an appointment is booked, a reminder some hours before it, and
// (089) a notice when it is moved — sent on its own ('auto') or, when
// the agenda asks first ('ask'), with the text the person approved
// (sendRescheduleNotice). Which ones are due is the database's call
// (claim_calendar_notifications); this module words them and sends
// them through the same send core as the inbox, so they leave by
// whichever WhatsApp the CRM uses.
//
// On the official API a plain text only goes inside the 24-hour
// window — which a reminder a day ahead has usually left. So an agenda
// can name an approved template for each message; when it does, and
// the CRM is on the official API, the template goes instead of the
// text. Its body takes, in order: first name, date, time, agenda.
//
// Runs from the scheduler that already runs the automations, and from
// /api/agenda/notify right after a booking so the confirmation does
// not wait for the next tick.
// ============================================================

import type { SupabaseClient } from '@supabase/supabase-js'

import { isMissingFunction } from '@/lib/auth/account-context'
import { resolveWhatsAppProvider } from '@/lib/channels/whatsapp-route'
import { resolveConversationByPhone } from '@/lib/whatsapp/resolve-conversation'
import { sendMessageToConversation } from '@/lib/whatsapp/send-message'

import {
  DEFAULT_CONFIRM_TEXT,
  DEFAULT_REMINDER_TEXT,
  DEFAULT_RESCHEDULE_TEXT,
  messageVars,
  renderMessage,
  withRepeat,
  type MessageVars,
} from './message-text'
import { describeSeries } from './recurrence'

export {
  DEFAULT_CONFIRM_TEXT,
  DEFAULT_REMINDER_TEXT,
  DEFAULT_RESCHEDULE_TEXT,
  MESSAGE_VARIABLES,
  messageVars,
  renderMessage,
  type MessageVars,
} from './message-text'

/** How many `{{n}}` a template's body has — Meta refuses a wrong count. */
export function countTemplateVariables(body: string | null | undefined): number {
  const found = new Set<string>()
  for (const match of (body ?? '').matchAll(/\{\{\s*(\d+)\s*\}\}/g)) found.add(match[1])
  return found.size
}

/** A template's body parameters: first name, date, time, agenda. */
export function templateParams(vars: MessageVars, count: number): string[] {
  // A template variable cannot be empty.
  return [vars.nome || 'cliente', vars.data, vars.hora, vars.agenda].slice(0, Math.max(0, count))
}

/** One row of claim_calendar_notifications(). */
export interface ClaimedNotification {
  event_id: string
  notification: 'confirmation' | 'reminder' | 'reschedule'
  account_id: string
  contact_id: string
  starts_at: string
  calendar_name: string
  timezone: string
  message_text: string | null
  template_name: string | null
  template_language: string | null
}

export interface NotifyDeps {
  send: typeof sendMessageToConversation
  /** Opens a conversation for a contact who never had one. */
  openConversation: (db: SupabaseClient, accountId: string, phone: string) => Promise<string>
  /** 'meta' for the official API; anything else has no templates. */
  resolveProvider: (db: SupabaseClient, accountId: string) => Promise<string | null>
}

const defaultDeps: NotifyDeps = {
  send: sendMessageToConversation,
  openConversation: async (db, accountId, phone) =>
    (await resolveConversationByPhone(db, accountId, phone)).conversationId,
  resolveProvider: resolveWhatsAppProvider,
}

const ERROR_COLUMN: Record<ClaimedNotification['notification'], string> = {
  confirmation: 'confirmation_error',
  reminder: 'reminder_error',
  reschedule: 'reschedule_notice_error',
}

const FALLBACK_TEXT: Record<ClaimedNotification['notification'], string> = {
  confirmation: DEFAULT_CONFIRM_TEXT,
  reminder: DEFAULT_REMINDER_TEXT,
  reschedule: DEFAULT_RESCHEDULE_TEXT,
}

/**
 * What a message needs beyond the claimed row (089): where a moved
 * appointment was, and how a repeating one repeats. Nothing on a
 * database without 089 — the read fails and the message goes as before.
 */
async function extraVars(
  db: SupabaseClient,
  row: ClaimedNotification,
): Promise<{ previousStartsAt: string | null; repeticao: string | null }> {
  const none = { previousStartsAt: null, repeticao: null }
  if (row.notification === 'reminder') return none
  const { data, error } = await db
    .from('calendar_events')
    .select('previous_starts_at, series_id')
    .eq('id', row.event_id)
    .maybeSingle()
  if (error || !data) return none
  const event = data as { previous_starts_at: string | null; series_id: string | null }
  let repeticao: string | null = null
  if (row.notification === 'confirmation' && event.series_id) {
    const { data: series } = await db
      .from('calendar_series')
      .select('freq, interval_count, weekdays, start_date, start_time')
      .eq('id', event.series_id)
      .maybeSingle()
    if (series) repeticao = describeSeries(series as Parameters<typeof describeSeries>[0])
  }
  return { previousStartsAt: event.previous_starts_at, repeticao }
}

async function fail(db: SupabaseClient, row: ClaimedNotification, reason: string) {
  const column = ERROR_COLUMN[row.notification]
  await db
    .from('calendar_events')
    .update({ [column]: reason.slice(0, 500) })
    .eq('id', row.event_id)
}

/** Send one claimed message. Never throws. */
async function processOne(
  db: SupabaseClient,
  row: ClaimedNotification,
  deps: NotifyDeps,
): Promise<'sent' | 'failed'> {
  try {
    const { data: contactRow } = await db
      .from('contacts')
      .select('name, phone')
      .eq('id', row.contact_id)
      .eq('account_id', row.account_id)
      .maybeSingle()
    const contact = contactRow as { name?: string | null; phone?: string | null } | null
    if (!contact?.phone) {
      await fail(db, row, 'O contato não tem telefone no CRM.')
      return 'failed'
    }

    const { data: convs } = await db
      .from('conversations')
      .select('id, last_message_at')
      .eq('account_id', row.account_id)
      .eq('contact_id', row.contact_id)
      .order('last_message_at', { ascending: false, nullsFirst: false })
    const conversationId =
      ((convs ?? []) as { id: string }[])[0]?.id ??
      (await deps.openConversation(db, row.account_id, contact.phone))

    const extra = await extraVars(db, row)
    const vars = messageVars({
      contactName: contact.name,
      calendarName: row.calendar_name,
      startsAt: row.starts_at,
      timezone: row.timezone,
      ...extra,
    })

    const useTemplate =
      !!row.template_name && (await deps.resolveProvider(db, row.account_id)) === 'meta'

    if (useTemplate) {
      const language = row.template_language || 'pt_BR'
      const { data: template } = await db
        .from('message_templates')
        .select('body_text')
        .eq('account_id', row.account_id)
        .eq('name', row.template_name)
        .eq('language', language)
        .maybeSingle()
      if (!template) {
        await fail(db, row, `O modelo "${row.template_name}" não existe mais neste CRM.`)
        return 'failed'
      }
      await deps.send(db, row.account_id, {
        conversationId,
        messageType: 'template',
        origin: 'agenda',
        templateName: row.template_name,
        templateLanguage: language,
        templateParams: templateParams(
          vars,
          countTemplateVariables((template as { body_text?: string | null }).body_text),
        ),
      })
    } else {
      const text = row.message_text?.trim() || FALLBACK_TEXT[row.notification]
      await deps.send(db, row.account_id, {
        conversationId,
        messageType: 'text',
        origin: 'agenda',
        contentText: renderMessage(
          row.notification === 'confirmation' ? withRepeat(text, extra.repeticao) : text,
          vars,
        ),
      })
    }
    return 'sent'
  } catch (err) {
    await fail(db, row, err instanceof Error ? err.message : String(err))
    return 'failed'
  }
}

/**
 * Send the confirmations and reminders that are due — or, with
 * `eventId`, only that appointment's. Returns how many went and
 * failed, or null when it could not run (migration 067 not applied, or
 * an error, logged). Never throws: a problem here must not stop the
 * automations that share the schedule.
 *
 * `db` must be the service-role client: claiming is not something a
 * signed-in person can do.
 */
export async function processCalendarNotifications(
  db: SupabaseClient,
  eventId: string | null = null,
  deps: NotifyDeps = defaultDeps,
): Promise<{ sent: number; failed: number } | null> {
  try {
    const { data, error } = await db.rpc('claim_calendar_notifications', {
      p_limit: 50,
      p_event_id: eventId,
    })
    if (error) {
      if (!isMissingFunction(error)) {
        console.error('[agenda] claim_calendar_notifications error:', error)
      }
      return null
    }
    const counts = { sent: 0, failed: 0 }
    for (const row of (data ?? []) as ClaimedNotification[]) {
      counts[await processOne(db, row, deps)] += 1
    }
    return counts
  } catch (error) {
    console.error('[agenda] processCalendarNotifications threw:', error)
    return null
  }
}

/**
 * "Perguntar antes" (089): the person moved an appointment and chose
 * to tell the customer, with this text (already filled in on screen,
 * maybe edited). Claims the notice so it goes once, then sends it the
 * same way as the others — a template instead, on the official API,
 * when the agenda names one. 'none' when there was nothing to tell
 * (not moved, already told, in the past, or the customer opted out).
 *
 * `db` must be the service-role client.
 */
export async function sendRescheduleNotice(
  db: SupabaseClient,
  eventId: string,
  text: string,
  deps: NotifyDeps = defaultDeps,
): Promise<'sent' | 'failed' | 'none'> {
  try {
    const { data, error } = await db.rpc('claim_calendar_reschedule', { p_event_id: eventId })
    if (error) {
      if (!isMissingFunction(error)) console.error('[agenda] claim_calendar_reschedule error:', error)
      return 'none'
    }
    const row = ((data ?? []) as ClaimedNotification[])[0]
    if (!row) return 'none'
    return await processOne(db, { ...row, message_text: text.slice(0, 1000) }, deps)
  } catch (error) {
    console.error('[agenda] sendRescheduleNotice threw:', error)
    return 'failed'
  }
}

