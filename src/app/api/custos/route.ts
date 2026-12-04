import { NextResponse } from 'next/server'

import { requireRole, toErrorResponse } from '@/lib/auth/account'
import { costRequest, rateForScreen } from '@/lib/custos/pedido'
import { loadCostReport } from '@/lib/custos/resumo'

/**
 * GET /api/custos?mes=YYYY-MM&tz=America/Sao_Paulo  (admin+)
 *
 * The month's costs: AI (measured, dollars converted with the PTAX)
 * and WhatsApp (Meta's report, split by origin), budget, pace and
 * tips. Read under the session: the data is owner/admin-only in the
 * database too (094).
 */
export async function GET(request: Request) {
  try {
    const { supabase, accountId } = await requireRole('admin')
    const { month, timezone } = await costRequest(supabase, accountId, new URL(request.url))
    const fx = await rateForScreen(supabase)
    const report = await loadCostReport(supabase, accountId, { month, timezone, fx })
    return NextResponse.json({ report }, { headers: { 'Cache-Control': 'no-store' } })
  } catch (err) {
    return toErrorResponse(err)
  }
}
