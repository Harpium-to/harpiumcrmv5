import { NextResponse } from 'next/server'

import { requireRole, toErrorResponse, type AccountContext } from '@/lib/auth/account'
import { supabaseAdmin } from '@/lib/automations/admin-client'
import { createAutomationFromDraft } from '@/lib/automations/create-from-draft'
import type { BuilderStepInput } from '@/lib/automations/steps-tree'
import { isSuggestionKind, suggestionDraft } from '@/lib/automations/suggestions'

// ============================================================
// A suggestion card's buttons (A4, migration 093):
//   accept   "Ver como ficaria": the automation is created, OFF, and
//            the card turns into its result. A repeated message
//            becomes a quick reply instead.
//   dismiss  "Agora não": the kind may come back in 30 days.
//   never    "Não sugerir mais".
// Writes go through here (the table refuses them from the browser).
// ============================================================

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  let ctx: AccountContext
  try {
    ctx = await requireRole('agent')
  } catch (err) {
    return toErrorResponse(err)
  }

  const body = (await request.json().catch(() => null)) as { action?: string } | null
  const action = body?.action
  if (action !== 'accept' && action !== 'dismiss' && action !== 'never') {
    return NextResponse.json({ error: 'ação inválida' }, { status: 400 })
  }

  const admin = supabaseAdmin()
  const { data: row, error } = await admin
    .from('automation_suggestions')
    .select('id, kind, status, details')
    .eq('id', id)
    .eq('account_id', ctx.accountId)
    .maybeSingle()
  if (error) return NextResponse.json({ error: error.message }, { status: 500 })
  if (!row) return NextResponse.json({ error: 'Sugestão não encontrada' }, { status: 404 })
  if (row.status !== 'new') {
    return NextResponse.json({ error: 'Essa sugestão já foi decidida' }, { status: 409 })
  }

  const decided = { decided_by: ctx.userId, decided_at: new Date().toISOString() }

  if (action !== 'accept') {
    const { error: upErr } = await admin
      .from('automation_suggestions')
      .update({ status: action === 'never' ? 'never' : 'dismissed', ...decided })
      .eq('id', id)
      .eq('status', 'new')
    if (upErr) return NextResponse.json({ error: upErr.message }, { status: 500 })
    return NextResponse.json({ ok: true })
  }

  const kind = row.kind as string
  if (!isSuggestionKind(kind)) return NextResponse.json({ error: 'Sugestão desconhecida' }, { status: 400 })
  const details = (row.details ?? {}) as Record<string, unknown>

  if (kind === 'quick_reply') {
    const text = typeof details.text === 'string' ? details.text.trim() : ''
    if (!text) return NextResponse.json({ error: 'A mensagem da sugestão está vazia' }, { status: 400 })
    const title = text.split('\n')[0].slice(0, 40).trim() || 'Resposta rápida'
    const { data: qr, error: qrErr } = await admin
      .from('quick_replies')
      .insert({ account_id: ctx.accountId, user_id: ctx.userId, title, kind: 'text', content_text: text })
      .select('id')
      .single()
    if (qrErr || !qr) return NextResponse.json({ error: qrErr?.message ?? 'falha ao salvar' }, { status: 500 })
    await admin.from('automation_suggestions').update({ status: 'accepted', ...decided }).eq('id', id)
    return NextResponse.json({ quick_reply_id: qr.id })
  }

  const draft = suggestionDraft(kind, details)
  if (!draft) return NextResponse.json({ error: 'Sugestão sem automação' }, { status: 400 })
  const created = await createAutomationFromDraft(admin, {
    accountId: ctx.accountId,
    userId: ctx.userId,
    draft: {
      name: draft.name,
      description: draft.description,
      trigger_type: draft.trigger_type,
      trigger_config: draft.trigger_config as unknown as Record<string, unknown>,
      steps: draft.steps as unknown as BuilderStepInput[],
    },
  })
  if ('error' in created) return NextResponse.json({ error: created.error }, { status: 500 })

  await admin
    .from('automation_suggestions')
    .update({ status: 'accepted', automation_id: created.automation.id, ...decided })
    .eq('id', id)
  return NextResponse.json({ automation_id: created.automation.id }, { status: 201 })
}
