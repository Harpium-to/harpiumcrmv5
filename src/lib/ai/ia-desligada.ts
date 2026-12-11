import type { SupabaseClient } from '@supabase/supabase-js'
import { supabaseAdmin } from '@/lib/flows/admin-client'

// ============================================================
// The last word before anything the AI wrote leaves the CRM.
//
// Every path that sends an AI text (the auto-reply, a reply held for a
// few seconds, the scheduler's leftovers, an agent's task, a "retomar
// depois" follow-up) asks here first, at the moment of sending — not
// when the work started. A reply can be generated, held, queued or
// scheduled while the AI is on and come due after someone switched it
// off; the person who switched it off expects silence, at once.
//
// The AI may still speak for a CRM when its master switch is on AND
// something is meant to answer: an active agent, or — only in a CRM
// that never created an agent — the auto-reply switch. Given an agent,
// that agent must still be active too.
//
// Fails closed: when the switches cannot be read, nothing goes. A
// missed reply lands in the inbox for a person; a reply nobody wanted
// cannot be taken back.
// ============================================================

export class IaDesligadaError extends Error {
  readonly code = 'ia_desligada'
  constructor() {
    super('ia_desligada: a IA deste CRM foi desligada; a mensagem não foi enviada.')
    this.name = 'IaDesligadaError'
  }
}

export async function iaPodeEnviar(
  /** null: the service-role client, built here (its failure blocks too). */
  client: SupabaseClient | null,
  accountId: string,
  agentId: string | null = null,
): Promise<boolean> {
  try {
    const db = client ?? supabaseAdmin()
    const { data: cfg, error } = await db
      .from('ai_configs')
      .select('is_active, auto_reply_enabled')
      .eq('account_id', accountId)
      .maybeSingle()
    if (error || !cfg) return false
    const c = cfg as { is_active?: boolean | null; auto_reply_enabled?: boolean | null }
    if (c.is_active !== true) return false

    if (agentId) {
      const { data: agent, error: agentErr } = await db
        .from('agents')
        .select('is_active')
        .eq('id', agentId)
        .eq('account_id', accountId)
        .maybeSingle()
      if (agentErr) return false
      return (agent as { is_active?: boolean } | null)?.is_active === true
    }

    // An active agent can speak. Without one, the single assistant's
    // switch counts only in a CRM that never created an agent: once
    // there are agents, every agent off means the AI is off.
    const { count, error: countErr } = await db
      .from('agents')
      .select('id', { count: 'exact', head: true })
      .eq('account_id', accountId)
      .eq('is_active', true)
    if (countErr) return false
    if ((count ?? 0) > 0) return true
    if (c.auto_reply_enabled !== true) return false
    const { count: total, error: totalErr } = await db
      .from('agents')
      .select('id', { count: 'exact', head: true })
      .eq('account_id', accountId)
    if (totalErr) return false
    return (total ?? 0) === 0
  } catch (err) {
    console.error('[ia desligada] could not read the switches:', err)
    return false
  }
}
