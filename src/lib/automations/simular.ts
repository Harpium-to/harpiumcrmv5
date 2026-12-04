import type { BusinessHours } from '@/lib/setup/hours'
import { describeStep, type NameMaps, type StepLike } from '@/lib/assistente/tools/descrever'
import { nextOpening, sendWindowOf, stopsOnReply } from './send-rules'
import { renderTemplate, type TemplateValues } from './variables'
import type { AutomationTriggerType } from '@/types'

// ============================================================
// "Simular" (A3.5): what would go out, and when, for one contact —
// pure, no sending. Waits add up; a message that would fall with the
// company closed moves to the opening (when the automation only sends
// in business hours); a condition shows both ways.
// ============================================================

export interface TimelineItem {
  /** ISO time; null for a line that only explains. */
  at: string | null
  /** 0 at the top, +1 inside each branch of a condition. */
  depth: number
  kind: 'start' | 'send' | 'action' | 'wait' | 'branch' | 'note'
  text: string
}

const SEND = new Set(['send_message', 'send_buttons', 'send_list', 'send_template'])
const MAX_ITEMS = 80

function waitMs(c: Record<string, unknown>): number {
  const amount = Math.max(0, Number(c.amount) || 0)
  const unit = c.unit === 'days' ? 86_400_000 : c.unit === 'hours' ? 3_600_000 : 60_000
  return Math.max(1_000, amount * unit)
}

export function simulateTimeline(args: {
  triggerType: AutomationTriggerType
  triggerConfig: Record<string, unknown>
  steps: StepLike[]
  start: Date
  hours: BusinessHours | null
  timeZone: string | null
  names: NameMaps
  values: TemplateValues
}): TimelineItem[] {
  const auto = { trigger_type: args.triggerType, trigger_config: args.triggerConfig }
  const businessOnly = sendWindowOf(auto as Parameters<typeof sendWindowOf>[0]) === 'business_hours'
  const items: TimelineItem[] = [{ at: args.start.toISOString(), depth: 0, kind: 'start', text: 'Começa' }]
  if (stopsOnReply(auto as Parameters<typeof stopsOnReply>[0])) {
    items.push({ at: null, depth: 0, kind: 'note', text: 'Se o cliente responder no meio, ela para ali.' })
  }

  const walk = (steps: StepLike[], from: number, depth: number): number => {
    let t = from
    for (const step of steps) {
      if (items.length >= MAX_ITEMS) break
      const c = (step.step_config ?? {}) as Record<string, unknown>
      if (step.step_type === 'wait') {
        t += waitMs(c)
        items.push({ at: new Date(t).toISOString(), depth, kind: 'wait', text: describeStep(step, args.names) })
        continue
      }
      if (step.step_type === 'condition') {
        items.push({ at: new Date(t).toISOString(), depth, kind: 'branch', text: `${describeStep(step, args.names)}?` })
        items.push({ at: null, depth: depth + 1, kind: 'note', text: 'Sim:' })
        const yesEnd = walk(step.branches?.yes ?? [], t, depth + 1)
        items.push({ at: null, depth: depth + 1, kind: 'note', text: 'Não:' })
        const noEnd = walk(step.branches?.no ?? [], t, depth + 1)
        t = Math.max(yesEnd, noEnd)
        continue
      }
      if (SEND.has(step.step_type)) {
        if (businessOnly) {
          const open = nextOpening(args.hours, args.timeZone, new Date(t))
          if (open && open.getTime() > t) {
            items.push({ at: null, depth, kind: 'note', text: 'Empresa fechada: espera abrir.' })
            t = open.getTime()
          }
        }
        const text =
          step.step_type === 'send_message'
            ? `Mensagem: "${renderTemplate(String(c.text ?? ''), args.values, { closeGaps: true })}"`
            : describeStep(step, args.names)
        items.push({ at: new Date(t).toISOString(), depth, kind: 'send', text })
        continue
      }
      items.push({ at: new Date(t).toISOString(), depth, kind: 'action', text: describeStep(step, args.names) })
    }
    return t
  }

  walk(args.steps, args.start.getTime(), 0)
  if (items.length >= MAX_ITEMS) items.push({ at: null, depth: 0, kind: 'note', text: 'E continua…' })
  return items
}
