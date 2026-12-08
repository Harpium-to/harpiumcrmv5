// ============================================================
// /api/agencia/fotos — the agency's lookup number for contact pictures
// (Fase 2c, migration 102). The last resort for CRMs with no
// connection of their own; off until a super admin turns it on.
//
//   GET     state, test result and whether it is on — agency members
//   POST    { phone? } link the spare chip (QR or 8-digit code)
//   PATCH   { ativo: boolean } use it, or stop using it
//   DELETE  unlink (also turns it off)
//
// Everything but GET is super_admin only.
// ============================================================

import { NextResponse } from 'next/server'

import { requireAgencia } from '@/lib/agencia/guard'
import { limiteDiarioAgencia } from '@/lib/fotos/fontes'
import { leitorErrorResponse, phoneFromBody } from '@/lib/fotos/http'
import {
  carregarLeitor,
  conectarLeitor,
  desconectarLeitor,
  LeitorError,
  statusLeitor,
} from '@/lib/fotos/leitor'
import { resolvePublicOrigin } from '@/lib/http/base-url'

const AGENCIA = { escopo: 'agencia' } as const

export async function GET() {
  try {
    const { admin } = await requireAgencia('manager')
    const status = await statusLeitor(admin, AGENCIA)
    const row = await carregarLeitor(admin, AGENCIA)
    return NextResponse.json({
      ...status,
      ativo: row?.ativo ?? false,
      teste_em: row?.teste_em ?? null,
      teste_resultado: row?.teste_resultado ?? null,
      limite_dia: limiteDiarioAgencia(),
    })
  } catch (err) {
    return leitorErrorResponse(err, 'GET /api/agencia/fotos')
  }
}

export async function POST(request: Request) {
  try {
    const { admin, userId } = await requireAgencia('super_admin')
    const origin = resolvePublicOrigin(request, 'POST /api/agencia/fotos')
    if (!origin) {
      return NextResponse.json(
        { error: 'Não foi possível determinar a URL pública do sistema. Defina NEXT_PUBLIC_SITE_URL.' },
        { status: 500 },
      )
    }
    const body = await request.json().catch(() => null)
    const result = await conectarLeitor(admin, AGENCIA, { origin, phone: phoneFromBody(body), createdBy: userId })
    return NextResponse.json({ ok: true, ...result })
  } catch (err) {
    return leitorErrorResponse(err, 'POST /api/agencia/fotos')
  }
}

export async function PATCH(request: Request) {
  try {
    const { admin } = await requireAgencia('super_admin')
    const body = (await request.json().catch(() => null)) as { ativo?: unknown } | null
    if (typeof body?.ativo !== 'boolean') {
      return NextResponse.json({ error: 'Informe ativo (true ou false).' }, { status: 400 })
    }
    const row = await carregarLeitor(admin, AGENCIA)
    if (!row) throw new LeitorError('Conecte o número da agência primeiro.', 409)
    if (body.ativo && row.status !== 'connected') {
      throw new LeitorError('O número da agência não está conectado.', 409)
    }
    const { error } = await admin
      .from('foto_leitores')
      .update({ ativo: body.ativo, updated_at: new Date().toISOString() })
      .eq('id', row.id)
    if (error) throw error
    return NextResponse.json({ ok: true, ativo: body.ativo })
  } catch (err) {
    return leitorErrorResponse(err, 'PATCH /api/agencia/fotos')
  }
}

export async function DELETE() {
  try {
    const { admin } = await requireAgencia('super_admin')
    await desconectarLeitor(admin, AGENCIA)
    return NextResponse.json({ ok: true })
  } catch (err) {
    return leitorErrorResponse(err, 'DELETE /api/agencia/fotos')
  }
}
