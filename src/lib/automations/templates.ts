import type {
  AutomationStepConfig,
  AutomationStepType,
  AutomationTriggerConfig,
  AutomationTriggerType,
} from '@/types'

export type TemplateSlug =
  | 'welcome_message'
  | 'out_of_office'
  | 'lead_qualifier'
  // Receitas (docs/plano-crm-dia-a-dia.md, A2.7): the right logic built
  // in — they stop when the customer answers and wait for opening hours.
  | 'follow_up_3'
  | 'budget_no_reply'
  | 'lead_no_first_contact'
  | 'no_show_rebook'
  | 'post_sale'

export interface TemplateStepSeed {
  step_type: AutomationStepType
  step_config: AutomationStepConfig
  branch?: 'yes' | 'no' | null
  /** Index (within this seed list) of the Condition parent, if nested. */
  parent_index?: number | null
}

export interface AutomationTemplateDefinition {
  slug: TemplateSlug
  name: string
  description: string
  trigger_type: AutomationTriggerType
  trigger_config: AutomationTriggerConfig
  steps: TemplateStepSeed[]
  /** What the person still has to choose in the editor, if anything. */
  needs?: string
}

export const AUTOMATION_TEMPLATES: Record<TemplateSlug, AutomationTemplateDefinition> = {
  welcome_message: {
    slug: 'welcome_message',
    name: 'Mensagem de boas-vindas',
    description: 'Responde sozinho a quem escreve pela primeira vez, com uma saudação.',
    // first_inbound_message (added in PR #33) catches both brand-new
    // contacts AND manually-added/imported contacts on their first-ever
    // reply, which is what a user setting up a "welcome" automation
    // almost always wants. new_contact_created would miss the
    // manually-imported case.
    trigger_type: 'first_inbound_message',
    trigger_config: {},
    steps: [
      {
        step_type: 'send_message',
        step_config: {
          text: "Oi! 👋 Obrigado pelo contato. Já já a gente te responde.",
        },
      },
      {
        step_type: 'add_tag',
        step_config: { tag_id: '' },
      },
    ],
  },
  out_of_office: {
    slug: 'out_of_office',
    name: 'Fora do horário',
    description: 'Responde sozinho fora do horário para ninguém ficar sem retorno.',
    trigger_type: 'new_message_received',
    trigger_config: {},
    steps: [
      {
        step_type: 'condition',
        step_config: {
          subject: 'time_of_day',
          operand: '18:00-09:00',
        },
      },
      {
        step_type: 'send_message',
        step_config: {
          text:
            "Obrigado pela mensagem! Nossa equipe está fora do horário agora (9h às 18h) e responde logo cedo amanhã.",
        },
        parent_index: 0,
        branch: 'yes',
      },
    ],
  },
  lead_qualifier: {
    slug: 'lead_qualifier',
    name: 'Qualificação de lead',
    description: 'Faz perguntas de qualificação para filtrar os leads que chegam.',
    trigger_type: 'keyword_match',
    trigger_config: {
      keywords: ['preço', 'preco', 'orçamento', 'orcamento', 'comprar'],
      match_type: 'contains',
    },
    steps: [
      {
        step_type: 'send_message',
        step_config: {
          text:
            "Ótimo — posso te ajudar com os preços! Uma pergunta rápida: para quantas pessoas seria, mais ou menos?",
        },
      },
      {
        step_type: 'wait',
        step_config: { amount: 10, unit: 'minutes' },
      },
      {
        step_type: 'assign_conversation',
        step_config: { mode: 'round_robin' },
      },
    ],
  },
  follow_up_3: {
    slug: 'follow_up_3',
    name: 'Follow-up em 3 toques',
    description:
      'Quando o cliente para de responder, manda 3 lembretes (1, 3 e 7 dias). Para sozinho se ele responder.',
    trigger_type: 'customer_silent',
    trigger_config: {
      amount: 1,
      unit: 'days',
      only_open: true,
      stop_on_reply: true,
      send_window: 'business_hours',
    },
    steps: [
      {
        step_type: 'send_message',
        step_config: {
          text: 'Oi {{ contato.primeiro_nome }}, tudo bem? Passando para saber se ficou alguma dúvida. Estou por aqui!',
        },
      },
      { step_type: 'wait', step_config: { amount: 2, unit: 'days' } },
      {
        step_type: 'send_message',
        step_config: {
          text: 'Oi {{ contato.primeiro_nome }}! Conseguiu ver o que conversamos? Se quiser, te ajudo a decidir.',
        },
      },
      { step_type: 'wait', step_config: { amount: 4, unit: 'days' } },
      {
        step_type: 'send_message',
        step_config: {
          text: '{{ contato.primeiro_nome }}, vou parar de te chamar para não incomodar. Quando quiser retomar, é só responder aqui.',
        },
      },
    ],
  },
  budget_no_reply: {
    slug: 'budget_no_reply',
    name: 'Orçamento sem resposta',
    description:
      'Cliente com orçamento que sumiu: 2 lembretes e, se nada vier, avisa quem está atendendo.',
    trigger_type: 'customer_silent',
    trigger_config: {
      amount: 2,
      unit: 'days',
      only_open: true,
      stop_on_reply: true,
      send_window: 'business_hours',
      stage_ids: [],
    },
    needs: 'Escolha no gatilho a etapa do funil em que o orçamento fica (ou uma etiqueta).',
    steps: [
      {
        step_type: 'send_message',
        step_config: {
          text: 'Oi {{ contato.primeiro_nome }}, conseguiu dar uma olhada no orçamento? Se precisar, ajusto alguma coisa para caber melhor para você.',
        },
      },
      { step_type: 'wait', step_config: { amount: 3, unit: 'days' } },
      {
        step_type: 'send_message',
        step_config: {
          text: '{{ contato.primeiro_nome }}, o orçamento continua de pé. Quer que eu reserve para você?',
        },
      },
      { step_type: 'wait', step_config: { amount: 2, unit: 'days' } },
      {
        step_type: 'notify_member',
        step_config: {
          target: 'conversation_owner',
          text: '{{ contato.nome }} não respondeu o orçamento depois de 2 lembretes',
        },
      },
    ],
  },
  lead_no_first_contact: {
    slug: 'lead_no_first_contact',
    name: 'Lead novo sem primeiro contato',
    description:
      'Se ninguém da equipe responder um lead novo em 15 minutos, avisa e passa a conversa no rodízio.',
    trigger_type: 'lead_received',
    trigger_config: {},
    steps: [
      { step_type: 'wait', step_config: { amount: 15, unit: 'minutes' } },
      { step_type: 'condition', step_config: { subject: 'team_replied', operand: 'no' } },
      {
        step_type: 'notify_member',
        step_config: {
          target: 'conversation_owner',
          text: 'Lead novo sem resposta há 15 minutos: {{ contato.nome }}',
        },
        parent_index: 1,
        branch: 'yes',
      },
      {
        step_type: 'assign_conversation',
        step_config: { mode: 'round_robin' },
        parent_index: 1,
        branch: 'yes',
      },
    ],
  },
  no_show_rebook: {
    slug: 'no_show_rebook',
    name: 'Faltou ao horário',
    description: 'Quando o cliente falta, oferece remarcar e cria uma tarefa para alguém confirmar.',
    trigger_type: 'appointment_no_show',
    trigger_config: { send_window: 'business_hours' },
    steps: [
      {
        step_type: 'send_message',
        step_config: {
          text: 'Oi {{ contato.primeiro_nome }}, sentimos sua falta hoje! Quer remarcar? Me diga o melhor dia e horário.',
        },
      },
      {
        step_type: 'create_task',
        step_config: {
          title: 'Remarcar {{ contato.nome }} (faltou)',
          due_in_days: 1,
          assignee: 'conversation_owner',
        },
      },
    ],
  },
  post_sale: {
    slug: 'post_sale',
    name: 'Pós-venda',
    description: '3 dias depois da venda fechada, pergunta como foi a experiência.',
    trigger_type: 'deal_won',
    trigger_config: { send_window: 'business_hours' },
    steps: [
      { step_type: 'wait', step_config: { amount: 3, unit: 'days' } },
      {
        step_type: 'send_message',
        step_config: {
          text: 'Oi {{ contato.primeiro_nome }}! Passando para saber como foi sua experiência com a gente. Ficou tudo certo?',
        },
      },
    ],
  },
}

/** The recipes, in the order the screen offers them. */
export const RECIPE_ORDER: TemplateSlug[] = [
  'follow_up_3',
  'budget_no_reply',
  'lead_no_first_contact',
  'no_show_rebook',
  'post_sale',
]

/** The starters for an empty CRM. */
export const STARTER_ORDER: TemplateSlug[] = ['welcome_message', 'out_of_office', 'lead_qualifier']

/**
 * The old "Lembrete de retorno" shape: "qualquer mensagem recebida",
 * a wait, then a message. It answers 24 hours after EVERY message the
 * customer sends, even when the conversation went on. A screen warns
 * about it and offers the swap (decision 5: never changed by itself).
 */
export function isOldFollowUp(
  triggerType: string,
  topLevelSteps: { step_type: string }[],
): boolean {
  if (triggerType !== 'new_message_received') return false
  const [first, second] = topLevelSteps
  return (
    first?.step_type === 'wait' &&
    !!second &&
    ['send_message', 'send_buttons', 'send_list', 'send_template'].includes(second.step_type)
  )
}

/**
 * The swap the screen offers for the old shape: the first wait becomes
 * "Cliente sem responder" (at least 1 hour), the rest stays as it was.
 * Null when it is not the old shape.
 */
export function swapOldFollowUp<T extends { step_type: string; step_config: Record<string, unknown> }>(
  triggerType: string,
  topLevelSteps: T[],
): { trigger_config: Record<string, unknown>; steps: T[] } | null {
  if (!isOldFollowUp(triggerType, topLevelSteps)) return null
  const [wait, ...rest] = topLevelSteps
  const amount = Math.max(1, Math.round(Number(wait.step_config.amount) || 1))
  const unit = wait.step_config.unit
  const silence =
    unit === 'days'
      ? { amount: Math.min(amount, 90), unit: 'days' }
      : unit === 'hours'
        ? { amount, unit: 'hours' }
        : // Minutes (or nothing): the new trigger counts whole hours.
          { amount: Math.max(1, Math.ceil(amount / 60)), unit: 'hours' }
  return {
    trigger_config: {
      ...silence,
      only_open: true,
      stop_on_reply: true,
      send_window: 'business_hours',
    },
    steps: rest,
  }
}

export function getTemplate(slug: string): AutomationTemplateDefinition | null {
  return AUTOMATION_TEMPLATES[slug as TemplateSlug] ?? null
}
