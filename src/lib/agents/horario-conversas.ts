import { isWithinWorkingHours, type WorkSchedule } from './schedule'

// ============================================================
// When an agent answers customers (107).
//
// The working days and hours on the agent card used to pace only its
// background tasks. With `horarioConversas` they can also decide when
// it talks to customers, which is what makes a "horário comercial"
// agent plus a "plantão" agent for nights and weekends possible:
//   sempre          — any hour (the default, and the old behaviour)
//   no_horario      — only inside the working window
//   fora_do_horario — only outside it
// ============================================================

export type HorarioConversas = 'sempre' | 'no_horario' | 'fora_do_horario'

export const HORARIOS_CONVERSAS: readonly HorarioConversas[] = [
  'sempre',
  'no_horario',
  'fora_do_horario',
]

export function toHorarioConversas(v: unknown): HorarioConversas {
  return v === 'no_horario' || v === 'fora_do_horario' ? v : 'sempre'
}

/** May this agent answer a customer at `now`? */
export function atendeAgora(
  agent: WorkSchedule & { horarioConversas?: HorarioConversas },
  now: Date,
): boolean {
  const modo = agent.horarioConversas ?? 'sempre'
  if (modo === 'sempre') return true
  const dentro = isWithinWorkingHours(agent, now)
  return modo === 'no_horario' ? dentro : !dentro
}
