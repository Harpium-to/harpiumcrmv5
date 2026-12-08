// ============================================================
// POST /api/conectores/executar { pedidoId, etapa } — one step of a
// lookup an agent asked for mid-conversation (Fase 5).
//
//   consultar  run it in the cloud browser, then start "responder"
//   responder  hand the result back to the agent, who answers
//
// Each step gets its own call (and its own minute): this answers 202 at
// once and works in `after()`. Called by the auto-reply and by the
// scheduler's safety net, with the scheduler's secret.
// ============================================================

import { after, NextResponse } from 'next/server'

import { supabaseAdmin } from '@/lib/automations/admin-client'
import { processarPedido, responderPedido } from '@/lib/conectores/executar'
import { dispararPedido } from '@/lib/conectores/pedidos'
import { resolvePublicOrigin } from '@/lib/http/base-url'

export const maxDuration = 60

export async function POST(request: Request) {
  const expected = process.env.AUTOMATION_CRON_SECRET
  if (!expected) return NextResponse.json({ error: 'agendador não configurado' }, { status: 503 })
  if (request.headers.get('x-cron-secret') !== expected) {
    return NextResponse.json({ error: 'Não autorizado' }, { status: 401 })
  }
  const body = (await request.json().catch(() => null)) as { pedidoId?: unknown; etapa?: unknown } | null
  const pedidoId = typeof body?.pedidoId === 'string' ? body.pedidoId : ''
  const etapa = body?.etapa === 'responder' ? 'responder' : 'consultar'
  if (!/^[0-9a-f-]{36}$/i.test(pedidoId)) return NextResponse.json({ error: 'pedido inválido' }, { status: 400 })

  const origin = resolvePublicOrigin(request, 'POST /api/conectores/executar')
  after(async () => {
    const admin = supabaseAdmin()
    try {
      if (etapa === 'responder') {
        await responderPedido(admin, pedidoId)
      } else if (await processarPedido(admin, pedidoId)) {
        await dispararPedido(pedidoId, 'responder', origin)
      }
    } catch (err) {
      console.error('[conectores] step failed:', err)
    }
  })
  return NextResponse.json({ ok: true }, { status: 202 })
}
