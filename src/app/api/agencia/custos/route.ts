// ============================================================
// GET /api/agencia/custos?mes=YYYY-MM — every CRM's month side by
// side, plus the two price tables. Agency members (manager+).
// ============================================================

import { NextResponse } from 'next/server'

import { requireAgencia } from '@/lib/agencia/guard'
import { toErrorResponse } from '@/lib/auth/account'
import { AGENCY_TIMEZONE, loadAgencyCosts } from '@/lib/custos/agencia'
import { currentMonth } from '@/lib/custos/resumo'
import { isMonthKey } from '@/lib/custos/tipos'

export async function GET(request: Request) {
  try {
    const { admin, role } = await requireAgencia('manager')
    const mes = new URL(request.url).searchParams.get('mes')
    const month = isMonthKey(mes) ? mes : currentMonth(new Date(), AGENCY_TIMEZONE)
    let costs
    try {
      costs = await loadAgencyCosts(admin, month)
    } catch {
      return NextResponse.json({ error: 'Os custos exigem a migration 094 aplicada no Supabase.' }, { status: 409 })
    }
    const [ai, wa] = await Promise.all([
      admin.from('ai_model_prices').select('*').order('provider').order('model'),
      admin.from('whatsapp_category_prices').select('*').order('country').order('category'),
    ])
    return NextResponse.json(
      { ...costs, canEditPrices: role === 'super_admin', prices: { ai: ai.data ?? [], whatsapp: wa.data ?? [] } },
      { headers: { 'Cache-Control': 'no-store' } },
    )
  } catch (err) {
    return toErrorResponse(err)
  }
}
