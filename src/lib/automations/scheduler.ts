import type { SupabaseClient } from '@supabase/supabase-js'

import type { Automation, AutomationTriggerType } from '@/types'
import { runAutomationsForTrigger, startAutomationRun, type AutomationContext } from './engine'

// ============================================================
// The automations' share of /api/automations/cron (migration 093).
//
//   processAutomationEvents  drains automation_events, the queue the
//                            database fills when a tag goes on, a deal
//                            moves or closes, an appointment is booked
//                            or missed, a conversation is closed.
//   processLookBackTriggers  asks the database who went silent, which
//                            deal stood still, which date came — for
//                            each active automation of those triggers —
//                            and runs it once per occasion.
//
// Both stop at the deadline: what does not fit runs next tick. Both
// answer null before 093 is applied (nothing to do, nothing to log).
// ============================================================

/** An event older than this is dropped: a backlog never fires a day late. */
const STALE_EVENT_MS = 24 * 3_600_000

type Row = Record<string, unknown>

/** The table or function is not there yet (before migration 093). */
export function isMissingRelation(err: { code?: string; message?: string } | null): boolean {
  if (!err) return false
  return (
    err.code === '42P01' ||
    err.code === 'PGRST205' ||
    err.code === '42883' ||
    err.code === 'PGRST202' ||
    /does not exist|could not find/i.test(err.message ?? '')
  )
}

export async function processAutomationEvents(
  db: SupabaseClient,
  opts: { deadline: number; limit?: number },
): Promise<number | null> {
  const { data, error } = await db
    .from('automation_events')
    .select('id, account_id, trigger_type, contact_id, context, created_at')
    .eq('status', 'pending')
    .order('created_at', { ascending: true })
    .limit(opts.limit ?? 100)
  if (error) {
    if (!isMissingRelation(error)) console.error('[automations] events read failed:', error.message)
    return null
  }

  let ran = 0
  for (const row of (data ?? []) as Row[]) {
    if (Date.now() > opts.deadline) break
    const { data: claim } = await db
      .from('automation_events')
      .update({ status: 'running' })
      .eq('id', row.id as string)
      .eq('status', 'pending')
      .select('id')
      .maybeSingle()
    if (!claim) continue

    const stale = Date.now() - new Date(String(row.created_at)).getTime() > STALE_EVENT_MS
    if (!stale) {
      await runAutomationsForTrigger({
        accountId: row.account_id as string,
        triggerType: row.trigger_type as AutomationTriggerType,
        contactId: (row.contact_id as string | null) ?? null,
        context: ((row.context as AutomationContext | null) ?? {}) as AutomationContext,
      })
      ran++
    }
    await db
      .from('automation_events')
      .update({ status: 'done', processed_at: new Date().toISOString() })
      .eq('id', row.id as string)
  }

  // A week of history is plenty to look into a "why did it fire?".
  await db
    .from('automation_events')
    .delete()
    .in('status', ['done', 'failed'])
    .lt('created_at', new Date(Date.now() - 7 * 86_400_000).toISOString())
  return ran
}

interface Occasion {
  subject: string
  mark: string
  contactId: string | null
  context: AutomationContext
}

const FINDERS: Record<string, { rpc: string; read: (r: Row) => Occasion }> = {
  customer_silent: {
    rpc: 'automation_silent_conversations',
    read: (r) => ({
      subject: String(r.conversation_id),
      mark: String(r.silence_key),
      contactId: (r.contact_id as string | null) ?? null,
      context: { conversation_id: String(r.conversation_id) },
    }),
  },
  deal_stuck: {
    rpc: 'automation_stuck_deals',
    read: (r) => ({
      subject: String(r.deal_id),
      mark: String(r.stage_changed_at),
      contactId: (r.contact_id as string | null) ?? null,
      context: { deal_id: String(r.deal_id) },
    }),
  },
  date_reached: {
    rpc: 'automation_dates_due',
    read: (r) => ({
      subject: String(r.subject_id),
      // A date: the database reads it as that day's midnight, as its
      // finder compares it.
      mark: String(r.due_on),
      contactId: (r.contact_id as string | null) ?? null,
      context: {},
    }),
  },
}

export async function processLookBackTriggers(
  db: SupabaseClient,
  opts: { deadline: number; perAutomation?: number },
): Promise<number | null> {
  const { data, error } = await db
    .from('automations')
    .select('*')
    .eq('is_active', true)
    .in('trigger_type', Object.keys(FINDERS))
    .order('updated_at', { ascending: true })
    .limit(200)
  if (error) {
    console.error('[automations] look-back read failed:', error.message)
    return null
  }

  let ran = 0
  for (const automation of (data ?? []) as Automation[]) {
    if (Date.now() > opts.deadline) break
    const finder = FINDERS[automation.trigger_type]
    if (!finder) continue
    const { data: found, error: findErr } = await db.rpc(finder.rpc, {
      p_automation: automation.id,
      p_limit: opts.perAutomation ?? 20,
    })
    if (findErr) {
      if (isMissingRelation(findErr)) return null
      console.error('[automations] look-back failed:', automation.id, findErr.message)
      continue
    }
    for (const r of (found ?? []) as Row[]) {
      if (Date.now() > opts.deadline) break
      const occasion = finder.read(r)
      // The mark goes first and is the lock: two overlapping ticks
      // cannot both run the same occasion.
      const { data: marked, error: markErr } = await db
        .from('automation_fired_marks')
        .upsert(
          { automation_id: automation.id, subject_id: occasion.subject, mark: occasion.mark },
          { onConflict: 'automation_id,subject_id,mark', ignoreDuplicates: true },
        )
        .select('automation_id')
      if (markErr || !marked || (marked as unknown[]).length === 0) continue
      try {
        await startAutomationRun(automation, {
          accountId: automation.account_id,
          triggerType: automation.trigger_type,
          contactId: occasion.contactId,
          context: occasion.context,
        })
        ran++
      } catch (err) {
        console.error('[automations] look-back run failed:', automation.id, err)
      }
    }
  }
  return ran
}
