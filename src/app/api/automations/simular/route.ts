import { NextResponse } from 'next/server'

import { requireRole, toErrorResponse, type AccountContext } from '@/lib/auth/account'
import { supabaseAdmin } from '@/lib/automations/admin-client'
import { engineSendText } from '@/lib/automations/meta-send'
import { simulateTimeline, type TimelineItem } from '@/lib/automations/simular'
import { nameMaps } from '@/lib/assistente/tools/leitura'
import type { StepLike } from '@/lib/assistente/tools/descrever'
import type { ToolContext } from '@/lib/assistente/types'
import { contactVariables, loadContactProfile } from '@/lib/contacts/profile'
import { loadCompanyHours } from '@/lib/setup/store'
import type { AutomationTriggerType } from '@/types'

// ============================================================
// "Simular" and "Enviar teste" (A3.5), from the editor.
//
//   { trigger_type, trigger_config, steps, contact_id? }
//        → the timeline for that contact (or the last one who wrote).
//   { …, enviar: true, contact_id }
//        → ONE message to that contact with every text the
//          automation would send, marked as a test. One message, not
//          several, so a QR-code number is never put at risk.
// ============================================================

type Row = Record<string, unknown>

export async function POST(request: Request) {
  let account: AccountContext
  try {
    account = await requireRole('agent')
  } catch (err) {
    return toErrorResponse(err)
  }
  const body = (await request.json().catch(() => null)) as Row | null
  if (!body) return NextResponse.json({ error: 'JSON inválido' }, { status: 400 })
  const triggerType = String(body.trigger_type ?? '') as AutomationTriggerType
  const triggerConfig = (body.trigger_config && typeof body.trigger_config === 'object' ? body.trigger_config : {}) as Row
  const steps = (Array.isArray(body.steps) ? body.steps : []) as StepLike[]
  if (!triggerType) return NextResponse.json({ error: 'informe o gatilho' }, { status: 400 })

  const admin = supabaseAdmin()
  const db = account.supabase

  // The contact: the one asked for, or whoever wrote last.
  let contactId = typeof body.contact_id === 'string' ? body.contact_id : ''
  if (!contactId) {
    const { data: last } = await db
      .from('conversations')
      .select('contact_id')
      .eq('account_id', account.accountId)
      .order('last_message_at', { ascending: false, nullsFirst: false })
      .limit(1)
      .maybeSingle()
    contactId = String((last as Row | null)?.contact_id ?? '')
  }
  const profile = contactId ? await loadContactProfile(db, account.accountId, contactId) : null
  if (contactId && !profile) return NextResponse.json({ error: 'Contato não encontrado' }, { status: 404 })

  const ctx: ToolContext = {
    db,
    admin,
    accountId: account.accountId,
    userId: account.userId,
    userName: '',
    role: account.role,
    viaAgency: false,
    readOnly: false,
    timezone: 'America/Sao_Paulo',
    now: new Date(),
  }
  const [names, company] = await Promise.all([nameMaps(ctx), loadCompanyHours(admin, account.accountId)])
  const items = simulateTimeline({
    triggerType,
    triggerConfig,
    steps,
    start: new Date(),
    hours: company.hours,
    timeZone: company.timezone,
    names,
    values: { contact: contactVariables(profile) },
  })
  const contato = profile ? { id: contactId, name: profile.name ?? '' } : null

  if (body.enviar !== true) return NextResponse.json({ contato, itens: items, fuso: company.timezone })

  // ---- The test message ----------------------------------------
  if (!profile) return NextResponse.json({ error: 'Escolha o contato que recebe o teste' }, { status: 400 })
  const text = testMessage(items)
  if (!text) return NextResponse.json({ error: 'Esta automação não manda mensagem de texto' }, { status: 400 })
  const { data: convs } = await admin
    .from('conversations')
    .select('id, channel')
    .eq('account_id', account.accountId)
    .eq('contact_id', contactId)
    .order('last_message_at', { ascending: false, nullsFirst: false })
    .limit(5)
  const rows = (convs ?? []) as { id: string; channel?: string | null }[]
  const conv = rows.find((r) => (r.channel ?? 'whatsapp') === 'whatsapp')
  if (!conv) return NextResponse.json({ error: 'Esse contato não tem conversa no WhatsApp' }, { status: 400 })
  try {
    await engineSendText({
      accountId: account.accountId,
      userId: account.userId,
      conversationId: conv.id,
      contactId,
      text,
    })
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? `Não consegui enviar: ${err.message}` : 'Não consegui enviar' },
      { status: 502 },
    )
  }
  return NextResponse.json({ enviado: true, contato })
}

/** Every text the run would send, in order, as one message marked as a test. */
function testMessage(items: TimelineItem[]): string {
  const texts = items
    .filter((i) => i.kind === 'send' && i.text.startsWith('Mensagem: "'))
    .map((i) => i.text.slice('Mensagem: "'.length, -1))
  if (texts.length === 0) return ''
  const body = texts.length === 1 ? texts[0] : texts.map((t, n) => `${n + 1}) ${t}`).join('\n\n')
  return `[Teste de automação]\n\n${body}`.slice(0, 4000)
}
