// ============================================================
// What deleting a tag touches, and deleting it safely.
//
// Tags are the CRM's, whoever created them: the niche model's tags are
// created in the owner's name, a teammate's in theirs. Removing one
// takes it off every contact (contact_tags cascades), but two places
// keep a tag's id with no foreign key:
//   - agents.audience_tag_ids (090): an agent that answers only the
//     contacts with (or without) this tag;
//   - automations: a "tag added" trigger, add/remove tag steps and
//     "has tag" conditions, which fail once the tag is gone.
// The confirmation shows both, and an agent whose audience is this tag
// alone must be changed first: without it, it would quietly answer no
// one (com_etiquetas) or everyone (sem_etiquetas).
// ============================================================

import type { SupabaseClient } from '@supabase/supabase-js'

export interface TagAgentUse {
  id: string
  name: string
  /** The agent picks its audience by this tag and no other. */
  onlyTag: boolean
}

export interface TagUsage {
  contacts: number
  /** Agents that pick who they answer by this tag. */
  agents: TagAgentUse[]
  /** Agents that merely keep the id (audience "todos"): cleaned silently. */
  otherAgentIds: string[]
  /** Automations with a trigger, step or condition on this tag. */
  automations: { id: string; name: string }[]
}

interface AgentRow {
  id: string
  name: string | null
  audience_mode: string | null
  audience_tag_ids: string[] | null
}

/** Split the agents that keep this tag into those it matters to and the rest. */
export function agentsUsingTag(
  rows: AgentRow[],
  tagId: string,
): Pick<TagUsage, 'agents' | 'otherAgentIds'> {
  const agents: TagAgentUse[] = []
  const otherAgentIds: string[] = []
  for (const row of rows) {
    const ids = row.audience_tag_ids ?? []
    if (!ids.includes(tagId)) continue
    if (row.audience_mode === 'com_etiquetas' || row.audience_mode === 'sem_etiquetas') {
      agents.push({
        id: row.id,
        name: row.name?.trim() || 'Agente sem nome',
        onlyTag: ids.every((id) => id === tagId),
      })
    } else {
      otherAgentIds.push(row.id)
    }
  }
  return { agents, otherAgentIds }
}

/** Automations by id, named once, in name order. */
export function uniqueAutomations(
  rows: { id: string; name: string | null }[],
): { id: string; name: string }[] {
  const byId = new Map<string, string>()
  for (const row of rows) {
    if (!byId.has(row.id)) byId.set(row.id, row.name?.trim() || 'Automação sem nome')
  }
  return [...byId]
    .map(([id, name]) => ({ id, name }))
    .sort((a, b) => a.name.localeCompare(b.name, 'pt-BR'))
}

export async function tagUsage(
  db: SupabaseClient,
  accountId: string,
  tagId: string,
): Promise<TagUsage> {
  const [contactsRes, agentsRes, triggersRes, stepsRes] = await Promise.all([
    db.from('contact_tags').select('id', { count: 'exact', head: true }).eq('tag_id', tagId),
    db
      .from('agents')
      .select('id, name, audience_mode, audience_tag_ids')
      .eq('account_id', accountId)
      .contains('audience_tag_ids', [tagId]),
    db
      .from('automations')
      .select('id, name')
      .eq('account_id', accountId)
      .eq('trigger_type', 'tag_added')
      .eq('trigger_config->>tag_id', tagId),
    db
      .from('automation_steps')
      .select('automation_id, automations!inner(id, name, account_id)')
      .eq('automations.account_id', accountId)
      .or(`step_config->>tag_id.eq.${tagId},step_config->>operand.eq.${tagId}`),
  ])

  // Before 090 there is no audience column: no agent can use the tag.
  const agentRows = agentsRes.error ? [] : ((agentsRes.data ?? []) as AgentRow[])
  const stepAutomations = ((stepsRes.data ?? []) as {
    automations: { id: string; name: string | null } | { id: string; name: string | null }[] | null
  }[]).flatMap((r) => (Array.isArray(r.automations) ? r.automations : r.automations ? [r.automations] : []))

  return {
    contacts: contactsRes.count ?? 0,
    ...agentsUsingTag(agentRows, tagId),
    automations: uniqueAutomations([
      ...((triggersRes.data ?? []) as { id: string; name: string | null }[]),
      ...stepAutomations,
    ]),
  }
}

export class TagDeleteError extends Error {
  constructor(public reason: 'agent-only-tag' | 'not-deleted' | 'failed', message?: string) {
    super(message ?? reason)
  }
}

/**
 * Delete the tag and take its id out of the agents that kept it. Throws
 * TagDeleteError when an agent depends on it alone, or when nothing was
 * deleted (RLS lets only admins delete, and says so with zero rows, not
 * an error).
 */
export async function deleteTag(
  db: SupabaseClient,
  accountId: string,
  tagId: string,
  usage: Pick<TagUsage, 'agents' | 'otherAgentIds'>,
): Promise<void> {
  if (usage.agents.some((a) => a.onlyTag)) throw new TagDeleteError('agent-only-tag')

  const { data, error } = await db
    .from('tags')
    .delete()
    .eq('id', tagId)
    .eq('account_id', accountId)
    .select('id')
  if (error) throw new TagDeleteError('failed', error.message)
  if (!data || data.length === 0) throw new TagDeleteError('not-deleted')

  // The tag is gone; an id left behind in an agent only matches no one,
  // so a failure here is logged, not shown.
  const agentIds = [...usage.agents.map((a) => a.id), ...usage.otherAgentIds]
  if (agentIds.length === 0) return
  const { data: rows } = await db
    .from('agents')
    .select('id, audience_tag_ids')
    .in('id', agentIds)
  await Promise.all(
    ((rows ?? []) as { id: string; audience_tag_ids: string[] | null }[]).map(async (row) => {
      const { error: upd } = await db
        .from('agents')
        .update({ audience_tag_ids: (row.audience_tag_ids ?? []).filter((id) => id !== tagId) })
        .eq('id', row.id)
      if (upd) console.error('[tags] could not take the tag out of agent', row.id, upd.message)
    }),
  )
}
