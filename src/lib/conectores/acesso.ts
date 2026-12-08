// ============================================================
// Who may do what with a CRM's system connectors (Fase 5).
//
//   see, turn on/off, read the log   the CRM's admins
//   build (domain, fields, steps,    the agency: Harpium staff, or
//   login), test, delete             someone here through its access
//   authorise (LGPD)                 the CRM's owner, in person — never
//                                    the agency on their behalf
//
// Plus what the screen and the API exchange (never the login).
// ============================================================

import { NextResponse } from 'next/server'
import {
  ForbiddenError,
  requireRole,
  toErrorResponse,
  UnauthorizedError,
  type AccountContext,
} from '@/lib/auth/account'
import { ConectorErro } from './motor'

export interface Permissoes {
  ctx: AccountContext
  podeMontar: boolean
  podeAutorizar: boolean
}

export async function permissoesConectores(): Promise<Permissoes> {
  const ctx = await requireRole('admin')
  let agencia = ctx.viaAgency
  if (!agencia) {
    const { data, error } = await ctx.supabase.rpc('is_agencia')
    agencia = !error && data === true
  }
  return {
    ctx,
    podeMontar: agencia,
    podeAutorizar: ctx.role === 'owner' && !ctx.viaAgency,
  }
}

export class ConectorHttpErro extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message)
  }
}

export function respostaDeErro(err: unknown, where: string): NextResponse {
  if (err instanceof ConectorHttpErro) return NextResponse.json({ error: err.message }, { status: err.status })
  if (err instanceof ConectorErro) return NextResponse.json({ error: err.message }, { status: 400 })
  if (err instanceof UnauthorizedError || err instanceof ForbiddenError) return toErrorResponse(err)
  console.error(`[${where}]`, err)
  return NextResponse.json({ error: 'Erro interno do servidor' }, { status: 500 })
}

/** The columns the screen reads. Never `credenciais`. */
export const COLUNAS_PUBLICAS =
  'id, slug, nome, descricao, dominio, campos, passos, ativo, consentimento_em, consentimento_nome, created_at, updated_at'

export interface ConectorPublico {
  id: string
  slug: string
  nome: string
  descricao: string
  dominio: string
  campos: unknown
  passos: unknown
  ativo: boolean
  consentimento_em: string | null
  consentimento_nome: string | null
  created_at: string
  updated_at: string
  temLogin: boolean
}

/** The written authorisation the owner accepts (LGPD), shown on the screen. */
export const TEXTO_AUTORIZACAO =
  'Autorizo os agentes de IA deste CRM a consultar, só para leitura, o sistema indicado neste conector, com o login que eu ou a agência cadastramos, para responder aos meus clientes. Sei que esses dados podem incluir dados pessoais e de saúde, que cada consulta fica registrada e que posso desligar ou revogar esta autorização quando quiser.'
