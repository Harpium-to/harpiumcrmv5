// POST /api/agencia/fotos/teste — ask the agency number for the
// pictures of 30 real contacts and count the answers (Fase 2c). Only
// the counts are kept. super_admin only.

import { NextResponse } from 'next/server'

import { requireAgencia } from '@/lib/agencia/guard'
import { leitorErrorResponse } from '@/lib/fotos/http'
import { testarNumeroAgencia } from '@/lib/fotos/teste'

export const maxDuration = 60

export async function POST() {
  try {
    const { admin } = await requireAgencia('super_admin')
    return NextResponse.json({ ok: true, resultado: await testarNumeroAgencia(admin) })
  } catch (err) {
    return leitorErrorResponse(err, 'POST /api/agencia/fotos/teste')
  }
}
