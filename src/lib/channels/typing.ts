import type { SupabaseClient } from '@supabase/supabase-js'

import { sendUazapiPresence } from '@/lib/uazapi/api'
import { getUazapiConfig, isUazapiReady } from '@/lib/uazapi/config'
import { decrypt } from '@/lib/whatsapp/encryption'
import { sendTypingIndicator } from '@/lib/whatsapp/meta-api'
import { normalizePhone } from '@/lib/whatsapp/phone-utils'
import { channelOf } from './send-text'
import { resolveWhatsAppProvider } from './whatsapp-route'

// ============================================================
// "Digitando…" in the customer's WhatsApp while the AI holds or
// splits a reply (090, Fase 3).
//
//   UAZAPI     — presence "composing" for as long as we ask.
//   Official   — Meta's typing indicator: it rides on the customer's
//                last message, marks it read and lasts up to 25 s.
//   Others     — nothing (Instagram, Evolution, not connected).
//
// Looked up once per reply (`prepareTyping`), then shown as often as
// needed. Never throws: a reply never waits on a courtesy.
// ============================================================

/** Show "digitando…" for about `ms` milliseconds. */
export type ShowTyping = (ms: number) => Promise<void>

/** Longest any provider keeps "digitando…" up on one call. */
export const TYPING_REFRESH_MS = 20_000

export async function prepareTyping(
  db: SupabaseClient,
  args: { accountId: string; conversationId: string },
): Promise<ShowTyping | null> {
  try {
    if ((await channelOf(args.conversationId, db)) !== 'whatsapp') return null
    const provider = await resolveWhatsAppProvider(db, args.accountId)

    if (provider === 'uazapi') {
      const cfg = await getUazapiConfig(db, args.accountId)
      if (!cfg || !isUazapiReady(cfg)) return null
      const { data } = await db
        .from('conversations')
        .select('contact:contacts(phone)')
        .eq('id', args.conversationId)
        .maybeSingle()
      const raw = (data as { contact?: unknown } | null)?.contact
      const contact = (Array.isArray(raw) ? raw[0] : raw) as { phone?: string | null } | null
      const phone = contact?.phone ? normalizePhone(contact.phone) : ''
      if (!phone) return null
      const srv = { baseUrl: cfg.base_url!, token: decrypt(cfg.instance_token!) }
      return (ms) => sendUazapiPresence(srv, phone, ms)
    }

    if (provider === 'meta') {
      const { data: last } = await db
        .from('messages')
        .select('message_id')
        .eq('conversation_id', args.conversationId)
        .eq('sender_type', 'customer')
        .not('message_id', 'is', null)
        .order('created_at', { ascending: false })
        .limit(1)
        .maybeSingle()
      const messageId = (last as { message_id?: string | null } | null)?.message_id
      if (!messageId) return null
      const { data: cfg } = await db
        .from('whatsapp_config')
        .select('phone_number_id, access_token')
        .eq('account_id', args.accountId)
        .maybeSingle()
      const row = cfg as { phone_number_id?: string | null; access_token?: string | null } | null
      if (!row?.phone_number_id || !row.access_token) return null
      const target = {
        phoneNumberId: row.phone_number_id,
        accessToken: decrypt(row.access_token),
        messageId,
      }
      // Meta decides how long it shows (until we send, 25 s at most):
      // the caller asks again for a longer wait (TYPING_REFRESH_MS).
      return () => sendTypingIndicator(target)
    }
    return null
  } catch (err) {
    console.error('[typing] could not prepare the typing indicator:', err)
    return null
  }
}
