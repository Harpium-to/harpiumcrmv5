import { triggerMeta } from '@/lib/automations/trigger-meta'

// ============================================================
// An automation in words — for the confirmation card and for the
// model reading an existing one. Pure: ids are turned into names
// through the maps the caller passes, and anything unknown is shown
// as is rather than guessed.
// ============================================================

export interface NameMaps {
  tags: Map<string, string>
  stages: Map<string, string>
  pipelines: Map<string, string>
  members?: Map<string, string>
  /** Setores (077), by id. */
  teams?: Map<string, string>
  /** Stage id → its funnel's id (fills a missing pipeline_id). */
  stagePipeline?: Map<string, string>
  calendars?: Map<string, string>
  /** Custom fields, by id. */
  fields?: Map<string, string>
}

type Row = Record<string, unknown>

export interface StepLike {
  step_type: string
  step_config?: Row
  branches?: { yes?: StepLike[]; no?: StepLike[] }
}

const UNIT: Record<string, [string, string]> = {
  minutes: ['minuto', 'minutos'],
  hours: ['hora', 'horas'],
  days: ['dia', 'dias'],
}

function quote(text: unknown, max = 90): string {
  const s = String(text ?? '').replace(/\s+/g, ' ').trim()
  return `"${s.length > max ? `${s.slice(0, max - 1)}…` : s}"`
}

export function describeTrigger(type: string, config: Row, names: NameMaps): string {
  switch (type) {
    case 'new_message_received':
      return 'Quando chegar qualquer mensagem de um cliente'
    case 'first_inbound_message':
      return 'Quando um contato mandar a primeira mensagem'
    case 'keyword_match': {
      const words = Array.isArray(config.keywords) ? (config.keywords as string[]) : []
      const mode = config.match_type === 'exact' ? 'for exatamente' : 'contiver'
      return `Quando a mensagem ${mode}: ${words.map((w) => quote(w, 30)).join(', ') || '(sem palavras)'}`
    }
    case 'new_contact_created':
      return 'Quando um contato novo for criado'
    case 'conversation_assigned':
      return 'Quando uma conversa for atribuída a alguém'
    case 'tag_added':
      return `Quando a etiqueta ${quote(names.tags.get(String(config.tag_id)) ?? config.tag_id)} for adicionada`
    case 'interactive_reply': {
      const ids = Array.isArray(config.reply_ids) ? (config.reply_ids as string[]) : []
      return `Quando o cliente tocar no botão/lista: ${ids.join(', ')}`
    }
    case 'manual':
      return 'Sequência: começa quando alguém inicia num contato (pela extensão ou pelo Harpi)'
    case 'lead_received': {
      const parts: string[] = []
      const origins = Array.isArray(config.origens) ? (config.origens as string[]) : []
      const tags = Array.isArray(config.etiquetas) ? (config.etiquetas as string[]) : []
      if (origins.length) parts.push(`com origem ${origins.map((o) => quote(o, 40)).join(' ou ')}`)
      if (tags.length) parts.push(`com a etiqueta ${tags.map((t) => quote(t, 30)).join(' ou ')}`)
      if (config.rota) parts.push(`pela rota ${quote(config.rota, 40)}`)
      return `Quando chegar um lead${parts.length ? ` ${parts.join(', ')}` : ' (de qualquer origem)'}`
    }
    case 'time_based':
      return `Por horário (${String(config.schedule ?? '?')}) — gatilho desativado, nunca funcionou`
    case 'customer_silent': {
      const amount = Number(config.amount) || 0
      const [one, many] = UNIT[String(config.unit)] ?? ['?', '?']
      const parts: string[] = []
      if (config.only_open !== false) parts.push('só em conversas abertas')
      const tagIds = Array.isArray(config.tag_ids) ? (config.tag_ids as string[]) : []
      if (tagIds.length) {
        parts.push(`com a etiqueta ${tagIds.map((id) => quote(names.tags.get(id) ?? id, 30)).join(' ou ')}`)
      }
      const stageIds = Array.isArray(config.stage_ids) ? (config.stage_ids as string[]) : []
      if (stageIds.length) {
        parts.push(`com negócio aberto em ${stageIds.map((id) => names.stages.get(id) ?? 'etapa ?').join(' ou ')}`)
      }
      return `Quando o cliente ficar ${amount} ${amount === 1 ? one : many} sem responder à nossa última mensagem${parts.length ? ` (${parts.join(', ')})` : ''}`
    }
    case 'deal_stage_entered':
      return `Quando um negócio entrar na etapa ${names.stages.get(String(config.stage_id)) ?? '?'}`
    case 'deal_stuck': {
      const amount = Number(config.amount) || 0
      const [one, many] = UNIT[String(config.unit)] ?? ['?', '?']
      return `Quando um negócio ficar ${amount} ${amount === 1 ? one : many} parado em ${names.stages.get(String(config.stage_id)) ?? 'etapa ?'}`
    }
    case 'deal_won':
    case 'deal_lost': {
      const what = type === 'deal_won' ? 'ganho' : 'perdido'
      const pipeline = config.pipeline_id ? names.pipelines.get(String(config.pipeline_id)) : null
      return `Quando um negócio for ${what}${pipeline ? ` no funil ${quote(pipeline, 40)}` : ''}`
    }
    case 'appointment_booked':
    case 'appointment_no_show': {
      const cal = config.calendar_id ? names.calendars?.get(String(config.calendar_id)) ?? 'escolhida' : null
      const where = cal ? ` na agenda ${quote(cal, 40)}` : ''
      return type === 'appointment_booked'
        ? `Quando um horário for marcado${where}`
        : `Quando o cliente faltar a um horário${where}`
    }
    case 'conversation_closed':
      return 'Quando uma conversa for fechada (atendimento concluído)'
    case 'date_reached': {
      const days = Number(config.days) || 0
      const when = days === 0 ? 'No dia' : days > 0 ? `${days} dia(s) depois` : `${-days} dia(s) antes`
      if (config.source === 'contact_field') {
        const field = names.fields?.get(String(config.field_id)) ?? 'escolhido'
        return `${when} da data do campo ${quote(field, 40)}${config.yearly === true ? ', todo ano' : ''}`
      }
      return `${when} da venda (negócio ganho)`
    }
    default:
      return triggerMeta(type).label
  }
}

/** How the run behaves: "Para se…", "Só no horário…". */
export function describeRunOptions(type: string, config: Row): string[] {
  const out: string[] = []
  const stop = typeof config.stop_on_reply === 'boolean' ? config.stop_on_reply : type === 'customer_silent'
  if (stop) out.push('Para sozinha se o cliente responder.')
  const selfStarting = ['customer_silent', 'deal_stuck', 'date_reached'].includes(type)
  const window = config.send_window === 'any' || config.send_window === 'business_hours'
    ? config.send_window
    : selfStarting
      ? 'business_hours'
      : 'any'
  if (window === 'business_hours') out.push('Mensagens só no horário de atendimento.')
  return out
}

export function describeStep(step: StepLike, names: NameMaps): string {
  const c = (step.step_config ?? {}) as Row
  switch (step.step_type) {
    case 'send_message': {
      const fb = (c.fallback_template ?? null) as Row | null
      const tail = fb?.template_name ? ` (fora da janela de 24h, o modelo ${quote(fb.template_name, 40)})` : ''
      return `Enviar mensagem: ${quote(c.text)}${tail}`
    }
    case 'send_buttons':
      return `Enviar mensagem com botões: ${quote(c.body ?? c.text)}`
    case 'send_list':
      return `Enviar mensagem com lista: ${quote(c.body ?? c.text)}`
    case 'send_template':
      return `Enviar o modelo aprovado ${quote(c.template_name, 60)}`
    case 'add_tag':
      return `Adicionar a etiqueta ${quote(names.tags.get(String(c.tag_id)) ?? c.tag_id, 40)}`
    case 'remove_tag':
      return `Tirar a etiqueta ${quote(names.tags.get(String(c.tag_id)) ?? c.tag_id, 40)}`
    case 'assign_conversation':
      return c.mode === 'specific'
        ? `Atribuir a conversa a ${names.members?.get(String(c.agent_id)) ?? 'uma pessoa específica'}`
        : c.mode === 'team'
          ? `Passar a conversa para o setor ${quote(names.teams?.get(String(c.team_id)) ?? 'escolhido', 40)}`
          : 'Atribuir a conversa em rodízio entre a equipe'
    case 'update_contact_field':
      return `Mudar o campo ${quote(c.field, 40)} para ${quote(c.value, 40)}`
    case 'create_deal': {
      const stage = names.stages.get(String(c.stage_id)) ?? 'etapa ?'
      const value = typeof c.value === 'number' && c.value > 0 ? `, valor ${c.value}` : ''
      return `Criar negócio ${quote(c.title, 50)} em ${stage}${value}`
    }
    case 'wait': {
      const amount = Number(c.amount) || 0
      const [one, many] = UNIT[String(c.unit)] ?? ['?', '?']
      return `Esperar ${amount} ${amount === 1 ? one : many}`
    }
    case 'condition': {
      const subject = String(c.subject)
      if (subject === 'tag_presence') {
        return `Se o contato tem a etiqueta ${quote(names.tags.get(String(c.operand)) ?? c.operand, 40)}`
      }
      if (subject === 'contact_field') return `Se o campo ${quote(c.operand, 30)} for ${quote(c.value, 30)}`
      if (subject === 'message_content') return `Se a mensagem contém ${quote(c.value, 40)}`
      if (subject === 'time_of_day') return `Se for entre ${String(c.operand ?? '?')}`
      if (subject === 'business_hours') {
        return c.operand === 'open'
          ? 'Se for dentro do horário de atendimento'
          : 'Se for fora do horário de atendimento'
      }
      if (subject === 'customer_replied') {
        return c.operand === 'no' ? 'Se o cliente não respondeu' : 'Se o cliente respondeu'
      }
      if (subject === 'team_replied') {
        return c.operand === 'no' ? 'Se ninguém da equipe respondeu' : 'Se alguém da equipe respondeu'
      }
      return `Se ${subject}`
    }
    case 'send_webhook':
      return `Avisar um sistema externo (webhook): ${String(c.url ?? '?')}`
    case 'close_conversation':
      return 'Fechar a conversa'
    case 'agent_handoff':
      return `Passar o contato ao agente de IA (${String(c.role ?? 'sdr')})`
    case 'move_deal':
      return `Mover o negócio para ${names.stages.get(String(c.stage_id)) ?? 'etapa ?'}`
    case 'create_task': {
      const who =
        c.assignee === 'specific'
          ? names.members?.get(String(c.user_id)) ?? 'uma pessoa específica'
          : 'quem atende a conversa'
      const days = Number(c.due_in_days ?? 0)
      const due = days === 0 ? 'para hoje' : `prazo de ${days} dia(s)`
      return `Criar a tarefa ${quote(c.title, 60)} para ${who}, ${due}`
    }
    case 'notify_member': {
      const who =
        c.target === 'specific'
          ? names.members?.get(String(c.user_id)) ?? 'uma pessoa específica'
          : c.target === 'admins'
            ? 'os administradores'
            : 'quem atende a conversa'
      return `Avisar ${who}: ${quote(c.text, 70)}`
    }
    default:
      return step.step_type
  }
}

/** Numbered lines, with the yes/no branches of a condition indented. */
export function describeSteps(steps: StepLike[], names: NameMaps, prefix = ''): string[] {
  const out: string[] = []
  steps.forEach((step, i) => {
    const label = `${prefix}${i + 1}`
    out.push(`${label}. ${describeStep(step, names)}`)
    if (step.step_type === 'condition') {
      const yes = step.branches?.yes ?? []
      const no = step.branches?.no ?? []
      if (yes.length) {
        out.push(`${label}.sim →`)
        out.push(...describeSteps(yes, names, `${label}.s`).map((l) => `   ${l}`))
      }
      if (no.length) {
        out.push(`${label}.não →`)
        out.push(...describeSteps(no, names, `${label}.n`).map((l) => `   ${l}`))
      }
    }
  })
  return out
}

/** Does any step (in any branch) talk to the customer? */
export function stepsSendToCustomer(steps: StepLike[]): boolean {
  return steps.some(
    (s) =>
      ['send_message', 'send_buttons', 'send_list', 'send_template', 'agent_handoff'].includes(s.step_type) ||
      stepsSendToCustomer(s.branches?.yes ?? []) ||
      stepsSendToCustomer(s.branches?.no ?? []),
  )
}
