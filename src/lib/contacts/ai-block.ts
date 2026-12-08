import type { SupabaseClient } from '@supabase/supabase-js'

// ============================================================
// Contacts the AI never answers (migration 097, tags.ai_never_reply).
//
// A supplier, an employee, the manager who gets the CRM's alerts: they
// write to the business number like a customer, and nothing automatic
// should answer them. A contact with any tag marked "IA nunca
// responde":
//   - gets no AI reply (auto-reply, agents, rounds, the agent tools);
//   - starts no automation (a sequence a person starts still runs) and
//     no chatbot flow;
//   - gets no card in the funnel on its first message;
//   - stays out of the "sem resposta" alerts.
// The conversation still shows in the inbox, for people to answer.
//
// Every read here fails open ("not blocked"): before 097 the column is
// missing, and a failing read must not silence the AI for everyone.
// ============================================================

export const AI_BLOCKED_MESSAGE =
  'Este contato tem uma etiqueta "IA nunca responde": a IA e as mensagens automáticas não falam com ele.'

type EmbeddedTag = { name?: string | null; ai_never_reply?: boolean | null }
type Row = { contact_id?: string | null; tags?: EmbeddedTag | EmbeddedTag[] | null }

/** The row's tag, when it really is marked (the filter is checked again here). */
function blockingTagOfRow(row: Row): EmbeddedTag | null {
  const t = Array.isArray(row.tags) ? row.tags[0] : row.tags
  return t?.ai_never_reply === true ? t : null
}

/**
 * The name of a tag that keeps the AI away from this contact, or null.
 * `accountId` scopes the tag: the service role reads past RLS.
 */
export async function aiBlockingTag(
  db: SupabaseClient,
  accountId: string,
  contactId: string,
): Promise<string | null> {
  try {
    const { data, error } = await db
      .from('contact_tags')
      .select('contact_id, tags!inner(name, account_id, ai_never_reply)')
      .eq('contact_id', contactId)
      .eq('tags.account_id', accountId)
      .eq('tags.ai_never_reply', true)
      .limit(5)
    if (error || !data) return null
    for (const row of data as Row[]) {
      const t = blockingTagOfRow(row)
      if (t) return t.name || 'IA nunca responde'
    }
    return null
  } catch {
    return null
  }
}

/** Whether a tag keeps the AI and everything automatic away from this contact. */
export async function contactAiBlocked(
  db: SupabaseClient,
  accountId: string,
  contactId: string,
): Promise<boolean> {
  return (await aiBlockingTag(db, accountId, contactId)) !== null
}

/** Of these contacts, the ones a tag keeps the AI away from. */
export async function aiBlockedAmong(
  db: SupabaseClient,
  accountId: string,
  contactIds: string[],
): Promise<Set<string>> {
  const out = new Set<string>()
  const ids = [...new Set(contactIds)]
  for (let i = 0; i < ids.length; i += 500) {
    try {
      const { data, error } = await db
        .from('contact_tags')
        .select('contact_id, tags!inner(name, account_id, ai_never_reply)')
        .in('contact_id', ids.slice(i, i + 500))
        .eq('tags.account_id', accountId)
        .eq('tags.ai_never_reply', true)
      if (error) return out
      for (const r of (data ?? []) as Row[]) if (r.contact_id && blockingTagOfRow(r)) out.add(r.contact_id)
    } catch {
      return out
    }
  }
  return out
}

/** The tags of a contact as the inbox has them: the first one that blocks. */
export function blockingTagOf(
  tags: readonly { name: string; ai_never_reply?: boolean | null }[] | null | undefined,
): string | null {
  return tags?.find((t) => t.ai_never_reply === true)?.name ?? null
}
