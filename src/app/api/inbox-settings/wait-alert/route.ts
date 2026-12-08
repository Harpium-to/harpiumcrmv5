// ============================================================
// /api/inbox-settings/wait-alert — "Avisar quando o cliente ficar sem
// resposta" (099).
//
// GET  (any member) The CRM's rule, or null while it was never set.
// PUT  (admin+)     { rule } — save it. The setores, tags and people
//      must be this CRM's. A typed number gets the "Equipe" tag (its
//      reply never gets an AI reply). Turned on with the official API,
//      the notice template is created and sent to Meta now, so it is
//      approved by the time the first customer waits. Turning it on
//      stamps `since`: who was already waiting is not warned.
// See docs/plano-alerta-sem-resposta.md (Fase 4).
// ============================================================

import { NextResponse } from 'next/server'

import { ensureAlertTemplate, siteUrl, type AlertTemplateState } from '@/lib/atendimento/aviso-modelo'
import { ensureTeamContact } from '@/lib/atendimento/contato-equipe'
import { parseWaitAlertRule, type WaitAlertRule } from '@/lib/atendimento/regra-espera'
import { normalizeAlertPhone } from '@/lib/atendimento/telefone-aviso'
import { getCurrentAccount, requireRole, toErrorResponse } from '@/lib/auth/account'
import { isMissingColumn } from '@/lib/auth/account-context'
import { supabaseAdmin } from '@/lib/automations/admin-client'
import { resolveWhatsAppProvider } from '@/lib/channels/whatsapp-route'
import { resolvePublicOrigin } from '@/lib/http/base-url'

const MISSING_099 =
  'O aviso de cliente sem resposta ainda não foi ativado neste servidor (migration 099).'

export async function GET() {
  try {
    const { supabase, accountId } = await getCurrentAccount()
    const { data, error } = await supabase
      .from('inbox_settings')
      .select('wait_alert')
      .eq('account_id', accountId)
      .maybeSingle()
    if (error) {
      if (isMissingColumn(error)) return NextResponse.json({ available: false, rule: null })
      console.error('[wait-alert GET] error:', error.message)
      return NextResponse.json({ error: 'Falha ao carregar o aviso' }, { status: 500 })
    }
    const raw = (data as { wait_alert?: unknown } | null)?.wait_alert ?? null
    const parsed = raw ? parseWaitAlertRule(raw) : null
    return NextResponse.json({ available: true, rule: parsed && 'rule' in parsed ? parsed.rule : null })
  } catch (err) {
    return toErrorResponse(err)
  }
}

/** A typed number as the person wrote it ("(11) 99999-1234") → digits with 55. */
function normalizeTypedNumbers(raw: unknown): unknown {
  if (!raw || typeof raw !== 'object' || !Array.isArray((raw as { levels?: unknown }).levels)) return raw
  const rule = raw as { levels: unknown[] }
  return {
    ...rule,
    levels: rule.levels.map((lv) => {
      const to = (lv as { to?: { kind?: unknown; phone?: unknown } } | null)?.to
      if (!to || to.kind !== 'numero' || typeof to.phone !== 'string') return lv
      return { ...(lv as object), to: { ...to, phone: normalizeAlertPhone(to.phone) ?? to.phone } }
    }),
  }
}

export async function PUT(request: Request) {
  try {
    const ctx = await requireRole('admin')
    const { supabase, accountId } = ctx
    const body = (await request.json().catch(() => null)) as { rule?: unknown } | null
    if (!body) return NextResponse.json({ error: 'Corpo da requisição inválido' }, { status: 400 })

    const parsed = parseWaitAlertRule(normalizeTypedNumbers(body.rule))
    if ('error' in parsed) return NextResponse.json({ error: parsed.error }, { status: 400 })
    const rule: WaitAlertRule = parsed.rule

    // `since` is the server's: from the moment it is turned on, kept while
    // it stays on, so what was already waiting is not warned all at once.
    const { data: current } = await supabase
      .from('inbox_settings')
      .select('wait_alert')
      .eq('account_id', accountId)
      .maybeSingle()
    const before = parseWaitAlertRule((current as { wait_alert?: unknown } | null)?.wait_alert ?? null)
    const wasOn = 'rule' in before && before.rule.enabled
    delete rule.since
    if (rule.enabled) {
      rule.since = (wasOn && 'rule' in before && before.rule.since) || new Date().toISOString()
    }

    // Everything the rule names must be this CRM's.
    const teamIds = rule.scope?.team_ids ?? []
    const tagIds = rule.scope?.skip_tag_ids ?? []
    const people = [...new Set(rule.levels.flatMap((lv) => lv.to.user_ids ?? []))]
    const [teams, tags, members] = await Promise.all([
      teamIds.length
        ? supabase.from('teams').select('id').eq('account_id', accountId).in('id', teamIds)
        : Promise.resolve({ data: [] }),
      tagIds.length
        ? supabase.from('tags').select('id').eq('account_id', accountId).in('id', tagIds)
        : Promise.resolve({ data: [] }),
      people.length
        ? supabase.from('account_members').select('user_id').eq('account_id', accountId).in('user_id', people)
        : Promise.resolve({ data: [] }),
    ])
    if ((teams.data ?? []).length !== teamIds.length) {
      return NextResponse.json({ error: 'Um dos setores escolhidos não existe neste CRM' }, { status: 400 })
    }
    if ((tags.data ?? []).length !== tagIds.length) {
      return NextResponse.json({ error: 'Uma das etiquetas escolhidas não existe neste CRM' }, { status: 400 })
    }
    if ((members.data ?? []).length !== people.length) {
      return NextResponse.json({ error: 'Uma das pessoas escolhidas não é da equipe deste CRM' }, { status: 400 })
    }

    const { error } = await supabase
      .from('inbox_settings')
      .upsert({ account_id: accountId, wait_alert: rule }, { onConflict: 'account_id' })
    if (error) {
      if (isMissingColumn(error)) return NextResponse.json({ error: MISSING_099 }, { status: 503 })
      console.error('[wait-alert PUT] error:', error.message)
      return NextResponse.json({ error: 'Falha ao salvar o aviso' }, { status: 500 })
    }

    const admin = supabaseAdmin()
    let warning: string | null = null

    // A typed number is the team's: its "ok, já vi" never gets an AI reply.
    for (const lv of rule.levels) {
      if (lv.to.kind !== 'numero' || !lv.to.phone) continue
      try {
        await ensureTeamContact(admin, { accountId, phone: lv.to.phone, name: 'Avisos da equipe' })
      } catch (err) {
        console.error('[wait-alert PUT] team contact failed:', err instanceof Error ? err.message : err)
        warning = 'Salvo, mas não consegui marcar o número digitado com a etiqueta Equipe.'
      }
    }

    let template: AlertTemplateState | null = null
    if (rule.enabled) {
      const provider = await resolveWhatsAppProvider(admin, accountId).catch(() => null)
      if (provider === 'meta') {
        template = await ensureAlertTemplate(admin, {
          accountId,
          actorUserId: ctx.userId,
          site: siteUrl(resolvePublicOrigin(request, 'wait-alert')),
        }).catch((err) => {
          console.error('[wait-alert PUT] template failed:', err instanceof Error ? err.message : err)
          return null
        })
      }
    }

    return NextResponse.json({ rule, warning, template })
  } catch (err) {
    return toErrorResponse(err)
  }
}
