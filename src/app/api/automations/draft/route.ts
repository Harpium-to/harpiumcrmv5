import { NextResponse } from 'next/server'

import { requireRole, toErrorResponse, type AccountContext } from '@/lib/auth/account'
import { supabaseAdmin } from '@/lib/automations/admin-client'
import { createAutomationFromDraft } from '@/lib/automations/create-from-draft'
import { cleanQuestions, parseModelJson, pedidoSystemPrompt, type ModelAnswer } from '@/lib/automations/pedido'
import { loadAiConfig } from '@/lib/ai/config'
import { generateReply } from '@/lib/ai/generate'
import { logAiUsage } from '@/lib/ai/usage'
import { buildOverview } from '@/lib/assistente/overview'
import {
  buildDraft,
  materializeTags,
  namesWithNew,
  stripPreviewIds,
} from '@/lib/assistente/tools/automacoes'
import { describeRunOptions, describeSteps, describeTrigger, stepsSendToCustomer, type StepLike } from '@/lib/assistente/tools/descrever'
import { nameMaps } from '@/lib/assistente/tools/leitura'
import type { ToolContext } from '@/lib/assistente/types'
import type { AutomationTriggerType } from '@/types'

// ============================================================
// A3 — "Descreva o que você quer" on the Automações screen.
//
//   { texto, atual? }  → the model writes the automation; the code
//                        checks it (buildDraft, as Harpi does) and
//                        answers with it in words, plus questions.
//   { criar: proposta } → checks it again and saves it, OFF.
//
// Needs the CRM's own AI key; without one the screen shows recipes.
// ============================================================

type Row = Record<string, unknown>

export async function POST(request: Request) {
  let account: AccountContext
  try {
    account = await requireRole('agent')
  } catch (err) {
    return toErrorResponse(err)
  }
  const body = (await request.json().catch(() => null)) as Row | null
  if (!body) return NextResponse.json({ error: 'JSON inválido' }, { status: 400 })

  const admin = supabaseAdmin()
  const ctx: ToolContext = {
    db: account.supabase,
    admin,
    accountId: account.accountId,
    userId: account.userId,
    userName: '',
    role: account.role,
    viaAgency: false,
    readOnly: false,
    timezone: 'America/Sao_Paulo',
    now: new Date(),
  }

  // ---- Save ---------------------------------------------------
  if (body.criar && typeof body.criar === 'object') {
    const proposal = body.criar as ModelAnswer
    if (!proposal.gatilho?.tipo) return NextResponse.json({ error: 'Proposta sem gatilho' }, { status: 400 })
    const names = await nameMaps(ctx)
    const draft = await buildDraft(ctx, names, proposal.gatilho, proposal.passos ?? [])
    if ('error' in draft) return NextResponse.json({ error: draft.error }, { status: 422 })
    try {
      await materializeTags(ctx, draft.steps)
    } catch (err) {
      return NextResponse.json({ error: err instanceof Error ? err.message : 'falha nas etiquetas' }, { status: 500 })
    }
    const created = await createAutomationFromDraft(admin, {
      accountId: account.accountId,
      userId: account.userId,
      draft: {
        name: String(proposal.nome || 'Automação nova').slice(0, 120),
        description: proposal.descricao ? String(proposal.descricao).slice(0, 500) : null,
        trigger_type: draft.triggerType as AutomationTriggerType,
        trigger_config: draft.triggerConfig,
        steps: draft.steps,
      },
    })
    if ('error' in created) return NextResponse.json({ error: created.error }, { status: 500 })
    return NextResponse.json({ automation_id: created.automation.id }, { status: 201 })
  }

  // ---- Write --------------------------------------------------
  const texto = typeof body.texto === 'string' ? body.texto.trim() : ''
  if (!texto) return NextResponse.json({ error: 'Diga o que quer automatizar' }, { status: 400 })
  if (texto.length > 2000) return NextResponse.json({ error: 'Texto longo demais (até 2000 caracteres)' }, { status: 400 })
  const current = body.atual && typeof body.atual === 'object' ? (body.atual as ModelAnswer) : null

  const config = await loadAiConfig(admin, account.accountId, { requireActive: false })
  if (!config) {
    return NextResponse.json(
      { error: 'Este CRM ainda não tem chave de IA. Configure em Agentes › Ajustes, ou use uma receita pronta.', code: 'sem_ia' },
      { status: 409 },
    )
  }

  const [map, team] = await Promise.all([buildOverview(ctx), teamLine(ctx)])
  const system = pedidoSystemPrompt(team ? `${map}\n${team}` : map, current)
  const names = await nameMaps(ctx)

  const messages: { role: 'user' | 'assistant'; content: string }[] = [{ role: 'user', content: texto }]
  let answer: ModelAnswer | null = null
  let problem: string | null = null
  // One retry: the checker's complaint goes back to the model.
  for (let attempt = 0; attempt < 2; attempt++) {
    let text: string
    try {
      const generated = await generateReply({ config, systemPrompt: system, messages })
      void logAiUsage(admin, {
        accountId: account.accountId,
        conversationId: null,
        source: 'automation',
        provider: config.provider,
        model: config.model,
        usage: generated.usage,
      })
      text = generated.text
    } catch (err) {
      console.error('[automations/draft] AI failed:', err)
      return NextResponse.json({ error: 'A IA não respondeu agora. Tente de novo em instantes.' }, { status: 502 })
    }
    answer = parseModelJson(text)
    if (!answer) {
      problem = 'a resposta não veio no formato JSON pedido'
    } else if (!answer.gatilho?.tipo) {
      // Only questions: fine, the person answers them.
      if (cleanQuestions(answer.perguntas).length > 0) return NextResponse.json({ perguntas: cleanQuestions(answer.perguntas) })
      problem = 'faltou o gatilho'
    } else {
      const draft = await buildDraft(ctx, names, answer.gatilho, answer.passos ?? [])
      if (!('error' in draft)) {
        const shown = namesWithNew(names, draft.steps)
        const linhas = [
          describeTrigger(draft.triggerType, draft.triggerConfig, shown),
          ...describeSteps(draft.steps as StepLike[], shown),
          ...describeRunOptions(draft.triggerType, draft.triggerConfig),
        ]
        stripPreviewIds(draft.steps)
        return NextResponse.json({
          // Ids resolved (tags by name → id): what the editor applies
          // when the change comes from "Mudar com palavras".
          resolvido: {
            trigger_type: draft.triggerType,
            trigger_config: draft.triggerConfig,
            steps: draft.steps,
          },
          proposta: {
            nome: String(answer.nome || 'Automação nova').slice(0, 120),
            descricao: answer.descricao ? String(answer.descricao).slice(0, 500) : '',
            gatilho: answer.gatilho,
            passos: answer.passos ?? [],
          },
          linhas,
          perguntas: cleanQuestions(answer.perguntas),
          novas_etiquetas: draft.newTags,
          fala_com_clientes: stepsSendToCustomer(draft.steps as StepLike[]),
        })
      }
      problem = draft.error
    }
    messages.push({ role: 'assistant', content: text })
    messages.push({
      role: 'user',
      content: `O CRM recusou: ${problem}. Corrija e mande o JSON completo de novo, usando só ids do MAPA.`,
    })
  }

  // Two tries and still wrong: say what, and let the person rephrase.
  const questions = answer ? cleanQuestions(answer.perguntas) : []
  return NextResponse.json(
    {
      error: `Não consegui montar essa automação: ${problem ?? 'resposta inválida'}.`,
      perguntas: questions,
    },
    { status: 422 },
  )
}

/** "Equipe: Ana [id], Bruno [id]" — ids for "avisar" and "tarefa para". */
async function teamLine(ctx: ToolContext): Promise<string | null> {
  const { data: members } = await ctx.db.from('account_members').select('user_id').eq('account_id', ctx.accountId).limit(60)
  const ids = ((members ?? []) as Row[]).map((m) => String(m.user_id))
  if (ids.length === 0) return null
  const { data: profiles } = await ctx.admin.from('profiles').select('user_id, full_name').in('user_id', ids)
  const byId = new Map(((profiles ?? []) as Row[]).map((p) => [String(p.user_id), String(p.full_name ?? '').trim()]))
  return `Equipe (pessoa [id]): ${ids.map((id) => `${byId.get(id) || 'sem nome'} [${id}]`).join(', ')}.`
}

