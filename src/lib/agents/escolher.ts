import type { AiConfig } from '@/lib/ai/types'
import { atendeAgora } from './horario-conversas'
import { agentsForChannel, pickAgent } from './routing'
import type { Agent } from './types'

// ============================================================
// The agent's prompt, and which agent would answer — shared by the
// live reply (lib/ai/auto-reply.ts), "Testar a IA" and "Redigir com IA",
// so what the operator tests is what the customer gets.
// ============================================================

/**
 * The business context and the agent's role, in that order.
 *
 * They answer different questions — the account prompt says what the
 * company is, the agent prompt says who is speaking — and an agent
 * that loses the account's context would cheerfully invent the
 * business around itself. Labelled so the model reads the second block
 * as its own brief rather than as more facts about the company.
 */
export function composePrompt(config: AiConfig, agent: Agent | null): string | null {
  const business = config.systemPrompt?.trim() || null
  if (!agent) return business
  const role = agent.systemPrompt.trim()
  if (!role) return business
  const block = `Your specific role in this conversation:\n${role}`
  return business ? `${business}\n\n${block}` : block
}

/**
 * Which agent would answer, the way the live reply picks it: the
 * agents on this channel that are on shift now; the one that already
 * owns the thread, if it still may; otherwise keywords, then the
 * default agent. Audience tags are left out: a test has no contact.
 */
export function escolherAgente(
  active: readonly Agent[],
  args: { channel: string; said: string; ownerId?: string | null; now?: Date },
): { agent: Agent | null; equipe: Agent[] } {
  const now = args.now ?? new Date()
  const equipe = agentsForChannel([...active], args.channel).filter((a) => atendeAgora(a, now))
  const owner = args.ownerId ? equipe.find((a) => a.id === args.ownerId) : undefined
  if (owner) return { agent: owner, equipe }
  return { agent: pickAgent(equipe, args.said)?.agent ?? null, equipe }
}
