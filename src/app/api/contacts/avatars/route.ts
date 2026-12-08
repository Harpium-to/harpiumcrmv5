import { NextResponse } from 'next/server'

import { getCurrentAccount, toErrorResponse } from '@/lib/auth/account'
import { supabaseAdmin } from '@/lib/automations/admin-client'
import { AVATARS_PER_CALL, refreshContactAvatars } from '@/lib/contacts/avatar'
import { fontesDeFoto } from '@/lib/fotos/fontes'
import { isUuid } from '@/lib/plataforma/access'

// POST /api/contacts/avatars  { ids: string[] }  →  { available, photos: { [contactId]: url } }
//
// The Inbox asks for the WhatsApp pictures of the conversations it
// shows that have none yet (migration 087, src/lib/contacts/avatar.ts).
// A contact is asked about at most once a week, whoever asks, so
// sending the same ids again is cheap. `available: false` means this
// CRM has nothing to ask through — no UAZAPI, no "só fotos" reader, no
// agency number (src/lib/fotos/fontes.ts); the official API never hands
// out the customer's picture — and the Inbox stops asking.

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
    // Only connections that are paired: a phone that is not answers
    // nothing, so don't ask it 60 times an hour. (The UAZAPI webhook
    // keeps asking, since a message arriving means it is connected
    // whatever the cached status says.)
    const fontes = await fontesDeFoto(admin, ctx.accountId)
    if (fontes.length === 0) {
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

    const photos = await refreshContactAvatars(admin, ctx.accountId, fontes, visible)
    return NextResponse.json({ available: true, photos: Object.fromEntries(photos) })
  } catch (err) {
    return toErrorResponse(err)
  }
}
