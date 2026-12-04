import { NextResponse } from 'next/server'

import { requireRole, toErrorResponse } from '@/lib/auth/account'
import { supabaseAdmin } from '@/lib/automations/admin-client'
import { SequenceError, listSequences } from '@/lib/api/v1/sequences'

// ============================================================
// GET /api/sequencias?contact_id= — the CRM's active sequences (the
// "manual" automations) and which are running for that contact. For
// "Iniciar sequência" in the conversation and in Contatos (A2.6); the
// Chrome extension has its own route under /api/v1.
// ============================================================

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export async function GET(request: Request) {
  let ctx
  try {
    ctx = await requireRole('agent')
  } catch (err) {
    return toErrorResponse(err)
  }
  const contactId = new URL(request.url).searchParams.get('contact_id')
  try {
    const sequences = await listSequences(
      supabaseAdmin(),
      ctx.accountId,
      contactId && UUID.test(contactId) ? contactId : null,
    )
    return NextResponse.json({ sequences })
  } catch (err) {
    if (err instanceof SequenceError) return NextResponse.json({ error: err.message }, { status: err.status })
    throw err
  }
}
