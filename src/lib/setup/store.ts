// ============================================================
// The first-steps list: reading and writing it (migration 083).
//
// The rules are in ./steps.ts; this file only talks to the database,
// always with the caller's own session, so RLS decides who may write.
// ============================================================

import type { SupabaseClient } from '@supabase/supabase-js'

import { isMissingFunction, isMissingTable } from '@/lib/auth/account-context'

import { parseSetupSignals, parseSetupState, type SetupSignals, type SetupState } from './steps'

export interface SetupData {
  signals: SetupSignals
  state: SetupState
}

/**
 * What the list needs to know about a CRM. `null` means migration 083
 * is not applied yet: the list does not exist, and the screens that
 * show it stay as they were.
 */
export async function loadSetup(
  supabase: SupabaseClient,
  accountId: string,
): Promise<SetupData | null> {
  const [signals, row] = await Promise.all([
    supabase.rpc('account_setup_signals', { p_account_id: accountId }),
    supabase
      .from('account_setup')
      .select('skipped, confirmed, hidden_at, essentials_done_at')
      .eq('account_id', accountId)
      .maybeSingle(),
  ])
  if (signals.error) {
    if (isMissingFunction(signals.error)) return null
    throw signals.error
  }
  if (row.error) {
    if (isMissingTable(row.error)) return null
    throw row.error
  }
  return { signals: parseSetupSignals(signals.data), state: parseSetupState(row.data) }
}

/**
 * Save what a person decided: steps left for later, steps confirmed
 * and whether the list is hidden. `hiddenBy` is only written when the
 * action was hiding or showing, so it keeps saying who hid it.
 */
export async function saveSetupChoices(
  supabase: SupabaseClient,
  accountId: string,
  state: SetupState,
  hiddenBy?: string | null,
): Promise<void> {
  const { error } = await supabase.from('account_setup').upsert(
    {
      account_id: accountId,
      skipped: state.skipped,
      confirmed: state.confirmed,
      hidden_at: state.hiddenAt,
      ...(hiddenBy === undefined ? {} : { hidden_by: hiddenBy }),
    },
    { onConflict: 'account_id' },
  )
  if (error) throw error
}

/**
 * Write down the first time every essential was done. Only this
 * column: a choice saved at the same moment is not overwritten. A
 * refusal (a suspended CRM, say) is not an error worth showing — the
 * next read tries again.
 */
export async function markEssentialsDone(
  supabase: SupabaseClient,
  accountId: string,
  nowIso: string,
): Promise<boolean> {
  const { error } = await supabase
    .from('account_setup')
    .upsert({ account_id: accountId, essentials_done_at: nowIso }, { onConflict: 'account_id' })
  if (error) console.error('[setup] could not record the essentials as done:', error)
  return !error
}
