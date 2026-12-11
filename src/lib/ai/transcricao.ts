import type { SupabaseClient } from '@supabase/supabase-js'

import { NO_SPEECH } from '@/lib/ai/media-marks'
import { logAiUsage } from '@/lib/ai/usage'
import type { AiUsage } from '@/lib/ai/types'
import { downloadMedia, getMediaUrl } from '@/lib/whatsapp/meta-api'
import { decrypt } from '@/lib/whatsapp/encryption'

// ============================================================
// A received audio as text (C7, migration 095). With the CRM's own
// OpenAI key: the chat key when the CRM's AI is OpenAI, else the
// embeddings key (always OpenAI). Without one, Groq (106), for free. Each call is logged in ai_usage_log
// with source 'transcription', so the Custos screen shows what it cost.
// ============================================================

export const TRANSCRIBE_MODEL = 'gpt-4o-mini-transcribe'
const OPENAI_TRANSCRIBE_URL = 'https://api.openai.com/v1/audio/transcriptions'
/**
 * The free option (migration 106): Groq runs Whisper behind an
 * OpenAI-compatible endpoint and has a free tier, so a CRM without an
 * OpenAI key can still turn audio into text. The key is the CRM's own
 * (ai_configs.transcription_api_key) or, for every CRM, the platform's
 * GROQ_API_KEY.
 */
export const GROQ_TRANSCRIBE_MODEL = 'whisper-large-v3-turbo'
const GROQ_TRANSCRIBE_URL = 'https://api.groq.com/openai/v1/audio/transcriptions'

/** Who turns the audio into text, with which key. */
export interface TranscribeKey {
  provider: 'openai' | 'groq'
  key: string
}

/** The model a key transcribes with, for the usage log. Pure. */
export function transcribeModelOf(key: TranscribeKey): string {
  return key.provider === 'groq' ? GROQ_TRANSCRIBE_MODEL : TRANSCRIBE_MODEL
}
/** OpenAI's limit per file. */
export const MAX_AUDIO_BYTES = 25 * 1024 * 1024
/**
 * How long OpenAI gets to answer. A WhatsApp voice note takes 2–6 s;
 * on arrival the webhook waits for it inside its 60 s (plano IA áudio).
 */
export const TRANSCRIBE_TIMEOUT_MS = 20_000
/** How long fetching the audio may take. */
const DOWNLOAD_TIMEOUT_MS = 15_000

export type TranscribeFailure =
  | 'not_found'
  | 'not_audio'
  | 'no_key'
  | 'no_media'
  | 'too_big'
  | 'provider'
  | 'unavailable'

export const FAILURE_TEXT: Record<TranscribeFailure, string> = {
  not_found: 'Mensagem não encontrada.',
  not_audio: 'Essa mensagem não é um áudio.',
  no_key: 'Falta uma chave para transcrever: a da OpenAI ou a da Groq, que é grátis (em Agentes › Ajustes › Áudio em texto).',
  no_media: 'Não consegui baixar o áudio.',
  too_big: 'O áudio passa de 25 MB.',
  provider: 'O serviço de transcrição não conseguiu transcrever esse áudio.',
  unavailable: 'A transcrição ainda não está disponível neste CRM.',
}

/** The file name OpenAI needs to tell the format: "audio.ogg". Pure. */
export function audioFileName(mimeType: string | null | undefined): string {
  const mime = (mimeType ?? '').split(';')[0].trim().toLowerCase()
  const ext: Record<string, string> = {
    'audio/ogg': 'ogg',
    'audio/opus': 'ogg',
    'audio/mpeg': 'mp3',
    'audio/mp3': 'mp3',
    'audio/mp4': 'm4a',
    'audio/m4a': 'm4a',
    'audio/x-m4a': 'm4a',
    'audio/aac': 'm4a',
    'audio/amr': 'amr',
    'audio/wav': 'wav',
    'audio/x-wav': 'wav',
    'audio/webm': 'webm',
    'video/mp4': 'mp4',
  }
  return `audio.${ext[mime] ?? 'ogg'}`
}

/** OpenAI's answer → the text and the tokens to bill. Pure. */
export function parseTranscription(json: unknown): { text: string; usage: AiUsage | null } | null {
  const r = json as { text?: unknown; usage?: Record<string, unknown> } | null
  if (!r || typeof r.text !== 'string') return null
  const u = r.usage
  let usage: AiUsage | null = null
  if (u && u.type === 'tokens') {
    const input = Number(u.input_tokens) || 0
    const output = Number(u.output_tokens) || 0
    usage = { promptTokens: input, completionTokens: output, totalTokens: Number(u.total_tokens) || input + output }
  }
  return { text: r.text.trim(), usage }
}

/**
 * Where an audio may be read from: the official API's media route, the
 * CRM's own storage (UAZAPI), Meta's CDNs. Anything else is refused —
 * a message row is not a reason for the server to fetch any address.
 */
export function audioSource(
  mediaUrl: string,
  storageOrigin: string | null,
): { kind: 'meta'; mediaId: string } | { kind: 'url'; url: string } | null {
  const meta = /^\/api\/whatsapp\/media\/([A-Za-z0-9_-]+)$/.exec(mediaUrl)
  if (meta) return { kind: 'meta', mediaId: meta[1] }
  let u: URL
  try {
    u = new URL(mediaUrl)
  } catch {
    return null
  }
  if (u.protocol !== 'https:' && !(storageOrigin && u.origin === storageOrigin)) return null
  if (storageOrigin && u.origin === storageOrigin) return { kind: 'url', url: u.toString() }
  if (/(^|\.)(fbsbx\.com|fbcdn\.net|cdninstagram\.com|whatsapp\.net)$/.test(u.hostname)) {
    return { kind: 'url', url: u.toString() }
  }
  return null
}

/** The CRM's OpenAI key, or null. Never throws. */
export async function loadOpenAiKey(db: SupabaseClient, accountId: string): Promise<string | null> {
  const { data, error } = await db
    .from('ai_configs')
    .select('provider, api_key, embeddings_api_key')
    .eq('account_id', accountId)
    .maybeSingle()
  if (error || !data) return null
  const row = data as { provider: string; api_key: string | null; embeddings_api_key: string | null }
  try {
    if (row.provider === 'openai' && row.api_key) return decrypt(row.api_key)
    if (row.embeddings_api_key) return decrypt(row.embeddings_api_key)
  } catch {
    console.error(`[transcrição] chave da OpenAI do CRM ${accountId} não pôde ser lida — confira ENCRYPTION_KEY.`)
  }
  return null
}

/**
 * The CRM's Groq key (106), else the platform's GROQ_API_KEY, or null.
 * A database without 106 just has no CRM key. Never throws.
 */
export async function loadGroqKey(db: SupabaseClient, accountId: string): Promise<string | null> {
  try {
    const { data, error } = await db
      .from('ai_configs')
      .select('transcription_api_key')
      .eq('account_id', accountId)
      .maybeSingle()
    const stored = !error ? (data as { transcription_api_key?: string | null } | null)?.transcription_api_key : null
    if (stored) return decrypt(stored)
  } catch {
    console.error(`[transcrição] chave da Groq do CRM ${accountId} não pôde ser lida — confira ENCRYPTION_KEY.`)
  }
  const platform = process.env.GROQ_API_KEY?.trim()
  return platform ? platform : null
}

/**
 * The key that turns this CRM's audio into text: its OpenAI key first
 * (it already pays for it and it is what the costs screen prices),
 * else Groq, free. Null: no way to transcribe. Never throws.
 */
export async function loadTranscribeKey(db: SupabaseClient, accountId: string): Promise<TranscribeKey | null> {
  const openai = await loadOpenAiKey(db, accountId)
  if (openai) return { provider: 'openai', key: openai }
  const groq = await loadGroqKey(db, accountId)
  return groq ? { provider: 'groq', key: groq } : null
}

/** `work`, or `fallback` when it takes longer than `ms`. Never rejects on time. */
function withTimeout<T>(work: Promise<T>, ms: number, fallback: T): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const late = new Promise<T>((resolve) => {
    timer = setTimeout(() => resolve(fallback), ms)
  })
  return Promise.race([work, late]).finally(() => clearTimeout(timer))
}

function loadAudio(
  db: SupabaseClient,
  accountId: string,
  mediaUrl: string,
): Promise<{ bytes: Uint8Array; mimeType: string } | TranscribeFailure> {
  return withTimeout(fetchAudio(db, accountId, mediaUrl), DOWNLOAD_TIMEOUT_MS, 'no_media')
}

async function fetchAudio(
  db: SupabaseClient,
  accountId: string,
  mediaUrl: string,
): Promise<{ bytes: Uint8Array; mimeType: string } | TranscribeFailure> {
  const storage = process.env.NEXT_PUBLIC_SUPABASE_URL ? new URL(process.env.NEXT_PUBLIC_SUPABASE_URL).origin : null
  const source = audioSource(mediaUrl, storage)
  if (!source) return 'no_media'
  try {
    if (source.kind === 'meta') {
      const { data: config } = await db
        .from('whatsapp_config')
        .select('access_token')
        .eq('account_id', accountId)
        .maybeSingle()
      const token = (config as { access_token?: string } | null)?.access_token
      if (!token) return 'no_media'
      const accessToken = decrypt(token)
      const info = await getMediaUrl({ mediaId: source.mediaId, accessToken })
      const { buffer, contentType } = await downloadMedia({ downloadUrl: info.url, accessToken })
      if (buffer.byteLength > MAX_AUDIO_BYTES) return 'too_big'
      return { bytes: new Uint8Array(buffer), mimeType: info.mimeType || contentType }
    }
    const res = await fetch(source.url, { redirect: 'error' })
    if (!res.ok) return 'no_media'
    const size = Number(res.headers.get('content-length'))
    if (size > MAX_AUDIO_BYTES) return 'too_big'
    const buf = new Uint8Array(await res.arrayBuffer())
    if (buf.byteLength > MAX_AUDIO_BYTES) return 'too_big'
    return { bytes: buf, mimeType: res.headers.get('content-type') ?? 'audio/ogg' }
  } catch (err) {
    console.error('[transcrição] falha ao baixar o áudio:', err instanceof Error ? err.message : err)
    return 'no_media'
  }
}

/**
 * Audio bytes → text, with the CRM's OpenAI key. Null when OpenAI said
 * no, failed, or took longer than `timeoutMs`. Never throws. Shared by
 * a received audio and by speaking in Automações (Fase 4).
 */
export async function transcribeAudio(
  apiKey: string | TranscribeKey,
  audio: { bytes: Uint8Array; mimeType: string },
  opts: { timeoutMs?: number } = {},
): Promise<{ text: string; usage: AiUsage | null } | null> {
  // A bare string is an OpenAI key (the original callers).
  const key: TranscribeKey = typeof apiKey === 'string' ? { provider: 'openai', key: apiKey } : apiKey
  const groq = key.provider === 'groq'
  const who = groq ? 'a Groq' : 'a OpenAI'
  const form = new FormData()
  const mime = audio.mimeType.split(';')[0].trim() || 'audio/ogg'
  form.set('file', new Blob([audio.bytes as BlobPart], { type: mime }), audioFileName(mime))
  form.set('model', transcribeModelOf(key))
  form.set('language', 'pt')
  form.set('response_format', 'json')
  try {
    const res = await fetch(groq ? GROQ_TRANSCRIBE_URL : OPENAI_TRANSCRIBE_URL, {
      method: 'POST',
      headers: { Authorization: `Bearer ${key.key}` },
      body: form,
      signal: AbortSignal.timeout(opts.timeoutMs ?? TRANSCRIBE_TIMEOUT_MS),
    })
    if (!res.ok) {
      console.error(`[transcrição] ${who} respondeu ${res.status}: ${(await res.text().catch(() => '')).slice(0, 300)}`)
      return null
    }
    return parseTranscription(await res.json().catch(() => null))
  } catch (err) {
    const late = err instanceof Error && (err.name === 'TimeoutError' || err.name === 'AbortError')
    console.error(`[transcrição] ${late ? `${who} passou do tempo limite` : `falha ao chamar ${who}`}:`, err instanceof Error ? err.message : err)
    return null
  }
}

/** Whether a Groq key works: it can list the models. Never throws. */
export async function groqKeyWorks(key: string): Promise<boolean> {
  try {
    const res = await fetch('https://api.groq.com/openai/v1/models', {
      headers: { Authorization: `Bearer ${key}` },
      signal: AbortSignal.timeout(10_000),
    })
    return res.ok
  } catch {
    return false
  }
}

/**
 * Transcribe one message and store it. `db` must be able to read the
 * message, its conversation, the CRM's keys and write the message back
 * (the service role): the route checks first that the person may see
 * the message. Already transcribed: returns what is stored.
 */
export async function transcribeMessage(
  db: SupabaseClient,
  input: { accountId: string; messageId: string },
): Promise<{ ok: true; text: string } | { ok: false; error: TranscribeFailure }> {
  const { data, error } = await db
    .from('messages')
    .select('id, content_type, media_url, transcript, conversation:conversations!inner(id, account_id)')
    .eq('id', input.messageId)
    .maybeSingle()
  if (error) {
    // Before 095: no transcript column.
    if (error.code === '42703' || /transcript/.test(error.message ?? '')) return { ok: false, error: 'unavailable' }
    return { ok: false, error: 'not_found' }
  }
  const msg = data as {
    id: string
    content_type: string
    media_url: string | null
    transcript: string | null
    conversation: { id: string; account_id: string } | { id: string; account_id: string }[] | null
  } | null
  const conv = Array.isArray(msg?.conversation) ? msg?.conversation[0] : msg?.conversation
  if (!msg || !conv || conv.account_id !== input.accountId) return { ok: false, error: 'not_found' }
  if (msg.content_type !== 'audio') return { ok: false, error: 'not_audio' }
  if (msg.transcript) return { ok: true, text: msg.transcript }

  const fail = async (reason: TranscribeFailure) => {
    await db
      .from('messages')
      .update({ transcript_at: new Date().toISOString(), transcript_error: FAILURE_TEXT[reason] })
      .eq('id', msg.id)
    return { ok: false as const, error: reason }
  }

  const apiKey = await loadTranscribeKey(db, input.accountId)
  if (!apiKey) return fail('no_key')
  if (!msg.media_url) return fail('no_media')
  const audio = await loadAudio(db, input.accountId, msg.media_url)
  if (typeof audio === 'string') return fail(audio)

  const result = await transcribeAudio(apiKey, audio)
  if (!result) return fail('provider')

  // Groq is free and reports no tokens: only OpenAI goes to Custos.
  if (apiKey.provider === 'openai') {
    await logAiUsage(db, {
      accountId: input.accountId,
      conversationId: conv.id,
      source: 'transcription',
      provider: 'openai',
      model: TRANSCRIBE_MODEL,
      usage: result.usage,
    })
  }
  const text = result.text.slice(0, 20000)
  const { error: upErr } = await db
    .from('messages')
    .update({ transcript: text || NO_SPEECH, transcript_at: new Date().toISOString(), transcript_error: null })
    .eq('id', msg.id)
  if (upErr) return { ok: false, error: 'unavailable' }
  return { ok: true, text: text || NO_SPEECH }
}

/**
 * Take an audio for transcription: mark it "em transcrição" unless
 * someone already did. Whoever gets true transcribes it; the webhook
 * and the scheduler never both do. A database without 095: false.
 */
export async function claimTranscription(db: SupabaseClient, messageId: string): Promise<boolean> {
  const { data, error } = await db
    .from('messages')
    .update({ transcript_at: new Date().toISOString() })
    .eq('id', messageId)
    .is('transcript_at', null)
    .is('transcript', null)
    .select('id')
  return !error && Array.isArray(data) && data.length > 0
}

/** The scheduler's turn: the CRMs that turned it on. Never throws. */
export async function transcribePending(db: SupabaseClient, limit = 10): Promise<number | null> {
  const { data, error } = await db.rpc('pending_auto_transcriptions', { p_limit: limit })
  if (error) return null
  let done = 0
  for (const row of (data ?? []) as { message_id: string; account_id: string }[]) {
    // The webhook may have taken it since the list was read.
    if (!(await claimTranscription(db, row.message_id).catch(() => false))) continue
    const r = await transcribeMessage(db, { accountId: row.account_id, messageId: row.message_id }).catch(() => null)
    if (r?.ok) done += 1
  }
  return done
}
