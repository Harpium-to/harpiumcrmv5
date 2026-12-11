import { NextResponse } from 'next/server'

import { supabaseAdmin } from '@/lib/ai/admin-client'
import { FAILURE_TEXT, loadTranscribeKey, TRANSCRIBE_MODEL, transcribeAudio } from '@/lib/ai/transcricao'
import { logAiUsage } from '@/lib/ai/usage'
import { requireRole, toErrorResponse } from '@/lib/auth/account'
import { checkRateLimit, rateLimitResponse, RATE_LIMITS } from '@/lib/rate-limit'

/**
 * POST /api/ai/transcrever-fala  (agent+)
 *   multipart: audio — what the person said, recorded in the browser
 *   → { text }
 *
 * Speaking instead of typing in Automações (plano IA áudio, Fase 4):
 * the recording becomes text with the CRM's OpenAI key and goes back to
 * the box, where the person reads it before "Montar". Nothing is
 * stored — not the audio, not the text. The cost goes to Custos as
 * "Áudio em texto".
 */

/** Two minutes of Ogg/Opus is well under 1 MB; this leaves room. */
const MAX_FALA_BYTES = 5 * 1024 * 1024
/** What the box takes. */
const TEXTO_MAX = 2000

export const maxDuration = 30

export async function POST(request: Request) {
  try {
    const { accountId, userId } = await requireRole('agent')

    const userLimit = checkRateLimit(`fala:${userId}`, RATE_LIMITS.aiDraft)
    if (!userLimit.success) return rateLimitResponse(userLimit)
    const accountLimit = checkRateLimit(`fala-acct:${accountId}`, RATE_LIMITS.aiDraftAccount)
    if (!accountLimit.success) return rateLimitResponse(accountLimit)

    const form = await request.formData().catch(() => null)
    const audio = form?.get('audio')
    if (!(audio instanceof Blob) || audio.size === 0) {
      return NextResponse.json({ error: 'Não chegou nenhuma gravação.' }, { status: 400 })
    }
    if (audio.size > MAX_FALA_BYTES) {
      return NextResponse.json({ error: 'A gravação passou do limite de 2 minutos.' }, { status: 413 })
    }
    const mimeType = (audio.type || 'audio/ogg').split(';')[0].trim().toLowerCase()
    if (!mimeType.startsWith('audio/')) {
      return NextResponse.json({ error: 'Isso não é um áudio.' }, { status: 400 })
    }

    const db = supabaseAdmin()
    const key = await loadTranscribeKey(db, accountId)
    if (!key) {
      return NextResponse.json({ error: FAILURE_TEXT.no_key, code: 'no_key' }, { status: 400 })
    }

    const result = await transcribeAudio(key, {
      bytes: new Uint8Array(await audio.arrayBuffer()),
      mimeType,
    })
    if (!result) {
      return NextResponse.json({ error: 'Não consegui transcrever agora. Tente de novo.' }, { status: 502 })
    }
    // Groq is free and reports no tokens: only OpenAI goes to Custos.
    if (key.provider === 'openai') {
      await logAiUsage(db, {
        accountId,
        conversationId: null,
        source: 'transcription',
        provider: 'openai',
        model: TRANSCRIBE_MODEL,
        usage: result.usage,
      })
    }

    const text = result.text.trim().slice(0, TEXTO_MAX)
    if (!text) {
      return NextResponse.json({ error: 'Não deu para ouvir nada na gravação.' }, { status: 422 })
    }
    return NextResponse.json({ text })
  } catch (err) {
    return toErrorResponse(err)
  }
}
