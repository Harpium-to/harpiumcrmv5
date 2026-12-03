import { NextResponse } from 'next/server'

import { getCurrentAccount, toErrorResponse } from '@/lib/auth/account'
import { loadPersonWelcomeData, markPersonWelcomed } from '@/lib/setup/store'
import { rpcErrorToResponse } from '@/lib/supabase/rpc-error'

/**
 * The person's own welcome (docs/plano-primeiros-passos.md, Fase 4):
 * the three screens an attendant or a viewer sees on the first visit.
 * Any member may read and finish their own — it is about them, not
 * about the CRM, so a suspended CRM does not refuse it either.
 *
 * GET   what the screens start from: the person's name and photo,
 *       their role, "Receber conversas" and where the welcome stands.
 * POST  { action: 'seen' } — finished or closed: it never opens by
 *       itself again.
 *
 * `{ available: false }` means there is no welcome for this person
 * here: migration 085 is not applied, or they are in the CRM without
 * a membership (the agency, by the owner's consent).
 */

const UNAVAILABLE = 'As boas-vindas ainda não estão disponíveis neste CRM.'

export async function GET() {
  try {
    const ctx = await getCurrentAccount()
    const person = ctx.viaAgency
      ? null
      : await loadPersonWelcomeData(ctx.supabase, {
          accountId: ctx.accountId,
          userId: ctx.userId,
          crm: ctx.account.name,
          readOnly: ctx.status === 'suspended',
        })
    return NextResponse.json(person ? { available: true, person } : { available: false }, {
      headers: { 'Cache-Control': 'no-store' },
    })
  } catch (err) {
    return toErrorResponse(err)
  }
}

export async function POST(request: Request) {
  try {
    const ctx = await getCurrentAccount()
    const body = (await request.json().catch(() => null)) as { action?: unknown } | null
    if (body?.action !== 'seen') {
      return NextResponse.json({ error: 'Pedido inválido' }, { status: 400 })
    }
    // The agency has no welcome to close: nothing to write, nothing wrong.
    if (ctx.viaAgency) return NextResponse.json({ ok: true })

    try {
      if (!(await markPersonWelcomed(ctx.supabase, ctx.accountId))) {
        return NextResponse.json({ error: UNAVAILABLE }, { status: 409 })
      }
    } catch (err) {
      const e = err as { code?: unknown; message?: unknown } | null
      if (e && typeof e.code === 'string') {
        return rpcErrorToResponse(
          { code: e.code, message: typeof e.message === 'string' ? e.message : undefined },
          { fallback: 'Não foi possível salvar. Tente de novo.', migration: '085', log: 'setup/person' },
        )
      }
      throw err
    }
    return NextResponse.json({ ok: true })
  } catch (err) {
    return toErrorResponse(err)
  }
}
