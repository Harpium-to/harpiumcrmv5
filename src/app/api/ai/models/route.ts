import { NextResponse } from 'next/server'
import { requireRole, toErrorResponse } from '@/lib/auth/account'
import { checkRateLimit, rateLimitResponse, RATE_LIMITS } from '@/lib/rate-limit'
import { decrypt } from '@/lib/whatsapp/encryption'
import { listProviderModels } from '@/lib/ai/list-models'
import { AiError, type AiProvider } from '@/lib/ai/types'

function bad(error: string) {
  return NextResponse.json({ error }, { status: 400 })
}

/**
 * POST /api/ai/models  (admin+)
 *
 * "Atualizar lista": which models this key can use, straight from the
 * provider. Body `{ provider, api_key? }`; without a key typed in the
 * form, the stored one is used (only when it is for the same provider).
 * Returns `{ models: [{ id, label }] }`. Nothing is saved.
 */
export async function POST(request: Request) {
  try {
    const { supabase, accountId, userId } = await requireRole('admin')

    const limit = checkRateLimit(`ai-models:${userId}`, RATE_LIMITS.adminAction)
    if (!limit.success) return rateLimitResponse(limit)

    const body = (await request.json().catch(() => null)) as Record<string, unknown> | null
    const provider = body?.provider as AiProvider
    if (provider !== 'openai' && provider !== 'anthropic') {
      return bad('o provedor precisa ser "openai" ou "anthropic"')
    }

    let apiKey = typeof body?.api_key === 'string' ? body.api_key.trim() : ''
    if (!apiKey) {
      const { data: existing } = await supabase
        .from('ai_configs')
        .select('provider, api_key')
        .eq('account_id', accountId)
        .maybeSingle()
      if (!existing?.api_key || existing.provider !== provider) {
        return bad('Informe a chave de API deste provedor para ver os modelos.')
      }
      try {
        apiKey = decrypt(existing.api_key)
      } catch {
        return bad('A chave de API guardada não pôde ser decifrada — informe a chave de novo.')
      }
    }

    try {
      return NextResponse.json({ models: await listProviderModels(provider, apiKey) })
    } catch (err) {
      if (err instanceof AiError) return NextResponse.json({ error: err.message, code: err.code }, { status: 400 })
      console.error('[ai/models] list error:', err)
      return bad('Não consegui buscar os modelos no provedor.')
    }
  } catch (err) {
    return toErrorResponse(err)
  }
}
