import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { SupabaseClient } from '@supabase/supabase-js'

import { clearPriceCache, costOfCall, findPrice, loadPrices, priceKey, type ModelPrice } from './precos'
import { AI_SOURCES, aiSourceLabel, categoryLabel, modeOfSource, sendOriginLabel } from './fontes'

const base: ModelPrice = {
  provider: 'anthropic',
  model: 'claude-haiku-5-5',
  input_usd: 0.1,
  output_usd: 0.5,
  cache_read_usd: 0.01,
  cache_write_usd: 0.125,
  long_context_tokens: 100_000,
  long_input_usd: 0.5,
  long_output_usd: 2.5,
}

describe('priceKey', () => {
  it('prices a dated snapshot as its model', () => {
    expect(priceKey('claude-haiku-4-5-20251001')).toBe('claude-haiku-4-5')
    expect(priceKey('GPT-5.4-2026-03-05')).toBe('gpt-5.4')
    expect(priceKey(' gpt-5.4-mini ')).toBe('gpt-5.4-mini')
  })
})

describe('costOfCall', () => {
  it('adds US$ 0.01 per web search on top of the tokens (Fase 4)', () => {
    const usd = costOfCall(base, { promptTokens: 0, completionTokens: 0, totalTokens: 0, webSearches: 3 })
    expect(usd).toBeCloseTo(0.03, 8)
  })

  it('charges fresh input, cache reads and writes, and output at their own rates', () => {
    const usd = costOfCall(base, {
      promptTokens: 50_000,
      completionTokens: 2_000,
      totalTokens: 52_000,
      cacheReadTokens: 30_000,
      cacheWriteTokens: 10_000,
    })
    // 10k × 0.10 + 30k × 0.01 + 10k × 0.125 + 2k × 0.50, per million
    expect(usd).toBeCloseTo(0.001 + 0.0003 + 0.00125 + 0.001, 8)
  })

  it('switches the whole call to the long rates above the threshold', () => {
    const usd = costOfCall(base, {
      promptTokens: 200_000,
      completionTokens: 1_000,
      totalTokens: 201_000,
      cacheReadTokens: 100_000,
    })
    // input ×5: fresh 100k × 0.50, cached 100k × 0.05, out 1k × 2.50
    expect(usd).toBeCloseTo(0.05 + 0.005 + 0.0025, 8)
  })

  it('falls back to the input rate when the table has no cache price', () => {
    const usd = costOfCall(
      { ...base, cache_read_usd: null, cache_write_usd: null, long_context_tokens: null },
      { promptTokens: 1_000_000, completionTokens: 0, totalTokens: 1_000_000, cacheReadTokens: 500_000 },
    )
    expect(usd).toBeCloseTo(0.1, 8)
  })

  it('never goes negative on odd usage', () => {
    expect(
      costOfCall(base, { promptTokens: 10, completionTokens: -5, totalTokens: 5, cacheReadTokens: 50 }),
    ).toBeGreaterThanOrEqual(0)
  })
})

describe('loadPrices', () => {
  beforeEach(() => clearPriceCache())

  function db(result: { data: unknown; error: unknown }) {
    const select = vi.fn().mockResolvedValue(result)
    return { client: { from: vi.fn(() => ({ select })) } as unknown as SupabaseClient, select }
  }

  it('reads the table once and finds a model by provider and snapshot', async () => {
    const { client, select } = db({ data: [{ ...base, input_usd: '0.10', long_context_tokens: '100000' }], error: null })
    const prices = await loadPrices(client)
    await loadPrices(client)
    expect(select).toHaveBeenCalledTimes(1)
    const p = findPrice(prices, 'anthropic', 'claude-haiku-5-5-20260301')
    expect(p?.input_usd).toBe(0.1)
    expect(p?.long_context_tokens).toBe(100_000)
    expect(findPrice(prices, 'openai', 'claude-haiku-5-5')).toBeNull()
  })

  it('has no prices before 094', async () => {
    const { client } = db({ data: null, error: { code: '42P01' } })
    expect((await loadPrices(client)).size).toBe(0)
  })
})

describe('fontes', () => {
  it('maps every source onto a mode the old CHECK accepts', () => {
    for (const s of AI_SOURCES) {
      expect(['auto_reply', 'draft', 'assistant', 'context']).toContain(modeOfSource(s))
    }
    expect(modeOfSource('agent')).toBe('auto_reply')
    expect(modeOfSource('harpi')).toBe('assistant')
    expect(modeOfSource('radar')).toBe('draft')
  })

  it('names sources, origins and categories in Portuguese, and passes unknown ones through', () => {
    expect(aiSourceLabel('deal_suggestion')).toBe('Sugestão de negócio')
    expect(aiSourceLabel('nova')).toBe('nova')
    expect(sendOriginLabel('disparo')).toBe('Disparos')
    expect(categoryLabel('UTILITY')).toBe('Utilidade')
    expect(categoryLabel('authentication_international')).toBe('Autenticação')
  })
})
