import type { SupabaseClient } from '@supabase/supabase-js'

import { safeTimezone, zonedDayKey } from '@/lib/reports/range'
import type { FxRate } from './cotacao'
import { currentMonth, loadCostReport } from './resumo'
import { formatBrl } from './tipos'

// ============================================================
// The month's budget (B3): a warning at 80% and another at 100%, as a
// notification to the owner and admins and an alert on the Radar.
// It only warns. Nothing is paused: what to cut is the CRM's call.
// Checked at most once an hour per CRM that set a budget.
// ============================================================

const CHECK_EVERY_MS = 60 * 60_000
const HREF = '/relatorios?tab=custos'

export type BudgetLevel = 80 | 100

/** The warning due now, if any. Pure. */
export function budgetWarningDue(
  usedPct: number | null,
  state: { alerted80: boolean; alerted100: boolean },
): BudgetLevel | null {
  if (usedPct === null) return null
  if (usedPct >= 100 && !state.alerted100) return 100
  if (usedPct >= 80 && !state.alerted80 && !state.alerted100) return 80
  return null
}

interface SettingsRow {
  account_id: string
  budget_brl: number | string
  alert_month: string | null
  alerted_80: boolean
  alerted_100: boolean
  budget_checked_at: string | null
}

async function accountTimezone(db: SupabaseClient, accountId: string): Promise<string> {
  // The company's zone from the first-run questions (084), if given.
  const { data } = await db.from('account_setup').select('timezone').eq('account_id', accountId).maybeSingle()
  return safeTimezone((data as { timezone?: string | null } | null)?.timezone)
}

async function warn(
  db: SupabaseClient,
  accountId: string,
  level: BudgetLevel,
  spent: number,
  budget: number,
  today: string,
): Promise<void> {
  const title =
    level === 100
      ? `Orçamento do mês atingido: ${formatBrl(spent)} de ${formatBrl(budget)}`
      : `Custos em 80% do orçamento: ${formatBrl(spent)} de ${formatBrl(budget)}`
  const detail = 'Nada foi pausado. Veja em Relatórios › Custos de onde vem o gasto.'

  const { data: admins } = await db
    .from('account_members')
    .select('user_id')
    .eq('account_id', accountId)
    .in('role', ['owner', 'admin'])
  const users = ((admins ?? []) as { user_id: string }[]).map((r) => r.user_id)
  if (users.length > 0) {
    await db.from('notifications').insert(
      users.map((userId) => ({ account_id: accountId, user_id: userId, type: 'custos', title, body: detail })),
    )
  }

  await db.from('radar_alerts').upsert(
    {
      account_id: accountId,
      metric: 'orcamento',
      dimension: String(level),
      period: 'dia',
      period_start: today,
      period_end: today,
      value: Math.round(spent * 100) / 100,
      expected: budget,
      direction: 'alta',
      tone: 'ruim',
      severity: level === 100 ? 'alta' : 'atencao',
      title,
      detail,
      href: HREF,
    },
    { onConflict: 'account_id,metric,dimension,period,period_start', ignoreDuplicates: true },
  )
}

/** The cron step. Never throws. */
export async function checkBudgets(
  db: SupabaseClient,
  now: Date,
  opts: { fx?: FxRate | null; limit?: number } = {},
): Promise<{ checked: number; warned: number }> {
  let checked = 0
  let warned = 0
  try {
    const { data, error } = await db
      .from('account_cost_settings')
      .select('account_id, budget_brl, alert_month, alerted_80, alerted_100, budget_checked_at')
      .not('budget_brl', 'is', null)
    if (error) return { checked, warned }
    const due = ((data ?? []) as SettingsRow[])
      .filter((s) => !s.budget_checked_at || now.getTime() - new Date(s.budget_checked_at).getTime() >= CHECK_EVERY_MS)
      .slice(0, opts.limit ?? 5)

    for (const s of due) {
      try {
        const timezone = await accountTimezone(db, s.account_id)
        const month = currentMonth(now, timezone)
        const monthStart = `${month}-01`
        const report = await loadCostReport(db, s.account_id, { month, timezone, now, fx: opts.fx })
        // A new month starts with no warnings given.
        const fresh = s.alert_month !== monthStart
        const state = { alerted80: fresh ? false : s.alerted_80, alerted100: fresh ? false : s.alerted_100 }
        const level = budgetWarningDue(report.budget.usedPct, state)
        if (level) {
          await warn(db, s.account_id, level, report.totals.brl, Number(s.budget_brl), zonedDayKey(now, timezone))
          warned++
          if (level === 100) state.alerted100 = true
          state.alerted80 = true
        }
        await db
          .from('account_cost_settings')
          .update({
            alert_month: monthStart,
            alerted_80: state.alerted80,
            alerted_100: state.alerted100,
            budget_checked_at: now.toISOString(),
          })
          .eq('account_id', s.account_id)
        checked++
      } catch (err) {
        console.error('[custos] budget check failed for', s.account_id, err)
      }
    }
  } catch (err) {
    console.error('[custos] budget check failed:', err)
  }
  return { checked, warned }
}
