import { NextResponse } from 'next/server'

import { requireRole, toErrorResponse } from '@/lib/auth/account'
import { supabaseAdmin } from '@/lib/automations/admin-client'
import { SequenceError, startSequence, stopSequence } from '@/lib/api/v1/sequences'

// ============================================================
// POST /api/sequencias/{id} — start or stop a sequence (A2.6).
//
//   { acao: "iniciar", contact_ids: [...] }  one contact from the
//        conversation, or several from Contatos (up to 30 a request;
//        the CRM's daily limit of starts still applies).
//   { acao: "parar", contact_id }
//
// Same rules as the extension (lib/api/v1/sequences.ts): sequence on,
// contact not opted out, has a conversation, not already running.
// ============================================================

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const MAX_PER_REQUEST = 30
/** Each start may send its first message now; leave room before the platform's timeout. */
const BUDGET_MS = 18_000

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  let ctx
  try {
    ctx = await requireRole('agent')
  } catch (err) {
    return toErrorResponse(err)
  }
  const { id } = await params
  if (!UUID.test(id)) return NextResponse.json({ error: 'Sequência não encontrada' }, { status: 404 })
  const body = (await request.json().catch(() => null)) as
    | { acao?: string; contact_ids?: unknown; contact_id?: unknown }
    | null
  const admin = supabaseAdmin()

  if (body?.acao === 'parar') {
    const contactId = typeof body.contact_id === 'string' ? body.contact_id : ''
    if (!UUID.test(contactId)) return NextResponse.json({ error: 'informe o contato' }, { status: 400 })
    try {
      return NextResponse.json(await stopSequence(admin, ctx.accountId, id, contactId))
    } catch (err) {
      if (err instanceof SequenceError) return NextResponse.json({ error: err.message }, { status: err.status })
      throw err
    }
  }

  if (body?.acao !== 'iniciar') return NextResponse.json({ error: 'ação inválida' }, { status: 400 })
  const ids = Array.isArray(body.contact_ids)
    ? [...new Set(body.contact_ids.filter((x): x is string => typeof x === 'string' && UUID.test(x)))]
    : []
  if (ids.length === 0) return NextResponse.json({ error: 'escolha ao menos um contato' }, { status: 400 })
  if (ids.length > MAX_PER_REQUEST) {
    return NextResponse.json(
      { error: `No máximo ${MAX_PER_REQUEST} contatos por vez.` },
      { status: 400 },
    )
  }

  const started: string[] = []
  const failed: { contact_id: string; error: string }[] = []
  const deadline = Date.now() + BUDGET_MS
  let left = 0
  for (const contactId of ids) {
    if (Date.now() > deadline) {
      left++
      continue
    }
    try {
      await startSequence(admin, ctx.accountId, id, contactId)
      started.push(contactId)
    } catch (err) {
      const message = err instanceof SequenceError ? err.message : 'Não consegui iniciar.'
      failed.push({ contact_id: contactId, error: message })
      // The sequence itself is the problem (off, missing, invalid, the
      // daily limit): the rest would fail the same way.
      if (err instanceof SequenceError && ['not_found', 'inactive', 'invalid_sequence', 'daily_limit'].includes(err.code)) {
        break
      }
    }
  }
  return NextResponse.json({ started: started.length, failed, left })
}
