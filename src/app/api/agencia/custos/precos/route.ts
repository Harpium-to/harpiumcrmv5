// ============================================================
// /api/agencia/custos/precos — the agency's price tables (094).
//
//   PUT    { kind: 'ia', ...price }        add or change a model's price
//   PUT    { kind: 'whatsapp', ...price }  add or change a category's price
//   DELETE ?kind=ia&provider=&model=       / ?kind=whatsapp&country=&category=
//
// super_admin only; the tables have no client write policy, the write
// goes through the service role. A new price applies to calls from
// now on (each call is priced when logged), never to the past.
// ============================================================

import { NextResponse } from 'next/server'

import { requireAgencia } from '@/lib/agencia/guard'
import { toErrorResponse } from '@/lib/auth/account'
import { parseAiPrice, parseWhatsappPrice } from '@/lib/custos/agencia'
import { clearPriceCache } from '@/lib/custos/precos'

const bad = (error: string) => NextResponse.json({ error }, { status: 400 })

export async function PUT(request: Request) {
  try {
    const { admin, userId } = await requireAgencia('super_admin')
    const body = (await request.json().catch(() => null)) as Record<string, unknown> | null
    if (!body) return bad('Corpo inválido.')
    const now = new Date().toISOString()

    if (body.kind === 'ia') {
      const price = parseAiPrice(body)
      if (typeof price === 'string') return bad(price)
      const { error } = await admin
        .from('ai_model_prices')
        .upsert({ ...price, updated_at: now, updated_by: userId }, { onConflict: 'provider,model' })
      if (error) return NextResponse.json({ error: error.message }, { status: 500 })
      // This instance at once; the others within five minutes.
      clearPriceCache()
      return NextResponse.json({ ok: true })
    }
    if (body.kind === 'whatsapp') {
      const price = parseWhatsappPrice(body)
      if (typeof price === 'string') return bad(price)
      const { error } = await admin
        .from('whatsapp_category_prices')
        .upsert({ ...price, updated_at: now, updated_by: userId }, { onConflict: 'country,category' })
      if (error) return NextResponse.json({ error: error.message }, { status: 500 })
      return NextResponse.json({ ok: true })
    }
    return bad('Informe kind: ia ou whatsapp.')
  } catch (err) {
    return toErrorResponse(err)
  }
}

export async function DELETE(request: Request) {
  try {
    const { admin } = await requireAgencia('super_admin')
    const p = new URL(request.url).searchParams
    if (p.get('kind') === 'ia') {
      const { error } = await admin
        .from('ai_model_prices')
        .delete()
        .eq('provider', p.get('provider') ?? '')
        .eq('model', p.get('model') ?? '')
      if (error) return NextResponse.json({ error: error.message }, { status: 500 })
      clearPriceCache()
      return NextResponse.json({ ok: true })
    }
    if (p.get('kind') === 'whatsapp') {
      const { error } = await admin
        .from('whatsapp_category_prices')
        .delete()
        .eq('country', p.get('country') ?? '')
        .eq('category', p.get('category') ?? '')
      if (error) return NextResponse.json({ error: error.message }, { status: 500 })
      return NextResponse.json({ ok: true })
    }
    return bad('Informe kind: ia ou whatsapp.')
  } catch (err) {
    return toErrorResponse(err)
  }
}
