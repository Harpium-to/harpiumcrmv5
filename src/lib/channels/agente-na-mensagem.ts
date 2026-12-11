import { isMissingColumn } from '@/lib/auth/account-context'

// ============================================================
// Which AI agent wrote a message (108): `messages.ai_agent_name`, shown
// on the inbox's AI badge ("IA · Atendimento"). Written with the row,
// so the badge is right the moment the message appears.
//
// A database without 108 must still save the message — it has already
// gone to the customer — so the row is written again without the name.
// ============================================================

type Row = Record<string, unknown>
type Result<T> = { data: T; error: { code?: string; message?: string } | null }

/** The message row, with the agent's name when there is one. */
export function comAgente(row: Row, agentName: string | null | undefined): Row {
  const name = agentName?.trim()
  return name ? { ...row, ai_agent_name: name.slice(0, 120) } : row
}

/** Insert a message row, and again without the agent's name before 108. */
export async function gravarMensagem<T>(
  row: Row,
  insert: (row: Row) => PromiseLike<Result<T>>,
): Promise<Result<T>> {
  const first = await insert(row)
  if (!('ai_agent_name' in row) || !isMissingColumn(first.error)) return first
  const { ai_agent_name: _ignored, ...semNome } = row
  void _ignored
  return insert(semNome)
}
