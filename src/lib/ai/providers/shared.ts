import { AiError, type AiUsage, type ChatMessage } from '../types'
import type { ServerTool } from '../web-tools'

// ============================================================
// Bits shared by the OpenAI + Anthropic adapters.
// ============================================================

export interface ProviderArgs {
  apiKey: string
  model: string
  systemPrompt: string
  messages: ChatMessage[]
  timeoutMs: number
  /** Anthropic only: tools Anthropic runs itself (web search, Fase 4). */
  serverTools?: ServerTool[]
}

/**
 * The newer Claude models (4.6 and up) refuse a conversation that ends
 * on an assistant turn ("does not support assistant message prefill").
 * That happens whenever the business spoke last, e.g. "Redigir com IA"
 * right after the attendant sent "80,00". This user turn closes the
 * transcript and asks for the business's next message instead.
 */
export const NEXT_MESSAGE_NOTE =
  "(The customer has not replied since the last message above. Write the business's next message, continuing the conversation naturally, without repeating what was already said.)"

/**
 * Coerce a provider's usage block into our normalized `AiUsage`, tolerant
 * of missing/partial fields (providers differ and older API versions may
 * omit counts). Returns null when there's nothing usable, so logging can
 * distinguish "no usage reported" from "zero tokens". `total` falls back
 * to prompt + completion when the provider doesn't send it (Anthropic).
 */
export function normalizeUsage(raw: {
  prompt?: unknown
  completion?: unknown
  total?: unknown
  /** Part of `prompt` read from the prompt cache. */
  cacheRead?: unknown
  /** Part of `prompt` written to the prompt cache. */
  cacheWrite?: unknown
  /** Web searches the provider ran and charges for on top (Anthropic). */
  webSearches?: unknown
}): AiUsage | null {
  const num = (v: unknown): number =>
    typeof v === 'number' && Number.isFinite(v) && v >= 0 ? Math.floor(v) : 0
  const promptTokens = num(raw.prompt)
  const completionTokens = num(raw.completion)
  const total = num(raw.total)
  const totalTokens = total > 0 ? total : promptTokens + completionTokens
  if (promptTokens === 0 && completionTokens === 0 && totalTokens === 0) {
    return null
  }
  const usage: AiUsage = { promptTokens, completionTokens, totalTokens }
  // Never more cache than input: a malformed block must not turn into
  // a negative uncached count when the cost is worked out.
  const cacheRead = Math.min(num(raw.cacheRead), promptTokens)
  const cacheWrite = Math.min(num(raw.cacheWrite), promptTokens - cacheRead)
  if (cacheRead > 0) usage.cacheReadTokens = cacheRead
  if (cacheWrite > 0) usage.cacheWriteTokens = cacheWrite
  const webSearches = num(raw.webSearches)
  if (webSearches > 0) usage.webSearches = webSearches
  return usage
}

/** Map a fetch rejection (timeout / DNS / offline) to a typed AiError. */
export function toNetworkError(err: unknown): AiError {
  if (err instanceof DOMException && err.name === 'TimeoutError') {
    return new AiError('O provedor de IA demorou demais para responder.', {
      code: 'timeout',
      status: 504,
    })
  }
  const msg = err instanceof Error ? err.message : String(err)
  return new AiError(`Não consegui falar com o provedor de IA: ${msg}`, {
    code: 'network_error',
    status: 502,
  })
}

/** Build a typed AiError from a non-2xx provider response, pulling the
 *  provider's own error message out of the JSON body when present. */
export async function providerHttpError(
  provider: string,
  res: Response,
): Promise<AiError> {
  let detail = ''
  try {
    const body = (await res.json()) as { error?: { message?: string } | string }
    detail =
      typeof body?.error === 'string'
        ? body.error
        : (body?.error?.message ?? '')
  } catch {
    // Non-JSON error body — fall back to the status line.
  }

  const { status } = res
  const code =
    status === 401 || status === 403
      ? 'invalid_key'
      : status === 429
        ? 'rate_limited'
        : 'provider_error'
  const base =
    code === 'invalid_key'
      ? `${provider} rejected the API key`
      : code === 'rate_limited'
        ? `${provider} rate limit reached`
        : `${provider} API error (${status})`

  return new AiError(detail ? `${base}: ${detail}` : base, {
    code,
    // Surface an auth failure as 401 so the settings "Test key" button
    // can show "chave inválida"; everything else is an upstream 502.
    status: code === 'invalid_key' ? 401 : 502,
  })
}

/**
 * Collapse consecutive same-role turns into one (joined with blank
 * lines). Anthropic requires strictly alternating roles; merging is
 * also harmless for OpenAI and keeps the transcript compact.
 */
export function mergeConsecutive(messages: ChatMessage[]): ChatMessage[] {
  const out: ChatMessage[] = []
  for (const m of messages) {
    const last = out[out.length - 1]
    if (last && last.role === m.role) {
      last.content = `${last.content}\n\n${m.content}`
    } else {
      out.push({ role: m.role, content: m.content })
    }
  }
  return out
}
