import { AiError, type AiProvider } from './types'
import { providerHttpError, toNetworkError } from './providers/shared'
import { pickAnthropicModels, pickOpenAiChatModels, type ModelOption } from './models'

const TIMEOUT_MS = 10_000

/**
 * The models the CRM's own key can use, from the provider itself
 * (Anthropic and OpenAI both answer `GET /v1/models`). Used by the
 * "Atualizar lista" button; throws `AiError` like a generation would.
 */
export async function listProviderModels(provider: AiProvider, apiKey: string): Promise<ModelOption[]> {
  const isAnthropic = provider === 'anthropic'
  const url = isAnthropic ? 'https://api.anthropic.com/v1/models?limit=100' : 'https://api.openai.com/v1/models'
  const headers: Record<string, string> = isAnthropic
    ? { 'x-api-key': apiKey, 'anthropic-version': '2023-06-01' }
    : { Authorization: `Bearer ${apiKey}` }

  let res: Response
  try {
    res = await fetch(url, { headers, signal: AbortSignal.timeout(TIMEOUT_MS) })
  } catch (err) {
    throw toNetworkError(err)
  }
  if (!res.ok) throw await providerHttpError(isAnthropic ? 'Anthropic' : 'OpenAI', res)

  const data = (await res.json().catch(() => null)) as { data?: unknown } | null
  const rows = Array.isArray(data?.data) ? (data.data as Record<string, unknown>[]) : null
  if (!rows) {
    throw new AiError('O provedor não devolveu a lista de modelos.', { code: 'empty_response' })
  }
  return isAnthropic
    ? pickAnthropicModels(
        rows
          .filter((r) => typeof r.id === 'string')
          .map((r) => ({
            id: r.id as string,
            display_name: typeof r.display_name === 'string' ? r.display_name : undefined,
            created_at: typeof r.created_at === 'string' ? r.created_at : undefined,
          })),
      )
    : pickOpenAiChatModels(
        rows
          .filter((r) => typeof r.id === 'string')
          .map((r) => ({ id: r.id as string, created: typeof r.created === 'number' ? r.created : undefined })),
      )
}
