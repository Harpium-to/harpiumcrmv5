// ============================================================
// A contact's timeline (C6): what happened with the person, newest
// first — talks (one line per day), deals, appointments, tasks and
// notes. Pure: the component loads the rows and this puts them in
// order.
// ============================================================

export type TimelineKind = 'conversa' | 'negocio' | 'horario' | 'tarefa' | 'nota' | 'contato'

export interface TimelineEvent {
  key: string
  at: string
  kind: TimelineKind
  title: string
  detail?: string
  /** Shown in red (a lost deal, a missed appointment). */
  bad?: boolean
  /** Shown in green (a won deal, a done task). */
  good?: boolean
}

export interface TimelineInput {
  contact: { created_at: string; source?: string | null }
  messages: { created_at: string; sender_type: string; content_text: string | null }[]
  deals: {
    id: string
    title: string
    value?: number | string | null
    status?: string | null
    created_at: string
    closed_at?: string | null
    lost_reason?: string | null
  }[]
  appointments: { id: string; title: string | null; starts_at: string; status: string }[]
  tasks: { id: string; title: string; created_at: string; done_at: string | null }[]
  notes: { id: string; note_text: string; created_at: string }[]
}

const APPOINTMENT_STATUS: Record<string, string> = {
  pending: 'aguardando OK',
  scheduled: 'marcado',
  confirmed: 'confirmado',
  done: 'compareceu',
  no_show: 'faltou',
  cancelled: 'cancelado',
}

function money(v: number | string | null | undefined): string | undefined {
  const n = Number(v)
  if (!Number.isFinite(n) || n <= 0) return undefined
  return n.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' })
}

function cut(text: string | null | undefined, max = 90): string | undefined {
  const t = (text ?? '').replace(/\s+/g, ' ').trim()
  if (!t) return undefined
  return t.length > max ? `${t.slice(0, max - 1)}…` : t
}

/** The day, in Brazil's time, of a moment: "2026-12-04". */
export function dayKey(iso: string): string {
  return new Date(iso).toLocaleDateString('sv-SE', { timeZone: 'America/Sao_Paulo' })
}

export function buildTimeline(input: TimelineInput): TimelineEvent[] {
  const events: TimelineEvent[] = []

  // One line per day of talk: how many messages, the last one said.
  const byDay = new Map<string, TimelineInput['messages']>()
  for (const m of input.messages) {
    const k = dayKey(m.created_at)
    byDay.set(k, [...(byDay.get(k) ?? []), m])
  }
  for (const [day, list] of byDay) {
    const sorted = [...list].sort((a, b) => a.created_at.localeCompare(b.created_at))
    const last = sorted[sorted.length - 1]
    const fromCustomer = sorted.filter((m) => m.sender_type === 'customer').length
    const total = sorted.length
    const who =
      fromCustomer === total ? 'do cliente' : fromCustomer === 0 ? 'da equipe' : `${fromCustomer} do cliente`
    events.push({
      key: `conversa-${day}`,
      at: last.created_at,
      kind: 'conversa',
      title: total === 1 ? `1 mensagem ${who}` : `${total} mensagens (${who})`,
      detail: cut(last.content_text),
    })
  }

  for (const d of input.deals) {
    events.push({
      key: `negocio-${d.id}`,
      at: d.created_at,
      kind: 'negocio',
      title: `Negócio criado: ${d.title}`,
      detail: money(d.value),
    })
    if (d.closed_at && (d.status === 'won' || d.status === 'lost')) {
      events.push({
        key: `negocio-fim-${d.id}`,
        at: d.closed_at,
        kind: 'negocio',
        title: d.status === 'won' ? `Ganho: ${d.title}` : `Perdido: ${d.title}`,
        detail: d.status === 'lost' ? cut(d.lost_reason) : money(d.value),
        good: d.status === 'won',
        bad: d.status === 'lost',
      })
    }
  }

  for (const a of input.appointments) {
    events.push({
      key: `horario-${a.id}`,
      at: a.starts_at,
      kind: 'horario',
      title: a.title?.trim() ? `Horário: ${a.title.trim()}` : 'Horário marcado',
      detail: APPOINTMENT_STATUS[a.status] ?? a.status,
      bad: a.status === 'no_show' || a.status === 'cancelled',
      good: a.status === 'done',
    })
  }

  for (const t of input.tasks) {
    events.push({ key: `tarefa-${t.id}`, at: t.created_at, kind: 'tarefa', title: `Tarefa: ${t.title}` })
    if (t.done_at) {
      events.push({
        key: `tarefa-feita-${t.id}`,
        at: t.done_at,
        kind: 'tarefa',
        title: `Feita: ${t.title}`,
        good: true,
      })
    }
  }

  for (const n of input.notes) {
    events.push({ key: `nota-${n.id}`, at: n.created_at, kind: 'nota', title: 'Nota', detail: cut(n.note_text, 140) })
  }

  events.push({
    key: 'contato',
    at: input.contact.created_at,
    kind: 'contato',
    title: 'Entrou no CRM',
    detail: cut(input.contact.source) ? `Origem: ${cut(input.contact.source)}` : undefined,
  })

  return events.sort((a, b) => b.at.localeCompare(a.at) || a.key.localeCompare(b.key))
}
