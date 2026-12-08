// ============================================================
// Connectors on the auto-reply's side (Fase 5): which ones an agent is
// offered, and the lookup it asked for. Kept apart from executar.ts,
// which calls the auto-reply back, so the two never import each other.
// ============================================================

import type { SupabaseClient } from '@supabase/supabase-js'
import { siteUrl } from '@/lib/atendimento/aviso-modelo'
import { browserbaseEnv } from './browserbase'
import type { ConectorParaIa } from './marcador'
import { validarCampos } from './motor'

/** A database without 103: no connectors, nothing to log. */
export function semTabela(error: { code?: string; message?: string } | null): boolean {
  return !!error && (error.code === '42P01' || error.code === 'PGRST205' || /conectores_/.test(error.message ?? ''))
}

/**
 * The connectors an agent of this CRM may call: on, authorised by the
 * CRM's owner, with the cloud browser configured. Never throws.
 */
export async function conectoresParaIa(db: SupabaseClient, accountId: string): Promise<ConectorParaIa[]> {
  if (!browserbaseEnv()) return []
  const { data, error } = await db
    .from('conectores_sistema')
    .select('id, slug, nome, descricao, campos')
    .eq('account_id', accountId)
    .eq('ativo', true)
    .not('consentimento_em', 'is', null)
    .order('nome')
  if (error) {
    if (!semTabela(error)) console.error('[conectores] could not load the connectors:', error)
    return []
  }
  const out: ConectorParaIa[] = []
  for (const row of (data ?? []) as { id: string; slug: string; nome: string; descricao: string; campos: unknown }[]) {
    try {
      out.push({ id: row.id, slug: row.slug, nome: row.nome, descricao: row.descricao ?? '', campos: validarCampos(row.campos) })
    } catch {
      // A connector saved with bad fields is left out, not offered broken.
    }
  }
  return out
}

/** Queue the lookup the agent asked for. Returns its id, or null. */
export async function criarPedido(
  db: SupabaseClient,
  p: {
    accountId: string
    conectorId: string
    conversationId: string
    contactId: string
    agentId: string | null
    senderUserId: string
    entrada: Record<string, unknown>
  },
): Promise<string | null> {
  const { data, error } = await db
    .from('conectores_pedidos')
    .insert({
      account_id: p.accountId,
      conector_id: p.conectorId,
      conversation_id: p.conversationId,
      contact_id: p.contactId,
      agent_id: p.agentId,
      sender_user_id: p.senderUserId,
      entrada: p.entrada,
    })
    .select('id')
    .single()
  if (error) {
    console.error('[conectores] could not queue the lookup:', error)
    return null
  }
  return (data as { id: string }).id
}

export type Etapa = 'consultar' | 'responder'

/**
 * Hand a step of a lookup to its own function call (/api/conectores/
 * executar), which answers 202 at once and works after. The lookup and
 * the answer each get their own minute. The scheduler retries what
 * never started.
 */
export async function dispararPedido(pedidoId: string, etapa: Etapa, origin?: string | null): Promise<boolean> {
  const secret = process.env.AUTOMATION_CRON_SECRET
  if (!secret) {
    console.error('[conectores] AUTOMATION_CRON_SECRET missing: the lookup waits for the scheduler.')
    return false
  }
  try {
    const res = await fetch(`${siteUrl(origin)}/api/conectores/executar`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-cron-secret': secret },
      body: JSON.stringify({ pedidoId, etapa }),
      signal: AbortSignal.timeout(10_000),
    })
    return res.ok
  } catch (err) {
    console.error('[conectores] could not start the lookup:', err)
    return false
  }
}
