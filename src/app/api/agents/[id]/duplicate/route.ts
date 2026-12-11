import { NextResponse } from 'next/server'
import { requireRole, toErrorResponse } from '@/lib/auth/account'
import { checkRateLimit, rateLimitResponse, RATE_LIMITS } from '@/lib/rate-limit'
import { withAgentColumns, mapAgentRow } from '@/lib/agents/store'

/**
 * What a copy inherits: the configuration, and nothing else.
 *
 * Everything an agent *is* comes across — persona, tools, autonomy,
 * hours, targets. Everything it has *done* does not, and that split is
 * the whole design of this route:
 *
 *   is_fallback   forced false. At most one agent per account takes
 *                 the unmatched inbound (partial unique index in 044),
 *                 so copying the flag would either bounce off the
 *                 index or silently move the default to a clone nobody
 *                 has looked at yet.
 *   is_active     forced false. You duplicate an agent to change it.
 *                 A copy that starts answering customers the instant
 *                 you click the button is a copy that answers them
 *                 with the previous agent's script.
 *   status, cost  reset. Operational state and spend belong to the
 *                 agent that did the work; a clone has done nothing
 *                 and spent nothing, and showing it mid-conversation
 *                 would be a lie about which row the runner is holding.
 *
 * Where its handoffs go comes across too: the person (`handoff_agent_id`,
 * 044) and, read on their own like the form does, the mode and the setor
 * (`handoff_mode`, `handoff_team_id`, 077), so a database before 077
 * still duplicates.
 *
 * `keywords` *are* copied even though two agents matching the same
 * words is a routing conflict — because the copy is off, the conflict
 * cannot bite before the operator opens the form, and a clone with its
 * routing stripped is useless as a starting point. The order the
 * router uses (priority, then age) breaks the tie deterministically if
 * they ever both run.
 */
const COPIED_COLUMNS = [
  'name',
  'role',
  'avatar_url',
  'objective',
  'autonomy',
  'tools',
  'channels',
  'require_approval_for',
  'work_days',
  'work_start',
  'work_end',
  'timezone',
  'goals',
  'department',
  'system_prompt',
  'model',
  'keywords',
  'priority',
  'max_replies_per_conversation',
  'handoff_agent_id',
] as const

type CopiedColumn = (typeof COPIED_COLUMNS)[number]
type AgentCopy = Record<CopiedColumn, unknown> & { name: string }

const MAX_NAME = 80

/**
 * POST /api/agents/:id/duplicate  (admin+)
 *
 * The suffix is Portuguese like every other operator-facing string
 * these routes produce. It is truncated from the left so a long name
 * loses its tail rather than its marker — "(cópia)" is the part that
 * has to survive for the list to make sense.
 */
export async function POST(
  _request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const { id } = await params
    const { supabase, accountId, userId } = await requireRole('admin')

    const limit = checkRateLimit(`agents:${userId}`, RATE_LIMITS.adminAction)
    if (!limit.success) return rateLimitResponse(limit)

    const { data: source, error: readError } = await supabase
      .from('agents')
      .select(COPIED_COLUMNS.join(', '))
      // RLS scopes this already; the explicit filter makes a leaked id
      // from another account read as "not found" rather than relying
      // on the policy alone.
      .eq('id', id)
      .eq('account_id', accountId)
      .maybeSingle<AgentCopy>()

    if (readError) {
      console.error('[agents duplicate] read error:', readError)
      return NextResponse.json(
        { error: 'Não foi possível duplicar o agente' },
        { status: 500 },
      )
    }
    if (!source) {
      return NextResponse.json({ error: 'Agente não encontrado' }, { status: 404 })
    }

    const suffix = ' (cópia)'
    const base = String(source.name ?? '').trim()
    const name = `${base.slice(0, MAX_NAME - suffix.length)}${suffix}`

    // Built column by column from the list above rather than spread
    // from the row. Spreading would make the exclusions a property of
    // the SELECT — true today, and silently false the first time
    // somebody widens it to `*` the way the automations duplicate
    // route does. The list governs both halves, so what is not copied
    // cannot start being copied by accident.
    const values: Record<string, unknown> = {}
    for (const column of COPIED_COLUMNS) {
      values[column] = source[column]
    }

    const { data: handoff, error: handoffError } = await supabase
      .from('agents')
      .select('handoff_mode, handoff_team_id')
      .eq('id', id)
      .eq('account_id', accountId)
      .maybeSingle<{ handoff_mode: string | null; handoff_team_id: string | null }>()
    if (!handoffError && handoff) {
      values.handoff_mode = handoff.handoff_mode
      values.handoff_team_id = handoff.handoff_team_id
    }

    // How it delivers and who it answers (090), read apart like the
    // handoff so a database without 090 still duplicates.
    const { data: extras, error: extrasError } = await supabase
      .from('agents')
      .select('split_replies, reply_delay_seconds, show_typing, audience_mode, audience_tag_ids')
      .eq('id', id)
      .eq('account_id', accountId)
      .maybeSingle<Record<string, unknown>>()
    if (!extrasError && extras) {
      for (const column of ['split_replies', 'reply_delay_seconds', 'show_typing', 'audience_mode', 'audience_tag_ids']) {
        if (column in extras) values[column] = extras[column]
      }
    }

    // What it does with "ok", "Retomar depois" and where it searches
    // (101), read apart for the same reason.
    const AGENTE_DECIDE = ['quando_nada_a_responder', 'retomar_horas', 'sites_pesquisa']
    const { data: decide, error: decideError } = await supabase
      .from('agents')
      .select(AGENTE_DECIDE.join(', '))
      .eq('id', id)
      .eq('account_id', accountId)
      .maybeSingle<Record<string, unknown>>()
    if (!decideError && decide) {
      for (const column of AGENTE_DECIDE) {
        if (column in decide) values[column] = decide[column]
      }
    }

    // When it answers customers (107), apart again: a database without
    // 107 must still duplicate everything else.
    const { data: horario, error: horarioError } = await supabase
      .from('agents')
      .select('horario_conversas, faixas_extras')
      .eq('id', id)
      .eq('account_id', accountId)
      .maybeSingle<Record<string, unknown>>()
    if (!horarioError && horario && 'horario_conversas' in horario) {
      values.horario_conversas = horario.horario_conversas
      values.faixas_extras = horario.faixas_extras
    } else if (horarioError) {
      // A database with 107 but not 108 still keeps when it answers.
      const { data: so107 } = await supabase
        .from('agents')
        .select('horario_conversas')
        .eq('id', id)
        .eq('account_id', accountId)
        .maybeSingle<Record<string, unknown>>()
      if (so107 && 'horario_conversas' in so107) values.horario_conversas = so107.horario_conversas
    }

    const { data, error } = await withAgentColumns((columns) =>
      supabase
        .from('agents')
        .insert({
          ...values,
          name,
          account_id: accountId,
          created_by: userId,
          is_fallback: false,
          is_active: false,
        })
        .select(columns)
        .single(),
    )

    if (error) {
      console.error('[agents duplicate] insert error:', error)
      return NextResponse.json(
        { error: 'Não foi possível duplicar o agente' },
        { status: 500 },
      )
    }

    return NextResponse.json({ agent: mapAgentRow(data as unknown as Parameters<typeof mapAgentRow>[0]) }, { status: 201 })
  } catch (err) {
    return toErrorResponse(err)
  }
}
