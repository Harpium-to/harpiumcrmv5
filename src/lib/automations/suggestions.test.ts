import { describe, expect, it } from 'vitest'

import {
  AGENT_ALTERNATIVE,
  SUGGESTION_ORDER,
  pickSuggestionChanges,
  suggestionDraft,
  suggestionLine,
  type StoredSuggestion,
} from './suggestions'
import { validateStepsForActivation, validateTriggerForActivation } from './validate'

const now = new Date('2026-12-03T12:00:00Z')
const daysAgo = (n: number) => new Date(now.getTime() - n * 86_400_000).toISOString()
const stored = (kind: string, status: StoredSuggestion['status'], created: number, decided?: number): StoredSuggestion => ({
  id: `${kind}-${status}-${created}`,
  kind,
  status,
  created_at: daysAgo(created),
  decided_at: decided === undefined ? null : daysAgo(decided),
})

describe('pickSuggestionChanges', () => {
  it('adds at most two new cards, in order of importance', () => {
    const c = pickSuggestionChanges({
      found: [
        { kind: 'quick_reply', amount: 9, details: { text: 'oi' } },
        { kind: 'post_sale', amount: 3, details: {} },
        { kind: 'follow_up', amount: 12, details: {} },
      ],
      stored: [],
      now,
    })
    expect(c.insert.map((s) => s.kind)).toEqual(['follow_up', 'post_sale'])
  })

  it('counts the cards of the last 7 days against the two', () => {
    const c = pickSuggestionChanges({
      found: [{ kind: 'follow_up', amount: 12, details: {} }],
      stored: [stored('welcome', 'dismissed', 2, 1), stored('no_show', 'accepted', 3, 3)],
      now,
    })
    expect(c.insert).toEqual([])
  })

  it('never brings back "Não sugerir mais", and holds "Agora não" for 30 days', () => {
    const found = [
      { kind: 'follow_up', amount: 12, details: {} },
      { kind: 'welcome', amount: 6, details: {} },
    ]
    const c = pickSuggestionChanges({
      found,
      stored: [stored('follow_up', 'never', 200, 200), stored('welcome', 'dismissed', 20, 20)],
      now,
    })
    expect(c.insert).toEqual([])
    const later = pickSuggestionChanges({
      found,
      stored: [stored('follow_up', 'never', 200, 200), stored('welcome', 'dismissed', 40, 40)],
      now,
    })
    expect(later.insert.map((s) => s.kind)).toEqual(['welcome'])
  })

  it('refreshes the number of a card on screen and drops one whose pattern is gone', () => {
    const c = pickSuggestionChanges({
      found: [{ kind: 'follow_up', amount: 20, details: {} }],
      stored: [stored('follow_up', 'new', 10), stored('no_show', 'new', 10)],
      now,
    })
    expect(c.refresh).toEqual([{ id: 'follow_up-new-10', amount: 20, details: {} }])
    expect(c.drop).toEqual(['no_show-new-10'])
    expect(c.insert).toEqual([])
  })

  it('ignores kinds it does not know', () => {
    const c = pickSuggestionChanges({ found: [{ kind: 'mystery', amount: 99, details: {} }], stored: [], now })
    expect(c.insert).toEqual([])
  })
})

describe('suggestionDraft', () => {
  it('opens an automation that can be switched on (or a quick reply)', () => {
    for (const kind of SUGGESTION_ORDER) {
      const draft = suggestionDraft(kind, {
        text: 'Oi! Já te respondo.',
        stage_id: '11111111-1111-4111-8111-111111111111',
        stage_name: 'Orçamento',
      })
      if (kind === 'quick_reply') {
        expect(draft).toBeNull()
        continue
      }
      expect(draft, kind).not.toBeNull()
      const issues = [
        ...validateTriggerForActivation(draft!.trigger_type, draft!.trigger_config),
        ...validateStepsForActivation(
          draft!.steps as unknown as { step_type: string; step_config: Record<string, unknown> }[],
          draft!.trigger_type,
        ),
      ]
      expect(issues, kind).toEqual([])
    }
  })

  it('uses the welcome the team already types', () => {
    const d = suggestionDraft('welcome', { text: 'Olá! Bem-vindo à loja.' })
    expect(d?.steps.find((s) => s.step_type === 'send_message')?.step_config).toEqual({ text: 'Olá! Bem-vindo à loja.' })
    expect(d?.steps.some((s) => s.step_type === 'add_tag')).toBe(false)
  })

  it('never shares objects with the templates', () => {
    const a = suggestionDraft('follow_up')
    const b = suggestionDraft('follow_up')
    ;(a!.trigger_config as Record<string, unknown>).amount = 99
    expect((b!.trigger_config as Record<string, unknown>).amount).not.toBe(99)
  })
})

describe('suggestionLine', () => {
  it('says the number', () => {
    expect(suggestionLine('follow_up', 23)).toContain('23 clientes')
    expect(suggestionLine('deal_stuck', 7, { stage_name: 'Proposta' })).toContain('Proposta')
  })
  it('offers an AI agent where one fits', () => {
    expect(AGENT_ALTERNATIVE.follow_up).toBe('cliente_sumido')
    expect(AGENT_ALTERNATIVE.quick_reply).toBeUndefined()
  })
})
