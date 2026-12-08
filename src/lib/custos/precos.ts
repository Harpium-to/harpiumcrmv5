import type { SupabaseClient } from '@supabase/supabase-js'

import type { AiProvider, AiUsage } from '@/lib/ai/types'
import { WEB_SEARCH_USD } from '@/lib/ai/web-tools'

// ============================================================
// What an AI call cost (B1). The price table (ai_model_prices, 094)
// is in dollars per million tokens and edited by the agency; each call
// is priced when it is logged, so a later price change does not
// rewrite the past. A model with no price is "sem preço": its tokens
// are kept, its value stays empty.
// ============================================================

export interface ModelPrice {
  provider: AiProvider
  model: string
  input_usd: number
  output_usd: number
  cache_read_usd: number | null
  cache_write_usd: number | null
  long_context_tokens: number | null
  long_input_usd: number | null
  long_output_usd: number | null
}

const MILLION = 1_000_000

/**
 * The id a price is kept under: Anthropic's dated snapshots
 * ("claude-haiku-4-5-20251001") and OpenAI's ("gpt-5.4-2026-03-05")
 * cost the same as the model they snapshot.
 */
export function priceKey(model: string): string {
  return model
    .trim()
    .toLowerCase()
    .replace(/-\d{8}$/, '')
    .replace(/-\d{4}-\d{2}-\d{2}$/, '')
}

/**
 * Dollars for one call. Cached input is priced at the cache rates
 * (falling back to the input rate when the table has none); above the
 * long-context threshold the long rates apply to the whole call, as
 * the provider bills it.
 */
export function costOfCall(price: ModelPrice, usage: AiUsage): number {
  const read = Math.max(0, usage.cacheReadTokens ?? 0)
  const write = Math.max(0, usage.cacheWriteTokens ?? 0)
  const fresh = Math.max(0, usage.promptTokens - read - write)
  const long =
    price.long_context_tokens !== null && usage.promptTokens > price.long_context_tokens

  const input = long && price.long_input_usd !== null ? price.long_input_usd : price.input_usd
  const output = long && price.long_output_usd !== null ? price.long_output_usd : price.output_usd
  // The cache rates scale with the input rate when the call is long.
  const scale = price.input_usd > 0 ? input / price.input_usd : 1
  const readRate = (price.cache_read_usd ?? price.input_usd) * scale
  const writeRate = (price.cache_write_usd ?? price.input_usd) * scale

  const usd =
    (fresh * input + read * readRate + write * writeRate + Math.max(0, usage.completionTokens) * output) / MILLION +
    // Web searches (Fase 4) are charged per search, on top of tokens.
    Math.max(0, usage.webSearches ?? 0) * WEB_SEARCH_USD
  return Math.round(usd * 1e8) / 1e8
}

function toPrice(row: Record<string, unknown>): ModelPrice {
  const n = (v: unknown) => (v === null || v === undefined ? null : Number(v))
  return {
    provider: row.provider as AiProvider,
    model: String(row.model),
    input_usd: Number(row.input_usd) || 0,
    output_usd: Number(row.output_usd) || 0,
    cache_read_usd: n(row.cache_read_usd),
    cache_write_usd: n(row.cache_write_usd),
    long_context_tokens: n(row.long_context_tokens),
    long_input_usd: n(row.long_input_usd),
    long_output_usd: n(row.long_output_usd),
  }
}

// One read of the table every few minutes per server instance: the
// log runs on every reply, the table changes a few times a year.
const TTL_MS = 5 * 60_000
let cache: { at: number; prices: Map<string, ModelPrice> } | null = null

/** Forget the cached table (after the agency edits it; tests). */
export function clearPriceCache(): void {
  cache = null
}

export async function loadPrices(db: SupabaseClient): Promise<Map<string, ModelPrice>> {
  if (cache && Date.now() - cache.at < TTL_MS) return cache.prices
  const { data, error } = await db
    .from('ai_model_prices')
    .select(
      'provider, model, input_usd, output_usd, cache_read_usd, cache_write_usd, long_context_tokens, long_input_usd, long_output_usd',
    )
  // Before 094 (or on a read error) there are no prices: every call is
  // "sem preço", which is what the log wrote until now anyway.
  const prices = new Map<string, ModelPrice>()
  if (!error) {
    for (const row of (data ?? []) as Record<string, unknown>[]) {
      const p = toPrice(row)
      prices.set(`${p.provider}:${priceKey(p.model)}`, p)
    }
  }
  cache = { at: Date.now(), prices }
  return prices
}

export function findPrice(
  prices: Map<string, ModelPrice>,
  provider: AiProvider,
  model: string,
): ModelPrice | null {
  return prices.get(`${provider}:${priceKey(model)}`) ?? null
}
