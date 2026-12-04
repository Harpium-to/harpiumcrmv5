// ============================================================
// Snoozes that ran out (migration 095).
//
// The work is one database function, `emit_snooze_returns()`: it picks
// the snoozes whose time came, stamps them and writes a notification
// for each person, in a single statement — so overlapping runs cannot
// tell twice. This is only the call, from the automations scheduler,
// like the task reminders (lib/tasks/reminders.ts).
// ============================================================

import type { SupabaseClient } from '@supabase/supabase-js'

import { isMissingFunction } from '@/lib/auth/account-context'

/** How many people were told, or `null` when it could not run (095 not
 *  applied yet, or an error, logged). Never throws. */
export async function emitSnoozeReturns(db: SupabaseClient): Promise<number | null> {
  try {
    const { data, error } = await db.rpc('emit_snooze_returns')
    if (error) {
      if (!isMissingFunction(error)) console.error('[inbox/adiadas] emit_snooze_returns error:', error)
      return null
    }
    return typeof data === 'number' ? data : Number(data) || 0
  } catch (error) {
    console.error('[inbox/adiadas] emit_snooze_returns threw:', error)
    return null
  }
}
