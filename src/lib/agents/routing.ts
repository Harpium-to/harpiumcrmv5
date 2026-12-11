import type { Agent, AgentRouteResult } from './types'

// ============================================================
// Which agent answers this message.
//
// Pure and synchronous: the caller loads the account's agents, this
// decides. Keeping the decision free of I/O is what makes routing
// testable without a database, and it is the part most likely to need
// tuning once real conversations hit it.
// ============================================================

/**
 * Fold a string to its matching form: lower case, accents stripped.
 *
 * Accent stripping is not optional for Portuguese. Operators type
 * keywords the way they think of them ("orçamento", "preço") while
 * customers type them however their keyboard felt that day
 * ("orcamento", "preco"). Comparing the folded forms makes both
 * match, in both directions, with no instruction to the operator.
 */
export function fold(value: string): string {
  return value
    .normalize('NFD')
    // Strip combining marks — the NFD decomposition puts every accent
    // in this range as a separate code point.
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .trim()
}

/** Escape a keyword for safe inclusion in a RegExp. */
function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/**
 * Does `text` contain `keyword` as a whole word (or phrase)?
 *
 * Whole-word rather than substring: a keyword like "ar" would
 * otherwise fire on "comprar" and "agendar", and an operator debugging
 * that has no way to see why. Multi-word keywords ("segunda via") work
 * unchanged — the boundaries apply to the ends of the phrase.
 *
 * Each boundary is applied only when that end of the keyword is
 * actually a word character. `\b` asserts a *transition*, so pinning
 * one against punctuation inverts the test: `\bR$\b` demands a word
 * character right after the `$` and so never fires on "R$ 500".
 * Keywords like "R$", "2ª" or "(promo)" are rare but they fail
 * silently, which is the worst way for routing to be wrong.
 */
export function matchesKeyword(text: string, keyword: string): boolean {
  const needle = fold(keyword)
  if (!needle) return false
  // \b and \w are ASCII-only, which is exactly right here: both sides
  // have already been folded to unaccented ASCII by `fold`.
  const open = /^\w/.test(needle) ? '\\b' : ''
  const close = /\w$/.test(needle) ? '\\b' : ''
  const re = new RegExp(`${open}${escapeRegExp(needle)}${close}`)
  return re.test(fold(text))
}

/**
 * May an agent with these channels speak on `channel`?
 *
 * An empty list means *no* channel, not every channel: it is how a
 * back-office role (researcher, prospector, manager) is marked as
 * never talking to customers. The agent form tells the operator
 * exactly that ("Vazio significa que ele não fala com cliente"), and
 * so do migration 045 and the agent factory's prompt.
 *
 * Takes the bare list rather than an agent so the inbox can ask the
 * same question of the union of the team's channels — which is exact
 * only because empty means none. If an empty list ever came to mean
 * "everywhere", `/api/ai/config` would have to send each agent's list.
 */
export function speaksOn(
  channels: readonly string[],
  channel: string,
): boolean {
  return channels.includes(channel)
}

/**
 * The agents that may answer a thread on `channel`.
 *
 * Applied before everything else in routing — before `pickAgent`, and
 * before honouring the agent a thread is already stamped with — so an
 * agent marked WhatsApp-only never answers an Instagram DM, not even
 * on a thread it owned before its channels were narrowed.
 */
export function agentsForChannel(agents: Agent[], channel: string): Agent[] {
  return agents.filter((a) => speaksOn(a.channels, channel))
}

/**
 * Pick the agent that should handle `text`.
 *
 * The caller filters `agents` to the thread's channel first (see
 * `agentsForChannel`); this function only weighs keywords.
 *
 * Order:
 *   1. The highest-priority active agent with a matching keyword.
 *      Ties break on the older agent, so the choice is stable across
 *      deploys and reorderings rather than depending on row order.
 *   2. The account's fallback agent, if it is active and on shift;
 *      otherwise an agent that answers only outside its hours (107).
 *   3. Nobody — the caller leaves the thread to a human.
 *
 * Returns the matched keyword alongside the agent so the run log can
 * record *why* this agent was chosen; the fallback path reports null.
 */
/**
 * Whether an agent takes this contact, by its tags (090): everyone,
 * only contacts with one of the agent's tags, or everyone but them.
 * Applied before keywords and before the agent that owns the thread,
 * so a contact who stops being a "Cliente" leaves the support agent.
 */
export function acceptsContact(
  agent: Pick<Agent, 'audienceMode' | 'audienceTagIds'>,
  contactTagIds: readonly string[],
): boolean {
  const mode = agent.audienceMode ?? 'todos'
  const tags = agent.audienceTagIds ?? []
  if (mode === 'todos' || tags.length === 0) return true
  const has = tags.some((id) => contactTagIds.includes(id))
  return mode === 'com_etiquetas' ? has : !has
}

export function pickAgent(
  agents: Agent[],
  text: string,
): AgentRouteResult | null {
  const active = agents.filter((a) => a.isActive)
  if (active.length === 0) return null

  let best: AgentRouteResult | null = null
  let bestAgent: Agent | null = null

  for (const agent of active) {
    const hit = agent.keywords.find((kw) => matchesKeyword(text, kw))
    if (!hit) continue

    if (
      !bestAgent ||
      agent.priority > bestAgent.priority ||
      (agent.priority === bestAgent.priority &&
        agent.createdAt < bestAgent.createdAt)
    ) {
      bestAgent = agent
      best = { agent, matchedKeyword: hit }
    }
  }

  if (best) return best

  // The default agent; when it is off shift (107), the "plantão" agent
  // that answers only outside its hours takes the unmatched message.
  const fallback =
    active.find((a) => a.isFallback) ??
    active.find((a) => a.horarioConversas === 'fora_do_horario')
  return fallback ? { agent: fallback, matchedKeyword: null } : null
}
