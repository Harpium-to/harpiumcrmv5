import { NextResponse } from 'next/server'

import { requireRole, toErrorResponse } from '@/lib/auth/account'
import { checkRateLimit, rateLimitResponse, RATE_LIMITS } from '@/lib/rate-limit'

type Params = { params: Promise<{ id: string }> }

/**
 * POST /api/conversations/[id]/descartar-aviso  (agent+)
 *
 * "Descartar" on the "esperando resposta há…" warning: a test, or a
 * customer nobody needs to answer. Clears both waits — the handoff one
 * (058, needs_human_since) and the "sem resposta" one (096,
 * awaiting_reply_since) — so the banner, the red row and the
 * "Sem resposta" filter let go. Nothing else changes: the AI stays as
 * it was, whoever has the conversation keeps it, and the customer's
 * next message starts a new wait as usual.
 */
export async function POST(_request: Request, { params }: Params) {
  try {
    const { supabase, accountId, userId } = await requireRole('agent')

    const limit = checkRateLimit(`descartar-aviso:${userId}`, RATE_LIMITS.send)
    if (!limit.success) return rateLimitResponse(limit)

    const { id } = await params
    const { data, error } = await supabase
      .from('conversations')
      .update({ needs_human_since: null, awaiting_reply_since: null })
      .eq('id', id)
      .eq('account_id', accountId)
      .select('id')
    if (error) {
      console.error('[descartar-aviso] update error:', error)
      return NextResponse.json({ error: 'Não foi possível descartar o aviso' }, { status: 500 })
    }
    if (!data || data.length === 0) {
      return NextResponse.json({ error: 'Conversa não encontrada' }, { status: 404 })
    }
    return NextResponse.json({ ok: true })
  } catch (err) {
    return toErrorResponse(err)
  }
}
