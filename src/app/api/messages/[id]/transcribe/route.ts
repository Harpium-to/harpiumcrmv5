import { NextResponse } from 'next/server'

import { supabaseAdmin } from '@/lib/ai/admin-client'
import { FAILURE_TEXT, transcribeMessage } from '@/lib/ai/transcricao'
import { requireRole, toErrorResponse } from '@/lib/auth/account'
import { checkRateLimit, rateLimitResponse, RATE_LIMITS } from '@/lib/rate-limit'

type Params = { params: Promise<{ id: string }> }

/**
 * POST /api/messages/[id]/transcribe  (agent+)
 *
 * "Transcrever" on a received audio (C7, migration 095): the audio
 * becomes text with the CRM's OpenAI key, is stored on the message (the
 * whole team sees it) and its cost goes to the Custos screen.
 *
 * The person's own session must see the message (RLS); the work is done
 * with the service role, which reads the key and writes the text.
 */
export async function POST(_request: Request, { params }: Params) {
  try {
    const { supabase, accountId, userId } = await requireRole('agent')

    const userLimit = checkRateLimit(`transcribe:${userId}`, RATE_LIMITS.aiDraft)
    if (!userLimit.success) return rateLimitResponse(userLimit)
    const accountLimit = checkRateLimit(`transcribe-acct:${accountId}`, RATE_LIMITS.aiDraftAccount)
    if (!accountLimit.success) return rateLimitResponse(accountLimit)

    const { id } = await params
    const { data: visible } = await supabase.from('messages').select('id').eq('id', id).maybeSingle()
    if (!visible) return NextResponse.json({ error: FAILURE_TEXT.not_found }, { status: 404 })

    const result = await transcribeMessage(supabaseAdmin(), { accountId, messageId: id })
    if (!result.ok) {
      const status = result.error === 'not_found' ? 404 : result.error === 'no_key' || result.error === 'not_audio' ? 400 : 502
      return NextResponse.json({ error: FAILURE_TEXT[result.error], code: result.error }, { status })
    }
    return NextResponse.json({ transcript: result.text })
  } catch (err) {
    return toErrorResponse(err)
  }
}
