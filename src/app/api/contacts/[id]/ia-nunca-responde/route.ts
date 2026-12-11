import { NextResponse } from 'next/server'

import { requireRole, toErrorResponse } from '@/lib/auth/account'
import { checkRateLimit, rateLimitResponse, RATE_LIMITS } from '@/lib/rate-limit'
import { supabaseAdmin } from '@/lib/ai/admin-client'

type Params = { params: Promise<{ id: string }> }

/** The tag this shortcut puts on, created when the CRM has none. */
const IA_NUNCA_RESPONDE_TAG = 'IA nunca responde'

/**
 * POST /api/contacts/[id]/ia-nunca-responde  (agent+)
 * Body: { ligar: boolean }
 *
 * The inbox's right-click "IA nunca responde" / "Deixar a IA responder".
 * A shortcut for what tags already do (097, tags.ai_never_reply):
 *   ligar   — puts a tag marked "IA nunca responde" on the contact (the
 *             CRM's own, or a new one with that name);
 *   desligar — takes off every tag of this CRM marked that way.
 * The service role writes it, scoped to the caller's CRM by hand: a
 * person may answer conversations without being allowed to create
 * tags, and this one tag is what the shortcut is for.
 */
export async function POST(request: Request, { params }: Params) {
  try {
    const { accountId, userId } = await requireRole('agent')

    const limit = checkRateLimit(`ia-nunca-responde:${userId}`, RATE_LIMITS.send)
    if (!limit.success) return rateLimitResponse(limit)

    const { id } = await params
    const body = (await request.json().catch(() => null)) as { ligar?: unknown } | null
    if (!body || typeof body.ligar !== 'boolean') {
      return NextResponse.json({ error: 'Informe ligar: true ou false' }, { status: 400 })
    }

    const db = supabaseAdmin()
    const { data: contact } = await db
      .from('contacts')
      .select('id')
      .eq('id', id)
      .eq('account_id', accountId)
      .maybeSingle()
    if (!contact) return NextResponse.json({ error: 'Contato não encontrado' }, { status: 404 })

    const { data: marked, error: tagsErr } = await db
      .from('tags')
      .select('id, name')
      .eq('account_id', accountId)
      .eq('ai_never_reply', true)
    if (tagsErr) {
      console.error('[ia-nunca-responde] tags read error:', tagsErr)
      return NextResponse.json({ error: 'Não foi possível ler as etiquetas' }, { status: 500 })
    }
    const markedIds = (marked ?? []).map((t) => t.id as string)

    if (!body.ligar) {
      if (markedIds.length > 0) {
        const { error } = await db
          .from('contact_tags')
          .delete()
          .eq('contact_id', id)
          .in('tag_id', markedIds)
        if (error) {
          console.error('[ia-nunca-responde] untag error:', error)
          return NextResponse.json({ error: 'Não foi possível reativar a IA' }, { status: 500 })
        }
      }
      return NextResponse.json({ ok: true, ia_nunca_responde: false })
    }

    // The CRM's own "IA nunca responde" tag: the one with that name if
    // it is marked, any marked one, the unmarked one with that name
    // (marked now), or a new one.
    let tagId =
      (marked ?? []).find((t) => (t.name as string).trim().toLowerCase() === IA_NUNCA_RESPONDE_TAG.toLowerCase())
        ?.id as string | undefined
    tagId ??= markedIds[0]
    if (!tagId) {
      const { data: byName } = await db
        .from('tags')
        .select('id')
        .eq('account_id', accountId)
        .ilike('name', IA_NUNCA_RESPONDE_TAG)
        .limit(1)
        .maybeSingle()
      if (byName) {
        tagId = byName.id as string
        await db.from('tags').update({ ai_never_reply: true }).eq('id', tagId).eq('account_id', accountId)
      } else {
        const { data: created, error } = await db
          .from('tags')
          .insert({
            user_id: userId,
            account_id: accountId,
            name: IA_NUNCA_RESPONDE_TAG,
            color: '#6b7280',
            ai_never_reply: true,
          })
          .select('id')
          .single()
        if (error || !created) {
          console.error('[ia-nunca-responde] tag create error:', error)
          return NextResponse.json({ error: 'Não foi possível criar a etiqueta' }, { status: 500 })
        }
        tagId = created.id as string
      }
    }

    const { error: linkErr } = await db.from('contact_tags').insert({ contact_id: id, tag_id: tagId })
    if (linkErr && linkErr.code !== '23505') {
      console.error('[ia-nunca-responde] tag error:', linkErr)
      return NextResponse.json({ error: 'Não foi possível marcar o contato' }, { status: 500 })
    }
    return NextResponse.json({ ok: true, ia_nunca_responde: true })
  } catch (err) {
    return toErrorResponse(err)
  }
}
