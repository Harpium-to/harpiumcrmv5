import { NextResponse } from 'next/server'

import { requireRole, toErrorResponse } from '@/lib/auth/account'
import { latestRate, toBrl } from '@/lib/custos/cotacao'
import { estimateBroadcast } from '@/lib/custos/whatsapp'

const CATEGORIES = new Set(['marketing', 'utility', 'authentication'])

/**
 * GET /api/custos/estimativa?categoria=marketing&quantidade=320  (admin+)
 *
 * What a broadcast would cost before it goes: this CRM's average per
 * charged message of the category in the last 30 days, or the agency's
 * price table when there is no history. Spend is admin-only, like the
 * Custos screen; for anyone else the wizard simply shows no line.
 */
export async function GET(request: Request) {
  try {
    const { supabase, accountId } = await requireRole('admin')
    const url = new URL(request.url)
    const category = (url.searchParams.get('categoria') ?? '').toLowerCase()
    const count = Number(url.searchParams.get('quantidade'))
    if (!CATEGORIES.has(category) || !Number.isFinite(count) || count < 0 || count > 1_000_000) {
      return NextResponse.json({ error: 'categoria ou quantidade inválida' }, { status: 400 })
    }
    const estimate = await estimateBroadcast(supabase, { accountId, category, count })
    const rate = await latestRate(supabase)
    return NextResponse.json(
      {
        ...estimate,
        totalBrl: estimate.total === null ? null : toBrl(estimate.total, estimate.currency, rate),
        fx: rate,
      },
      { headers: { 'Cache-Control': 'no-store' } },
    )
  } catch (err) {
    return toErrorResponse(err)
  }
}
