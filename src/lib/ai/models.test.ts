import { describe, expect, it } from 'vitest'

import {
  anthropicTuning,
  knownModel,
  mergeModelOptions,
  modelLabel,
  pickAnthropicModels,
  pickOpenAiChatModels,
  thinksByDefault,
} from './models'

describe('model list', () => {
  it('recognises the dated Haiku 4.5 id CRMs saved before', () => {
    expect(knownModel('anthropic', 'claude-haiku-4-5-20251001')?.label).toBe('Claude Haiku 4.5')
    expect(modelLabel('anthropic', 'claude-haiku-5-5')).toBe('Claude Haiku 5.5')
    expect(modelLabel('anthropic', 'meu-modelo')).toBe('meu-modelo')
  })

  it('adds what the key listed and keeps a typed name', () => {
    const merged = mergeModelOptions(
      'anthropic',
      [
        { id: 'claude-haiku-5-5', label: 'Claude Haiku 5.5' },
        { id: 'claude-opus-4-8', label: 'Claude Opus 4.8' },
      ],
      'modelo-proprio',
    )
    const ids = merged.map((m) => m.id)
    expect(ids.filter((id) => id === 'claude-haiku-5-5')).toHaveLength(1)
    expect(ids).toContain('claude-opus-4-8')
    expect(ids[ids.length - 1]).toBe('modelo-proprio')
    // The saved dated id is not shown twice.
    expect(mergeModelOptions('anthropic', [], 'claude-haiku-4-5-20251001').map((m) => m.id)).not.toContain(
      'claude-haiku-4-5-20251001',
    )
  })

  it('keeps only OpenAI chat models, newest first', () => {
    const picked = pickOpenAiChatModels([
      { id: 'gpt-5.4-mini', created: 2 },
      { id: 'gpt-5.4', created: 3 },
      { id: 'text-embedding-3-small', created: 9 },
      { id: 'gpt-4o-realtime-preview', created: 8 },
      { id: 'whisper-1', created: 7 },
      { id: 'o4-mini', created: 1 },
    ])
    expect(picked.map((m) => m.id)).toEqual(['gpt-5.4', 'gpt-5.4-mini', 'o4-mini'])
  })

  it('lists Anthropic models newest first with their names', () => {
    const picked = pickAnthropicModels([
      { id: 'claude-haiku-4-5', display_name: 'Claude Haiku 4.5', created_at: '2025-10-01T00:00:00Z' },
      { id: 'claude-haiku-5-5', display_name: 'Claude Haiku 5.5', created_at: '2026-10-01T00:00:00Z' },
    ])
    expect(picked.map((m) => m.label)).toEqual(['Claude Haiku 5.5', 'Claude Haiku 4.5'])
  })
})

describe('calling a model', () => {
  it('gives the thinking models a short think and room for it', () => {
    expect(thinksByDefault('claude-haiku-5-5')).toBe(true)
    expect(thinksByDefault('claude-opus-5')).toBe(true)
    expect(thinksByDefault('claude-fable-5-2')).toBe(true)
    expect(thinksByDefault('claude-haiku-4-5-20251001')).toBe(false)
    expect(thinksByDefault('claude-sonnet-4-6')).toBe(false)
    expect(anthropicTuning('claude-haiku-5-5', 1024)).toEqual({ maxTokens: 4096, effort: 'low' })
    expect(anthropicTuning('claude-haiku-4-5', 1024)).toEqual({ maxTokens: 1024, effort: null })
  })
})
