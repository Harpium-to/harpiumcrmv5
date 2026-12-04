import { AUTOMATION_TEMPLATES, type AutomationTemplateDefinition } from './templates'

// ============================================================
// The suggestion kinds (A4, docs/plano-crm-dia-a-dia.md): what each
// finding says and which automation it opens. Pure and client-safe —
// the card on the screen, the cron's scan, Harpi and Radar all read
// it. The scan itself is suggestions.ts.
// ============================================================

export type SuggestionKind =
  | 'follow_up'
  | 'quick_reply'
  | 'welcome'
  | 'out_of_office'
  | 'lead_first_contact'
  | 'deal_stuck'
  | 'no_show'
  | 'post_sale'

/** When two findings compete for the week's slots, the first wins. */
export const SUGGESTION_ORDER: SuggestionKind[] = [
  'follow_up',
  'lead_first_contact',
  'deal_stuck',
  'no_show',
  'out_of_office',
  'post_sale',
  'welcome',
  'quick_reply',
]

export function isSuggestionKind(k: unknown): k is SuggestionKind {
  return typeof k === 'string' && (SUGGESTION_ORDER as string[]).includes(k)
}

/** New cards a CRM may get in 7 days. */
export const NEW_PER_WEEK = 2
/** How long "Agora não" (or an accepted card) keeps a kind away. */
export const HOLD_DAYS = 30
/** How often each CRM is looked at. */
export const SCAN_EVERY_DAYS = 7

type Details = Record<string, unknown>

/**
 * The finding in one sentence, for Harpi and Radar (Portuguese, like
 * both of them). The screen has its own, translated, texts.
 */
export function suggestionLine(kind: SuggestionKind, amount: number, details: Details = {}): string {
  switch (kind) {
    case 'follow_up':
      return `${amount} clientes ficaram sem responder depois da nossa última mensagem nos últimos 30 dias. Um follow-up automático chamaria cada um de novo.`
    case 'quick_reply':
      return `A mesma mensagem foi digitada à mão ${amount} vezes nos últimos 30 dias. Ela pode virar uma resposta rápida.`
    case 'welcome':
      return `${amount} conversas novas receberam a mesma primeira resposta, digitada à mão. Uma mensagem de boas-vindas faria isso sozinha.`
    case 'out_of_office':
      return `${amount} mensagens chegaram com a empresa fechada e esperaram horas pela resposta. Uma resposta fora do horário avisaria o cliente na hora.`
    case 'lead_first_contact':
      return `${amount} pessoas novas esperaram mais de 1 hora pelo primeiro contato. Uma automação pode avisar a equipe e passar a conversa no rodízio.`
    case 'deal_stuck': {
      const stage = typeof details.stage_name === 'string' ? details.stage_name : 'uma etapa'
      return `${amount} negócios estão parados há mais de 14 dias em ${stage}. Uma automação pode avisar quem cuida deles.`
    }
    case 'no_show':
      return `${amount} clientes faltaram ao horário marcado e ninguém remarcou. Uma automação oferece remarcar.`
    case 'post_sale':
      return `${amount} vendas fechadas não tiveram nenhum contato depois. Uma mensagem de pós-venda pergunta como foi.`
  }
}

/**
 * Kinds where an AI agent could do the same job, writing each message
 * itself (decision 2: the card offers both). The value is the agents'
 * round that fits (rondas-catalogo.ts).
 */
export const AGENT_ALTERNATIVE: Partial<Record<SuggestionKind, string>> = {
  follow_up: 'cliente_sumido',
  lead_first_contact: 'lead_sem_contato',
  deal_stuck: 'orcamento_parado',
  no_show: 'falta_na_agenda',
  post_sale: 'pos_venda',
}

/**
 * The automation a card opens, born off. Null for quick_reply: that
 * one becomes a quick reply, not an automation.
 */
export type SuggestionDraft = Omit<AutomationTemplateDefinition, 'slug'>

export function suggestionDraft(kind: SuggestionKind, details: Details = {}): SuggestionDraft | null {
  const copy = (t: AutomationTemplateDefinition): SuggestionDraft => {
    const c = JSON.parse(JSON.stringify(t)) as Partial<AutomationTemplateDefinition>
    delete c.slug
    return c as SuggestionDraft
  }
  switch (kind) {
    case 'quick_reply':
      return null
    case 'follow_up':
      return copy(AUTOMATION_TEMPLATES.follow_up_3)
    case 'out_of_office':
      return copy(AUTOMATION_TEMPLATES.out_of_office)
    case 'lead_first_contact':
      return copy(AUTOMATION_TEMPLATES.lead_no_first_contact)
    case 'no_show':
      return copy(AUTOMATION_TEMPLATES.no_show_rebook)
    case 'post_sale':
      return copy(AUTOMATION_TEMPLATES.post_sale)
    case 'welcome': {
      const t = copy(AUTOMATION_TEMPLATES.welcome_message)
      const text = typeof details.text === 'string' ? details.text.trim() : ''
      // The answer the team already types, word for word; the tag step
      // of the starter needs a tag picked, so it stays out.
      t.steps = t.steps.filter((s) => s.step_type !== 'add_tag')
      if (text) {
        const first = t.steps.find((s) => s.step_type === 'send_message')
        if (first) first.step_config = { text }
      }
      return t
    }
    case 'deal_stuck': {
      const stageId = typeof details.stage_id === 'string' ? details.stage_id : ''
      const stage = typeof details.stage_name === 'string' ? details.stage_name : 'a etapa'
      return {
        name: `Negócio parado em ${stage}`.slice(0, 120),
        description: 'Avisa quem cuida do negócio e cria uma tarefa quando ele fica 14 dias parado na mesma etapa.',
        trigger_type: 'deal_stuck',
        trigger_config: { stage_id: stageId, amount: 14, unit: 'days' },
        steps: [
          {
            step_type: 'notify_member',
            step_config: {
              target: 'conversation_owner',
              text: `O negócio de {{ contato.nome }} está parado há 14 dias em ${stage}`.slice(0, 500),
            },
          },
          {
            step_type: 'create_task',
            step_config: {
              title: 'Retomar o negócio de {{ contato.nome }}',
              due_in_days: 0,
              assignee: 'conversation_owner',
            },
          },
        ],
      }
    }
  }
}
