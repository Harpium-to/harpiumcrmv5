import type { SupabaseClient } from '@supabase/supabase-js'

import { supabaseAdmin } from '@/lib/ai/admin-client'
import { safeTimezone } from '@/lib/reports/range'
import { latestRate, refreshFxRate, type FxRate } from './cotacao'
import { currentMonth } from './resumo'
import { isMonthKey } from './tipos'

/**
 * The month and zone a Custos request asks for: `?mes=YYYY-MM` (this
 * month by default) and `?tz=` (the browser's), else the company's
 * zone from the first-run questions, else São Paulo.
 */
export async function costRequest(
  db: SupabaseClient,
  accountId: string,
  url: URL,
  now = new Date(),
): Promise<{ month: string; timezone: string }> {
  let timezone = url.searchParams.get('tz')
  if (!timezone) {
    const { data } = await db.from('account_setup').select('timezone').eq('account_id', accountId).maybeSingle()
    timezone = (data as { timezone?: string | null } | null)?.timezone ?? null
  }
  const tz = safeTimezone(timezone)
  const mes = url.searchParams.get('mes')
  return { month: isMonthKey(mes) ? mes : currentMonth(now, tz), timezone: tz }
}

/**
 * The dollar for a screen: the latest kept, or fetched now when the
 * cron has not kept one yet (a new install, or before the first tick).
 */
export async function rateForScreen(db: SupabaseClient): Promise<FxRate | null> {
  const kept = await latestRate(db).catch(() => null)
  if (kept) return kept
  try {
    return await refreshFxRate(supabaseAdmin(), new Date())
  } catch {
    return null
  }
}
