import type { AutomationTriggerType } from '@/types'

export interface TriggerMeta {
  label: string
  /** Tailwind classes for the Badge pill on the list row. */
  pillClass: string
}

export const TRIGGER_META: Record<AutomationTriggerType, TriggerMeta> = {
  new_message_received: {
    label: 'Nova mensagem',
    pillClass: 'border-blue-500/30 bg-blue-500/10 text-blue-300',
  },
  first_inbound_message: {
    label: 'Primeira mensagem do contato',
    pillClass: 'border-teal-500/30 bg-teal-500/10 text-teal-300',
  },
  keyword_match: {
    label: 'Palavra-chave',
    pillClass: 'border-purple-500/30 bg-purple-500/10 text-purple-300',
  },
  new_contact_created: {
    label: 'Novo contato',
    pillClass: 'border-primary/30 bg-primary/10 text-primary',
  },
  conversation_assigned: {
    label: 'Conversa atribuída',
    pillClass: 'border-cyan-500/30 bg-cyan-500/10 text-cyan-300',
  },
  tag_added: {
    label: 'Etiqueta adicionada',
    pillClass: 'border-amber-500/30 bg-amber-500/10 text-amber-300',
  },
  time_based: {
    label: 'Por horário',
    pillClass: 'border-slate-500/30 bg-slate-500/10 text-muted-foreground',
  },
  interactive_reply: {
    label: 'Resposta de botão / lista',
    pillClass: 'border-pink-500/30 bg-pink-500/10 text-pink-300',
  },
  manual: {
    label: 'Sequência (disparo manual)',
    pillClass: 'border-emerald-500/30 bg-emerald-500/10 text-emerald-300',
  },
  lead_received: {
    label: 'Lead recebido',
    pillClass: 'border-orange-500/30 bg-orange-500/10 text-orange-300',
  },
  customer_silent: {
    label: 'Cliente sem responder',
    pillClass: 'border-rose-500/30 bg-rose-500/10 text-rose-300',
  },
  deal_stage_entered: {
    label: 'Negócio entrou na etapa',
    pillClass: 'border-indigo-500/30 bg-indigo-500/10 text-indigo-300',
  },
  deal_stuck: {
    label: 'Negócio parado',
    pillClass: 'border-indigo-500/30 bg-indigo-500/10 text-indigo-300',
  },
  deal_won: {
    label: 'Negócio ganho',
    pillClass: 'border-emerald-500/30 bg-emerald-500/10 text-emerald-300',
  },
  deal_lost: {
    label: 'Negócio perdido',
    pillClass: 'border-slate-500/30 bg-slate-500/10 text-muted-foreground',
  },
  appointment_booked: {
    label: 'Horário marcado',
    pillClass: 'border-sky-500/30 bg-sky-500/10 text-sky-300',
  },
  appointment_no_show: {
    label: 'Cliente faltou',
    pillClass: 'border-sky-500/30 bg-sky-500/10 text-sky-300',
  },
  conversation_closed: {
    label: 'Atendimento concluído',
    pillClass: 'border-cyan-500/30 bg-cyan-500/10 text-cyan-300',
  },
  date_reached: {
    label: 'Data chegou',
    pillClass: 'border-violet-500/30 bg-violet-500/10 text-violet-300',
  },
}

export function triggerMeta(t: AutomationTriggerType | string): TriggerMeta {
  return (
    TRIGGER_META[t as AutomationTriggerType] ?? {
      label: t,
      pillClass: 'border-slate-500/30 bg-slate-500/10 text-muted-foreground',
    }
  )
}

export function formatRelative(iso: string | null | undefined): string {
  if (!iso) return 'nunca'
  const then = new Date(iso).getTime()
  if (Number.isNaN(then)) return 'nunca'
  const diffSec = Math.round((Date.now() - then) / 1000)
  if (diffSec < 60) return 'agora mesmo'
  if (diffSec < 3600) return `há ${Math.floor(diffSec / 60)} min`
  if (diffSec < 86400) return `há ${Math.floor(diffSec / 3600)} h`
  if (diffSec < 2_592_000) return `há ${Math.floor(diffSec / 86400)} d`
  return new Date(iso).toLocaleDateString('pt-BR')
}
