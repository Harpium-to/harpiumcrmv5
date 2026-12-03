import { NextResponse } from 'next/server'

import { requireRole, toErrorResponse } from '@/lib/auth/account'
import { TransferError, transferirConversa } from '@/lib/atendimento/transferir'
import { closeRunById, describeStop } from '@/lib/ai/pending-replies'
import { supabaseAdmin } from '@/lib/flows/admin-client'
import { checkRateLimit, rateLimitResponse, RATE_LIMITS } from '@/lib/rate-limit'

type Params = { params: Promise<{ id: string }> }

/**
 * POST /api/ai/pending/[id]  (agent+)
 *
 * Stop an AI reply on its way (090, Fase 4), from the conversation:
 *
 *   { action: 'cancel' }     the reply does not go; the AI stays on
 *   { action: 'take_over' }  the reply does not go, the AI pauses on
 *                            this conversation and it becomes yours
 *
 * Who stopped it is kept on the row (`cancelled_by`) and the agent's
 * run says so in the monitor. Answers 409 when the reply already left.
 */
export async function POST(request: Request, { params }: Params) {
  try {
    const { supabase, accountId, userId } = await requireRole('agent')

    const limit = checkRateLimit(`ai-pending:${userId}`, RATE_LIMITS.send)
    if (!limit.success) return rateLimitResponse(limit)

    const { id } = await params
    const body = await request.json().catch(() => null)
    const action = body?.action
    if (action !== 'cancel' && action !== 'take_over') {
      return NextResponse.json({ error: 'Ação inválida' }, { status: 400 })
    }

    // Read through the caller's own client: a reply of another CRM is
    // simply not found.
    const { data: row, error: readErr } = await supabase
      .from('ai_pending_replies')
      .select('id, conversation_id, status, run_id')
      .eq('id', id)
      .eq('account_id', accountId)
      .maybeSingle()
    if (readErr) {
      console.error('[ai/pending] read error:', readErr)
      return NextResponse.json({ error: 'Falha ao carregar a resposta' }, { status: 500 })
    }
    if (!row) return NextResponse.json({ error: 'Resposta não encontrada' }, { status: 404 })

    // Only the server writes the queue (090 RLS): checked above, written here.
    const reason = action === 'take_over' ? 'assumir' : 'pessoa'
    const { data: stopped, error: upErr } = await supabaseAdmin()
      .from('ai_pending_replies')
      .update({ status: 'cancelled', cancel_reason: reason, cancelled_by: userId })
      .eq('id', id)
      .in('status', ['writing', 'waiting'])
      .select('id')
    if (upErr) {
      console.error('[ai/pending] cancel error:', upErr)
      return NextResponse.json({ error: 'Falha ao cancelar a resposta' }, { status: 500 })
    }
    const cancelled = Array.isArray(stopped) && stopped.length > 0
    if (!cancelled && row.status !== 'cancelled') {
      return NextResponse.json(
        { error: 'A resposta já foi enviada.', status: row.status },
        { status: 409 },
      )
    }
    if (cancelled) {
      await closeRunById(supabaseAdmin(), (row.run_id as string | null) ?? null, {
        status: 'skipped',
        // The monitor says who stopped it ("cancelled_by_person: Ana").
        reason: await describeStop(supabaseAdmin(), reason, userId),
      })
    }

    if (action === 'take_over') {
      // Same as "Assumir" on the AI banner: pause the AI here, then the
      // conversation is the caller's, through the one transfer path.
      const conversationId = row.conversation_id as string
      const { error: pauseErr } = await supabase
        .from('conversations')
        .update({ ai_autoreply_disabled: true })
        .eq('id', conversationId)
        .eq('account_id', accountId)
      if (pauseErr) {
        console.error('[ai/pending] pause error:', pauseErr)
        return NextResponse.json({ error: 'Falha ao pausar a IA' }, { status: 500 })
      }
      await transferirConversa(supabase, {
        conversationId,
        target: { kind: 'pessoa', userId },
        source: 'manual',
      })
    }

    return NextResponse.json({ ok: true, action })
  } catch (err) {
    if (err instanceof TransferError) {
      return NextResponse.json({ error: err.message }, { status: err.status })
    }
    return toErrorResponse(err)
  }
}
