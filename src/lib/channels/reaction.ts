import type { SupabaseClient } from '@supabase/supabase-js'

import { sendUazapiReaction } from '@/lib/uazapi/api'
import { getUazapiConfig, isUazapiReady } from '@/lib/uazapi/config'
import { decrypt } from '@/lib/whatsapp/encryption'
import { sendReactionMessage } from '@/lib/whatsapp/meta-api'
import { sanitizePhoneForMeta } from '@/lib/whatsapp/phone-utils'
import { channelOf } from './send-text'
import { resolveWhatsAppProvider } from './whatsapp-route'

// ============================================================
// The AI reacts to the customer's last message (👍) instead of writing
// "Por nada!" (docs/plano-agente-autonomo.md, Fase 1).
//
//   Official   — a reaction message (Meta), as the inbox's own button.
//   UAZAPI     — message/react with the WhatsApp id we store.
//   Others     — nothing (Instagram, Evolution, not connected).
//
// Mirrored into `message_reactions` as the inbox's reactions are, so
// the team sees it under the customer's message. Never throws: a
// courtesy never fails the turn.
// ============================================================

export async function reactToLastCustomerMessage(
  db: SupabaseClient,
  args: {
    accountId: string
    conversationId: string
    /** Who the reaction is recorded as (the AI's sender, as for its replies). */
    actorUserId: string
    emoji: string
  },
): Promise<boolean> {
  try {
    if ((await channelOf(args.conversationId, db)) !== 'whatsapp') return false

    const { data: last } = await db
      .from('messages')
      .select('id, message_id')
      .eq('conversation_id', args.conversationId)
      .eq('sender_type', 'customer')
      .not('message_id', 'is', null)
      .order('created_at', { ascending: false })
      .limit(1)
      .maybeSingle()
    const target = last as { id: string; message_id: string | null } | null
    if (!target?.message_id) return false

    const provider = await resolveWhatsAppProvider(db, args.accountId)
    if (provider === 'uazapi') {
      const cfg = await getUazapiConfig(db, args.accountId)
      if (!cfg || !isUazapiReady(cfg)) return false
      await sendUazapiReaction(
        { baseUrl: cfg.base_url!, token: decrypt(cfg.instance_token!) },
        target.message_id,
        args.emoji,
      )
    } else if (provider === 'meta') {
      const { data: conv } = await db
        .from('conversations')
        .select('contact:contacts(phone)')
        .eq('id', args.conversationId)
        .maybeSingle()
      const raw = (conv as { contact?: unknown } | null)?.contact
      const contact = (Array.isArray(raw) ? raw[0] : raw) as { phone?: string | null } | null
      if (!contact?.phone) return false
      const { data: cfg } = await db
        .from('whatsapp_config')
        .select('phone_number_id, access_token')
        .eq('account_id', args.accountId)
        .maybeSingle()
      const row = cfg as { phone_number_id?: string | null; access_token?: string | null } | null
      if (!row?.phone_number_id || !row.access_token) return false
      await sendReactionMessage({
        phoneNumberId: row.phone_number_id,
        accessToken: decrypt(row.access_token),
        to: sanitizePhoneForMeta(contact.phone),
        targetMessageId: target.message_id,
        emoji: args.emoji,
      })
    } else {
      return false
    }

    const { error } = await db.from('message_reactions').upsert(
      {
        message_id: target.id,
        conversation_id: args.conversationId,
        actor_type: 'agent',
        actor_id: args.actorUserId,
        emoji: args.emoji,
      },
      { onConflict: 'message_id,actor_type,actor_id' },
    )
    if (error) console.warn('[reaction] sent, but not recorded:', error.message)
    return true
  } catch (err) {
    console.error('[reaction] could not react:', err)
    return false
  }
}
