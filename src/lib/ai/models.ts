import type { AiProvider } from './types'

// ============================================================
// Which models the settings offer, and how each is called.
//
// The list is a starting point, not an allow-list: "Outro…" still
// takes any name, and "Atualizar lista" asks the provider which
// models the CRM's own key can use (`listProviderModels`).
// ============================================================

export interface ModelOption {
  id: string
  label: string
  /** One short line: what it is good for, or that it is older. */
  hint?: string
  /** Shown first and marked "recomendado". */
  recommended?: boolean
}

/**
 * The current models first, cheapest first, then the previous ones
 * that CRMs may already have saved. Prices are per million tokens
 * (input / output) on the provider's own API, in US dollars.
 */
export const MODEL_OPTIONS: Record<AiProvider, ModelOption[]> = {
  anthropic: [
    {
      id: 'claude-haiku-5-5',
      label: 'Claude Haiku 5.5',
      hint: 'Rápido e o mais barato (US$ 0,10 / 0,50)',
      recommended: true,
    },
    { id: 'claude-sonnet-5-5', label: 'Claude Sonnet 5.5', hint: 'Equilíbrio (US$ 2 / 10)' },
    { id: 'claude-opus-5-5', label: 'Claude Opus 5.5', hint: 'O mais capaz (US$ 4 / 20)' },
    { id: 'claude-haiku-4-5', label: 'Claude Haiku 4.5', hint: 'Anterior (US$ 1 / 5)' },
    { id: 'claude-sonnet-4-6', label: 'Claude Sonnet 4.6', hint: 'Anterior (US$ 3 / 15)' },
  ],
  openai: [
    { id: 'gpt-5.4-mini', label: 'GPT-5.4 mini', hint: 'Rápido e barato', recommended: true },
    { id: 'gpt-5.4', label: 'GPT-5.4', hint: 'Mais capaz' },
  ],
}

/** Older ids that name a model of the list, as CRMs saved them. */
const ALIASES: Record<string, string> = {
  'claude-haiku-4-5-20251001': 'claude-haiku-4-5',
}

/** The list entry for a saved model id, if it is one of ours. */
export function knownModel(provider: AiProvider, id: string): ModelOption | null {
  const want = ALIASES[id] ?? id
  return MODEL_OPTIONS[provider].find((m) => m.id === want) ?? null
}

/** "Claude Haiku 5.5" for a known id, the id itself otherwise. */
export function modelLabel(provider: AiProvider, id: string): string {
  return knownModel(provider, id)?.label ?? id
}

/**
 * The options to show: ours, then what the key listed that we don't
 * already show, then the saved model if it is none of those (so a
 * custom name never disappears from the field).
 */
export function mergeModelOptions(
  provider: AiProvider,
  fromKey: ModelOption[],
  current: string,
): ModelOption[] {
  const out = [...MODEL_OPTIONS[provider]]
  const seen = new Set(out.map((m) => m.id))
  for (const m of fromKey) {
    const id = ALIASES[m.id] ?? m.id
    if (seen.has(id)) continue
    seen.add(id)
    out.push(m)
  }
  const saved = current.trim()
  if (saved && !seen.has(ALIASES[saved] ?? saved)) out.push({ id: saved, label: saved })
  return out
}

// ------------------------------------------------------------
// How a model is called
// ------------------------------------------------------------

/**
 * Claude models that think before answering unless told otherwise
 * (the 5 family and Fable/Mythos). For a WhatsApp reply a short think
 * is enough, and the reply needs room the thinking does not eat.
 */
export function thinksByDefault(model: string): boolean {
  return /^claude-(fable|mythos)-/.test(model) || /^claude-(opus|sonnet|haiku)-5(-\d+)?($|-)/.test(model)
}

export interface AnthropicTuning {
  maxTokens: number
  /** `output_config.effort`, only for models that accept it. */
  effort: 'low' | null
}

/** Output room and effort for one reply on `model`. */
export function anthropicTuning(model: string, baseMaxTokens: number): AnthropicTuning {
  if (thinksByDefault(model)) return { maxTokens: Math.max(baseMaxTokens, 4096), effort: 'low' }
  return { maxTokens: baseMaxTokens, effort: null }
}

// ------------------------------------------------------------
// Asking the provider which models the key can use
// ------------------------------------------------------------

/**
 * OpenAI's list has every model the key can reach: speech, images,
 * embeddings. Keep the chat ones (gpt-*, o-series), newest first.
 */
export function pickOpenAiChatModels(rows: { id: string; created?: number }[]): ModelOption[] {
  const skip = /(audio|realtime|tts|transcribe|image|search|embedding|instruct|moderation|codex|computer|dall-e|whisper|babbage|davinci)/
  return rows
    .filter((r) => (/^gpt-/.test(r.id) || /^o\d/.test(r.id)) && !skip.test(r.id))
    .sort((a, b) => (b.created ?? 0) - (a.created ?? 0))
    .slice(0, 30)
    .map((r) => ({ id: r.id, label: r.id }))
}

/** Anthropic's list, newest first, with its own display names. */
export function pickAnthropicModels(
  rows: { id: string; display_name?: string; created_at?: string }[],
): ModelOption[] {
  return rows
    .filter((r) => /^claude-/.test(r.id))
    .sort((a, b) => Date.parse(b.created_at ?? '') - Date.parse(a.created_at ?? '') || 0)
    .slice(0, 30)
    .map((r) => ({ id: r.id, label: r.display_name?.trim() || r.id }))
}
