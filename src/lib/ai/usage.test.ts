import { beforeEach, describe, it, expect, vi } from 'vitest'
import { logAiUsage, logEmbeddingUsage } from './usage'
import { clearPriceCache } from '@/lib/custos/precos'
import type { SupabaseClient } from '@supabase/supabase-js'

const HAIKU = {
  provider: 'anthropic',
  model: 'claude-haiku-5-5',
  input_usd: 0.1,
  output_usd: 0.5,
  cache_read_usd: 0.01,
  cache_write_usd: 0.125,
  long_context_tokens: null,
  long_input_usd: null,
  long_output_usd: null,
}

function fakeDb(opts: {
  prices?: unknown[]
  pricesError?: unknown
  insertResults?: { error: unknown }[]
} = {}) {
  const results = [...(opts.insertResults ?? [])]
  const insert = vi.fn().mockImplementation(async () => results.shift() ?? { error: null })
  const select = vi.fn().mockResolvedValue({ data: opts.prices ?? [], error: opts.pricesError ?? null })
  const from = vi.fn((table: string) => (table === 'ai_model_prices' ? { select } : { insert }))
  return { db: { from } as unknown as SupabaseClient, insert, from }
}

describe('logAiUsage', () => {
  beforeEach(() => clearPriceCache())

  it('writes the source, the agent, the cache tokens and the dollar value of the call', async () => {
    const { db, insert, from } = fakeDb({ prices: [HAIKU] })
    await logAiUsage(db, {
      accountId: 'acct-1',
      conversationId: 'conv-1',
      source: 'agent',
      agentId: 'agent-1',
      provider: 'anthropic',
      // A dated snapshot costs what the model costs.
      model: 'claude-haiku-5-5-20260301',
      usage: {
        promptTokens: 1_000_000,
        completionTokens: 100_000,
        totalTokens: 1_100_000,
        cacheReadTokens: 400_000,
      },
    })
    expect(from).toHaveBeenCalledWith('ai_usage_log')
    expect(insert).toHaveBeenCalledWith({
      account_id: 'acct-1',
      conversation_id: 'conv-1',
      // The old column keeps a value its CHECK accepts.
      mode: 'auto_reply',
      provider: 'anthropic',
      model: 'claude-haiku-5-5-20260301',
      prompt_tokens: 1_000_000,
      completion_tokens: 100_000,
      total_tokens: 1_100_000,
      source: 'agent',
      agent_id: 'agent-1',
      cache_read_tokens: 400_000,
      cache_write_tokens: 0,
      // 600k fresh × 0.10 + 400k cached × 0.01 + 100k out × 0.50, per million
      cost_usd: 0.114,
    })
  })

  it('leaves the value empty for a model with no price', async () => {
    const { db, insert } = fakeDb({ prices: [HAIKU] })
    await logAiUsage(db, {
      accountId: 'acct-1',
      conversationId: null,
      source: 'reports',
      provider: 'openai',
      model: 'gpt-x',
      usage: { promptTokens: 30, completionTokens: 6, totalTokens: 36 },
    })
    expect(insert).toHaveBeenCalledWith(
      expect.objectContaining({ mode: 'draft', source: 'reports', agent_id: null, cost_usd: null }),
    )
  })

  it('writes the old columns only when 094 is not applied yet', async () => {
    const { db, insert } = fakeDb({
      pricesError: { code: '42P01', message: 'relation "ai_model_prices" does not exist' },
      insertResults: [{ error: { code: 'PGRST204', message: "Could not find the 'source' column" } }],
    })
    await logAiUsage(db, {
      accountId: 'acct-1',
      conversationId: null,
      source: 'harpi',
      provider: 'openai',
      model: 'gpt-x',
      usage: { promptTokens: 3, completionTokens: 1, totalTokens: 4 },
    })
    expect(insert).toHaveBeenCalledTimes(2)
    expect(insert).toHaveBeenLastCalledWith({
      account_id: 'acct-1',
      conversation_id: null,
      mode: 'assistant',
      provider: 'openai',
      model: 'gpt-x',
      prompt_tokens: 3,
      completion_tokens: 1,
      total_tokens: 4,
    })
  })

  it('is a no-op when the provider reported no usage', async () => {
    const { db, from } = fakeDb()
    await logAiUsage(db, {
      accountId: 'acct-1',
      conversationId: null,
      source: 'draft',
      provider: 'openai',
      model: 'gpt-x',
      usage: null,
    })
    expect(from).not.toHaveBeenCalled()
  })

  it('never throws when the insert errors', async () => {
    const { db } = fakeDb({ insertResults: [{ error: { message: 'boom' } }] })
    await expect(
      logAiUsage(db, {
        accountId: 'acct-1',
        conversationId: 'conv-1',
        source: 'draft',
        provider: 'openai',
        model: 'gpt-x',
        usage: { promptTokens: 1, completionTokens: 1, totalTokens: 2 },
      }),
    ).resolves.toBeUndefined()
  })
})

describe('logEmbeddingUsage', () => {
  beforeEach(() => clearPriceCache())

  it('logs input tokens under the embeddings model, and nothing for zero', async () => {
    const { db, insert } = fakeDb()
    await logEmbeddingUsage(db, { accountId: 'acct-1', source: 'knowledge', tokens: 0 })
    expect(insert).not.toHaveBeenCalled()
    await logEmbeddingUsage(db, { accountId: 'acct-1', source: 'knowledge', tokens: 120 })
    expect(insert).toHaveBeenCalledWith(
      expect.objectContaining({
        provider: 'openai',
        model: 'text-embedding-3-small',
        prompt_tokens: 120,
        completion_tokens: 0,
        source: 'knowledge',
      }),
    )
  })
})
