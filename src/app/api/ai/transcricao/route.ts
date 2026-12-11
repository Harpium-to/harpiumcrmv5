import { NextResponse } from 'next/server'

import { supabaseAdmin } from '@/lib/ai/admin-client'
import { groqKeyWorks, loadTranscribeKey } from '@/lib/ai/transcricao'
import { getCurrentAccount, requireRole, toErrorResponse } from '@/lib/auth/account'
import { encrypt } from '@/lib/whatsapp/encryption'

/**
 * GET /api/ai/transcricao  (any member)
 *   { available, has_key, key_provider, has_groq_key, groq_available, auto }
 *   — whether the CRM can turn audio into text (095 applied, an OpenAI
 *   key or a Groq key) and whether it does it by itself.
 *
 * PATCH /api/ai/transcricao  (admin+)
 *   { auto: boolean } — turn the automatic transcription on or off.
 *   { groq_api_key: string | null } — save (checked first) or remove the
 *   CRM's free Groq key (106).
 */
export async function GET() {
  try {
    const { supabase, accountId } = await getCurrentAccount()
    const { data, error } = await supabase
      .from('ai_configs')
      .select('auto_transcribe')
      .eq('account_id', accountId)
      .maybeSingle()
    if (error) {
      return NextResponse.json({ available: false, has_key: false, auto: false, has_groq_key: false, groq_available: false })
    }
    const admin = supabaseAdmin()
    // The keys never leave the server; only whether there is one.
    const key = await loadTranscribeKey(admin, accountId)
    const groq = await admin
      .from('ai_configs')
      .select('transcription_api_key')
      .eq('account_id', accountId)
      .maybeSingle()
    return NextResponse.json({
      available: true,
      has_key: key !== null,
      key_provider: key?.provider ?? null,
      // A database without 106 cannot store a Groq key yet.
      groq_available: !groq.error,
      has_groq_key: !groq.error && Boolean((groq.data as { transcription_api_key?: string | null } | null)?.transcription_api_key),
      auto: Boolean((data as { auto_transcribe?: boolean } | null)?.auto_transcribe),
    })
  } catch (err) {
    return toErrorResponse(err)
  }
}

export async function PATCH(request: Request) {
  try {
    const { supabase, accountId } = await requireRole('admin')
    const body = (await request.json().catch(() => null)) as { auto?: unknown; groq_api_key?: unknown } | null

    if (body && 'groq_api_key' in body) {
      const raw = body.groq_api_key
      if (raw !== null && typeof raw !== 'string') {
        return NextResponse.json({ error: 'Chave inválida.' }, { status: 400 })
      }
      const key = typeof raw === 'string' ? raw.trim() : ''
      if (key && !(await groqKeyWorks(key))) {
        return NextResponse.json({ error: 'A Groq não aceitou essa chave. Confira se copiou inteira.' }, { status: 400 })
      }
      const { data, error } = await supabase
        .from('ai_configs')
        .update({ transcription_api_key: key ? encrypt(key) : null })
        .eq('account_id', accountId)
        .select('account_id')
        .maybeSingle()
      if (error) {
        return NextResponse.json({ error: 'A chave da Groq ainda não pode ser salva neste CRM.' }, { status: 400 })
      }
      if (!data) {
        return NextResponse.json({ error: 'Configure a IA do CRM primeiro.' }, { status: 400 })
      }
      return NextResponse.json({ has_groq_key: Boolean(key) })
    }

    if (typeof body?.auto !== 'boolean') {
      return NextResponse.json({ error: 'Diga se liga ou desliga.' }, { status: 400 })
    }
    if (body.auto && !(await loadTranscribeKey(supabaseAdmin(), accountId))) {
      return NextResponse.json({ error: 'Falta uma chave para transcrever (OpenAI ou Groq).' }, { status: 400 })
    }
    const { data, error } = await supabase
      .from('ai_configs')
      .update({ auto_transcribe: body.auto })
      .eq('account_id', accountId)
      .select('auto_transcribe')
      .maybeSingle()
    if (error || !data) {
      return NextResponse.json({ error: 'Não consegui salvar. Configure a IA do CRM primeiro.' }, { status: 400 })
    }
    return NextResponse.json({ auto: (data as { auto_transcribe: boolean }).auto_transcribe })
  } catch (err) {
    return toErrorResponse(err)
  }
}
