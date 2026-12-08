// ============================================================
// /api/conectores — the CRM's system connectors (Fase 5, migration 103).
//
//   GET   the connectors (never the login), the last accesses, and what
//         the caller may do — admins
//   POST  create one — the agency (lib/conectores/acesso.ts)
//
// A new connector starts off and unauthorised: the CRM's owner reads
// what it opens and authorises it, then an admin turns it on.
// ============================================================

import { NextResponse } from 'next/server'

import { supabaseAdmin } from '@/lib/automations/admin-client'
import {
  COLUNAS_PUBLICAS,
  ConectorHttpErro,
  permissoesConectores,
  respostaDeErro,
  TEXTO_AUTORIZACAO,
} from '@/lib/conectores/acesso'
import { browserbaseEnv } from '@/lib/conectores/browserbase'
import { semTabela } from '@/lib/conectores/pedidos'
import { lerConector, loginDoCorpo } from '@/lib/conectores/salvar'

export async function GET() {
  try {
    const { ctx, podeMontar, podeAutorizar } = await permissoesConectores()
    const admin = supabaseAdmin()
    const [lista, acessos] = await Promise.all([
      admin
        .from('conectores_sistema')
        .select(`${COLUNAS_PUBLICAS}, credenciais`)
        .eq('account_id', ctx.accountId)
        .order('nome'),
      admin
        .from('conectores_acessos')
        .select('id, conector_nome, origem, entrada, ok, erro, duracao_ms, created_at')
        .eq('account_id', ctx.accountId)
        .order('created_at', { ascending: false })
        .limit(50),
    ])
    if (lista.error && !semTabela(lista.error)) throw lista.error
    const conectores = ((lista.data ?? []) as Record<string, unknown>[]).map(({ credenciais, ...c }) => ({
      ...c,
      temLogin: !!credenciais,
    }))
    return NextResponse.json({
      disponivel: !!browserbaseEnv(),
      instalado: !lista.error,
      podeMontar,
      podeAutorizar,
      textoAutorizacao: TEXTO_AUTORIZACAO,
      conectores,
      acessos: acessos.error ? [] : acessos.data ?? [],
    })
  } catch (err) {
    return respostaDeErro(err, 'GET /api/conectores')
  }
}

export async function POST(request: Request) {
  try {
    const { ctx, podeMontar } = await permissoesConectores()
    if (!podeMontar) throw new ConectorHttpErro('Só a agência monta conectores.', 403)
    const body = await request.json().catch(() => null)
    const c = lerConector(body)
    const login = loginDoCorpo(body)
    const { data, error } = await supabaseAdmin()
      .from('conectores_sistema')
      .insert({
        account_id: ctx.accountId,
        ...c,
        credenciais: login ?? null,
        created_by: ctx.userId,
      })
      .select('id')
      .single()
    if (error) {
      if (error.code === '23505') throw new ConectorHttpErro('Já existe um conector com esse apelido.', 409)
      throw error
    }
    return NextResponse.json({ ok: true, id: (data as { id: string }).id })
  } catch (err) {
    return respostaDeErro(err, 'POST /api/conectores')
  }
}
