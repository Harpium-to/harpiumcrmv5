import type { SupabaseClient } from '@supabase/supabase-js'

import { modeOfSource, type AiSource } from '@/lib/custos/fontes'
import { costOfCall, findPrice, loadPrices } from '@/lib/custos/precos'
import { supabaseAdmin } from './admin-client'
import { EMBEDDING_MODEL } from './embeddings'
import type { AiProvider, AiUsage } from './types'

export interface LogAiUsageArgs {
  accountId: string
  /** Null for a draft not tied to one thread, or when the row was
   *  deleted between generation and logging. */
  conversationId: string | null
  /** Where the call came from (094): what the Custos screen groups by.
   *  The old `mode` column is derived from it. */
  source: AiSource
  /** The agent that spent it, when one did. */
  agentId?: string | null
  provider: AiProvider
  model: string
  /** Provider usage; a no-op when null (nothing worth recording). */
  usage: AiUsage | null
}

/** A column 094 adds, missing because the migration is not applied. */
function isMissingColumn(error: { code?: string; message?: string } | null): boolean {
  if (!error) return false
  if (error.code === '42703' || error.code === 'PGRST204') return true
  return /source|agent_id|cache_(read|write)_tokens|cost_usd/.test(error.message ?? '')
}

/**
 * `ai_usage_log` has no INSERT policy: a write through a signed-in
 * session is refused, and quietly, because the log never throws. Until
 * 094 that is how the reports analyst lost every row. The service role
 * writes when this server has it; the client passed in is the fallback
 * (tests, scripts).
 */
function writerFor(db: SupabaseClient): SupabaseClient {
  if (process.env.SUPABASE_SERVICE_ROLE_KEY && process.env.NEXT_PUBLIC_SUPABASE_URL) {
    return supabaseAdmin()
  }
  return db
}

/**
 * Best-effort append to `ai_usage_log` — one row per LLM call, for cost
 * visibility on the account's BYO key. NEVER throws: usage accounting
 * must not fail a reply the customer is waiting on, so any DB error is
 * logged and swallowed. Skips entirely when the provider didn't report
 * usage (we'd only be writing zeros).
 *
 * Each call is priced here, at the day's price (ai_model_prices, 094);
 * a model without a price leaves cost_usd empty. Before 094 the new
 * columns are missing and the row is written the old way.
 *
 * Any client may be passed: the row is written by the service role
 * when the server has it (see `writerFor`).
 */
export async function logAiUsage(
  client: SupabaseClient,
  args: LogAiUsageArgs,
): Promise<void> {
  if (!args.usage) return
  try {
    const db = writerFor(client)
    const base = {
      account_id: args.accountId,
      conversation_id: args.conversationId,
      mode: modeOfSource(args.source),
      provider: args.provider,
      model: args.model,
      prompt_tokens: args.usage.promptTokens,
      completion_tokens: args.usage.completionTokens,
      total_tokens: args.usage.totalTokens,
    }
    const price = findPrice(await loadPrices(db), args.provider, args.model)
    const { error } = await db.from('ai_usage_log').insert({
      ...base,
      source: args.source,
      agent_id: args.agentId ?? null,
      cache_read_tokens: args.usage.cacheReadTokens ?? 0,
      cache_write_tokens: args.usage.cacheWriteTokens ?? 0,
      cost_usd: price ? costOfCall(price, args.usage) : null,
    })
    if (error && isMissingColumn(error)) {
      const retry = await db.from('ai_usage_log').insert(base)
      if (retry.error) console.error('[ai usage] log insert failed:', retry.error)
      return
    }
    if (error) {
      console.error('[ai usage] log insert failed:', error)
    }
  } catch (err) {
    console.error('[ai usage] log insert threw:', err)
  }
}

/**
 * An embeddings call (knowledge base, agent memory): input tokens only,
 * always OpenAI's text-embedding-3-small. Nothing is written for zero.
 */
export async function logEmbeddingUsage(
  db: SupabaseClient,
  args: {
    accountId: string
    source: AiSource
    agentId?: string | null
    conversationId?: string | null
    tokens: number
  },
): Promise<void> {
  if (!(args.tokens > 0)) return
  await logAiUsage(db, {
    accountId: args.accountId,
    conversationId: args.conversationId ?? null,
    source: args.source,
    agentId: args.agentId ?? null,
    provider: 'openai',
    model: EMBEDDING_MODEL,
    usage: { promptTokens: args.tokens, completionTokens: 0, totalTokens: args.tokens },
  })
}
