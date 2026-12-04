import type { SupabaseClient } from '@supabase/supabase-js'

import { refreshFxRate } from './cotacao'
import { checkBudgets } from './orcamento'
import { cleanupSendOrigins, syncWhatsappCosts } from './whatsapp'

// ============================================================
// The Custos cron step (lote B): the dollar, Meta's cost report, the
// budgets, and the week-old send origins. Each part has its own
// "at most every" rule, so a tick that finds nothing due is a few
// cheap reads. Never throws.
// ============================================================

export async function processarCustos(
  admin: SupabaseClient,
  opts: { now?: Date; deadline?: number } = {},
): Promise<{ fx: string | null; whatsapp: { accounts: number; rows: number }; budgets: { checked: number; warned: number } } | null> {
  const now = opts.now ?? new Date()
  const left = () => (opts.deadline ?? Infinity) - Date.now()
  try {
    const fx = await refreshFxRate(admin, now)
    const whatsapp = left() > 3_000 ? await syncWhatsappCosts(admin, now, { limit: 3 }) : { accounts: 0, rows: 0 }
    const budgets = left() > 2_000 ? await checkBudgets(admin, now, { fx, limit: 3 }) : { checked: 0, warned: 0 }
    // Once an hour is plenty for a week-long table.
    if (now.getUTCMinutes() === 0) await cleanupSendOrigins(admin, now).catch(() => {})
    return { fx: fx?.day ?? null, whatsapp, budgets }
  } catch (err) {
    console.error('[cron] custos failed:', err)
    return null
  }
}
