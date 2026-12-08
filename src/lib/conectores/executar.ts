// ============================================================
// Running a system connector (Fase 5): load it, log in with the saved
// login, walk the recorded steps in the cloud browser, keep what was
// read, and write who asked to the access log.
//
// Also the two halves of a lookup an agent asked for mid-conversation
// (conectores_pedidos): `processarPedido` runs it, `responderPedido`
// hands the result back to the agent, who answers the customer. Each
// runs in its own call of /api/conectores/executar.
// ============================================================

import type { SupabaseClient } from '@supabase/supabase-js'
import { dispatchInboundToAiReply } from '@/lib/ai/auto-reply'
import { decrypt } from '@/lib/whatsapp/encryption'
import { abrirNavegador, browserbaseEnv, criarContexto, type BrowserbaseEnv, type Navegador } from './browserbase'
import {
  ConectorErro,
  resultadoParaTexto,
  rodarPassos,
  validarCampos,
  validarEntrada,
  validarPassos,
  type Resultado,
} from './motor'
import { dispararPedido, semTabela } from './pedidos'

/** Time a lookup may take, from the moment it starts. */
export const CONSULTA_MS = 35_000

export interface Execucao {
  ok: boolean
  resultado: Resultado | null
  texto: string | null
  erro: string | null
  duracaoMs: number
}

export interface ExecutarDeps {
  bb: BrowserbaseEnv | null
  abrir: (bb: BrowserbaseEnv, o: { contextoId: string; dominio: string; timeoutSeconds?: number }) => Promise<Navegador>
  novoContexto: (bb: BrowserbaseEnv) => Promise<string>
}

const depsPadrao = (): ExecutarDeps => ({ bb: browserbaseEnv(), abrir: abrirNavegador, novoContexto: criarContexto })

interface ConectorRow {
  id: string
  account_id: string
  nome: string
  dominio: string
  campos: unknown
  passos: unknown
  credenciais: string | null
  contexto_id: string | null
  ativo: boolean
  consentimento_em: string | null
}

/** The saved login, or null. Throws ConectorErro when it can't be read. */
function lerLogin(credenciais: string | null): { usuario: string; senha: string } | null {
  if (!credenciais) return null
  try {
    const j = JSON.parse(decrypt(credenciais)) as { usuario?: unknown; senha?: unknown }
    const usuario = typeof j.usuario === 'string' ? j.usuario : ''
    const senha = typeof j.senha === 'string' ? j.senha : ''
    return usuario || senha ? { usuario, senha } : null
  } catch {
    throw new ConectorErro('Não consegui ler o login salvo. Salve o login de novo.')
  }
}

/**
 * Run one connector. Never throws: a failure comes back as `erro`, in
 * words safe to show (never the login). Every run is logged.
 */
export async function executarConector(
  db: SupabaseClient,
  o: {
    accountId: string
    conectorId: string
    entrada: unknown
    origem: 'agente' | 'teste'
    conversationId?: string | null
    agentId?: string | null
    userId?: string | null
    deadlineMs?: number
  },
  deps: ExecutarDeps = depsPadrao(),
): Promise<Execucao> {
  const inicio = Date.now()
  let nome = ''
  let entradaLog: Record<string, unknown> = {}
  let resultado: Resultado | null = null
  let erro: string | null = null

  try {
    const { data, error } = await db
      .from('conectores_sistema')
      .select('id, account_id, nome, dominio, campos, passos, credenciais, contexto_id, ativo, consentimento_em')
      .eq('id', o.conectorId)
      .eq('account_id', o.accountId)
      .maybeSingle()
    if (error) throw error
    const row = data as ConectorRow | null
    if (!row) throw new ConectorErro('Conector não encontrado.')
    nome = row.nome
    if (o.origem === 'agente' && (!row.ativo || !row.consentimento_em)) {
      throw new ConectorErro('Este conector está desligado.')
    }
    if (!deps.bb) throw new ConectorErro('O navegador na nuvem não está configurado.')

    const campos = validarCampos(row.campos)
    const passos = validarPassos(row.passos, row.dominio, campos)
    const valores = validarEntrada(campos, o.entrada)
    entradaLog = valores
    const login = lerLogin(row.credenciais)

    let contextoId = row.contexto_id
    if (!contextoId) {
      contextoId = await deps.novoContexto(deps.bb)
      await db.from('conectores_sistema').update({ contexto_id: contextoId }).eq('id', row.id)
    }

    const nav = await deps.abrir(deps.bb, { contextoId, dominio: row.dominio, timeoutSeconds: 120 })
    try {
      resultado = await rodarPassos(nav.pagina, passos, {
        dominio: row.dominio,
        valores,
        login,
        deadline: inicio + (o.deadlineMs ?? CONSULTA_MS),
      })
    } finally {
      await nav.fechar()
    }
  } catch (err) {
    if (err instanceof ConectorErro) {
      erro = err.message
    } else {
      console.error('[conectores] lookup failed:', err)
      erro = 'Não consegui abrir o sistema agora.'
    }
    resultado = null
  }

  const duracaoMs = Date.now() - inicio
  const { error: logErr } = await db.from('conectores_acessos').insert({
    account_id: o.accountId,
    conector_id: nome ? o.conectorId : null,
    conector_nome: nome || '(desconhecido)',
    origem: o.origem,
    conversation_id: o.conversationId ?? null,
    agent_id: o.agentId ?? null,
    user_id: o.userId ?? null,
    entrada: entradaLog,
    ok: erro === null,
    erro,
    duracao_ms: duracaoMs,
  })
  if (logErr && !semTabela(logErr)) console.error('[conectores] could not log the access:', logErr)

  return {
    ok: erro === null,
    resultado,
    texto: resultado ? resultadoParaTexto(resultado) : null,
    erro,
    duracaoMs,
  }
}

interface PedidoRow {
  id: string
  account_id: string
  conector_id: string
  conversation_id: string
  contact_id: string
  agent_id: string | null
  sender_user_id: string
  entrada: Record<string, unknown>
  status: string
  resultado: { texto?: string | null } | null
  erro: string | null
}

const PEDIDO_COLS =
  'id, account_id, conector_id, conversation_id, contact_id, agent_id, sender_user_id, entrada, status, resultado, erro'

/**
 * Run a queued lookup, once (pendente → rodando wins one caller).
 * Returns whether this call ran it.
 */
export async function processarPedido(
  db: SupabaseClient,
  pedidoId: string,
  deps?: ExecutarDeps,
): Promise<boolean> {
  const { data } = await db
    .from('conectores_pedidos')
    .update({ status: 'rodando' })
    .eq('id', pedidoId)
    .eq('status', 'pendente')
    .select(PEDIDO_COLS)
    .maybeSingle()
  const p = data as PedidoRow | null
  if (!p) return false

  const r = await executarConector(
    db,
    {
      accountId: p.account_id,
      conectorId: p.conector_id,
      entrada: p.entrada,
      origem: 'agente',
      conversationId: p.conversation_id,
      agentId: p.agent_id,
    },
    deps,
  )
  await db
    .from('conectores_pedidos')
    .update({
      status: r.ok ? 'feito' : 'erro',
      resultado: r.ok ? { texto: r.texto, dados: r.resultado } : null,
      erro: r.erro,
      finished_at: new Date().toISOString(),
    })
    .eq('id', pedidoId)
  return true
}

/**
 * Hand a finished lookup back to the agent, once (respondido_em wins
 * one caller): the agent is called again with the result and answers.
 */
export async function responderPedido(db: SupabaseClient, pedidoId: string): Promise<boolean> {
  const { data } = await db
    .from('conectores_pedidos')
    .update({ respondido_em: new Date().toISOString() })
    .eq('id', pedidoId)
    .in('status', ['feito', 'erro'])
    .is('respondido_em', null)
    .select(PEDIDO_COLS)
    .maybeSingle()
  const p = data as PedidoRow | null
  if (!p) return false

  const { data: c } = await db.from('conectores_sistema').select('nome').eq('id', p.conector_id).maybeSingle()
  await dispatchInboundToAiReply({
    accountId: p.account_id,
    conversationId: p.conversation_id,
    contactId: p.contact_id,
    configOwnerUserId: p.sender_user_id,
    consulta: {
      conector: (c as { nome?: string } | null)?.nome ?? 'sistema',
      ok: p.status === 'feito',
      texto: p.resultado?.texto ?? null,
      erro: p.erro,
    },
  })
  return true
}

/** How long a step may sit before the scheduler steps in. */
const PARADO_MS = 60_000
const RODANDO_MAX_MS = 3 * 60_000
/** Past this the customer has moved on: never answer that late. */
const VELHO_MS = 30 * 60_000

/**
 * The scheduler's safety net: start lookups whose call never came,
 * close the ones cut off mid-run, and hand back results nobody
 * answered. Never throws.
 */
export async function processarPedidosParados(
  db: SupabaseClient,
  opts: { origin?: string | null; now?: number } = {},
): Promise<{ iniciados: number; respondidos: number; desistidos: number } | null> {
  const now = opts.now ?? Date.now()
  const iso = (ms: number) => new Date(now - ms).toISOString()
  const out = { iniciados: 0, respondidos: 0, desistidos: 0 }
  try {
    // Too old to be useful: close without answering.
    const { data: velhos, error } = await db
      .from('conectores_pedidos')
      .update({ status: 'erro', erro: 'Expirou.', respondido_em: new Date(now).toISOString() })
      .in('status', ['pendente', 'rodando'])
      .lt('created_at', iso(VELHO_MS))
      .select('id')
    if (error) {
      if (!semTabela(error)) console.error('[conectores] sweep failed:', error)
      return null
    }
    out.desistidos += (velhos ?? []).length
    await db
      .from('conectores_pedidos')
      .update({ respondido_em: new Date(now).toISOString() })
      .in('status', ['feito', 'erro'])
      .is('respondido_em', null)
      .lt('created_at', iso(VELHO_MS))

    // Cut off mid-run (the call died): report it to the agent.
    await db
      .from('conectores_pedidos')
      .update({ status: 'erro', erro: 'A consulta foi interrompida.', finished_at: new Date(now).toISOString() })
      .eq('status', 'rodando')
      .lt('created_at', iso(RODANDO_MAX_MS))

    const { data: pendentes } = await db
      .from('conectores_pedidos')
      .select('id')
      .eq('status', 'pendente')
      .lt('created_at', iso(PARADO_MS))
      .order('created_at')
      .limit(4)
    for (const p of (pendentes ?? []) as { id: string }[]) {
      if (await dispararPedido(p.id, 'consultar', opts.origin)) out.iniciados++
    }

    const { data: prontos } = await db
      .from('conectores_pedidos')
      .select('id')
      .in('status', ['feito', 'erro'])
      .is('respondido_em', null)
      .lt('finished_at', iso(PARADO_MS))
      .order('created_at')
      .limit(4)
    for (const p of (prontos ?? []) as { id: string }[]) {
      if (await dispararPedido(p.id, 'responder', opts.origin)) out.respondidos++
    }
    return out
  } catch (err) {
    console.error('[conectores] sweep failed:', err)
    return null
  }
}
