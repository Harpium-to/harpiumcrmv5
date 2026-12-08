// ============================================================
// /api/conectores/[id] — one system connector (Fase 5).
//
//   PATCH  { ...connector, usuario?, senha?, limparLogin? }  edit — the agency.
//          A new domain takes back the authorisation and turns it off.
//          { ativo }               on/off — admins; on needs the authorisation
//          { autorizar: { nome } } authorise (LGPD) — the owner, in person
//          { revogar: true }       take it back (turns it off) — the owner
//   DELETE remove — the agency or the owner
// ============================================================

import { NextResponse } from 'next/server'

import { supabaseAdmin } from '@/lib/automations/admin-client'
import { ConectorHttpErro, permissoesConectores, respostaDeErro } from '@/lib/conectores/acesso'
import { lerConector, loginDoCorpo } from '@/lib/conectores/salvar'

type Params = { params: Promise<{ id: string }> }

export async function PATCH(request: Request, { params }: Params) {
  try {
    const { id } = await params
    const { ctx, podeMontar, podeAutorizar } = await permissoesConectores()
    const body = ((await request.json().catch(() => null)) ?? {}) as Record<string, unknown>
    const admin = supabaseAdmin()
    const { data: atual } = await admin
      .from('conectores_sistema')
      .select('id, dominio, consentimento_em')
      .eq('id', id)
      .eq('account_id', ctx.accountId)
      .maybeSingle()
    const row = atual as { id: string; dominio: string; consentimento_em: string | null } | null
    if (!row) throw new ConectorHttpErro('Conector não encontrado.', 404)

    const now = new Date().toISOString()
    let patch: Record<string, unknown>

    if (body.autorizar && typeof body.autorizar === 'object') {
      if (!podeAutorizar) throw new ConectorHttpErro('Só o dono do CRM autoriza, na própria conta.', 403)
      const nome = String((body.autorizar as { nome?: unknown }).nome ?? '').trim().slice(0, 120)
      if (nome.length < 3) throw new ConectorHttpErro('Escreva seu nome completo para autorizar.', 400)
      patch = { consentimento_em: now, consentimento_por: ctx.userId, consentimento_nome: nome }
    } else if (body.revogar === true) {
      if (!podeAutorizar) throw new ConectorHttpErro('Só o dono do CRM revoga a autorização.', 403)
      patch = { consentimento_em: null, consentimento_por: null, consentimento_nome: null, ativo: false }
    } else if (typeof body.ativo === 'boolean' && Object.keys(body).length === 1) {
      if (body.ativo && !row.consentimento_em) {
        throw new ConectorHttpErro('Falta a autorização do dono do CRM.', 409)
      }
      patch = { ativo: body.ativo }
    } else {
      if (!podeMontar) throw new ConectorHttpErro('Só a agência edita conectores.', 403)
      const c = lerConector(body)
      const login = loginDoCorpo(body)
      patch = { ...c, ...(login !== undefined ? { credenciais: login } : {}) }
      if (c.dominio !== row.dominio) {
        // The authorisation was for the other system.
        Object.assign(patch, { consentimento_em: null, consentimento_por: null, consentimento_nome: null, ativo: false, contexto_id: null })
      }
    }

    const { error } = await admin
      .from('conectores_sistema')
      .update({ ...patch, updated_at: now })
      .eq('id', id)
      .eq('account_id', ctx.accountId)
    if (error) {
      if (error.code === '23505') throw new ConectorHttpErro('Já existe um conector com esse apelido.', 409)
      throw error
    }
    return NextResponse.json({ ok: true })
  } catch (err) {
    return respostaDeErro(err, 'PATCH /api/conectores/[id]')
  }
}

export async function DELETE(_request: Request, { params }: Params) {
  try {
    const { id } = await params
    const { ctx, podeMontar, podeAutorizar } = await permissoesConectores()
    if (!podeMontar && !podeAutorizar) throw new ConectorHttpErro('Sem permissão para excluir.', 403)
    const { error } = await supabaseAdmin()
      .from('conectores_sistema')
      .delete()
      .eq('id', id)
      .eq('account_id', ctx.accountId)
    if (error) throw error
    return NextResponse.json({ ok: true })
  } catch (err) {
    return respostaDeErro(err, 'DELETE /api/conectores/[id]')
  }
}
