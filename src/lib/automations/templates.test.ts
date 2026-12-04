import { describe, expect, it } from 'vitest'

import { AUTOMATION_TEMPLATES, RECIPE_ORDER, STARTER_ORDER, isOldFollowUp, swapOldFollowUp } from './templates'
import { validateStepsForActivation, validateTriggerForActivation } from './validate'

describe('recipes', () => {
  it('lists every template once', () => {
    const all = [...RECIPE_ORDER, ...STARTER_ORDER]
    expect(new Set(all).size).toBe(all.length)
    expect(all.sort()).toEqual(Object.keys(AUTOMATION_TEMPLATES).sort())
  })

  it('can be switched on as they come, unless they say what is missing', () => {
    for (const slug of RECIPE_ORDER) {
      const t = AUTOMATION_TEMPLATES[slug]
      const issues = [
        ...validateTriggerForActivation(t.trigger_type, t.trigger_config),
        ...validateStepsForActivation(
          t.steps as unknown as { step_type: string; step_config: Record<string, unknown> }[],
          t.trigger_type,
        ),
      ]
      if (t.needs) continue
      expect(issues, slug).toEqual([])
    }
  })

  it('the follow-up stops on reply and waits for opening hours', () => {
    const f = AUTOMATION_TEMPLATES.follow_up_3
    expect(f.trigger_type).toBe('customer_silent')
    expect(f.trigger_config).toMatchObject({ stop_on_reply: true, send_window: 'business_hours' })
    expect(f.steps.filter((s) => s.step_type === 'send_message')).toHaveLength(3)
  })
})

describe('the old "Lembrete de retorno"', () => {
  const old = [
    { step_type: 'wait', step_config: { amount: 24, unit: 'hours' } },
    { step_type: 'send_message', step_config: { text: 'E aí?' } },
  ]

  it('is recognised', () => {
    expect(isOldFollowUp('new_message_received', old)).toBe(true)
    expect(isOldFollowUp('keyword_match', old)).toBe(false)
    expect(isOldFollowUp('new_message_received', old.slice(1))).toBe(false)
  })

  it('swaps into the silence trigger with the same wait and messages', () => {
    const swap = swapOldFollowUp('new_message_received', old)
    expect(swap?.trigger_config).toMatchObject({ amount: 24, unit: 'hours', stop_on_reply: true, only_open: true })
    expect(swap?.steps).toEqual([old[1]])
  })

  it('turns minutes into whole hours (at least one)', () => {
    const swap = swapOldFollowUp('new_message_received', [
      { step_type: 'wait', step_config: { amount: 30, unit: 'minutes' } },
      old[1],
    ])
    expect(swap?.trigger_config).toMatchObject({ amount: 1, unit: 'hours' })
  })

  it('is null for anything else', () => {
    expect(swapOldFollowUp('lead_received', old)).toBeNull()
  })
})
