import { NextResponse } from 'next/server'

import { requireRole, toErrorResponse, type AccountContext } from '@/lib/auth/account'
import { supabaseAdmin } from '@/lib/automations/admin-client'
import { createAutomationFromDraft } from '@/lib/automations/create-from-draft'
import { loadStepsTree, type BuilderStepInput, type BuilderStepNode } from '@/lib/automations/steps-tree'
import { swapOldFollowUp } from '@/lib/automations/templates'

// ============================================================
// "Trocar pelo follow-up novo" (A1.1, decision 5): only when the
// person presses it. The old "Lembrete de retorno" (any message → wait
// → message) becomes a "Cliente sem responder" with the same wait and
// the same messages; the old one is switched off and renamed, never
// deleted.
// ============================================================

export async function POST(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  let ctx: AccountContext
  try {
    ctx = await requireRole('agent')
  } catch (err) {
    return toErrorResponse(err)
  }

  const admin = supabaseAdmin()
  const { data: old, error } = await admin
    .from('automations')
    .select('*')
    .eq('id', id)
    .eq('account_id', ctx.accountId)
    .maybeSingle()
  if (error) return NextResponse.json({ error: error.message }, { status: 500 })
  if (!old) return NextResponse.json({ error: 'Não encontrado' }, { status: 404 })

  const tree = await loadStepsTree(id)
  const swap = swapOldFollowUp(String(old.trigger_type), tree as unknown as SwapNode[])
  if (!swap) {
    return NextResponse.json({ error: 'Essa automação não é o lembrete de retorno antigo' }, { status: 400 })
  }

  const created = await createAutomationFromDraft(admin, {
    accountId: ctx.accountId,
    userId: ctx.userId,
    draft: {
      name: String(old.name),
      description: 'Lembra o cliente que parou de responder. Para sozinho se ele responder.',
      trigger_type: 'customer_silent',
      trigger_config: swap.trigger_config,
      steps: stripIds(swap.steps as unknown as BuilderStepNode[]),
    },
    // On if the old one was on (and the new one passes the checks).
    active: old.is_active === true,
  })
  if ('error' in created) return NextResponse.json({ error: created.error }, { status: 500 })

  await admin
    .from('automations')
    .update({ is_active: false, name: `${String(old.name).slice(0, 180)} (antigo)` })
    .eq('id', id)
    .eq('account_id', ctx.accountId)

  return NextResponse.json({ automation: created.automation, active: created.active }, { status: 201 })
}

type SwapNode = { step_type: string; step_config: Record<string, unknown>; branches?: { yes: SwapNode[]; no: SwapNode[] } }

/** New rows get new ids: the old ones still belong to the old automation. */
function stripIds(nodes: BuilderStepNode[]): BuilderStepInput[] {
  return nodes.map((n) => ({
    step_type: n.step_type,
    step_config: n.step_config ?? {},
    ...(n.branches
      ? { branches: { yes: stripIds(n.branches.yes ?? []), no: stripIds(n.branches.no ?? []) } }
      : {}),
  }))
}
