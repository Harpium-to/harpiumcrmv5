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
  type SetupHelpState,
  type SetupSignals,
  type SetupState,
  type SetupSummary,
} from '@/lib/setup/steps'
import type { PersonWelcomeStatus } from '@/lib/setup/person'
import {
  loadPersonWelcome,
  loadSetup,
  loadSetupHelp,
  markEssentialsDone,
  requestSetupHelp,
  saveSetupChoices,
} from '@/lib/setup/store'
import { rpcErrorToResponse } from '@/lib/supabase/rpc-error'

/**
 * GET   /api/setup  (any member) — the first-steps list of this CRM,
 *                                  as this person sees it, and where
 *                                  their own welcome stands (Fase 4).
 * PATCH /api/setup  (admin+)     — leave a step for later, take it up
 *                                  again, accept the funnel as it is,
 *                                  hide or show the list, or ask the
 *                                  agency for help with a step (Fase 5).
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
  person: PersonWelcomeStatus,
  help: SetupHelpState,
): Promise<SetupSummary> {
  const viewer = {
    role: ctx.role,
    viaAgency: ctx.viaAgency,
    readOnly: ctx.status === 'suspended',
    person,
    help,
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

/**
 * Where the person asking stands on their own welcome (Fase 4). The
 * agency has no membership in a client CRM, and so no welcome there.
 */
function whoseWelcome(ctx: AccountContext): Promise<PersonWelcomeStatus> {
  if (ctx.viaAgency) return Promise.resolve('unavailable')
  return loadPersonWelcome(ctx.supabase, ctx.accountId, ctx.userId)
}

export async function GET() {
  try {
    const ctx = await getCurrentAccount()
    const [data, person, help] = await Promise.all([
      loadSetup(ctx.supabase, ctx.accountId),
      whoseWelcome(ctx),
      loadSetupHelp(ctx.supabase, ctx.accountId),
    ])
    if (!data) return NextResponse.json({ available: false })
    return NextResponse.json({
      available: true,
      setup: await summarize(ctx, data.signals, data.state, person, help),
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

    const [data, person, help] = await Promise.all([
      loadSetup(ctx.supabase, ctx.accountId),
      whoseWelcome(ctx),
      loadSetupHelp(ctx.supabase, ctx.accountId),
    ])
    if (!data) {
      return NextResponse.json(
        { error: 'Os primeiros passos ainda não estão disponíveis neste CRM.' },
        { status: 409 },
      )
    }

    if (action.type === 'help') {
      // The agency inside the CRM is who would answer; the database
      // refuses it too, this only says it in plain words.
      if (ctx.viaAgency) {
        return NextResponse.json(
          { error: 'Quem pede ajuda é a equipe do CRM.' },
          { status: 400 },
        )
      }
      try {
        if (!(await requestSetupHelp(ctx.supabase, ctx.accountId, action.step))) {
          return NextResponse.json(
            { error: 'O pedido de ajuda ainda não está disponível neste CRM.' },
            { status: 409 },
          )
        }
      } catch (err) {
        return rpcErrorToResponse(err as { code?: string; message?: string }, {
          fallback: 'Não consegui enviar o pedido de ajuda',
          migration: '086',
          log: 'setup/help',
        })
      }
      const asked = await loadSetupHelp(ctx.supabase, ctx.accountId)
      return NextResponse.json({
        available: true,
        setup: await summarize(ctx, data.signals, data.state, person, asked),
      })
    }

    const state = applySetupAction(data.state, action, new Date().toISOString())
    const hiddenBy = action.type === 'hide' ? ctx.userId : action.type === 'show' ? null : undefined
    await saveSetupChoices(ctx.supabase, ctx.accountId, state, hiddenBy)

    return NextResponse.json({
      available: true,
      setup: await summarize(ctx, data.signals, state, person, help),
    })
  } catch (err) {
    return toErrorResponse(err)
  }
}
