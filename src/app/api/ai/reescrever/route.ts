import { NextResponse } from 'next/server'
import { requireRole, toErrorResponse } from '@/lib/auth/account'
import { checkRateLimit, rateLimitResponse, RATE_LIMITS } from '@/lib/rate-limit'
import { loadAiConfig } from '@/lib/ai/config'
import { generateReply } from '@/lib/ai/generate'
import { logAiUsage } from '@/lib/ai/usage'
import { supabaseAdmin } from '@/lib/ai/admin-client'
import { AiError } from '@/lib/ai/types'
import {
  REWRITE_MAX_CHARS,
  REWRITE_SYSTEM_PROMPT,
  cleanRewrite,
  rewriteUserMessage,
} from '@/lib/ai/reescrever'

/**
 * POST /api/ai/reescrever  (agent+)
 *
 * Body: { text, conversation_id? }
 * Returns: { text } — the same message, rewritten without spelling
 * mistakes and a little more polished, for the composer to swap in.
 *
 * Read-only like /api/ai/draft: nothing is sent or stored. Uses the
 * account's own AI key; the spend shows on Custos as "Rascunho na
 * conversa".
 */
export async function POST(request: Request) {
  try {
    const { supabase, accountId, userId } = await requireRole('agent')

    const userLimit = checkRateLimit(`ai-rewrite:${userId}`, RATE_LIMITS.aiDraft)
    if (!userLimit.success) return rateLimitResponse(userLimit)
    const accountLimit = checkRateLimit(`ai-rewrite-acct:${accountId}`, RATE_LIMITS.aiDraftAccount)
    if (!accountLimit.success) return rateLimitResponse(accountLimit)

    const body = await request.json().catch(() => null)
    const text = body && typeof body.text === 'string' ? body.text.trim() : ''
    if (!text) {
      return NextResponse.json({ error: 'Escreva a mensagem primeiro.' }, { status: 400 })
    }
    if (text.length > REWRITE_MAX_CHARS) {
      return NextResponse.json(
        { error: `A mensagem passa de ${REWRITE_MAX_CHARS} caracteres.` },
        { status: 400 },
      )
    }
    const conversationId =
      body && typeof body.conversation_id === 'string' && body.conversation_id
        ? body.conversation_id
        : null

    const config = await loadAiConfig(supabase, accountId).catch((err) => {
      console.error('[ai/reescrever] loadAiConfig error:', err)
      throw new AiError('A chave de API guardada não pôde ser decifrada.', {
        code: 'key_decrypt_failed',
        status: 400,
      })
    })
    if (!config) {
      return NextResponse.json(
        {
          error: 'A IA não está configurada. Ative em Agentes › Configuração.',
          code: 'ai_not_configured',
        },
        { status: 400 },
      )
    }

    const { text: raw, usage } = await generateReply({
      config,
      systemPrompt: REWRITE_SYSTEM_PROMPT,
      messages: [{ role: 'user', content: rewriteUserMessage(text) }],
    })

    try {
      void logAiUsage(supabaseAdmin(), {
        accountId,
        conversationId,
        source: 'draft',
        provider: config.provider,
        model: config.model,
        usage,
      })
    } catch (logErr) {
      console.error('[ai/reescrever] usage log skipped:', logErr)
    }

    const rewritten = cleanRewrite(raw)
    if (!rewritten) {
      return NextResponse.json({ error: 'A IA não devolveu o texto.' }, { status: 502 })
    }
    return NextResponse.json({ text: rewritten })
  } catch (err) {
    if (err instanceof AiError) {
      return NextResponse.json({ error: err.message, code: err.code }, { status: err.status })
    }
    return toErrorResponse(err)
  }
}
