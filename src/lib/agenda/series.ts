// ============================================================
// Repeating appointments (migration 089), on the server.
//
// A series keeps its occurrences created 12 weeks ahead; the
// scheduler that already sends the agenda's messages calls this on
// every tick, and the database only does work for a series whose
// horizon moved past a new day.
// ============================================================

import type { SupabaseClient } from '@supabase/supabase-js'

import { isMissingFunction } from '@/lib/auth/account-context'

/**
 * Create the occurrences that came into the 12-week window. Returns
 * how many were created, or null when it could not run (089 not
 * applied, or an error, logged). Never throws. `db` is the
 * service-role client.
 */
export async function extendCalendarSeries(db: SupabaseClient): Promise<number | null> {
  try {
    const { data, error } = await db.rpc('calendar_series_extend')
    if (error) {
      if (!isMissingFunction(error)) console.error('[agenda] calendar_series_extend error:', error)
      return null
    }
    return typeof data === 'number' ? data : Number(data ?? 0)
  } catch (error) {
    console.error('[agenda] extendCalendarSeries threw:', error)
    return null
  }
}
