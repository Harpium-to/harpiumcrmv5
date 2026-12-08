import { randomUUID } from 'node:crypto'

import { audioNaChegada, midiaSemResposta } from '@/lib/ai/audio-na-chegada'
import { dispatchInboundToAiReply } from '@/lib/ai/auto-reply'
import { runAutomationsForTrigger } from '@/lib/automations/engine'
import { aplicarChegada, aplicarRetorno } from '@/lib/atendimento/chegada'
import { supabaseAdmin } from '@/lib/flows/admin-client'
import { dispatchInboundToFlows } from '@/lib/flows/engine'
import { dispatchWebhookEvent } from '@/lib/webhooks/deliver'

// ============================================================
// A customer message that arrived on the unofficial path, handed to
// the same machinery the Meta webhook drives (D1): flows first, then
// automations, then the AI, then the public `message.received` event.
//
// The order and the rules are the Meta webhook's (processMessage in
// src/app/api/whatsapp/webhook/route.ts) — keep the two in step:
//   - a flow that consumes the message (advanced a run, or started
//     one) suppresses the content triggers (new message, keyword,
//     button tap), because the customer is navigating the bot;
//   - "who is writing" triggers (new contact, first message) fire
//     regardless;
//   - the AI answers only plain text no flow took;
//   - an audio becomes text first, when the AI answers or the CRM
//     transcribes by itself, and then counts as text (lib/ai/
//     audio-na-chegada.ts); a photo with no caption gets the arrival
//     rule.
//
// Called only for messages from the customer (not what the operator
// typed on the phone) and only when the CRM sends through this same
// connection — otherwise the reply would leave from another number.
// Never throws: by now the message is stored, and a failing bot must
// not lose it.
// ============================================================

export interface InboundForEngines {
  accountId: string
  /** Sender-of-record for rows the engines create (NOT NULL user_id). */
  ownerUserId: string
  contactId: string
  conversationId: string
  /** The gateway's message id. */
  externalId: string | null
  /** Our `messages` row, when the insert said it (an audio needs it). */
  messageId?: string | null
  /** Text, caption, or the tapped option's label. */
  text: string
  interactiveReplyId: string | null
  contentType: string
  isFirstInbound: boolean
  contactCreated: boolean
}

export async function dispatchInboundToEngines(m: InboundForEngines): Promise<void> {
  // The flows runner de-duplicates on this id; one that is missing
  // must not collide with every other message that lacks one.
  const messageKey = m.externalId ?? `sem-id-${randomUUID()}`

  // An audio becomes text before anything reads it. Never throws.
  let text = m.text
  let transcribed = false
  let audioUnheard = false
  let aiAnswers: boolean | undefined
  if (m.contentType === 'audio' && m.messageId) {
    const arrival = await audioNaChegada(supabaseAdmin(), {
      accountId: m.accountId,
      conversationId: m.conversationId,
      messageId: m.messageId,
    })
    aiAnswers = arrival.iaAtende
    if (arrival.audio.kind === 'texto') {
      text = arrival.audio.text
      transcribed = true
    } else if (arrival.audio.kind === 'nao_ouvido') {
      audioUnheard = true
    }
  }

  let flowConsumed = false
  try {
    const flow = await dispatchInboundToFlows({
      accountId: m.accountId,
      userId: m.ownerUserId,
      contactId: m.contactId,
      conversationId: m.conversationId,
      message: m.interactiveReplyId
        ? {
            kind: 'interactive_reply',
            reply_id: m.interactiveReplyId,
            reply_title: m.text,
            meta_message_id: messageKey,
          }
        : { kind: 'text', text, meta_message_id: messageKey },
      isFirstInboundMessage: m.isFirstInbound,
    })
    flowConsumed = flow.consumed
  } catch (err) {
    console.error('[inbound-dispatch] flows failed:', err)
  }

  const triggers: (
    | 'new_contact_created'
    | 'first_inbound_message'
    | 'new_message_received'
    | 'keyword_match'
    | 'interactive_reply'
  )[] = []
  if (m.contactCreated) triggers.push('new_contact_created')
  if (m.isFirstInbound) triggers.push('first_inbound_message')
  if (!flowConsumed) {
    triggers.push('new_message_received', 'keyword_match')
    if (m.interactiveReplyId) triggers.push('interactive_reply')
  }
  await Promise.all(
    triggers.map((triggerType) =>
      runAutomationsForTrigger({
        accountId: m.accountId,
        triggerType,
        contactId: m.contactId,
        context: {
          message_text: text,
          conversation_id: m.conversationId,
          interactive_reply_id: m.interactiveReplyId ?? undefined,
        },
      }).catch((err) => console.error('[inbound-dispatch] automations failed:', err)),
    ),
  )

  // A customer writing to a closed conversation: the return rule runs
  // before the AI (lib/atendimento/chegada.ts). Never throws.
  await aplicarRetorno(supabaseAdmin(), {
    accountId: m.accountId,
    conversationId: m.conversationId,
  })

  if (!flowConsumed && !m.interactiveReplyId && (text.trim() || audioUnheard)) {
    try {
      const aiOutcome = await dispatchInboundToAiReply({
        accountId: m.accountId,
        conversationId: m.conversationId,
        contactId: m.contactId,
        configOwnerUserId: m.ownerUserId,
      })
      // Nobody answering it → the CRM's arrival rule. Never throws.
      await aplicarChegada(supabaseAdmin(), {
        accountId: m.accountId,
        conversationId: m.conversationId,
        aiOutcome,
      })
    } catch (err) {
      console.error('[inbound-dispatch] AI reply failed:', err)
    }
  } else if (!flowConsumed && !m.interactiveReplyId) {
    // A photo or sticker the AI does not answer. Never throws.
    await midiaSemResposta(supabaseAdmin(), {
      accountId: m.accountId,
      conversationId: m.conversationId,
      iaAtende: aiAnswers,
    })
  }

  await dispatchWebhookEvent(supabaseAdmin(), m.accountId, 'message.received', {
    conversation_id: m.conversationId,
    contact_id: m.contactId,
    whatsapp_message_id: m.externalId,
    content_type: m.contentType,
    text,
    ...(transcribed ? { transcribed: true } : {}),
  })
}
