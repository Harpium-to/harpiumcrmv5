import type { SupabaseClient } from '@supabase/supabase-js'

import { isMissingFunction } from '@/lib/auth/account-context'
import { DEFAULT_BUSINESS_HOURS, parseBusinessHours } from '@/lib/setup/hours'

import { sendTeamAlert, type TeamAlertRefusal } from './aviso-equipe'
import { siteUrl } from './aviso-modelo'
import {
  dueLevels,
  parseWaitAlertRule,
  waitBell,
  waitedMinutes,
  waitNotice,
  type WaitItem,
  type WaitRecipient,
} from './regra-espera'

// ============================================================
// "Cliente sem resposta" (099), once per scheduler pass
// (/api/automations/cron). Service role.
//
//  1. wait_alert_candidates(): open conversations past the rule's
//     first level. Here the wait is counted (opening hours, the CRM's
//     time zone) and each level that came due gets its people.
//  2. A mark per conversation, wait, level and person in wait_alerts,
//     unique: the insert that wins is the one that warns, so two passes
//     at once never warn twice. A new mark for a person rings the bell
//     (cliente_esperando); with a tested WhatsApp (098) or a typed
//     number it is "pending" for WhatsApp.
//  3. wait_alert_pending(): the pending marks, grouped per CRM and
//     number, go out as one message (up to 5 conversations) through
//     sendTeamAlert. Its limits hold: one message per number every
//     10 min (the marks wait and join the next one) and 20 per CRM per
//     hour (past that, the bell only). A customer answered meanwhile is
//     dropped from the message. The setor deadline (atendimento_tick,
//     100) leaves level-0 marks here too: same sender, same grouping,
//     "passou do prazo do setor", whether or not the rule is on.
// ============================================================

/** A pending notice older than this is dropped (the bell already rang). */
const PENDING_MAX_MS = 2 * 60 * 60 * 1000
// Waits not due yet (outside the opening hours) come back every pass; a
// wide page keeps them from crowding out the ones that are due.
const CANDIDATES_LIMIT = 1000
const PENDING_LIMIT = 300

export interface WaitAlertsResult {
  /** New marks (one per conversation, level and person). */
  marked: number
  bells: number
  sent: number
  skipped: number
  failed: number
  /** Pending marks left for the next pass (the 10-minute gap). */
  waiting: number
}

interface CandidateRow {
  conversation_id: string
  account_id: string
  contact_id: string
  contact_name: string | null
  contact_phone: string | null
  assigned_agent_id: string | null
  assigned_name: string | null
  team_id: string | null
  team_name: string | null
  /** Kept as the database wrote it: the mark must match to the microsecond. */
  wait_started_at: string
  last_customer_text: string | null
  rule: unknown
  hours: unknown
  timezone: string | null
  crm_name: string | null
  manager_user_id: string | null
  marked_levels: number[] | null
}

interface PendingRow {
  id: string
  account_id: string
  conversation_id: string
  wait_started_at: string
  level: number
  user_id: string | null
  phone: string
  created_at: string
  still_waiting: boolean
  rule_on: boolean
  show_excerpt: boolean
  contact_name: string | null
  contact_phone: string | null
  assigned_name: string | null
  team_name: string | null
  last_customer_text: string | null
  crm_name: string | null
}

export interface WaitTeam {
  /** user_id → role in the CRM. */
  members: Map<string, string>
  /** user_id → tested WhatsApp. */
  numbers: Map<string, string>
}

interface MarkRow {
  account_id: string
  conversation_id: string
  wait_started_at: string
  level: number
  recipient: string
  user_id: string | null
  phone: string | null
  whatsapp: 'none' | 'pending'
}

function emptyResult(): WaitAlertsResult {
  return { marked: 0, bells: 0, sent: 0, skipped: 0, failed: 0, waiting: 0 }
}


async function loadTeam(db: SupabaseClient, accountId: string): Promise<WaitTeam> {
  const [{ data: members }, { data: numbers }] = await Promise.all([
    db.from('account_members').select('user_id, role').eq('account_id', accountId),
    db.from('member_alert_whatsapp').select('user_id, phone, verified_at').eq('account_id', accountId),
  ])
  const team: WaitTeam = { members: new Map(), numbers: new Map() }
  for (const m of (members ?? []) as { user_id: string; role: string }[]) team.members.set(m.user_id, m.role)
  for (const n of (numbers ?? []) as { user_id: string; phone: string; verified_at: string | null }[]) {
    if (n.verified_at && n.phone) team.numbers.set(n.user_id, n.phone)
  }
  return team
}

function gestores(team: WaitTeam): string[] {
  return [...team.members].filter(([, role]) => role === 'owner' || role === 'admin').map(([id]) => id)
}

/** Who a level warns: `user:<id>` people and `phone:<digits>` numbers. */
export function resolveRecipients(
  to: WaitRecipient,
  row: Pick<CandidateRow, 'assigned_agent_id' | 'manager_user_id'>,
  team: WaitTeam,
): { users: string[]; phones: string[] } {
  switch (to.kind) {
    case 'responsavel':
      // Nobody has it (or whoever had it left the team): the gestores.
      return row.assigned_agent_id && team.members.has(row.assigned_agent_id)
        ? { users: [row.assigned_agent_id], phones: [] }
        : { users: gestores(team), phones: [] }
    case 'gestores':
      return { users: gestores(team), phones: [] }
    case 'gestor_agencia':
      // A CRM without an agency manager falls back to its own.
      return row.manager_user_id
        ? { users: [row.manager_user_id], phones: [] }
        : { users: gestores(team), phones: [] }
    case 'pessoas': {
      const still = (to.user_ids ?? []).filter((id) => team.members.has(id))
      return { users: still.length ? still : gestores(team), phones: [] }
    }
    case 'numero':
      return { users: [], phones: to.phone ? [to.phone] : [] }
  }
}

function itemOf(
  row: Pick<
    CandidateRow,
    | 'conversation_id'
    | 'contact_name'
    | 'contact_phone'
    | 'assigned_name'
    | 'team_name'
    | 'last_customer_text'
    | 'wait_started_at'
  >,
  now: Date,
): WaitItem {
  return {
    conversationId: row.conversation_id,
    contactName: row.contact_name,
    contactPhone: row.contact_phone,
    assignedName: row.assigned_name,
    teamName: row.team_name,
    lastCustomerText: row.last_customer_text,
    waitedMinutes: Math.max(0, Math.floor((now.getTime() - new Date(row.wait_started_at).getTime()) / 60_000)),
  }
}

export async function processarAvisosSemResposta(
  db: SupabaseClient,
  opts: { now?: Date; site?: string | null; deadline?: number } = {},
): Promise<WaitAlertsResult> {
  const result = emptyResult()
  const now = opts.now ?? new Date()
  const site = siteUrl(opts.site)
  const late = () => opts.deadline !== undefined && Date.now() > opts.deadline

  // ---- 1 + 2: what came due, its marks and the bell ----
  const { data: cands, error: candErr } = await db.rpc('wait_alert_candidates', { p_limit: CANDIDATES_LIMIT })
  if (candErr) {
    if (!isMissingFunction(candErr)) console.error('[sem-resposta] candidates failed:', candErr.message)
    return result
  }

  const teams = new Map<string, WaitTeam>()
  const marks: MarkRow[] = []
  const byConversation = new Map<string, CandidateRow>()

  for (const row of (cands ?? []) as CandidateRow[]) {
    const parsed = parseWaitAlertRule(row.rule)
    if ('error' in parsed || !parsed.rule.enabled) continue
    const rule = parsed.rule
    const hours = parseBusinessHours(row.hours) ?? DEFAULT_BUSINESS_HOURS
    const waited = waitedMinutes(rule, hours, row.timezone, new Date(row.wait_started_at), now)
    const due = dueLevels(rule, waited, row.marked_levels ?? [])
    if (due.length === 0) continue

    let team = teams.get(row.account_id)
    if (!team) {
      team = await loadTeam(db, row.account_id)
      teams.set(row.account_id, team)
    }
    byConversation.set(row.conversation_id, row)

    for (const level of due) {
      const { users, phones } = resolveRecipients(rule.levels[level - 1].to, row, team)
      for (const userId of new Set(users)) {
        const phone = team.numbers.get(userId) ?? null
        marks.push({
          account_id: row.account_id,
          conversation_id: row.conversation_id,
          wait_started_at: row.wait_started_at,
          level,
          recipient: `user:${userId}`,
          user_id: userId,
          phone,
          whatsapp: phone ? 'pending' : 'none',
        })
      }
      for (const phone of new Set(phones)) {
        marks.push({
          account_id: row.account_id,
          conversation_id: row.conversation_id,
          wait_started_at: row.wait_started_at,
          level,
          recipient: `phone:${phone}`,
          user_id: null,
          phone,
          whatsapp: 'pending',
        })
      }
    }
  }

  if (marks.length > 0) {
    const { data: inserted, error: markErr } = await db
      .from('wait_alerts')
      .upsert(marks, {
        onConflict: 'conversation_id,wait_started_at,level,recipient',
        ignoreDuplicates: true,
      })
      .select('conversation_id, level, user_id')
    if (markErr) {
      console.error('[sem-resposta] marks failed:', markErr.message)
    } else {
      const won = (inserted ?? []) as { conversation_id: string; level: number; user_id: string | null }[]
      result.marked = won.length

      // One bell per person and conversation in a pass (the highest level).
      const bells = new Map<string, { conversation_id: string; level: number; user_id: string }>()
      for (const m of won) {
        if (!m.user_id) continue
        const key = `${m.conversation_id}|${m.user_id}`
        const prev = bells.get(key)
        if (!prev || m.level > prev.level) bells.set(key, { ...m, user_id: m.user_id })
      }
      const rows = [...bells.values()].flatMap((b) => {
        const row = byConversation.get(b.conversation_id)
        if (!row) return []
        const { title, body } = waitBell(itemOf(row, now), b.level)
        return [
          {
            account_id: row.account_id,
            user_id: b.user_id,
            type: 'cliente_esperando',
            conversation_id: row.conversation_id,
            contact_id: row.contact_id,
            title,
            body,
          },
        ]
      })
      if (rows.length > 0) {
        const { error: bellErr } = await db.from('notifications').insert(rows)
        if (bellErr) console.error('[sem-resposta] bell failed:', bellErr.message)
        else result.bells = rows.length
      }
    }
  }

  // ---- 3: the WhatsApp of what is pending ----
  if (late()) return result
  const { data: pend, error: pendErr } = await db.rpc('wait_alert_pending', { p_limit: PENDING_LIMIT })
  if (pendErr) {
    if (!isMissingFunction(pendErr)) console.error('[sem-resposta] pending failed:', pendErr.message)
    return result
  }

  const groups = new Map<string, PendingRow[]>()
  for (const row of (pend ?? []) as PendingRow[]) {
    const key = `${row.account_id}|${row.phone}`
    const list = groups.get(key)
    if (list) list.push(row)
    else groups.set(key, [row])
  }

  const settle = async (
    ids: string[],
    patch: { whatsapp: 'sent' | 'skipped' | 'failed'; reason?: string | null; team_alert_id?: string; sent_at?: string },
  ) => {
    if (ids.length === 0) return
    const { error } = await db.from('wait_alerts').update(patch).in('id', ids)
    if (error) console.error('[sem-resposta] settle failed:', error.message)
  }

  for (const rows of groups.values()) {
    if (late()) break

    const dropped: Record<string, string[]> = {}
    const live: PendingRow[] = []
    for (const r of rows) {
      // Level 0 is the setor deadline (100): it does not need the rule on.
      const reason = r.level > 0 && !r.rule_on
        ? 'desligado'
        : !r.still_waiting
          ? 'respondida'
          : now.getTime() - new Date(r.created_at).getTime() > PENDING_MAX_MS
            ? 'expirou'
            : null
      if (reason) (dropped[reason] ??= []).push(r.id)
      else live.push(r)
    }
    for (const [reason, ids] of Object.entries(dropped)) {
      await settle(ids, { whatsapp: 'skipped', reason })
      result.skipped += ids.length
    }
    if (live.length === 0) continue

    // One line per conversation, however many levels reached this number;
    // "passou do prazo" when the setor deadline is one of them.
    const items = new Map<string, WaitItem>()
    for (const r of live) {
      const item = items.get(r.conversation_id) ?? itemOf(r, now)
      if (r.level === 0) item.overdue = true
      items.set(r.conversation_id, item)
    }
    const first = live[0]
    const notice = waitNotice({
      crmName: first.crm_name ?? '',
      site,
      items: [...items.values()],
      showExcerpt: first.show_excerpt,
    })
    const userId = live.find((r) => r.user_id)?.user_id ?? null
    const ids = live.map((r) => r.id)

    const sent = await sendTeamAlert(db, {
      accountId: first.account_id,
      phone: first.phone,
      userId,
      kind: live.every((r) => r.level === 0) ? 'prazo_setor' : 'sem_resposta',
      text: notice.text,
      crmName: first.crm_name ?? '',
      summary: notice.summary,
      linkQuery: notice.linkQuery,
    })

    if (sent.ok) {
      await settle(ids, { whatsapp: 'sent', reason: null, team_alert_id: sent.alertId, sent_at: now.toISOString() })
      result.sent += ids.length
      continue
    }
    const outcome = refusalOutcome(sent.reason)
    if (outcome === 'wait') {
      result.waiting += ids.length
      continue
    }
    await settle(ids, { whatsapp: outcome, reason: refusalReason(sent.reason, sent.detail) })
    if (outcome === 'failed') result.failed += ids.length
    else result.skipped += ids.length
  }

  return result
}

/** What a refused notice does to its marks. */
export function refusalOutcome(reason: TeamAlertRefusal): 'wait' | 'skipped' | 'failed' {
  switch (reason) {
    case 'intervalo':
      return 'wait'
    case 'send_failed':
    case 'no_history':
      return 'failed'
    default:
      // teto (the bell only), template_not_ready, not_connected, bad_phone
      return 'skipped'
  }
}

function refusalReason(reason: TeamAlertRefusal, detail?: string): string {
  return detail ? `${reason}: ${detail}`.slice(0, 300) : reason
}
