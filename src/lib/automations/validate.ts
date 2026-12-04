import type { AutomationTriggerType } from '@/types'
import { validateInteractivePayload } from '@/lib/whatsapp/interactive'

// ------------------------------------------------------------
// Pre-flight config validation for automations about to be activated.
//
// Activating a broken automation (e.g. an add_tag step with tag_id="")
// used to succeed silently — every trigger then produced a failed log
// row with a cryptic "Adicionar etiqueta precisa do contato e da etiqueta" message, and
// users often didn't notice until reviewing logs. This module lets
// the API refuse activation with a useful 400 response instead.
//
// The rules here mirror the runtime checks in engine.ts's runStep;
// they're the same invariants, enforced one step earlier so failures
// surface at save time.
// ------------------------------------------------------------

export interface ValidationIssue {
  /** Dot-path for the UI to highlight; stable enough to build a table. */
  path: string
  message: string
}

interface StepLike {
  step_type: string
  step_config: Record<string, unknown>
  branches?: { yes?: StepLike[]; no?: StepLike[] }
}

export function validateStepsForActivation(
  steps: StepLike[],
  triggerType?: AutomationTriggerType | string,
): ValidationIssue[] {
  const issues: ValidationIssue[] = []
  if (!Array.isArray(steps) || steps.length === 0) {
    issues.push({
      path: 'steps',
      message: 'uma automação ativa precisa de pelo menos um passo',
    })
    return issues
  }
  walk(steps, '', issues)
  if (triggerType === 'manual') issues.push(...validateSequenceSteps(steps))
  return issues
}

// ------------------------------------------------------------
// Sequences: automations with the `manual` trigger, started one at a
// time on one contact — from the Chrome extension, beside the chat
// (Fase 4B, step 5, of docs/plano-extensao-chrome.md).
//
// A sequence is a straight line of messages, waits and actions: no
// conditions. And it never sends two messages back to back: between
// any two, a wait of at least SEQUENCE_MIN_GAP_MINUTES. Automatic
// sending in quick succession is what gets a QR-code number banned.
// ------------------------------------------------------------

export const SEQUENCE_MIN_GAP_MINUTES = 1

/** The steps that send something to the customer. */
export const SEND_STEP_TYPES = ['send_message', 'send_buttons', 'send_list', 'send_template']

/** A wait step's length in minutes; 0 when it isn't a valid wait. */
export function waitMinutes(config: unknown): number {
  const c = (config ?? {}) as { amount?: unknown; unit?: unknown }
  const amount = typeof c.amount === 'number' && Number.isFinite(c.amount) ? c.amount : 0
  if (amount <= 0) return 0
  const unit = c.unit === 'days' ? 1440 : c.unit === 'hours' ? 60 : c.unit === 'minutes' ? 1 : 0
  return amount * unit
}

export function validateSequenceSteps(steps: StepLike[]): ValidationIssue[] {
  const issues: ValidationIssue[] = []
  let sentBefore = false
  let gap = 0
  steps.forEach((step, i) => {
    const path = `steps[${i}]`
    if (step.step_type === 'condition') {
      issues.push({
        path,
        message: 'uma sequência não tem condições: só mensagens, esperas e ações',
      })
    } else if (step.step_type === 'wait') {
      gap += waitMinutes(step.step_config)
    } else if (SEND_STEP_TYPES.includes(step.step_type)) {
      if (sentBefore && gap < SEQUENCE_MIN_GAP_MINUTES) {
        issues.push({
          path,
          message: `entre duas mensagens de uma sequência, espere pelo menos ${SEQUENCE_MIN_GAP_MINUTES} minuto`,
        })
      }
      sentBefore = true
      gap = 0
    }
  })
  if (!sentBefore) {
    issues.push({ path: 'steps', message: 'uma sequência precisa de pelo menos uma mensagem' })
  }
  return issues
}

function walk(steps: StepLike[], prefix: string, issues: ValidationIssue[]): void {
  steps.forEach((s, i) => {
    const path = `${prefix}steps[${i}]`
    validateOne(s, path, issues)
    if (s.step_type === 'condition' && s.branches) {
      if (s.branches.yes) walk(s.branches.yes, `${path}.yes.`, issues)
      if (s.branches.no) walk(s.branches.no, `${path}.no.`, issues)
    }
  })
}

function validateOne(step: StepLike, path: string, issues: ValidationIssue[]): void {
  const c = step.step_config ?? {}
  switch (step.step_type) {
    case 'send_message': {
      if (!nonEmpty(c.text)) {
        issues.push({ path: `${path}.text`, message: 'informe o texto da mensagem' })
      }
      const fb = c.fallback_template as { template_name?: unknown } | null | undefined
      if (fb != null && (typeof fb !== 'object' || !nonEmpty(fb.template_name))) {
        issues.push({
          path: `${path}.fallback_template`,
          message: 'escolha o modelo aprovado de reserva, ou tire a opção',
        })
      }
      break
    }
    case 'send_buttons':
    case 'send_list': {
      // The whole step_config IS the interactive payload; validate it
      // against Meta's limits (same check the engine runs before send).
      const result = validateInteractivePayload(c)
      if (!result.ok) {
        issues.push({ path: `${path}.interactive`, message: result.error })
      }
      break
    }
    case 'send_template':
      if (!nonEmpty(c.template_name)) {
        issues.push({ path: `${path}.template_name`, message: 'informe o nome do modelo' })
      }
      break
    case 'add_tag':
    case 'remove_tag':
      if (!nonEmpty(c.tag_id)) {
        issues.push({ path: `${path}.tag_id`, message: 'informe a etiqueta' })
      }
      break
    case 'assign_conversation':
      if (c.mode === 'specific' && !nonEmpty(c.agent_id)) {
        issues.push({
          path: `${path}.agent_id`,
          message: 'informe o atendente quando o modo for "específico"',
        })
      }
      if (c.mode === 'team' && !nonEmpty(c.team_id)) {
        issues.push({
          path: `${path}.team_id`,
          message: 'informe o setor quando o modo for "setor"',
        })
      }
      break
    case 'update_contact_field':
      if (!nonEmpty(c.field)) {
        issues.push({ path: `${path}.field`, message: 'informe o nome do campo' })
      }
      if (c.value === undefined || c.value === null || c.value === '') {
        issues.push({ path: `${path}.value`, message: 'informe o valor do campo' })
      }
      break
    case 'create_deal':
      if (!nonEmpty(c.pipeline_id)) {
        issues.push({ path: `${path}.pipeline_id`, message: 'informe o funil' })
      }
      if (!nonEmpty(c.stage_id)) {
        issues.push({ path: `${path}.stage_id`, message: 'informe a etapa' })
      }
      if (!nonEmpty(c.title)) {
        issues.push({ path: `${path}.title`, message: 'informe o título' })
      }
      break
    case 'wait':
      if (typeof c.amount !== 'number' || !Number.isFinite(c.amount) || c.amount <= 0) {
        issues.push({ path: `${path}.amount`, message: 'o tempo de espera precisa ser maior que 0' })
      }
      if (!['minutes', 'hours', 'days'].includes(String(c.unit))) {
        issues.push({
          path: `${path}.unit`,
          message: 'a unidade de espera precisa ser minutos, horas ou dias',
        })
      }
      break
    case 'condition':
      if (!nonEmpty(c.subject)) {
        issues.push({ path: `${path}.subject`, message: 'informe o assunto da condição' })
      }
      // "Cliente respondeu?" / "Equipe respondeu?" need no value
      // (empty reads as "sim").
      if (
        !nonEmpty(c.operand) &&
        c.subject !== 'customer_replied' &&
        c.subject !== 'team_replied'
      ) {
        issues.push({ path: `${path}.operand`, message: 'informe o valor da condição' })
      }
      break
    case 'move_deal':
      if (!nonEmpty(c.pipeline_id)) {
        issues.push({ path: `${path}.pipeline_id`, message: 'informe o funil' })
      }
      if (!nonEmpty(c.stage_id)) {
        issues.push({ path: `${path}.stage_id`, message: 'informe a etapa' })
      }
      break
    case 'create_task':
      if (!nonEmpty(c.title)) {
        issues.push({ path: `${path}.title`, message: 'informe o título da tarefa' })
      }
      if (c.assignee === 'specific' && !nonEmpty(c.user_id)) {
        issues.push({ path: `${path}.user_id`, message: 'escolha quem faz a tarefa' })
      }
      if (
        c.due_in_days != null &&
        (typeof c.due_in_days !== 'number' || !Number.isFinite(c.due_in_days) || c.due_in_days < 0 || c.due_in_days > 365)
      ) {
        issues.push({ path: `${path}.due_in_days`, message: 'o prazo da tarefa vai de 0 a 365 dias' })
      }
      break
    case 'notify_member':
      if (!nonEmpty(c.text)) {
        issues.push({ path: `${path}.text`, message: 'escreva o aviso' })
      }
      if (c.target === 'specific' && !nonEmpty(c.user_id)) {
        issues.push({ path: `${path}.user_id`, message: 'escolha quem recebe o aviso' })
      }
      break
    case 'send_webhook':
      if (!nonEmpty(c.url)) {
        issues.push({ path: `${path}.url`, message: 'informe a URL do webhook' })
        break
      }
      try {
        const u = new URL(String(c.url))
        if (u.protocol !== 'http:' && u.protocol !== 'https:') {
          issues.push({
            path: `${path}.url`,
            message: 'a URL do webhook precisa usar http ou https',
          })
        }
      } catch {
        issues.push({ path: `${path}.url`, message: 'a URL do webhook não é válida' })
      }
      break
    case 'close_conversation':
      // No config required.
      break
    case 'agent_handoff': {
      // An empty role means the default (the SDR); anything else must
      // at least be a plain role id.
      const role = (step.step_config as { role?: unknown }).role
      if (role !== undefined && role !== '' && (typeof role !== 'string' || !/^[a-z_]+$/.test(role))) {
        issues.push({ path: `${path}.role`, message: 'escolha o agente que vai receber o contato' })
      }
      break
    }
    default:
      issues.push({ path, message: `tipo de passo desconhecido: ${step.step_type}` })
  }
}

export function validateTriggerForActivation(
  triggerType: AutomationTriggerType | string,
  triggerConfig: unknown,
): ValidationIssue[] {
  const issues: ValidationIssue[] = []
  const cfg = (triggerConfig ?? {}) as Record<string, unknown>

  if (triggerType === 'keyword_match') {
    const k = cfg.keywords
    if (!Array.isArray(k) || k.length === 0) {
      issues.push({ path: 'trigger.keywords', message: 'informe pelo menos uma palavra-chave' })
    } else if (k.some((v) => typeof v !== 'string' || v.trim() === '')) {
      issues.push({ path: 'trigger.keywords', message: 'as palavras-chave não podem ficar vazias' })
    }
    // A missing match_type defaults to "contains" at runtime (see
    // automations/engine.ts and flows/engine.ts, which both read
    // `match_type ?? "contains"`), so only an explicit, unrecognised
    // value is invalid here. This keeps activation validation in step
    // with the engine and with the builder's "Contains" default — an
    // automation that shows the default in the UI must not be rejected.
    if (cfg.match_type != null && cfg.match_type !== 'exact' && cfg.match_type !== 'contains') {
      issues.push({
        path: 'trigger.match_type',
        message: 'o tipo de correspondência precisa ser "exata" ou "contém"',
      })
    }
  } else if (triggerType === 'time_based') {
    // Never ran. Kept readable for the automations that have it, but
    // none can be switched on: a person would think it works.
    issues.push({
      path: 'trigger',
      message:
        'o gatilho "Baseado em tempo" não funciona: use "Data chegou", "Cliente sem responder" ou uma rotina da Harpi',
    })
  } else if (triggerType === 'customer_silent') {
    const minutes = waitMinutes(cfg)
    if (!['hours', 'days'].includes(String(cfg.unit)) || minutes < 60) {
      issues.push({ path: 'trigger.amount', message: 'o tempo sem resposta precisa ser de pelo menos 1 hora' })
    } else if (minutes > 90 * 1440) {
      issues.push({ path: 'trigger.amount', message: 'o tempo sem resposta vai até 90 dias' })
    }
    issues.push(...uuidList(cfg, 'tag_ids'), ...uuidList(cfg, 'stage_ids'))
  } else if (triggerType === 'deal_stage_entered') {
    if (!nonEmpty(cfg.stage_id)) {
      issues.push({ path: 'trigger.stage_id', message: 'escolha a etapa' })
    }
  } else if (triggerType === 'deal_stuck') {
    if (!nonEmpty(cfg.stage_id)) {
      issues.push({ path: 'trigger.stage_id', message: 'escolha a etapa' })
    }
    const minutes = waitMinutes(cfg)
    if (!['hours', 'days'].includes(String(cfg.unit)) || minutes < 60) {
      issues.push({ path: 'trigger.amount', message: 'o tempo parado precisa ser de pelo menos 1 hora' })
    }
  } else if (triggerType === 'date_reached') {
    if (cfg.source !== 'deal_won' && cfg.source !== 'contact_field') {
      issues.push({ path: 'trigger.source', message: 'escolha a data: a da venda ou a de um campo do contato' })
    }
    if (cfg.source === 'contact_field' && !nonEmpty(cfg.field_id)) {
      issues.push({ path: 'trigger.field_id', message: 'escolha o campo com a data' })
    }
    const days = cfg.days
    if (typeof days !== 'number' || !Number.isInteger(days) || days < -60 || days > 3650) {
      issues.push({ path: 'trigger.days', message: 'os dias vão de -60 (antes) a 3650 (depois)' })
    }
  } else if (triggerType === 'tag_added') {
    if (!nonEmpty(cfg.tag_id)) {
      issues.push({ path: 'trigger.tag_id', message: 'informe a etiqueta' })
    }
  } else if (triggerType === 'interactive_reply') {
    const ids = cfg.reply_ids
    if (!Array.isArray(ids) || ids.length === 0) {
      issues.push({
        path: 'trigger.reply_ids',
        message: 'informe pelo menos um ID de resposta',
      })
    } else if (ids.some((v) => typeof v !== 'string' || v.trim() === '')) {
      issues.push({
        path: 'trigger.reply_ids',
        message: 'os IDs de resposta não podem ficar vazios',
      })
    }
  } else if (triggerType === 'lead_received') {
    // Every filter is optional (none = every lead); only shapes are checked.
    const rota = cfg.rota
    if (rota != null && rota !== '' && !['A', 'B', 'C'].includes(String(rota).toUpperCase())) {
      issues.push({ path: 'trigger.rota', message: 'a rota precisa ser A, B ou C' })
    }
    for (const key of ['origens', 'etiquetas'] as const) {
      const list = cfg[key]
      if (list != null && (!Array.isArray(list) || list.some((v) => typeof v !== 'string'))) {
        issues.push({ path: `trigger.${key}`, message: `${key} precisa ser uma lista de textos` })
      }
    }
  }

  return issues
}

function nonEmpty(v: unknown): boolean {
  return typeof v === 'string' && v.trim().length > 0
}

/** An optional list of ids in a trigger config. */
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/**
 * A list of ids. Each must be a real id: the database skips anything
 * else, and a filter whose ids were all skipped would match everyone.
 */
function uuidList(cfg: Record<string, unknown>, key: string): ValidationIssue[] {
  const v = cfg[key]
  if (v == null) return []
  if (!Array.isArray(v) || v.some((x) => typeof x !== 'string' || !UUID_RE.test(x))) {
    return [{ path: `trigger.${key}`, message: `${key} precisa ser uma lista de ids válidos` }]
  }
  return []
}
