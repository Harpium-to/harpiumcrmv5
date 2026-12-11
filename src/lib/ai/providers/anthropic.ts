import { AiError, type ChatMessage, type ProviderResult } from '../types'
import { MAX_OUTPUT_TOKENS } from '../defaults'
import { anthropicTuning } from '../models'
import {
  answerFromBlocks,
  WEB_MAX_RESUMES,
  WEB_REPLY_BUDGET_MS,
  type ContentBlock,
} from '../web-tools'
import {
  mergeConsecutive,
  NEXT_MESSAGE_NOTE,
  normalizeUsage,
  providerHttpError,
  toNetworkError,
  type ProviderArgs,
} from './shared'

const ANTHROPIC_URL = 'https://api.anthropic.com/v1/messages'
const ANTHROPIC_VERSION = '2023-06-01'

interface AnthropicResponse {
  content?: ContentBlock[]
  stop_reason?: string
  usage?: {
    input_tokens?: number
    output_tokens?: number
    cache_read_input_tokens?: number
    cache_creation_input_tokens?: number
    /** Only when server tools ran (web search / web fetch). */
    server_tool_use?: { web_search_requests?: number; web_fetch_requests?: number }
  }
}

/**
 * Anthropic's Messages API requires strictly alternating roles that
 * begin with `user`. Merge consecutive turns, then drop any leading
 * assistant turns (an agent greeting before the customer said anything)
 * so the transcript always starts on the customer, and close it with a
 * user turn when the business spoke last (no prefill on Claude 4.6+).
 * Guarantees a valid, non-empty payload.
 */
export function normalizeForAnthropic(messages: ChatMessage[]): ChatMessage[] {
  const merged = mergeConsecutive(messages)
  while (merged.length > 0 && merged[0].role === 'assistant') {
    merged.shift()
  }
  if (merged.length === 0) {
    return [{ role: 'user', content: '(The customer has not sent a message yet.)' }]
  }
  // Must end on the customer: Claude 4.6+ rejects a trailing assistant
  // turn (prefill). The business spoke last → ask for its next message.
  if (merged[merged.length - 1].role === 'assistant') {
    merged.push({ role: 'user', content: NEXT_MESSAGE_NOTE })
  }
  return merged
}

/**
 * Call Anthropic's Messages endpoint with the caller's own key.
 * Returns the raw assistant text + token usage (handoff parsing happens
 * in `generateReply`).
 *
 * With `serverTools` (web search, Fase 4) one reply may take a few
 * requests: a long search turn comes back as `pause_turn` and is sent
 * back unchanged to resume. The usage of every request is summed, and
 * the answer is the text after the last search (see answerFromBlocks).
 */
export async function generateAnthropic(args: ProviderArgs): Promise<ProviderResult> {
  const { apiKey, model, systemPrompt, messages, timeoutMs } = args
  const tools = args.serverTools && args.serverTools.length > 0 ? args.serverTools : null

  // The Claude 5 models think first: a short think, and room for it.
  const tuning = anthropicTuning(model, MAX_OUTPUT_TOKENS)

  // A search takes seconds: the reply gets a longer budget, shared by
  // every request it makes.
  const deadline = Date.now() + (tools ? Math.max(timeoutMs, WEB_REPLY_BUDGET_MS) : timeoutMs)
  const convo: { role: string; content: unknown }[] = normalizeForAnthropic(messages)
  const blocks: ContentBlock[] = []
  const total = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, searches: 0 }

  for (let resumes = 0; ; resumes++) {
    const remaining = deadline - Date.now()
    if (remaining <= 0) throw toNetworkError(new DOMException('deadline', 'TimeoutError'))

    let res: Response
    try {
      res = await fetch(ANTHROPIC_URL, {
        method: 'POST',
        headers: {
          'x-api-key': apiKey,
          'anthropic-version': ANTHROPIC_VERSION,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          model,
          system: systemPrompt,
          max_tokens: tuning.maxTokens,
          ...(tuning.effort ? { output_config: { effort: tuning.effort } } : {}),
          ...(tools ? { tools } : {}),
          messages: convo,
        }),
        signal: AbortSignal.timeout(remaining),
      })
    } catch (err) {
      throw toNetworkError(err)
    }

    if (!res.ok) {
      throw await providerHttpError('Anthropic', res)
    }

    const data = (await res.json().catch(() => null)) as AnthropicResponse | null
    const content = Array.isArray(data?.content) ? data.content : []
    blocks.push(...content)
    const u = data?.usage
    total.input += u?.input_tokens ?? 0
    total.output += u?.output_tokens ?? 0
    total.cacheRead += u?.cache_read_input_tokens ?? 0
    total.cacheWrite += u?.cache_creation_input_tokens ?? 0
    total.searches += u?.server_tool_use?.web_search_requests ?? 0

    // Resume a paused search turn: the paused message goes back as it
    // came, with no extra user message.
    if (tools && data?.stop_reason === 'pause_turn' && resumes < WEB_MAX_RESUMES && content.length > 0) {
      convo.push({ role: 'assistant', content })
      continue
    }
    break
  }

  const { text, sources } = answerFromBlocks(blocks)
  if (!text) {
    throw new AiError('A Anthropic devolveu uma resposta vazia.', {
      code: 'empty_response',
    })
  }
  // Anthropic reports input/output but no total — normalizeUsage sums.
  // input_tokens leaves out what the prompt cache read or wrote.
  const usage = normalizeUsage({
    prompt: total.input + total.cacheRead + total.cacheWrite,
    completion: total.output,
    cacheRead: total.cacheRead,
    cacheWrite: total.cacheWrite,
    webSearches: total.searches,
  })
  return sources.length > 0 ? { text, usage, sources } : { text, usage }
}
