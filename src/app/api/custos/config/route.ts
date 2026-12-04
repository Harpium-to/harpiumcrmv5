import { NextResponse } from 'next/server'

import { requireRole, toErrorResponse } from '@/lib/auth/account'
import { supabaseAdmin } from '@/lib/ai/admin-client'

/** An optional amount in reais: null clears it. */
function amount(v: unknown, opts: { min: number }): number | null | 'bad' {
  if (v === null || v === undefined || v === '') return null
  const x = typeof v === 'number' ? v : Number(String(v).replace(',', '.'))
  if (!Number.isFinite(x) || x < opts.min || x > 10_000_000) return 'bad'
  return Math.round(x * 100) / 100
}

/**
 * PUT /api/custos/config  (admin+)
 * { budget_brl: number | null, uazapi_monthly_brl: number | null }
 *
 * The month's budget (warned at 80% and 100%, never pauses anything)
 * and the QR code's fixed monthly cost. Written with the service role:
 * the table has no write policy (094), the role check is here.
 */
export async function PUT(request: Request) {
  try {
    const { accountId, userId } = await requireRole('admin')
    const body = (await request.json().catch(() => null)) as Record<string, unknown> | null
    if (!body) return NextResponse.json({ error: 'corpo inválido' }, { status: 400 })

    const budget = amount(body.budget_brl, { min: 0.01 })
    const fixed = amount(body.uazapi_monthly_brl, { min: 0 })
    if (budget === 'bad') return NextResponse.json({ error: 'Orçamento inválido.' }, { status: 400 })
    if (fixed === 'bad') return NextResponse.json({ error: 'Custo fixo inválido.' }, { status: 400 })

    const admin = supabaseAdmin()
    const { data: current } = await admin
      .from('account_cost_settings')
      .select('budget_brl')
      .eq('account_id', accountId)
      .maybeSingle()
    const before = (current as { budget_brl?: number | string | null } | null)?.budget_brl
    const budgetChanged = (before === null || before === undefined ? null : Number(before)) !== budget

    const { error } = await admin
      .from('account_cost_settings')
      .upsert(
        {
          account_id: accountId,
          budget_brl: budget,
          uazapi_monthly_brl: fixed,
          // A new budget is checked again from scratch; changing only
          // the fixed cost keeps the warnings already given.
          ...(budgetChanged ? { budget_checked_at: null, alerted_80: false, alerted_100: false } : {}),
          updated_at: new Date().toISOString(),
          updated_by: userId,
        },
        { onConflict: 'account_id' },
      )
    if (error) {
      const missing = error.code === '42P01' || error.code === 'PGRST205'
      return NextResponse.json(
        { error: missing ? 'Os custos ainda não foram ativados neste servidor.' : error.message },
        { status: missing ? 503 : 500 },
      )
    }
    return NextResponse.json({ ok: true, budget_brl: budget, uazapi_monthly_brl: fixed })
  } catch (err) {
    return toErrorResponse(err)
  }
}
