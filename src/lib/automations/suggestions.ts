import type { SupabaseClient } from '@supabase/supabase-js'

import { isMissingRelation } from './scheduler'
import {
  HOLD_DAYS,
  NEW_PER_WEEK,
  SCAN_EVERY_DAYS,
  SUGGESTION_ORDER,
  isSuggestionKind,
  type SuggestionKind,
} from './suggestion-catalog'

export * from './suggestion-catalog'

// ============================================================
// A4 — the CRM spots automations (docs/plano-crm-dia-a-dia.md).
//
// Once a week per CRM the database counts what the last 30 days say
// could run on its own (automation_detect_suggestions, migration 093:
// a query, no AI). Each finding becomes a card at the top of
// Automações, in Harpi's "pede atenção" and in Radar's weekly digest.
//
//   pickSuggestionChanges  pure: findings + what is stored → what to
//                          insert, refresh and drop. At most 2 new
//                          cards a week; "Não sugerir mais" is forever;
//                          "Agora não" and an accepted card hold the
//                          kind back for 30 days.
//   suggestionDraft        the automation a card opens ("Ver como
//                          ficaria"), born off.
//   scanSuggestions        the cron's share: a few CRMs per tick.
// ============================================================

type Details = Record<string, unknown>

export interface DetectedSuggestion {
  kind: string
  amount: number
  details: Details
}

export interface StoredSuggestion {
  id: string
  kind: string
  status: 'new' | 'dismissed' | 'never' | 'accepted'
  decided_at: string | null
  created_at: string
}

export interface SuggestionChanges {
  insert: { kind: SuggestionKind; amount: number; details: Details }[]
  refresh: { id: string; amount: number; details: Details }[]
  /** Cards on screen whose pattern is gone (the CRM automated it). */
  drop: string[]
}

const DAY = 86_400_000

export function pickSuggestionChanges(args: {
  found: DetectedSuggestion[]
  stored: StoredSuggestion[]
  now: Date
}): SuggestionChanges {
  const t = args.now.getTime()
  const found = new Map<SuggestionKind, DetectedSuggestion>()
  for (const f of args.found) {
    if (isSuggestionKind(f.kind) && Number(f.amount) > 0 && !found.has(f.kind)) found.set(f.kind, f)
  }

  const out: SuggestionChanges = { insert: [], refresh: [], drop: [] }
  const held = new Set<string>()
  let recent = 0
  for (const s of args.stored) {
    const created = new Date(s.created_at).getTime()
    if (Number.isFinite(created) && t - created < 7 * DAY) recent++
    if (s.status === 'never') held.add(s.kind)
    if (s.status === 'dismissed' || s.status === 'accepted') {
      const decided = new Date(s.decided_at ?? s.created_at).getTime()
      if (Number.isFinite(decided) && t - decided < HOLD_DAYS * DAY) held.add(s.kind)
    }
  }

  const onScreen = new Set<string>()
  for (const s of args.stored) {
    if (s.status !== 'new') continue
    onScreen.add(s.kind)
    const f = isSuggestionKind(s.kind) ? found.get(s.kind) : undefined
    if (f && !held.has(s.kind)) {
      out.refresh.push({ id: s.id, amount: Math.round(Number(f.amount)), details: f.details ?? {} })
    } else {
      out.drop.push(s.id)
    }
  }

  let room = Math.max(0, NEW_PER_WEEK - recent)
  for (const kind of SUGGESTION_ORDER) {
    if (room <= 0) break
    const f = found.get(kind)
    if (!f || held.has(kind) || onScreen.has(kind)) continue
    out.insert.push({ kind, amount: Math.round(Number(f.amount)), details: f.details ?? {} })
    room--
  }
  return out
}

/**
 * The cron's share: up to `limit` CRMs not looked at in a week (and
 * at least a week old — a new CRM has nothing to say yet). Null before
 * 093 is applied.
 */
export async function scanSuggestions(
  db: SupabaseClient,
  opts: { deadline: number; limit?: number; now?: Date },
): Promise<number | null> {
  const now = opts.now ?? new Date()
  const weekAgo = new Date(now.getTime() - SCAN_EVERY_DAYS * DAY).toISOString()

  const { data: scans, error: scansErr } = await db
    .from('automation_suggestion_scans')
    .select('account_id, scanned_at')
    .gte('scanned_at', weekAgo)
    .limit(5000)
  if (scansErr) {
    if (!isMissingRelation(scansErr)) console.error('[suggestions] scans read failed:', scansErr.message)
    return null
  }
  const recent = new Set(((scans ?? []) as { account_id: string }[]).map((s) => s.account_id))

  const { data: accounts, error: accErr } = await db
    .from('accounts')
    .select('id')
    .lt('created_at', weekAgo)
    .order('created_at', { ascending: true })
    .limit(5000)
  if (accErr) {
    console.error('[suggestions] accounts read failed:', accErr.message)
    return null
  }
  const due = ((accounts ?? []) as { id: string }[])
    .map((a) => a.id)
    .filter((id) => !recent.has(id))
    .slice(0, opts.limit ?? 3)

  let scanned = 0
  for (const accountId of due) {
    if (Date.now() > opts.deadline) break
    // Stamped first: a CRM whose query fails is not retried every tick.
    await db
      .from('automation_suggestion_scans')
      .upsert({ account_id: accountId, scanned_at: now.toISOString() }, { onConflict: 'account_id' })
    try {
      await scanAccount(db, accountId, now)
      scanned++
    } catch (err) {
      console.error('[suggestions] scan failed:', accountId, err)
    }
  }
  return scanned
}

export async function scanAccount(db: SupabaseClient, accountId: string, now: Date): Promise<SuggestionChanges> {
  const { data: found, error } = await db.rpc('automation_detect_suggestions', { p_account: accountId })
  if (error) throw new Error(error.message)
  const { data: stored, error: readErr } = await db
    .from('automation_suggestions')
    .select('id, kind, status, decided_at, created_at')
    .eq('account_id', accountId)
    .order('created_at', { ascending: false })
    .limit(200)
  if (readErr) throw new Error(readErr.message)

  const changes = pickSuggestionChanges({
    found: (found ?? []) as DetectedSuggestion[],
    stored: (stored ?? []) as StoredSuggestion[],
    now,
  })
  for (const r of changes.refresh) {
    await db.from('automation_suggestions').update({ amount: r.amount, details: r.details }).eq('id', r.id)
  }
  if (changes.drop.length > 0) {
    await db.from('automation_suggestions').delete().in('id', changes.drop).eq('status', 'new')
  }
  if (changes.insert.length > 0) {
    // The unique index (one 'new' card per kind) settles a race.
    const { error: insErr } = await db
      .from('automation_suggestions')
      .insert(changes.insert.map((s) => ({ account_id: accountId, ...s })))
    if (insErr && insErr.code !== '23505') throw new Error(insErr.message)
  }
  return changes
}
