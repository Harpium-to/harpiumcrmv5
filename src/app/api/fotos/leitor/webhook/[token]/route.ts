import { NextResponse } from 'next/server'

import { supabaseAdmin } from '@/lib/automations/admin-client'
import { isMissingTable } from '@/lib/auth/account-context'
import { parseUazapiConnection } from '@/lib/uazapi/parse'
import { decrypt } from '@/lib/whatsapp/encryption'

// Webhook of a "só fotos" connection (migration 102). It was registered
// for connection events only (setUazapiConnectionWebhook), and this
// route only ever records the state: a message that shows up anyway is
// dropped — it already reaches the CRM through the official API.
//
// The token in the path finds the row; a body carrying another
// instance's token is refused, as in the UAZAPI webhook.
export async function POST(
  request: Request,
  { params }: { params: Promise<{ token: string }> },
) {
  const { token } = await params
  const payload = (await request.json().catch(() => ({}))) as { token?: unknown }

  const admin = supabaseAdmin()
  const { data: row, error } = await admin
    .from('foto_leitores')
    .select('id, instance_token, escopo')
    .eq('webhook_token', token)
    .maybeSingle()
  if (error) {
    if (isMissingTable(error)) return NextResponse.json({ error: 'token inválido' }, { status: 404 })
    console.error('[fotos webhook] lookup failed:', error.message)
    return NextResponse.json({ error: 'erro no servidor' }, { status: 500 })
  }
  if (!row) return NextResponse.json({ error: 'token inválido' }, { status: 404 })

  if (row.instance_token && typeof payload.token === 'string') {
    let mine: string | null = null
    try {
      mine = decrypt(row.instance_token as string)
    } catch {
      mine = null
    }
    if (mine && payload.token !== mine) {
      return NextResponse.json({ error: 'token inválido' }, { status: 404 })
    }
  }

  const connection = parseUazapiConnection(payload)
  if (!connection) return NextResponse.json({ ok: true, ignored: true })

  const { error: upErr } = await admin
    .from('foto_leitores')
    .update({
      status: connection.status,
      ...(connection.status === 'connected' ? {} : { paired_phone: null }),
      updated_at: new Date().toISOString(),
    })
    .eq('id', row.id)
  if (upErr) console.error('[fotos webhook] status update failed:', upErr.message)
  if (connection.status !== 'connected') {
    console.warn(`[fotos webhook] ${row.escopo} reader is ${connection.status}`, connection.reason ?? '')
  }
  return NextResponse.json({ ok: true, connection: connection.status })
}
