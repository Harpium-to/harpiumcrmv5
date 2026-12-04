import type { SupabaseClient } from '@supabase/supabase-js'

import { followUpTitle, tomorrowMorning } from './lista'

// ============================================================
// Writing a task from a shortcut (C1): "Lembrar amanhã" in the
// conversation and in Meu dia's follow-ups. Through the person's own
// session, so RLS decides (agents and above write tasks).
// ============================================================

export interface RemindInput {
  accountId: string
  userId: string
  contactId: string
  contactName?: string | null
  conversationId?: string | null
  dealId?: string | null
  now?: Date
}

export async function remindTomorrow(
  db: SupabaseClient,
  input: RemindInput,
): Promise<{ id: string; dueAt: Date } | null> {
  const dueAt = tomorrowMorning(input.now ?? new Date())
  const { data, error } = await db
    .from('contact_tasks')
    .insert({
      account_id: input.accountId,
      contact_id: input.contactId,
      title: followUpTitle(input.contactName),
      due_at: dueAt.toISOString(),
      created_by: input.userId,
      assigned_to: input.userId,
      conversation_id: input.conversationId ?? null,
      deal_id: input.dealId ?? null,
    })
    .select('id')
    .single()
  if (error || !data) return null
  return { id: (data as { id: string }).id, dueAt }
}

export async function deleteTask(db: SupabaseClient, id: string): Promise<boolean> {
  const { error } = await db.from('contact_tasks').delete().eq('id', id)
  return !error
}
