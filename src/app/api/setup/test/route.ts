import { NextResponse } from 'next/server'

import { getCurrentAccount, toErrorResponse } from '@/lib/auth/account'
import { loadTestWatch } from '@/lib/setup/store'

/**
 * GET /api/setup/test (any member) — the "Fazer um teste" step while it
 * waits (plan, Fase 3): has a customer's message arrived, in which
 * conversation, and the number to send the test to when the CRM knows
 * it. Asked every few seconds by the step, so it reads two rows and
 * nothing else.
 */
export async function GET() {
  try {
    const ctx = await getCurrentAccount()
    const watch = await loadTestWatch(ctx.supabase, ctx.accountId)
    return NextResponse.json(
      { arrived: watch.conversationId !== null, ...watch },
      { headers: { 'Cache-Control': 'no-store' } },
    )
  } catch (err) {
    return toErrorResponse(err)
  }
}
