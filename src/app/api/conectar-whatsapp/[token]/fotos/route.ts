// ============================================================
// /api/conectar-whatsapp/<token>/fotos — the optional photos step of
// the link without login (Fase 2b, migration 102).
//
//   GET   state of the CRM's "só fotos" reader (QR or code while pairing)
//   POST  { phone? } link it: a QR, or the 8-digit code typed on the
//         phone — the only way when the link is open on that same phone
//
// Works while the link is usable and for a day after it connected the
// WhatsApp (findFotosConnectLink). Only for CRMs on the official API
// in coexistence: the reader is a device of the WhatsApp Business app.
// ============================================================

import { NextResponse } from 'next/server'

import { leitorErrorResponse, phoneFromBody } from '@/lib/fotos/http'
import { conectarLeitor, statusLeitor } from '@/lib/fotos/leitor'
import { resolvePublicOrigin } from '@/lib/http/base-url'
import { checkRateLimit, rateLimitResponse, RATE_LIMITS } from '@/lib/rate-limit'
import { supabaseAdmin } from '@/lib/whatsapp/admin-client'
import { findFotosConnectLink } from '@/lib/whatsapp/connect-links'

const GONE = 'Este link não vale mais. Peça outro para quem enviou.'
const NOT_COEX =
  'As fotos por aqui são para o número que continua no WhatsApp Business do celular. Conecte o WhatsApp primeiro.'

function clientIp(request: Request): string {
  return (
    request.headers.get('x-forwarded-for')?.split(',')[0].trim() ||
    request.headers.get('x-real-ip')?.trim() ||
    'unknown'
  )
}

async function coexistence(accountId: string): Promise<boolean> {
  const { data } = await supabaseAdmin()
    .from('whatsapp_config')
    .select('status, connection_mode')
    .eq('account_id', accountId)
    .maybeSingle()
  return data?.status === 'connected' && data?.connection_mode === 'coexistence'
}

export async function GET(request: Request, { params }: { params: Promise<{ token: string }> }) {
  const limit = checkRateLimit(`wa-connect-fotos-get:${clientIp(request)}`, RATE_LIMITS.adminAction)
  if (!limit.success) return rateLimitResponse(limit)
  try {
    const { token } = await params
    const admin = supabaseAdmin()
    const link = await findFotosConnectLink(admin, token)
    if (!link) return NextResponse.json({ error: GONE }, { status: 410 })
    const eligible = await coexistence(link.accountId)
    const status = await statusLeitor(admin, { escopo: 'crm', accountId: link.accountId })
    return NextResponse.json({ ...status, eligible })
  } catch (err) {
    return leitorErrorResponse(err, 'GET /api/conectar-whatsapp/fotos')
  }
}

export async function POST(request: Request, { params }: { params: Promise<{ token: string }> }) {
  const limit = checkRateLimit(`wa-connect-fotos:${clientIp(request)}`, RATE_LIMITS.adminAction)
  if (!limit.success) return rateLimitResponse(limit)
  try {
    const { token } = await params
    const admin = supabaseAdmin()
    const link = await findFotosConnectLink(admin, token)
    if (!link) return NextResponse.json({ error: GONE }, { status: 410 })
    if (!(await coexistence(link.accountId))) {
      return NextResponse.json({ error: NOT_COEX }, { status: 409 })
    }
    const origin = resolvePublicOrigin(request, 'POST /api/conectar-whatsapp/fotos')
    if (!origin) {
      return NextResponse.json({ error: 'Conexão indisponível no momento.' }, { status: 500 })
    }
    const body = await request.json().catch(() => null)
    const result = await conectarLeitor(
      admin,
      { escopo: 'crm', accountId: link.accountId },
      { origin, phone: phoneFromBody(body), createdBy: link.createdBy },
    )
    return NextResponse.json({ ok: true, ...result })
  } catch (err) {
    return leitorErrorResponse(err, 'POST /api/conectar-whatsapp/fotos')
  }
}
