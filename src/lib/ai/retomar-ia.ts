import type { SupabaseClient } from '@supabase/supabase-js'

// ============================================================
// The AI comes back by itself after the team goes quiet.
//
// After a handoff (or "Assumir", or an answer from the phone) the AI
// stays off in that conversation until someone closes it, and teams
// that never close conversations (a studio with 420 open) ended up
// with the AI off for every regular customer. Now: when nobody owns
// the conversation and nobody on the team wrote in it for 12 hours,
// the next customer message turns the AI back on, as "Retomar IA"
// would. A tag marked "IA nunca responde" and a conversation with an
// owner are not touched (they stop at earlier gates).
// ============================================================

export const RETOMAR_IA_HORAS = 12

/**
 * True when the team has been quiet long enough. The clock starts at
 * the later of the team's last message and the moment it was handed
 * over; with neither known there is nothing to count from, so no.
 */
export function iaPodeVoltar(args: {
  pausadaDesde: string | null
  ultimaDaEquipe: string | null
  agora: Date
  horas?: number
}): boolean {
  const marcos = [args.pausadaDesde, args.ultimaDaEquipe]
    .map((iso) => (iso ? new Date(iso).getTime() : NaN))
    .filter((t) => Number.isFinite(t))
  if (marcos.length === 0) return false
  const desde = Math.max(...marcos)
  return args.agora.getTime() - desde >= (args.horas ?? RETOMAR_IA_HORAS) * 3_600_000
}

/**
 * Turns the AI back on here when `iaPodeVoltar`. Atomic on the paused
 * flag, so two messages arriving together flip it once. Any read or
 * write that fails leaves it off, as before.
 */
export async function retomarIaSeEquipeSumiu(
  db: SupabaseClient,
  conversationId: string,
  pausadaDesde: string | null,
  agora: Date = new Date(),
): Promise<boolean> {
  try {
    const { data: ultima, error } = await db
      .from('messages')
      .select('created_at')
      .eq('conversation_id', conversationId)
      .eq('sender_type', 'agent')
      .or('ai_generated.is.null,ai_generated.eq.false')
      .order('created_at', { ascending: false })
      .limit(1)
      .maybeSingle()
    if (error) return false
    const ultimaDaEquipe = (ultima as { created_at?: string } | null)?.created_at ?? null
    if (!iaPodeVoltar({ pausadaDesde, ultimaDaEquipe, agora })) return false

    const { data: flipped, error: updErr } = await db
      .from('conversations')
      .update({ ai_autoreply_disabled: false, ai_reply_count: 0, ai_handoff_summary: null })
      .eq('id', conversationId)
      .eq('ai_autoreply_disabled', true)
      .is('assigned_agent_id', null)
      .select('id')
    if (updErr) return false
    return Array.isArray(flipped) && flipped.length > 0
  } catch {
    return false
  }
}
