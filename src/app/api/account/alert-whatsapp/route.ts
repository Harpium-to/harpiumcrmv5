// ============================================================
// /api/account/alert-whatsapp — "WhatsApp para avisos" (098).
//
// GET  The numbers the caller may see (their own; every one of the
//      CRM for an admin), the CRM's WhatsApp provider and, on the
//      official API, where the notice template stands.
// PUT  { user_id?, phone } — save (or, empty, remove) a number.
//      Yourself, or an admin for someone in the team; the database
//      (set_alert_whatsapp) checks it again. The number's contact gets
//      the "Equipe" tag, so a reply to a notice never gets an AI reply
//      or becomes a lead.
// See docs/plano-alerta-sem-resposta.md (Fase 3).
// ============================================================

import { NextResponse } from 'next/server'

import { loadAlertTemplate, templateState, type AlertTemplateState } from '@/lib/atendimento/aviso-modelo'
import { ensureTeamContact } from '@/lib/atendimento/contato-equipe'
import { MISSING_098, normalizeAlertPhone, type AlertNumber } from '@/lib/atendimento/telefone-aviso'
import { getCurrentAccount, toErrorResponse } from '@/lib/auth/account'
import { isMissingTable } from '@/lib/auth/account-context'
import { supabaseAdmin } from '@/lib/automations/admin-client'
import { resolveWhatsAppProvider } from '@/lib/channels/whatsapp-route'

export async function GET() {
  try {
    const ctx = await getCurrentAccount()

    const { data, error } = await ctx.supabase
      .from('member_alert_whatsapp')
      .select('user_id, phone, verified_at')
      .eq('account_id', ctx.accountId)
    if (error) {
      if (isMissingTable(error)) return NextResponse.json({ available: false })
      console.error('[alert-whatsapp] read failed:', error.message)
      return NextResponse.json({ error: 'Falha ao carregar os números de aviso' }, { status: 500 })
    }

    const provider = await resolveWhatsAppProvider(ctx.supabase, ctx.accountId).catch(() => null)
    const template: AlertTemplateState =
      provider === 'meta'
        ? templateState(await loadAlertTemplate(ctx.supabase, ctx.accountId))
        : { status: 'not_needed' }

    return NextResponse.json({
      available: true,
      provider,
      template,
      numbers: (data ?? []) as AlertNumber[],
    })
  } catch (err) {
    return toErrorResponse(err)
  }
}

export async function PUT(request: Request) {
  try {
    const ctx = await getCurrentAccount()
    if (ctx.status === 'suspended') {
      return NextResponse.json({ error: 'Este CRM está suspenso.' }, { status: 403 })
    }

    let body: { user_id?: unknown; phone?: unknown }
    try {
      body = (await request.json()) as typeof body
    } catch {
      return NextResponse.json({ error: 'Corpo JSON inválido.' }, { status: 400 })
    }
    const target = typeof body.user_id === 'string' && body.user_id ? body.user_id : ctx.userId
    const typed = typeof body.phone === 'string' ? body.phone.trim() : ''
    const phone = typed ? normalizeAlertPhone(typed) : null
    if (typed && !phone) {
      return NextResponse.json(
        { error: 'Número inválido. Escreva com DDD, por exemplo (11) 99999-1234.' },
        { status: 400 },
      )
    }

    const { data, error } = await ctx.supabase.rpc('set_alert_whatsapp', {
      p_user_id: target,
      p_phone: phone,
    })
    if (error) {
      if (error.code === '42501') return NextResponse.json({ error: error.message }, { status: 403 })
      if (error.code === '22023') return NextResponse.json({ error: error.message }, { status: 400 })
      if (error.code === 'PGRST202' || error.code === '42883') {
        return NextResponse.json({ error: MISSING_098 }, { status: 503 })
      }
      console.error('[alert-whatsapp] save failed:', error.message)
      return NextResponse.json({ error: 'Não consegui salvar o número.' }, { status: 500 })
    }

    let warning: string | null = null
    if (phone) {
      const admin = supabaseAdmin()
      try {
        const { data: profile } = await admin
          .from('profiles')
          .select('full_name')
          .eq('user_id', target)
          .maybeSingle()
        const contactId = await ensureTeamContact(admin, {
          accountId: ctx.accountId,
          phone,
          name: (profile as { full_name?: string | null } | null)?.full_name ?? null,
        })
        await admin
          .from('member_alert_whatsapp')
          .update({ contact_id: contactId })
          .eq('account_id', ctx.accountId)
          .eq('user_id', target)
          .eq('phone', phone)
      } catch (err) {
        console.error('[alert-whatsapp] team contact failed:', err instanceof Error ? err.message : err)
        warning =
          'O número foi salvo, mas não consegui marcar o contato com a etiqueta "Equipe". Toque em "Enviar teste" para tentar de novo.'
      }
    }

    return NextResponse.json({ saved: data ?? null, warning })
  } catch (err) {
    return toErrorResponse(err)
  }
}
