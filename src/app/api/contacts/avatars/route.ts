import { NextResponse } from 'next/server'

import { getCurrentAccount, toErrorResponse } from '@/lib/auth/account'
import { supabaseAdmin } from '@/lib/automations/admin-client'
import { AVATARS_PER_CALL, refreshContactAvatars } from '@/lib/contacts/avatar'
import { isUuid } from '@/lib/plataforma/access'
import { getUazapiConfig, isUazapiReady } from '@/lib/uazapi/config'
import { decrypt } from '@/lib/whatsapp/encryption'

// POST /api/contacts/avatars  { ids: string[] }  →  { available, photos: { [contactId]: url } }
//
// The Inbox asks for the WhatsApp pictures of the conversations it
// shows that have none yet (migration 087, src/lib/contacts/avatar.ts).
// A contact is asked about at most once a week, whoever asks, so
// sending the same ids again is cheap. `available: false` means this
// CRM has no UAZAPI connection to ask through — the official API never
// hands out the customer's picture — and the Inbox stops asking.

export const maxDuration = 60

export async function POST(request: Request) {
  try {
    const ctx = await getCurrentAccount()
    const body = (await request.json().catch(() => null)) as { ids?: unknown } | null
    if (!body || !Array.isArray(body.ids)) {
      return NextResponse.json({ error: 'Pedido inválido' }, { status: 400 })
    }
    const ids = [...new Set(body.ids.filter(isUuid))].slice(0, AVATARS_PER_CALL)
    // A suspended CRM is read-only: nothing is saved there.
    if (ids.length === 0 || ctx.status === 'suspended') {
      return NextResponse.json({ available: true, photos: {} })
    }

    const admin = supabaseAdmin()
    const cfg = await getUazapiConfig(admin, ctx.accountId)
    // A phone that is not paired answers nothing: don't ask it 60 times
    // an hour. (The webhook path keeps asking, since a message arriving
    // means it is connected whatever this cached status says.)
    if (
      !cfg ||
      !isUazapiReady(cfg) ||
      cfg.status !== 'connected' ||
      !cfg.base_url ||
      !cfg.instance_token
    ) {
      return NextResponse.json({ available: false, photos: {} })
    }
    let token: string
    try {
      token = decrypt(cfg.instance_token)
    } catch {
      return NextResponse.json({ available: false, photos: {} })
    }

    // Only contacts this person can see in this CRM (RLS), whatever ids came.
    const { data, error } = await ctx.supabase
      .from('contacts')
      .select('id')
      .eq('account_id', ctx.accountId)
      .in('id', ids)
    if (error) {
      console.error('[contacts/avatars] lookup failed:', error.message)
      return NextResponse.json({ error: 'Não consegui ler os contatos' }, { status: 500 })
    }
    const visible = ((data ?? []) as { id: string }[]).map((r) => r.id)

    const photos = await refreshContactAvatars(
      admin,
      ctx.accountId,
      { baseUrl: cfg.base_url, token },
      visible,
    )
    return NextResponse.json({ available: true, photos: Object.fromEntries(photos) })
  } catch (err) {
    return toErrorResponse(err)
  }
}
