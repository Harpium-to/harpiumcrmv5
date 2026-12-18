import type { SupabaseClient } from '@supabase/supabase-js'

import { daysSince, DEFAULT_STALE_DAYS, endOfDay, startOfDay } from '@/lib/tasks/lista'

// ============================================================
// "Meu dia" (C1): what this person has to do today, read through
// their own session (RLS). Each block loads on its own and an error
// leaves it empty, so one slow or missing piece never blanks the rest.
// ============================================================

type Db = SupabaseClient

interface ContactBits {
  name?: string | null
  phone?: string | null
  avatar_url?: string | null
}

const label = (c: ContactBits | null | undefined) => c?.name?.trim() || c?.phone || 'Sem nome'

/** PostgREST returns a to-one embed as an object, older typings as a
 *  one-item list. */
function one<T>(v: T | T[] | null | undefined): T | null {
  if (Array.isArray(v)) return v[0] ?? null
  return v ?? null
}

export interface WaitingItem {
  id: string
  contactId: string | null
  contactName: string
  avatarUrl: string | null
  preview: string
  lastAt: string | null
  unread: number
  waitingSince: string | null
  mine: boolean
}

/** Mine with something unread or waiting, and the unowned ones the AI
 *  handed to the team. Oldest first: who waits longest goes first. */
export async function loadWaiting(db: Db, userId: string): Promise<WaitingItem[]> {
  const { data, error } = await db
    .from('conversations')
    .select(
      'id, contact_id, unread_count, last_message_text, last_message_at, needs_human_since, assigned_agent_id, contact:contacts(name, phone, avatar_url)',
    )
    .neq('status', 'closed')
    .or(
      `and(assigned_agent_id.eq.${userId},unread_count.gt.0),` +
        `and(assigned_agent_id.eq.${userId},needs_human_since.not.is.null),` +
        `and(assigned_agent_id.is.null,needs_human_since.not.is.null)`,
    )
    .order('last_message_at', { ascending: true, nullsFirst: false })
    .limit(20)
  if (error || !data) return []
  return (data as Record<string, unknown>[]).map((r) => {
    const c = one(r.contact as ContactBits | ContactBits[] | null)
    return {
      id: String(r.id),
      contactId: (r.contact_id as string | null) ?? null,
      contactName: label(c),
      avatarUrl: c?.avatar_url ?? null,
      preview: String(r.last_message_text ?? ''),
      lastAt: (r.last_message_at as string | null) ?? null,
      unread: Number(r.unread_count ?? 0),
      waitingSince: (r.needs_human_since as string | null) ?? null,
      mine: r.assigned_agent_id === userId,
    }
  })
}

export interface DayTask {
  id: string
  title: string
  due_at: string | null
  done_at: string | null
  created_at: string
  contact_id: string
  deal_id: string | null
  conversation_id: string | null
  contactName: string
}

/** Late and today's, for me. */
export async function loadMyDayTasks(db: Db, userId: string, now: Date): Promise<DayTask[]> {
  const { data, error } = await db
    .from('contact_tasks')
    .select('id, title, due_at, done_at, created_at, contact_id, deal_id, conversation_id, contact:contacts(name, phone)')
    .eq('assigned_to', userId)
    .is('done_at', null)
    .lt('due_at', endOfDay(now).toISOString())
    .order('due_at', { ascending: true })
    .limit(40)
  if (error || !data) return []
  return (data as Record<string, unknown>[]).map(toDayTask)
}

export function toDayTask(r: Record<string, unknown>): DayTask {
  return {
    id: String(r.id),
    title: String(r.title ?? ''),
    due_at: (r.due_at as string | null) ?? null,
    done_at: (r.done_at as string | null) ?? null,
    created_at: String(r.created_at ?? ''),
    contact_id: String(r.contact_id ?? ''),
    deal_id: (r.deal_id as string | null) ?? null,
    conversation_id: (r.conversation_id as string | null) ?? null,
    contactName: label(one(r.contact as ContactBits | ContactBits[] | null)),
  }
}

export interface DayAppointment {
  id: string
  startsAt: string
  endsAt: string
  status: string
  title: string | null
  calendarId: string
  calendarName: string
  calendarColor: string
  contactId: string | null
  contactName: string | null
}

/** Today's appointments on every agenda (agendas have no owner; the
 *  screen filters by the one the person picks). */
export async function loadTodayAppointments(db: Db, now: Date): Promise<DayAppointment[]> {
  const { data, error } = await db
    .from('calendar_events')
    .select('id, starts_at, ends_at, status, title, kind, calendar_id, contact_id, calendar:calendars(name, color), contact:contacts(name, phone)')
    .eq('kind', 'appointment')
    .gte('starts_at', startOfDay(now).toISOString())
    .lt('starts_at', endOfDay(now).toISOString())
    .neq('status', 'cancelled')
    .order('starts_at', { ascending: true })
    .limit(60)
  if (error || !data) return []
  return (data as Record<string, unknown>[]).map((r) => {
    const cal = one(r.calendar as { name?: string; color?: string } | null)
    const c = one(r.contact as ContactBits | null)
    return {
      id: String(r.id),
      startsAt: String(r.starts_at),
      endsAt: String(r.ends_at),
      status: String(r.status),
      title: (r.title as string | null) ?? null,
      calendarId: String(r.calendar_id),
      calendarName: cal?.name ?? 'Agenda',
      calendarColor: cal?.color ?? '#3b82f6',
      contactId: (r.contact_id as string | null) ?? null,
      contactName: c ? label(c) : null,
    }
  })
}

export interface StalledDeal {
  id: string
  title: string
  value: number
  currency: string | null
  contactId: string | null
  contactName: string | null
  stageName: string
  stageColor: string
  days: number
  limit: number
}

/** My open deals that sat in their stage past its limit (095), the
 *  longest first. "Mine": assigned to me, or created by me with no one
 *  assigned. */
export async function loadStalledDeals(
  db: Db,
  ids: { userId: string; profileId: string | null },
  now: Date,
): Promise<StalledDeal[]> {
  const owner = ids.profileId
    ? `assigned_to.eq.${ids.profileId},and(assigned_to.is.null,user_id.eq.${ids.userId})`
    : `and(assigned_to.is.null,user_id.eq.${ids.userId})`
  const { data, error } = await db
    .from('deals')
    .select(
      'id, title, value, currency, stage_changed_at, contact_id, contact:contacts(name, phone), stage:pipeline_stages(name, color, stale_after_days)',
    )
    .eq('status', 'open')
    .or(owner)
    .order('stage_changed_at', { ascending: true })
    .limit(200)
  if (error || !data) return []
  return stalledFrom(data as Record<string, unknown>[], now)
}

export function stalledFrom(rows: Record<string, unknown>[], now: Date): StalledDeal[] {
  const out: StalledDeal[] = []
  for (const r of rows) {
    const stage = one(r.stage as { name?: string; color?: string; stale_after_days?: number | null } | null)
    const limit = stage?.stale_after_days ?? DEFAULT_STALE_DAYS
    const days = daysSince(r.stage_changed_at as string | null, now)
    if (days === null || days <= limit) continue
    const c = one(r.contact as ContactBits | null)
    out.push({
      id: String(r.id),
      title: String(r.title ?? ''),
      value: Number(r.value ?? 0),
      currency: (r.currency as string | null) ?? null,
      contactId: (r.contact_id as string | null) ?? null,
      contactName: c ? label(c) : null,
      stageName: stage?.name ?? '',
      stageColor: stage?.color ?? '#94a3b8',
      days,
      limit,
    })
  }
  return out.sort((a, b) => b.days - a.days).slice(0, 10)
}

export interface FollowUp {
  conversationId: string
  contactId: string
  contactName: string
  lastOursAt: string
  lastText: string
}

/** Where we wrote last and the customer went quiet for 2+ days. */
export async function loadFollowUps(db: Db, accountId: string): Promise<FollowUp[]> {
  const { data, error } = await db.rpc('meu_dia_followups', { p_account: accountId, p_min_hours: 48, p_limit: 10 })
  if (error || !Array.isArray(data) || data.length === 0) return []
  const rows = data as { conversation_id: string; contact_id: string; last_ours_at: string; last_text: string | null }[]
  const ids = [...new Set(rows.map((r) => r.contact_id))]
  const { data: contacts } = await db.from('contacts').select('id, name, phone').in('id', ids)
  const names = new Map(
    ((contacts ?? []) as { id: string; name?: string | null; phone?: string | null }[]).map((c) => [c.id, label(c)]),
  )
  return rows.map((r) => ({
    conversationId: r.conversation_id,
    contactId: r.contact_id,
    contactName: names.get(r.contact_id) ?? 'Sem nome',
    lastOursAt: r.last_ours_at,
    lastText: r.last_text ?? '',
  }))
}
