import { NextResponse } from 'next/server'

import { supabaseAdmin } from '@/lib/ai/admin-client'
import { loadOpenAiKey } from '@/lib/ai/transcricao'
import { getCurrentAccount, requireRole, toErrorResponse } from '@/lib/auth/account'

/**
 * GET /api/ai/transcricao  (any member)
 *   { available, has_key, auto } — whether the CRM can turn audio into
 *   text (095 applied, an OpenAI key) and whether it does it by itself.
 *
 * PATCH /api/ai/transcricao  (admin+)
 *   { auto: boolean } — turn the automatic transcription on or off.
 */
export async function GET() {
  try {
    const { supabase, accountId } = await getCurrentAccount()
    const { data, error } = await supabase
      .from('ai_configs')
      .select('auto_transcribe')
      .eq('account_id', accountId)
      .maybeSingle()
    if (error) return NextResponse.json({ available: false, has_key: false, auto: false })
    // The key itself never leaves the server; only whether there is one.
    const hasKey = (await loadOpenAiKey(supabaseAdmin(), accountId)) !== null
    return NextResponse.json({
      available: true,
      has_key: hasKey,
      auto: Boolean((data as { auto_transcribe?: boolean } | null)?.auto_transcribe),
    })
  } catch (err) {
    return toErrorResponse(err)
  }
}

export async function PATCH(request: Request) {
  try {
    const { supabase, accountId } = await requireRole('admin')
    const body = (await request.json().catch(() => null)) as { auto?: unknown } | null
    if (typeof body?.auto !== 'boolean') {
      return NextResponse.json({ error: 'Diga se liga ou desliga.' }, { status: 400 })
    }
    if (body.auto && !(await loadOpenAiKey(supabaseAdmin(), accountId))) {
      return NextResponse.json({ error: 'Falta a chave da OpenAI do CRM.' }, { status: 400 })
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
