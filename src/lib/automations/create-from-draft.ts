import type { SupabaseClient } from '@supabase/supabase-js'

import type { Automation, AutomationTriggerType } from '@/types'
import { insertSteps, type BuilderStepInput } from './steps-tree'
import { validateStepsForActivation, validateTriggerForActivation } from './validate'

/**
 * An automation the CRM wrote for someone (a suggestion, the swap of
 * the old follow-up, a description in words): name, trigger and steps,
 * in either form insertSteps takes (template seeds or a tree).
 */
export interface DraftAutomation {
  name: string
  description?: string | null
  trigger_type: AutomationTriggerType
  trigger_config: Record<string, unknown>
  steps: BuilderStepInput[]
}

/** What stops a draft from being switched on, in words. Empty when it can. */
export function activationIssues(draft: DraftAutomation): string[] {
  return [
    ...validateTriggerForActivation(draft.trigger_type, draft.trigger_config ?? {}),
    ...validateStepsForActivation(
      draft.steps as unknown as { step_type: string; step_config: Record<string, unknown> }[],
      draft.trigger_type,
    ),
  ].map((i) => i.message)
}

/**
 * Saves a draft with the service role. Born off unless `active` is
 * asked for AND it passes the same checks the editor's switch does.
 */
export async function createAutomationFromDraft(
  admin: SupabaseClient,
  args: { accountId: string; userId: string; draft: DraftAutomation; active?: boolean },
): Promise<{ automation: Automation; active: boolean } | { error: string }> {
  const { draft } = args
  const active = !!args.active && activationIssues(draft).length === 0
  const { data, error } = await admin
    .from('automations')
    .insert({
      account_id: args.accountId,
      user_id: args.userId,
      name: draft.name.slice(0, 200),
      description: draft.description ?? null,
      trigger_type: draft.trigger_type,
      trigger_config: draft.trigger_config ?? {},
      is_active: active,
    })
    .select()
    .single()
  if (error || !data) return { error: error?.message ?? 'falha ao salvar' }
  const stepsErr = await insertSteps(data.id as string, draft.steps)
  if (stepsErr) {
    // No half-built automation left behind.
    await admin.from('automations').delete().eq('id', data.id as string)
    return { error: stepsErr }
  }
  return { automation: data as Automation, active }
}
