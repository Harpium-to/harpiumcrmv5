// ============================================================
// The first steps of every CRM, as the agency sees them
// (docs/plano-primeiros-passos.md, Fase 5, migration 086).
//
// agencia_setup_progress() gives, per live CRM, the same yes/no and
// counts the client's own list reads, what the client decided about
// the list, and the requests for help still open. The rules are the
// list's own (src/lib/setup/steps.ts), read as the agency would inside
// the CRM: every step, nobody's role in the way.
//
// Numbers only — it fits any consent level, like the health score.
// ============================================================

import type { SupabaseClient } from '@supabase/supabase-js'

import pt from '../../../messages/pt.json'
import { isMissingFunction } from '@/lib/auth/account-context'
import {
  computeSetup,
  isSetupStepId,
  parseSetupSignals,
  parseSetupState,
  type SetupStep,
  type SetupStepId,
} from '@/lib/setup/steps'

const STEP_TITLES = pt.Setup.steps as Record<SetupStepId, { title: string }>

/** "Conectar o WhatsApp" — the step as the client reads it. */
export function setupStepLabel(id: SetupStepId): string {
  return STEP_TITLES[id]?.title ?? id
}

export interface SetupHelpRequest {
  id: string
  step: SetupStepId
  requestedBy: string | null
  createdAt: string
}

export interface SetupProgress {
  accountId: string
  /** Every step the CRM's list has, in its order. */
  steps: SetupStep[]
  /** Essentials done, of those not left for later (the client's "3 de 5"). */
  done: number
  total: number
  /** Essentials left for later by the client. */
  skipped: number
  /** Every essential really done. */
  complete: boolean
  /** When the CRM wrote down that its essentials were done. */
  completedAt: string | null
  /** The first essential still pending: where the CRM stopped. */
  stoppedAt: SetupStepId | null
  /** Requests for help the agency has not resolved yet, oldest first. */
  help: SetupHelpRequest[]
}

function parseHelp(raw: unknown): SetupHelpRequest[] {
  if (!Array.isArray(raw)) return []
  return raw.flatMap((r): SetupHelpRequest[] => {
    if (!r || typeof r !== 'object') return []
    const h = r as Record<string, unknown>
    if (typeof h.id !== 'string' || !isSetupStepId(h.step) || typeof h.created_at !== 'string') {
      return []
    }
    return [
      {
        id: h.id,
        step: h.step,
        requestedBy: typeof h.requested_by === 'string' ? h.requested_by : null,
        createdAt: h.created_at,
      },
    ]
  })
}

/** One agencia_setup_progress() row → where that CRM stands. */
export function computeSetupProgress(row: Record<string, unknown>): SetupProgress {
  const signals = parseSetupSignals(row.signals)
  // Since 084 every CRM has its row; a CRM made later may not have one
  // until someone touches the list, and reads as a fresh list.
  const state = parseSetupState(row.setup ?? {}, true)
  const summary = computeSetup(signals, state, { role: 'owner', viaAgency: true })
  const essentials = summary.steps.filter((s) => s.group === 'essencial')
  return {
    accountId: String(row.account_id),
    steps: summary.steps,
    done: summary.done,
    total: summary.total,
    skipped: essentials.filter((s) => s.status === 'skipped').length,
    complete: summary.complete,
    completedAt: summary.completedAt,
    stoppedAt: essentials.find((s) => s.status === 'pending')?.id ?? null,
    help: parseHelp(row.help),
  }
}

/**
 * Every live CRM's progress, by account. `null` when migration 086 is
 * not applied yet: the panel shows what it showed before.
 */
export async function loadSetupProgress(
  admin: SupabaseClient,
): Promise<Map<string, SetupProgress> | null> {
  const { data, error } = await admin.rpc('agencia_setup_progress')
  if (error) {
    if (!isMissingFunction(error)) console.error('[agencia] setup progress failed:', error.message)
    return null
  }
  const out = new Map<string, SetupProgress>()
  for (const row of (data ?? []) as Record<string, unknown>[]) {
    const p = computeSetupProgress(row)
    out.set(p.accountId, p)
  }
  return out
}

/** Names of the people who asked for help, by user id. */
export async function loadRequesterNames(
  admin: SupabaseClient,
  progress: Iterable<SetupProgress>,
): Promise<Map<string, string>> {
  const ids = [
    ...new Set(
      [...progress].flatMap((p) => p.help.map((h) => h.requestedBy).filter((x): x is string => !!x)),
    ),
  ]
  if (ids.length === 0) return new Map()
  const { data } = await admin.from('profiles').select('user_id, full_name').in('user_id', ids)
  return new Map(
    ((data ?? []) as { user_id: string; full_name: string | null }[])
      .filter((p) => p.full_name)
      .map((p) => [p.user_id, p.full_name as string]),
  )
}

/**
 * The CRM finished its essentials while still "Em implantação": the
 * agency is offered to make it "Ativo" with one click (plan, decision 5
 * — the system suggests, the agency confirms).
 */
export function readyToActivate(status: string, progress: SetupProgress | null | undefined): boolean {
  return status === 'onboarding' && !!progress?.complete
}
