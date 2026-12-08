import { NextResponse } from 'next/server'

import { getCurrentAccount, requireRole } from '@/lib/auth/account'
import { supabaseAdmin } from '@/lib/automations/admin-client'
import { leitorErrorResponse, phoneFromBody } from '@/lib/fotos/http'
import { conectarLeitor, desconectarLeitor, statusLeitor } from '@/lib/fotos/leitor'
import { resolvePublicOrigin } from '@/lib/http/base-url'

// The CRM's "só fotos" reader (migration 102, Fase 2b): a second
// connection on the CRM's own number that only asks WhatsApp for the
// contacts' pictures. See src/lib/fotos/leitor.ts.
//
//   GET     state, with the QR or code while pairing — any member
//   POST    { phone? } start pairing (QR, or the 8-digit code) — admins
//   DELETE  unlink — admins

export async function GET() {
  try {
    const ctx = await getCurrentAccount()
    return NextResponse.json(await statusLeitor(supabaseAdmin(), { escopo: 'crm', accountId: ctx.accountId }))
  } catch (err) {
    return leitorErrorResponse(err, 'GET /api/fotos/leitor')
  }
}

export async function POST(request: Request) {
  try {
    const ctx = await requireRole('admin')
    const body = await request.json().catch(() => null)
    const origin = resolvePublicOrigin(request, 'POST /api/fotos/leitor')
    if (!origin) {
      return NextResponse.json(
        { error: 'Não foi possível determinar a URL pública do sistema. Defina NEXT_PUBLIC_SITE_URL.' },
        { status: 500 },
      )
    }
    const result = await conectarLeitor(
      supabaseAdmin(),
      { escopo: 'crm', accountId: ctx.accountId },
      { origin, phone: phoneFromBody(body), createdBy: ctx.userId },
    )
    return NextResponse.json({ ok: true, ...result })
  } catch (err) {
    return leitorErrorResponse(err, 'POST /api/fotos/leitor')
  }
}

export async function DELETE() {
  try {
    const ctx = await requireRole('admin')
    await desconectarLeitor(supabaseAdmin(), { escopo: 'crm', accountId: ctx.accountId })
    return NextResponse.json({ ok: true })
  } catch (err) {
    return leitorErrorResponse(err, 'DELETE /api/fotos/leitor')
  }
}
