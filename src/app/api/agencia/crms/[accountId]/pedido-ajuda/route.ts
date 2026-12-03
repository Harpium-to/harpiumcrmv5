// ============================================================
// POST /api/agencia/crms/[accountId]/pedido-ajuda — the agency marks a
// client's "Pedir ajuda da agência" as resolved (Fase 5, migration 086).
//
// Body: { requestId }
//
// Any agency role: answering a client who asked is support work. The
// row keeps who resolved it and when; asking again about the same step
// opens a new request.
// ============================================================

import { NextResponse } from 'next/server'

import { requireAgencia } from '@/lib/agencia/guard'
import { isMissingTable } from '@/lib/auth/account-context'
import { toErrorResponse } from '@/lib/auth/account'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export async function POST(
  request: Request,
  { params }: { params: Promise<{ accountId: string }> },
) {
  try {
    const { admin, userId } = await requireAgencia()
    const { accountId } = await params
    const body = (await request.json().catch(() => null)) as { requestId?: unknown } | null
    const requestId = body?.requestId
    if (!UUID.test(accountId) || typeof requestId !== 'string' || !UUID.test(requestId)) {
      return NextResponse.json({ error: 'Pedido inválido.' }, { status: 400 })
    }

    const { data, error } = await admin
      .from('setup_help_requests')
      .update({ resolved_at: new Date().toISOString(), resolved_by: userId })
      .eq('id', requestId)
      .eq('account_id', accountId)
      .is('resolved_at', null)
      .select('id')
    if (error) {
      if (isMissingTable(error)) {
        return NextResponse.json(
          { error: 'Os pedidos de ajuda ainda não estão disponíveis (migration 086).' },
          { status: 409 },
        )
      }
      console.error('[agencia] resolve help request failed:', error.message)
      return NextResponse.json({ error: 'Não consegui marcar como resolvido.' }, { status: 500 })
    }
    // Someone else resolved it a moment ago: the panel just catches up.
    return NextResponse.json({ ok: true, resolved: (data ?? []).length > 0 })
  } catch (err) {
    return toErrorResponse(err)
  }
}
