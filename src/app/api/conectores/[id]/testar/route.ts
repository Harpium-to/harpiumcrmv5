// ============================================================
// POST /api/conectores/[id]/testar { entrada } — run a connector once,
// as the agent would, and show what it read (Fase 5). The agency or
// the owner; only once the owner has authorised it. Logged as "teste".
// ============================================================

import { NextResponse } from 'next/server'

import { supabaseAdmin } from '@/lib/automations/admin-client'
import { ConectorHttpErro, permissoesConectores, respostaDeErro } from '@/lib/conectores/acesso'
import { executarConector } from '@/lib/conectores/executar'

// A lookup may take up to 35 s (lib/conectores/executar.ts).
export const maxDuration = 60

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await params
    const { ctx, podeMontar, podeAutorizar } = await permissoesConectores()
    if (!podeMontar && !podeAutorizar) throw new ConectorHttpErro('Sem permissão para testar.', 403)
    const admin = supabaseAdmin()
    const { data } = await admin
      .from('conectores_sistema')
      .select('consentimento_em')
      .eq('id', id)
      .eq('account_id', ctx.accountId)
      .maybeSingle()
    if (!data) throw new ConectorHttpErro('Conector não encontrado.', 404)
    if (!(data as { consentimento_em: string | null }).consentimento_em) {
      throw new ConectorHttpErro('Falta a autorização do dono do CRM.', 409)
    }
    const body = (await request.json().catch(() => null)) as { entrada?: unknown } | null
    const r = await executarConector(admin, {
      accountId: ctx.accountId,
      conectorId: id,
      entrada: body?.entrada ?? {},
      origem: 'teste',
      userId: ctx.userId,
    })
    return NextResponse.json({ ok: r.ok, texto: r.texto, erro: r.erro, duracao_ms: r.duracaoMs })
  } catch (err) {
    return respostaDeErro(err, 'POST /api/conectores/[id]/testar')
  }
}
