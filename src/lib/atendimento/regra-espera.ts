// ============================================================
// "Avisar quando o cliente ficar sem resposta" (099) — the rule and
// the notice's text. Pure, no I/O: the settings screen, its API and
// the scheduler (aviso-sem-resposta.ts) share it.
//
// The rule lives in inbox_settings.wait_alert; the database checks the
// same shape (wait_alert_valid), so parseWaitAlertRule and the CHECK
// must agree (supabase/tests/aviso-sem-resposta.test.ts and
// regra-espera.test.ts cover both sides).
// ============================================================

import { businessMinutesBetween, type BusinessHours } from '@/lib/setup/hours'

import { oneLine } from './aviso-modelo'
import { formatAlertPhone } from './telefone-aviso'

export type WaitRecipientKind = 'responsavel' | 'gestores' | 'gestor_agencia' | 'pessoas' | 'numero'

export interface WaitRecipient {
  kind: WaitRecipientKind
  /** pessoas: who in the team. */
  user_ids?: string[]
  /** numero: digits with the country code. */
  phone?: string
}

export interface WaitAlertLevel {
  minutes: number
  to: WaitRecipient
}

export type WaitScopeAssigned = 'todas' | 'com_responsavel' | 'sem_responsavel'

export interface WaitAlertRule {
  enabled: boolean
  /** One or two, increasing. */
  levels: WaitAlertLevel[]
  scope?: {
    assigned?: WaitScopeAssigned
    team_ids?: string[]
    skip_tag_ids?: string[]
  }
  /** Count only the opening hours (default: yes). */
  business_hours_only?: boolean
  /** Show the customer's last message in the notice (default: yes). */
  show_excerpt?: boolean
  /**
   * When it was turned on (ISO), set by the API: a customer already
   * waiting then is not warned, so turning it on does not ring a bell
   * for every old conversation.
   */
  since?: string
}

export const WAIT_MIN_MINUTES = 5
export const WAIT_MAX_MINUTES = 1440
export const WAIT_MAX_PEOPLE = 20

/** What the screen suggests when it is turned on: 15 min the owner, 60 min the gestores. */
export const DEFAULT_WAIT_ALERT_RULE: WaitAlertRule = {
  enabled: true,
  levels: [
    { minutes: 15, to: { kind: 'responsavel' } },
    { minutes: 60, to: { kind: 'gestores' } },
  ],
  scope: { assigned: 'todas', team_ids: [], skip_tag_ids: [] },
  business_hours_only: true,
  show_excerpt: true,
}

const KINDS: WaitRecipientKind[] = ['responsavel', 'gestores', 'gestor_agencia', 'pessoas', 'numero']
const ASSIGNED: WaitScopeAssigned[] = ['todas', 'com_responsavel', 'sem_responsavel']
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const PHONE = /^[1-9]\d{9,14}$/

function uuidList(raw: unknown, max = 200): string[] | null {
  if (raw === undefined || raw === null) return []
  if (!Array.isArray(raw) || raw.length > max) return null
  if (!raw.every((x) => typeof x === 'string' && UUID.test(x))) return null
  return [...new Set(raw as string[])]
}

/**
 * A rule as the database will take it, or why not (in Portuguese, for
 * the screen). Drops what it does not know; keeps only what the kind
 * uses (user_ids for pessoas, phone for numero).
 */
export function parseWaitAlertRule(raw: unknown): { rule: WaitAlertRule } | { error: string } {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { error: 'Regra inválida.' }
  const r = raw as Record<string, unknown>
  if (typeof r.enabled !== 'boolean') return { error: 'Regra inválida.' }
  if (!Array.isArray(r.levels) || r.levels.length < 1 || r.levels.length > 2) {
    return { error: 'Use um ou dois níveis de aviso.' }
  }

  const levels: WaitAlertLevel[] = []
  let previous = 0
  for (const item of r.levels as unknown[]) {
    if (!item || typeof item !== 'object') return { error: 'Regra inválida.' }
    const lv = item as Record<string, unknown>
    const minutes = lv.minutes
    if (typeof minutes !== 'number' || !Number.isInteger(minutes)) {
      return { error: 'O tempo de cada nível é em minutos inteiros.' }
    }
    if (minutes < WAIT_MIN_MINUTES || minutes > WAIT_MAX_MINUTES) {
      return { error: `O tempo vai de ${WAIT_MIN_MINUTES} min a 24 h.` }
    }
    if (minutes <= previous) return { error: 'O segundo nível precisa de mais tempo que o primeiro.' }
    previous = minutes

    const to = (lv.to ?? {}) as Record<string, unknown>
    const kind = to.kind as WaitRecipientKind
    if (!KINDS.includes(kind)) return { error: 'Escolha quem recebe o aviso.' }
    const recipient: WaitRecipient = { kind }
    if (kind === 'pessoas') {
      const ids = uuidList(to.user_ids, WAIT_MAX_PEOPLE)
      if (!ids || ids.length === 0) return { error: 'Escolha ao menos uma pessoa da equipe.' }
      recipient.user_ids = ids
    }
    if (kind === 'numero') {
      const phone = typeof to.phone === 'string' ? to.phone.replace(/\D/g, '') : ''
      if (!PHONE.test(phone)) return { error: 'Digite o número com código do país e DDD.' }
      recipient.phone = phone
    }
    levels.push({ minutes, to: recipient })
  }

  const rule: WaitAlertRule = { enabled: r.enabled, levels }

  if (r.scope !== undefined && r.scope !== null) {
    if (typeof r.scope !== 'object' || Array.isArray(r.scope)) return { error: 'Regra inválida.' }
    const sc = r.scope as Record<string, unknown>
    const assigned = (sc.assigned ?? 'todas') as WaitScopeAssigned
    if (!ASSIGNED.includes(assigned)) return { error: 'Regra inválida.' }
    const teams = uuidList(sc.team_ids)
    const skip = uuidList(sc.skip_tag_ids)
    if (!teams || !skip) return { error: 'Regra inválida.' }
    rule.scope = { assigned, team_ids: teams, skip_tag_ids: skip }
  }

  for (const key of ['business_hours_only', 'show_excerpt'] as const) {
    if (r[key] === undefined) continue
    if (typeof r[key] !== 'boolean') return { error: 'Regra inválida.' }
    rule[key] = r[key] as boolean
  }
  // The server's own field: kept when it is a date, dropped otherwise.
  if (typeof r.since === 'string' && !Number.isNaN(Date.parse(r.since))) {
    rule.since = new Date(r.since).toISOString()
  }
  return { rule }
}

/** Minutes the customer has waited as the rule counts them. */
export function waitedMinutes(
  rule: Pick<WaitAlertRule, 'business_hours_only'>,
  hours: BusinessHours,
  timeZone: string | null | undefined,
  since: Date,
  now: Date,
): number {
  if (rule.business_hours_only === false) {
    return Math.max(0, Math.floor((now.getTime() - since.getTime()) / 60_000))
  }
  return businessMinutesBetween(hours, timeZone, since, now)
}

/** The levels (1-based) that came due and have no mark yet. */
export function dueLevels(rule: Pick<WaitAlertRule, 'levels'>, waited: number, marked: number[]): number[] {
  const due: number[] = []
  rule.levels.forEach((lv, i) => {
    const level = i + 1
    if (waited >= lv.minutes && !marked.includes(level)) due.push(level)
  })
  return due
}

/** 45 → "45 min", 80 → "1 h 20 min", 120 → "2 h", 1530 → "1 dia e 1 h". */
export function formatWait(minutes: number): string {
  const m = Math.max(0, Math.floor(minutes))
  if (m < 1) return 'menos de 1 min'
  if (m < 60) return `${m} min`
  if (m < 24 * 60) {
    const h = Math.floor(m / 60)
    const rest = m % 60
    return rest ? `${h} h ${rest} min` : `${h} h`
  }
  const d = Math.floor(m / (24 * 60))
  const h = Math.floor((m % (24 * 60)) / 60)
  const days = d === 1 ? '1 dia' : `${d} dias`
  return h ? `${days} e ${h} h` : days
}

// ------------------------------------------------------------
// The notice
// ------------------------------------------------------------

export interface WaitItem {
  conversationId: string
  contactName: string | null
  contactPhone: string | null
  assignedName: string | null
  teamName: string | null
  lastCustomerText: string | null
  /** Minutes on the clock since the wait started (what people read). */
  waitedMinutes: number
  /** It passed its setor's deadline (078, warned on WhatsApp since 100). */
  overdue?: boolean
}

/** Up to this many conversations in one notice; the rest is "e mais N". */
export const WAIT_GROUP_MAX = 5
const EXCERPT_MAX = 160

export function contactLabel(item: Pick<WaitItem, 'contactName' | 'contactPhone'>): string {
  const name = (item.contactName ?? '').trim()
  if (name) return name
  const digits = (item.contactPhone ?? '').replace(/\D/g, '')
  return digits ? formatAlertPhone(digits) : 'Um cliente'
}

function firstName(name: string | null): string | null {
  const first = (name ?? '').trim().split(/\s+/)[0]
  return first || null
}

export interface WaitNotice {
  /** UAZAPI / Evolution: the whole message. */
  text: string
  /** Official API: {{2}} of the template. */
  summary: string
  /** What goes after `/inbox?`. */
  linkQuery: string
}

/** The WhatsApp notice for one or several conversations (plan §4.2). */
export function waitNotice(args: {
  crmName: string
  site: string
  items: WaitItem[]
  showExcerpt: boolean
}): WaitNotice {
  const crm = (args.crmName ?? '').trim() || 'CRM'
  const items = [...args.items].sort((a, b) => b.waitedMinutes - a.waitedMinutes)

  if (items.length === 1) {
    const it = items[0]
    const who = contactLabel(it)
    const wait = formatWait(it.waitedMinutes)
    const owner = it.assignedName ? `Responsável: ${it.assignedName}` : 'Sem responsável'
    const team = it.teamName ? ` · Setor: ${it.teamName}` : ''
    const excerpt =
      args.showExcerpt && it.lastCustomerText ? oneLine(it.lastCustomerText, EXCERPT_MAX) : ''
    const linkQuery = `c=${it.conversationId}`
    const headline = it.overdue ? 'passou do prazo do setor' : 'cliente sem resposta'
    const text =
      `⏰ ${crm} · ${headline}\n\n` +
      `${who} está esperando há ${wait}.\n` +
      `${owner}${team}\n` +
      (excerpt ? `Última mensagem: "${excerpt}"\n` : '') +
      `\nAbrir a conversa: ${args.site}/inbox?${linkQuery}`
    const summary =
      (it.overdue ? `passou do prazo do setor · ` : '') +
      `${who} está sem resposta há ${wait} · ${owner}${team}` +
      (excerpt ? ` · Última mensagem: "${excerpt}"` : '')
    return { text, summary: oneLine(summary), linkQuery }
  }

  const shown = items.slice(0, WAIT_GROUP_MAX)
  const more = items.length - shown.length
  const lines = shown.map((it) => {
    const owner = firstName(it.assignedName) ?? 'sem responsável'
    const overdue = it.overdue ? ' · passou do prazo' : ''
    return `• ${contactLabel(it)}: ${formatWait(it.waitedMinutes)} (${owner})${overdue}`
  })
  if (more > 0) lines.push(more === 1 ? '• e mais 1' : `• e mais ${more}`)
  const linkQuery = 'filtro=sem-resposta'
  const text =
    `⏰ ${crm} · ${items.length} clientes sem resposta\n` +
    `${lines.join('\n')}\n\n` +
    `Ver todas: ${args.site}/inbox?${linkQuery}`
  const summary =
    `${items.length} clientes sem resposta: ` +
    shown.map((it) => `${contactLabel(it)} (${formatWait(it.waitedMinutes)})`).join(', ') +
    (more > 0 ? ` e mais ${more}` : '')
  return { text, summary: oneLine(summary), linkQuery }
}

/** The bell's line for one conversation. */
export function waitBell(item: WaitItem, level: number): { title: string; body: string } {
  const who = contactLabel(item)
  const owner = item.assignedName ? `Responsável: ${item.assignedName}` : 'Sem responsável'
  const team = item.teamName ? ` · ${item.teamName}` : ''
  return {
    title: level > 1 ? 'Cliente ainda sem resposta' : 'Cliente esperando resposta',
    body: `${who} está esperando há ${formatWait(item.waitedMinutes)}. ${owner}${team}`,
  }
}

/**
 * "Enviar um aviso de teste" on the rule's screen: what a real notice
 * looks like, about a made-up customer, pointing at the "Sem resposta"
 * filter.
 */
export function sampleWaitNotice(args: { crmName: string; site: string; personName?: string | null }): WaitNotice {
  const linkQuery = 'filtro=sem-resposta'
  const n = waitNotice({
    crmName: args.crmName,
    site: args.site,
    showExcerpt: true,
    items: [
      {
        conversationId: 'exemplo',
        contactName: 'Maria (exemplo)',
        contactPhone: null,
        assignedName: (args.personName ?? '').trim() || null,
        teamName: null,
        lastCustomerText: 'Vocês têm horário amanhã de manhã?',
        waitedMinutes: 20,
      },
    ],
  })
  return {
    text:
      n.text.replace(`${args.site}/inbox?c=exemplo`, `${args.site}/inbox?${linkQuery}`) +
      '\n\n(Este é um aviso de teste.)',
    summary: oneLine(`teste · ${n.summary}`),
    linkQuery,
  }
}
