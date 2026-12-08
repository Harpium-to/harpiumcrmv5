import type { SupabaseClient } from '@supabase/supabase-js'

import { resolveWhatsAppProvider } from '@/lib/channels/whatsapp-route'
import { decrypt } from '@/lib/whatsapp/encryption'
import { META_API_BASE, submitMessageTemplate } from '@/lib/whatsapp/meta-api'
import { buildMetaTemplatePayload } from '@/lib/whatsapp/template-components'
import { normalizeStatus } from '@/lib/whatsapp/template-status-normalize'
import { validateTemplatePayload, type TemplatePayload } from '@/lib/whatsapp/template-validators'
import { normalizeTemplateCategory } from '@/lib/whatsapp/template-webhook'
import type { MessageTemplate, MessageTemplateStatus } from '@/types'

// ============================================================
// The official API's notice template (098, plano §4.5 and §5.4).
//
// Outside the 24-hour window Meta only lets a business send an
// approved template. The CRM creates its own, `aviso_cliente_sem_resposta`
// (Utility, pt_BR), the first time it needs it, sends it for approval
// and keeps the state on the same message_templates row the Modelos
// screen shows. Until it is approved, notices stay in the bell.
//
//   Aviso de atendimento do CRM {{1}}: {{2}}
//
//   Toque em "Abrir no CRM" para ver as conversas.
//   [Abrir no CRM → <site>/inbox?{{1}}]
//
// Meta refuses a body that ends in a variable and a variable with a
// line break, so {{2}} is one line (`oneLine`) followed by text.
// ============================================================

export const ALERT_TEMPLATE_NAME = 'aviso_cliente_sem_resposta'
export const ALERT_TEMPLATE_LANGUAGE = 'pt_BR'
export const DEFAULT_SITE = 'https://crm.harpium.com.br'

/** Room left for {{2}} in Meta's 1024-character body. */
export const SUMMARY_MAX = 600

/** The CRM's public address, no trailing slash. */
export function siteUrl(origin?: string | null): string {
  const raw = (origin || process.env.NEXT_PUBLIC_SITE_URL || DEFAULT_SITE).trim()
  return raw.replace(/\/+$/, '')
}

/** One line for a template variable: no line breaks, tabs or long runs of spaces. */
export function oneLine(text: string, max = SUMMARY_MAX): string {
  const flat = (text ?? '').replace(/\s+/g, ' ').trim()
  if (flat.length <= max) return flat
  return `${flat.slice(0, max - 1).trimEnd()}…`
}

export function alertTemplatePayload(site: string): TemplatePayload {
  return {
    name: ALERT_TEMPLATE_NAME,
    category: 'Utility',
    language: ALERT_TEMPLATE_LANGUAGE,
    body_text:
      'Aviso de atendimento do CRM {{1}}: {{2}}\n\nToque em "Abrir no CRM" para ver as conversas.',
    footer_text: 'Aviso automático do Harpium CRM',
    buttons: [
      {
        type: 'URL',
        text: 'Abrir no CRM',
        url: `${site}/inbox?{{1}}`,
        example: `${site}/inbox?filtro=sem-resposta`,
      },
    ],
    sample_values: {
      body: [
        'Clínica Sorriso',
        '3 clientes sem resposta. Maria Souza espera há 1 h 20 min (Ana); João Lima, 45 min (sem responsável)',
      ],
    },
  }
}

/** Where the notice template stands for a CRM. */
export type AlertTemplateState =
  /** Not on the official API: notices go as plain text. */
  | { status: 'not_needed' }
  /** Official API, never created. */
  | { status: 'missing'; error?: string | null }
  | {
      status: MessageTemplateStatus
      category: MessageTemplate['category'] | null
      rejectionReason: string | null
      /** Why it never reached Meta (status DRAFT). */
      error: string | null
    }

export interface AlertTemplateRow {
  id: string
  status: string | null
  category: string | null
  rejection_reason: string | null
  submission_error: string | null
  meta_template_id: string | null
  buttons?: unknown
  body_text?: string | null
}

export function templateState(row: AlertTemplateRow | null): AlertTemplateState {
  if (!row) return { status: 'missing' }
  return {
    status: normalizeStatus(row.status ?? 'DRAFT'),
    category: (row.category as MessageTemplate['category'] | null) ?? null,
    rejectionReason: row.rejection_reason ?? null,
    error: row.submission_error ?? null,
  }
}

/** The CRM's notice template row, or null. */
export async function loadAlertTemplate(
  db: SupabaseClient,
  accountId: string,
): Promise<(AlertTemplateRow & Record<string, unknown>) | null> {
  const { data, error } = await db
    .from('message_templates')
    .select('*')
    .eq('account_id', accountId)
    .eq('name', ALERT_TEMPLATE_NAME)
    .eq('language', ALERT_TEMPLATE_LANGUAGE)
    .order('created_at', { ascending: false })
    .limit(1)
  if (error || !data?.length) return null
  return data[0] as AlertTemplateRow & Record<string, unknown>
}

interface MetaTemplateInfo {
  id: string
  status?: string
  category?: string
  rejected_reason?: string
}

/** Ask Meta where a template stands (the webhook may not be subscribed). */
async function fetchMetaTemplate(id: string, accessToken: string): Promise<MetaTemplateInfo | null> {
  try {
    const res = await fetch(
      `${META_API_BASE}/${encodeURIComponent(id)}?fields=id,status,category,rejected_reason`,
      { headers: { Authorization: `Bearer ${accessToken}` }, signal: AbortSignal.timeout(8000) },
    )
    if (!res.ok) return null
    return (await res.json()) as MetaTemplateInfo
  } catch {
    return null
  }
}

/** A template of this name already on the WABA (created before, row lost). */
async function findMetaTemplateByName(
  wabaId: string,
  accessToken: string,
): Promise<MetaTemplateInfo | null> {
  try {
    const url =
      `${META_API_BASE}/${encodeURIComponent(wabaId)}/message_templates` +
      `?name=${ALERT_TEMPLATE_NAME}&fields=id,name,language,status,category,rejected_reason&limit=20`
    const res = await fetch(url, {
      headers: { Authorization: `Bearer ${accessToken}` },
      signal: AbortSignal.timeout(8000),
    })
    if (!res.ok) return null
    const json = (await res.json()) as { data?: (MetaTemplateInfo & { name?: string; language?: string })[] }
    return (
      json.data?.find((t) => t.name === ALERT_TEMPLATE_NAME && t.language === ALERT_TEMPLATE_LANGUAGE) ??
      null
    )
  } catch {
    return null
  }
}

function rejectionOf(info: MetaTemplateInfo): string | null {
  const r = info.rejected_reason
  return r && r !== 'NONE' ? r : null
}

/**
 * The notice template, created and sent for approval when it is
 * missing (or never reached Meta). A pending one is checked with Meta
 * on the way, since the status webhook is optional. Service role.
 */
export async function ensureAlertTemplate(
  db: SupabaseClient,
  args: { accountId: string; actorUserId: string; site: string },
): Promise<AlertTemplateState> {
  const provider = await resolveWhatsAppProvider(db, args.accountId)
  if (provider !== 'meta') return { status: 'not_needed' }

  const row = await loadAlertTemplate(db, args.accountId)

  const { data: config } = await db
    .from('whatsapp_config')
    .select('waba_id, access_token')
    .eq('account_id', args.accountId)
    .maybeSingle()
  const cfg = config as { waba_id?: string | null; access_token?: string | null } | null
  const accessToken = cfg?.access_token ? safeDecrypt(cfg.access_token) : null

  if (row && normalizeStatus(row.status ?? 'DRAFT') !== 'DRAFT') {
    if (normalizeStatus(row.status ?? '') === 'PENDING' && row.meta_template_id && accessToken) {
      const info = await fetchMetaTemplate(row.meta_template_id, accessToken)
      if (info?.status) {
        const patch = {
          status: normalizeStatus(info.status),
          rejection_reason: rejectionOf(info),
          ...(info.category ? { category: normalizeTemplateCategory(info.category) } : {}),
        }
        await db.from('message_templates').update(patch).eq('id', row.id)
        return templateState({ ...row, ...patch })
      }
    }
    return templateState(row)
  }

  if (!cfg?.waba_id || !accessToken) {
    return {
      status: 'missing',
      error: 'Falta o ID da WABA (conta do WhatsApp Business). Conecte o WhatsApp de novo em Configurações.',
    }
  }

  const payload = alertTemplatePayload(args.site)
  validateTemplatePayload(payload)

  const dryRun =
    process.env.WHATSAPP_TEMPLATES_DRY_RUN === 'true' || process.env.WHATSAPP_TEMPLATES_DRY_RUN === '1'

  let meta: MetaTemplateInfo | null = null
  let submissionError: string | null = null
  if (dryRun) {
    meta = { id: `dry-run-${crypto.randomUUID()}`, status: 'PENDING', category: 'UTILITY' }
  } else {
    try {
      meta = await submitMessageTemplate({
        wabaId: cfg.waba_id,
        accessToken,
        payload: buildMetaTemplatePayload(payload),
      })
    } catch (e) {
      // Created before and the row was lost: adopt Meta's.
      meta = await findMetaTemplateByName(cfg.waba_id, accessToken)
      if (!meta) submissionError = (e instanceof Error ? e.message : 'A Meta recusou o modelo.').slice(0, 500)
    }
  }

  const fields = {
    account_id: args.accountId,
    name: payload.name,
    category: normalizeTemplateCategory(meta?.category ?? 'UTILITY'),
    language: payload.language,
    header_type: null,
    header_content: null,
    body_text: payload.body_text,
    footer_text: payload.footer_text ?? null,
    buttons: payload.buttons ?? null,
    sample_values: payload.sample_values ?? null,
    status: meta ? normalizeStatus(meta.status ?? 'PENDING') : 'DRAFT',
    meta_template_id: meta?.id ?? null,
    submission_error: submissionError,
    rejection_reason: meta ? rejectionOf(meta) : null,
    last_submitted_at: new Date().toISOString(),
  }
  const saved = row
    ? await db.from('message_templates').update(fields).eq('id', row.id).select('*').single()
    : await db
        .from('message_templates')
        .insert({ ...fields, user_id: args.actorUserId })
        .select('*')
        .single()
  if (saved.error || !saved.data) {
    console.error('[aviso-modelo] template row not saved:', saved.error?.message)
    return templateState({ id: row?.id ?? '', ...fields })
  }
  return templateState(saved.data as AlertTemplateRow)
}

function safeDecrypt(value: string): string | null {
  try {
    return decrypt(value)
  } catch {
    return null
  }
}
