import type { SupabaseClient } from '@supabase/supabase-js'
import { supabaseAdmin } from '@/lib/flows/admin-client'
import { engineSendText } from '@/lib/flows/meta-send'
import { sendInstagramToConversation } from '@/lib/instagram/send'
import { IaDesligadaError, iaPodeEnviar } from '@/lib/ai/ia-desligada'

// ============================================================
// One outbound text, on whichever channel the thread belongs to.
//
// Before Instagram there was nothing to decide: every channel was a
// WhatsApp channel, so the account's enabled provider settled it and
// `engineSendText` could be called directly. Instagram breaks that,
// because an account can run both at once and the channel is a
// property of the *thread*, not of the account.
//
// Without this, an agent answering an Instagram DM would call
// `engineSendText`, which looks up the contact's phone — empty, for
// someone who only ever wrote on Instagram — and throws. That is a
// safe failure rather than a message to a stranger's phone, but it is
// still an agent that cannot answer half the inbox.
//
// Same argument shape as `engineSendText` so the call sites are a
// one-line swap.
// ============================================================

export interface ChannelSendArgs {
  accountId: string
  /** Audit column on the persisted message row. Not a tenancy check. */
  userId: string
  conversationId: string
  contactId: string
  text: string
  /** Marks the row as an AI reply so the inbox badges it. */
  aiGenerated?: boolean
  /** The AI agent that wrote it, shown on that badge (108). */
  aiAgentName?: string | null
}

/**
 * The channel a conversation belongs to.
 *
 * Defaults to WhatsApp on any doubt — a missing column (migration 047
 * unapplied), a missing row, a read error. Every thread that existed
 * before Instagram is a WhatsApp thread, so the safe default is also
 * the correct one for every row that has no answer.
 *
 * Also read by the AI auto-reply to decide which agents cover the
 * thread; `db` lets it pass its own service-role client. The default
 * client is built inside the `try`, so failing to build it is one more
 * doubt that resolves to WhatsApp.
 */
export async function channelOf(
  conversationId: string,
  db?: SupabaseClient,
): Promise<string> {
  try {
    const { data, error } = await (db ?? supabaseAdmin())
      .from('conversations')
      .select('channel')
      .eq('id', conversationId)
      .maybeSingle()
    if (error || !data) return 'whatsapp'
    return (data.channel as string | null) ?? 'whatsapp'
  } catch {
    return 'whatsapp'
  }
}

export async function sendChannelText(args: ChannelSendArgs): Promise<void> {
  // What the AI wrote goes only while the AI is still on, checked now:
  // it may have been written, held or queued before someone switched
  // it off (lib/ai/ia-desligada.ts).
  if (args.aiGenerated && !(await iaPodeEnviar(null, args.accountId))) {
    throw new IaDesligadaError()
  }

  const channel = await channelOf(args.conversationId)

  if (channel === 'instagram') {
    await sendInstagramToConversation(
      supabaseAdmin(),
      args.accountId,
      args.conversationId,
      args.text,
      { senderType: 'bot', aiGenerated: args.aiGenerated ?? false, aiAgentName: args.aiAgentName },
    )
    return
  }

  await engineSendText(args)
}
