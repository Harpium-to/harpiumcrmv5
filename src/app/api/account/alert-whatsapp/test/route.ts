// ============================================================
// POST /api/account/alert-whatsapp/test — "Enviar teste" (098).
//
// { user_id?, sample? } — yourself, or an admin for someone in the team.
// Sends a test notice from the CRM's own WhatsApp to the saved number;
// with `sample` (the "sem resposta" screen, 099) it is a made-up
// "cliente sem resposta" notice, as the real ones look.
// When it goes out the number counts as tested: only tested numbers
// get notices (Fase 4).
//
// On the official API the first test also creates the notice template
// and sends it to Meta; the test waits until Meta approves it.
// ============================================================

import { NextResponse } from 'next/server'

import {
  sendTeamAlert,
  testAlertContent,
  TEST_MIN_GAP_SECONDS,
  type TeamAlertResult,
} from '@/lib/atendimento/aviso-equipe'
import { ensureAlertTemplate, siteUrl, type AlertTemplateState } from '@/lib/atendimento/aviso-modelo'
import { ensureTeamContact } from '@/lib/atendimento/contato-equipe'
import { sampleWaitNotice } from '@/lib/atendimento/regra-espera'
import { MISSING_098 } from '@/lib/atendimento/telefone-aviso'
import { getCurrentAccount, toErrorResponse } from '@/lib/auth/account'
import { isMissingTable } from '@/lib/auth/account-context'
import { hasMinRole } from '@/lib/auth/roles'
import { supabaseAdmin } from '@/lib/automations/admin-client'
import { resolvePublicOrigin } from '@/lib/http/base-url'

export async function POST(request: Request) {
  try {
    const ctx = await getCurrentAccount()
    if (ctx.status === 'suspended') {
      return NextResponse.json({ error: 'Este CRM está suspenso.' }, { status: 403 })
    }

    let body: { user_id?: unknown; sample?: unknown } = {}
    try {
      body = ((await request.json()) ?? {}) as typeof body
    } catch {
      // No body: the caller's own number.
    }
    const target = typeof body.user_id === 'string' && body.user_id ? body.user_id : ctx.userId
    if (target !== ctx.userId && !hasMinRole(ctx.role, 'admin')) {
      return NextResponse.json(
        { error: 'Só admin manda teste para o número de outra pessoa.' },
        { status: 403 },
      )
    }

    const admin = supabaseAdmin()

    if (target !== ctx.userId) {
      const { data: member } = await admin
        .from('account_members')
        .select('user_id')
        .eq('account_id', ctx.accountId)
        .eq('user_id', target)
        .maybeSingle()
      if (!member) {
        return NextResponse.json({ error: 'Essa pessoa não é da equipe deste CRM.' }, { status: 400 })
      }
    }

    const { data: saved, error: readErr } = await admin
      .from('member_alert_whatsapp')
      .select('phone')
      .eq('account_id', ctx.accountId)
      .eq('user_id', target)
      .maybeSingle()
    if (readErr) {
      if (isMissingTable(readErr)) return NextResponse.json({ error: MISSING_098 }, { status: 503 })
      return NextResponse.json({ error: 'Falha ao ler o número.' }, { status: 500 })
    }
    const phone = (saved as { phone?: string } | null)?.phone
    if (!phone) {
      return NextResponse.json({ error: 'Salve o número antes de mandar o teste.' }, { status: 400 })
    }

    const [{ data: account }, { data: profile }] = await Promise.all([
      admin.from('accounts').select('name').eq('id', ctx.accountId).maybeSingle(),
      admin.from('profiles').select('full_name').eq('user_id', target).maybeSingle(),
    ])
    const crmName = ((account as { name?: string | null } | null)?.name || 'Harpium').trim()
    const personName = (profile as { full_name?: string | null } | null)?.full_name ?? null

    // The "Equipe" contact again: someone may have taken the tag off.
    try {
      await ensureTeamContact(admin, { accountId: ctx.accountId, phone, name: personName })
    } catch (err) {
      console.error('[alert-whatsapp/test] team contact failed:', err instanceof Error ? err.message : err)
    }

    const site = siteUrl(resolvePublicOrigin(request, 'alert-whatsapp-test'))
    const template = await ensureAlertTemplate(admin, {
      accountId: ctx.accountId,
      actorUserId: ctx.userId,
      site,
    })
    if (template.status !== 'not_needed' && template.status !== 'APPROVED') {
      return NextResponse.json(
        { sent: false, reason: 'template_not_ready', template, error: templateMessage(template) },
        { status: 409 },
      )
    }

    const content =
      body.sample === true
        ? sampleWaitNotice({ crmName, site, personName })
        : testAlertContent({ crmName, personName, site })
    const result = await sendTeamAlert(admin, {
      accountId: ctx.accountId,
      phone,
      userId: target,
      kind: 'teste',
      crmName,
      ...content,
      actorId: ctx.userId,
      minGapSeconds: TEST_MIN_GAP_SECONDS,
    })

    if (result.ok) {
      const verifiedAt = new Date().toISOString()
      await admin
        .from('member_alert_whatsapp')
        .update({ verified_at: verifiedAt })
        .eq('account_id', ctx.accountId)
        .eq('user_id', target)
        .eq('phone', phone)
      return NextResponse.json({ sent: true, verified_at: verifiedAt, provider: result.provider, template })
    }

    const refusal = refusalOf(result)
    return NextResponse.json(
      { sent: false, reason: result.reason, retry_at: result.retryAt ?? null, template, error: refusal.message },
      { status: refusal.status },
    )
  } catch (err) {
    return toErrorResponse(err)
  }
}

function templateMessage(t: AlertTemplateState): string {
  switch (t.status) {
    case 'PENDING':
    case 'IN_APPEAL':
      return 'A Meta está aprovando o modelo do aviso. Costuma levar alguns minutos; depois toque em "Enviar teste" de novo.'
    case 'REJECTED':
      return `A Meta recusou o modelo do aviso${t.rejectionReason ? ` (${t.rejectionReason})` : ''}. Os avisos ficam só no sino.`
    case 'PAUSED':
    case 'DISABLED':
      return 'A Meta pausou o modelo do aviso. Os avisos ficam só no sino.'
    case 'missing':
      return t.error || 'Não consegui criar o modelo do aviso na Meta.'
    case 'DRAFT':
      return `A Meta não aceitou o modelo do aviso: ${t.error || 'sem motivo'}.`
    default:
      return 'O modelo do aviso ainda não está pronto na Meta.'
  }
}

function refusalOf(r: Extract<TeamAlertResult, { ok: false }>): { message: string; status: number } {
  switch (r.reason) {
    case 'bad_phone':
      return { message: 'O número salvo não é válido. Salve de novo com DDD.', status: 400 }
    case 'not_connected':
      return {
        message: 'O WhatsApp do CRM não está conectado. Conecte em Configurações › WhatsApp.',
        status: 409,
      }
    case 'template_not_ready':
      return { message: r.template ? templateMessage(r.template) : 'O modelo do aviso não está pronto.', status: 409 }
    case 'intervalo':
      return { message: 'Acabei de mandar um teste para este número. Espere um minuto.', status: 429 }
    case 'teto':
      return { message: 'Este CRM já mandou muitos avisos na última hora. Tente mais tarde.', status: 429 }
    case 'no_history':
      return { message: MISSING_098, status: 503 }
    case 'send_failed':
      return { message: `O WhatsApp não enviou: ${r.detail || 'erro desconhecido'}`, status: 502 }
  }
}
