import type { SupabaseClient } from '@supabase/supabase-js'

import { sendUnofficialTextToPhone } from '@/lib/channels/unofficial-send'
import { resolveWhatsAppProvider, type WhatsAppProvider } from '@/lib/channels/whatsapp-route'
import { noteSendOrigin } from '@/lib/custos/whatsapp'
import { decrypt } from '@/lib/whatsapp/encryption'
import { sendTemplateMessage } from '@/lib/whatsapp/meta-api'
import { isRecipientNotAllowedError, normalizePhone, phoneVariants } from '@/lib/whatsapp/phone-utils'
import type { MessageTemplate } from '@/types'

import {
  ALERT_TEMPLATE_LANGUAGE,
  ALERT_TEMPLATE_NAME,
  loadAlertTemplate,
  oneLine,
  templateState,
  type AlertTemplateState,
} from './aviso-modelo'

// ============================================================
// A notice to someone in the team, from the CRM's own WhatsApp (098).
//
// One function for every notice (the test, "cliente sem resposta" in
// Fase 4, the setor deadline in Fase 5), so the rules live in one
// place:
//   - the CRM's provider decides the form: plain text on UAZAPI (and
//     Evolution), the approved template aviso_cliente_sem_resposta on
//     the official API (and nothing until Meta approves it);
//   - a slot is taken in team_alerts first (team_alert_claim): at most
//     one notice per number every `minGapSeconds`, and `hourlyCap` per
//     CRM per hour, so the business number is never used for spam;
//   - every send is in team_alerts, sent or failed, for "why didn't it
//     arrive?"; on the official API its cost shows in Custos as
//     "Avisos da equipe".
// Nothing is written to the inbox. Service role.
// ============================================================

export type TeamAlertKind = 'teste' | 'sem_resposta' | 'prazo_setor'

/** At most one notice per number in this many seconds. */
export const ALERT_MIN_GAP_SECONDS = 10 * 60
/** At most this many notices per CRM per hour. */
export const ALERT_HOURLY_CAP = 20
/** A test can be repeated after a minute. */
export const TEST_MIN_GAP_SECONDS = 60

export interface TeamAlertArgs {
  accountId: string
  /** Digits, with the country code. */
  phone: string
  /** The team member it goes to; null for a number typed in a rule. */
  userId?: string | null
  kind: TeamAlertKind
  /** UAZAPI / Evolution: the whole message. */
  text: string
  /** Official API: {{1}} of the template, the CRM's name. */
  crmName: string
  /** Official API: {{2}}, one line (made so here). */
  summary: string
  /** Official API: what goes after `/inbox?` on the button. */
  linkQuery: string
  /** Who asked for it (a test), for the history. */
  actorId?: string | null
  minGapSeconds?: number
  hourlyCap?: number
}

export type TeamAlertRefusal =
  | 'bad_phone'
  | 'not_connected'
  | 'template_not_ready'
  | 'intervalo'
  | 'teto'
  | 'no_history'
  | 'send_failed'

export type TeamAlertResult =
  | { ok: true; alertId: string; provider: WhatsAppProvider; externalId: string | null }
  | {
      ok: false
      reason: TeamAlertRefusal
      detail?: string
      retryAt?: string
      template?: AlertTemplateState
    }

interface MetaSender {
  phoneNumberId: string
  accessToken: string
  template: MessageTemplate
}

export async function sendTeamAlert(db: SupabaseClient, args: TeamAlertArgs): Promise<TeamAlertResult> {
  const phone = normalizePhone(args.phone)
  if (!/^[1-9]\d{9,14}$/.test(phone)) return { ok: false, reason: 'bad_phone' }

  const provider = await resolveWhatsAppProvider(db, args.accountId)
  if (!provider) return { ok: false, reason: 'not_connected' }

  // The official API needs its approved template before anything else.
  let meta: MetaSender | null = null
  if (provider === 'meta') {
    const row = await loadAlertTemplate(db, args.accountId)
    const state = templateState(row)
    if (!row || state.status !== 'APPROVED') {
      return { ok: false, reason: 'template_not_ready', template: state }
    }
    const { data: config } = await db
      .from('whatsapp_config')
      .select('phone_number_id, access_token')
      .eq('account_id', args.accountId)
      .maybeSingle()
    const cfg = config as { phone_number_id?: string | null; access_token?: string | null } | null
    if (!cfg?.phone_number_id || !cfg.access_token) return { ok: false, reason: 'not_connected' }
    let accessToken: string
    try {
      accessToken = decrypt(cfg.access_token)
    } catch {
      return { ok: false, reason: 'not_connected' }
    }
    meta = {
      phoneNumberId: cfg.phone_number_id,
      accessToken,
      template: row as unknown as MessageTemplate,
    }
  }

  // The slot. Without 098 there are no limits, so nothing is sent.
  const { data: claim, error: claimErr } = await db.rpc('team_alert_claim', {
    p_account: args.accountId,
    p_user: args.userId ?? null,
    p_phone: phone,
    p_kind: args.kind,
    p_min_gap_seconds: args.minGapSeconds ?? ALERT_MIN_GAP_SECONDS,
    p_hourly_cap: args.hourlyCap ?? ALERT_HOURLY_CAP,
    p_actor: args.actorId ?? null,
  })
  if (claimErr || !claim) {
    console.error('[aviso-equipe] claim failed:', claimErr?.message)
    return { ok: false, reason: 'no_history', detail: claimErr?.message }
  }
  const slot = claim as { id?: string; refused?: 'intervalo' | 'teto'; retry_at?: string }
  if (slot.refused) return { ok: false, reason: slot.refused, retryAt: slot.retry_at }
  if (!slot.id) return { ok: false, reason: 'no_history' }

  let externalId: string | null = null
  try {
    if (meta) {
      externalId = await sendMetaAlert(meta, phone, args)
    } else {
      externalId = (
        await sendUnofficialTextToPhone(db, provider as 'uazapi' | 'evolution', args.accountId, phone, args.text)
      ).externalId
    }
  } catch (err) {
    const detail = (err instanceof Error ? err.message : String(err)).slice(0, 500)
    await db
      .from('team_alerts')
      .update({ status: 'failed', provider, error: detail })
      .eq('id', slot.id)
    return { ok: false, reason: 'send_failed', detail }
  }

  await db
    .from('team_alerts')
    .update({
      status: 'sent',
      provider,
      external_id: externalId ? externalId.slice(0, 200) : null,
      sent_at: new Date().toISOString(),
    })
    .eq('id', slot.id)
  if (meta && externalId) await noteSendOrigin(args.accountId, externalId, 'aviso')

  return { ok: true, alertId: slot.id, provider, externalId }
}

async function sendMetaAlert(meta: MetaSender, phone: string, args: TeamAlertArgs): Promise<string> {
  const body = [oneLine(args.crmName, 60) || 'Harpium', oneLine(args.summary) || 'aviso']
  let lastError: unknown = null
  for (const to of phoneVariants(phone)) {
    try {
      const r = await sendTemplateMessage({
        phoneNumberId: meta.phoneNumberId,
        accessToken: meta.accessToken,
        to,
        templateName: ALERT_TEMPLATE_NAME,
        language: ALERT_TEMPLATE_LANGUAGE,
        template: meta.template,
        messageParams: { body, buttonParams: { 0: args.linkQuery || 'filtro=sem-resposta' } },
      })
      return r.messageId
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      if (!isRecipientNotAllowedError(msg)) throw err
      lastError = err
    }
  }
  throw lastError ?? new Error('A Meta não aceitou o número.')
}

/** The test notice, in both forms. */
export function testAlertContent(args: { crmName: string; personName?: string | null; site: string }): {
  text: string
  summary: string
  linkQuery: string
} {
  const first = (args.personName ?? '').trim().split(/\s+/)[0]
  return {
    text:
      `✅ Teste de aviso · ${args.crmName}\n\n` +
      `${first ? `Oi, ${first}! ` : ''}Deu certo: este WhatsApp vai receber os avisos do CRM ` +
      `quando um cliente ficar sem resposta.\n\n` +
      `Abrir o CRM: ${args.site}/inbox`,
    summary:
      'teste de aviso. Deu certo: este WhatsApp vai receber os avisos quando um cliente ficar sem resposta',
    linkQuery: 'aviso=teste',
  }
}
