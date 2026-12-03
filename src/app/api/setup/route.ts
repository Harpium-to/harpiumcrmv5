import { NextResponse } from 'next/server'

import {
  getCurrentAccount,
  requireRole,
  toErrorResponse,
  type AccountContext,
} from '@/lib/auth/account'
import { hasMinRole } from '@/lib/auth/roles'
import {
  applySetupAction,
  computeSetup,
  parseSetupAction,
  type SetupSignals,
  type SetupState,
  type SetupSummary,
} from '@/lib/setup/steps'
import { loadSetup, markEssentialsDone, saveSetupChoices } from '@/lib/setup/store'

/**
 * GET   /api/setup  (any member) — the first-steps list of this CRM,
 *                                  as this person sees it.
 * PATCH /api/setup  (admin+)     — leave a step for later, take it up
 *                                  again, accept the funnel as it is,
 *                                  hide or show the list.
 *
 * `{ available: false }` means migration 083 is not applied: the
 * screens show nothing, as before.
 */
/**
 * The list as this person sees it. The first time someone who may write
 * sees every essential done, write it down: from then on the card is
 * gone for good, and the agency can read when this CRM got ready.
 *
 * Both verbs go through here: the last essential can be finished by a
 * click ("Já está bom assim") as well as by the CRM's own data.
 */
async function summarize(
  ctx: AccountContext,
  signals: SetupSignals,
  state: SetupState,
): Promise<SetupSummary> {
  const viewer = {
    role: ctx.role,
    viaAgency: ctx.viaAgency,
    readOnly: ctx.status === 'suspended',
  }
  const setup = computeSetup(signals, state, viewer)
  if (
    !setup.complete ||
    setup.completedAt !== null ||
    ctx.status === 'suspended' ||
    !hasMinRole(ctx.role, 'admin')
  ) {
    return setup
  }
  const now = new Date().toISOString()
  if (!(await markEssentialsDone(ctx.supabase, ctx.accountId, now))) return setup
  return computeSetup(signals, { ...state, essentialsDoneAt: now }, viewer)
}

export async function GET() {
  try {
    const ctx = await getCurrentAccount()
    const data = await loadSetup(ctx.supabase, ctx.accountId)
    if (!data) return NextResponse.json({ available: false })
    return NextResponse.json({
      available: true,
      setup: await summarize(ctx, data.signals, data.state),
    })
  } catch (err) {
    return toErrorResponse(err)
  }
}

export async function PATCH(request: Request) {
  try {
    const ctx = await requireRole('admin')
    const action = parseSetupAction(await request.json().catch(() => null))
    if (!action) return NextResponse.json({ error: 'Pedido inválido' }, { status: 400 })

    const data = await loadSetup(ctx.supabase, ctx.accountId)
    if (!data) {
      return NextResponse.json(
        { error: 'Os primeiros passos ainda não estão disponíveis neste CRM.' },
        { status: 409 },
      )
    }

    const state = applySetupAction(data.state, action, new Date().toISOString())
    const hiddenBy = action.type === 'hide' ? ctx.userId : action.type === 'show' ? null : undefined
    await saveSetupChoices(ctx.supabase, ctx.accountId, state, hiddenBy)

    return NextResponse.json({
      available: true,
      setup: await summarize(ctx, data.signals, state),
    })
  } catch (err) {
    return toErrorResponse(err)
  }
}
