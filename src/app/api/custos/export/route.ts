import { requireRole, toErrorResponse } from '@/lib/auth/account'
import { costsCsv } from '@/lib/custos/csv'
import { costRequest, rateForScreen } from '@/lib/custos/pedido'
import { loadCostReport } from '@/lib/custos/resumo'
import { csvResponse } from '@/lib/reports/csv'

/** GET /api/custos/export?mes=YYYY-MM  (admin+) — the month as CSV. */
export async function GET(request: Request) {
  try {
    const { supabase, accountId } = await requireRole('admin')
    const { month, timezone } = await costRequest(supabase, accountId, new URL(request.url))
    const fx = await rateForScreen(supabase)
    const report = await loadCostReport(supabase, accountId, { month, timezone, fx })
    return csvResponse(costsCsv(report), `custos-${month}.csv`)
  } catch (err) {
    return toErrorResponse(err)
  }
}
