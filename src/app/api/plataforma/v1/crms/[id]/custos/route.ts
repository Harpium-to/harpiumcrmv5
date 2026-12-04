// ============================================================
// GET /api/plataforma/v1/crms/{id}/custos?mes=YYYY-MM
// Scope crms:read. The month's costs of one CRM, as the Custos screen
// shows them (totals, per day, AI by function/model/agent, WhatsApp by
// category/origin, budget). Sums only, no customer data, so any level
// of access may read it.
// ============================================================

import { resolveCrmAccess } from '@/lib/plataforma/access'
import { logPlatformAccess } from '@/lib/plataforma/audit'
import { requirePlatformKey } from '@/lib/plataforma/auth'
import { ok, platformErrors, toPlatformErrorResponse } from '@/lib/plataforma/errors'
import { AGENCY_TIMEZONE } from '@/lib/custos/agencia'
import { latestRate } from '@/lib/custos/cotacao'
import { currentMonth, loadCostReport } from '@/lib/custos/resumo'
import { isMonthKey } from '@/lib/custos/tipos'

export const dynamic = 'force-dynamic'

export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const ctx = await requirePlatformKey(request, 'crms:read')
    const { id } = await params
    const access = await resolveCrmAccess(ctx.admin, ctx.person, id)
    const mes = new URL(request.url).searchParams.get('mes')
    if (mes !== null && !isMonthKey(mes)) throw platformErrors.badRequest('Mês inválido (use AAAA-MM)')
    const month = mes ?? currentMonth(new Date(), AGENCY_TIMEZONE)
    const fx = await latestRate(ctx.admin).catch(() => null)
    const report = await loadCostReport(ctx.admin, access.accountId, { month, timezone: AGENCY_TIMEZONE, fx })
    await logPlatformAccess(ctx.admin, { person: ctx.person, access, action: 'api_view_costs' })
    return ok(report)
  } catch (err) {
    return toPlatformErrorResponse(err)
  }
}
