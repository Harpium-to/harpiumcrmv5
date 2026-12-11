import { describe, it, expect } from 'vitest'
import { normalizeGoals, normalizeKeywords, parseAgentPayload, parseSites } from './payload'

describe('normalizeKeywords', () => {
  it('splits a comma-separated string and trims each entry', () => {
    expect(normalizeKeywords('preço, comprar ,  valor ')).toEqual([
      'preço',
      'comprar',
      'valor',
    ])
  })

  it('accepts an array unchanged', () => {
    expect(normalizeKeywords(['boleto', 'fatura'])).toEqual(['boleto', 'fatura'])
  })

  it('deduplicates on the folded form, keeping the first spelling', () => {
    expect(normalizeKeywords('Preço, preco, PREÇO')).toEqual(['Preço'])
  })

  it('drops empties and non-strings', () => {
    expect(normalizeKeywords([' ', 'ok', 42, null])).toEqual(['ok'])
    expect(normalizeKeywords('a,,,b')).toEqual(['a', 'b'])
  })

  it('returns an empty list for anything else', () => {
    expect(normalizeKeywords(undefined)).toEqual([])
    expect(normalizeKeywords({})).toEqual([])
  })
})

describe('parseAgentPayload', () => {
  it('requires a name and a prompt on create', () => {
    expect(parseAgentPayload({ system_prompt: 'x' }, { partial: false })).toHaveProperty(
      'error',
    )
    expect(parseAgentPayload({ name: 'Vendas' }, { partial: false })).toHaveProperty(
      'error',
    )
  })

  it('allows a single field on update', () => {
    const result = parseAgentPayload({ is_active: true }, { partial: true })
    expect(result).toEqual({ values: { is_active: true } })
  })

  it('stores an empty model as null so inheritance stays a null check', () => {
    const result = parseAgentPayload({ model: '   ' }, { partial: true })
    expect(result).toEqual({ values: { model: null } })
  })

  it('clamps priority and the reply cap into their column ranges', () => {
    expect(
      parseAgentPayload(
        { priority: 9999, max_replies_per_conversation: 0 },
        { partial: true },
      ),
    ).toEqual({ values: { priority: 100, max_replies_per_conversation: 1 } })
  })

  it('ignores absent fields rather than defaulting them', () => {
    // A PATCH that only toggles the switch must not silently reset
    // keywords or priority to their defaults.
    const result = parseAgentPayload({ is_active: false }, { partial: true })
    expect(result).toEqual({ values: { is_active: false } })
  })

  it('rejects a non-object body', () => {
    expect(parseAgentPayload(null, { partial: true })).toHaveProperty('error')
    expect(parseAgentPayload('nope', { partial: true })).toHaveProperty('error')
  })
})

describe('normalizeGoals', () => {
  it('keeps positive integer targets', () => {
    expect(normalizeGoals({ leads_per_day: 20, closes_per_month: 10 })).toEqual({
      leads_per_day: 20,
      closes_per_month: 10,
    })
  })

  it('drops a target of zero', () => {
    // Zero is the absence of a target, not a target of none — and
    // typing 0 in the form is how an operator clears one.
    expect(normalizeGoals({ leads_per_day: 0, closes_per_month: 3 })).toEqual({
      closes_per_month: 3,
    })
  })

  it('drops negative and unparseable values', () => {
    expect(normalizeGoals({ a: -5, b: 'muitos', c: null, d: 2 })).toEqual({ d: 2 })
  })

  it('rounds a fractional target', () => {
    expect(normalizeGoals({ leads_per_day: 7.6 })).toEqual({ leads_per_day: 8 })
  })

  it('ignores anything that is not an object of numbers', () => {
    expect(normalizeGoals(null)).toEqual({})
    expect(normalizeGoals([1, 2])).toEqual({})
    expect(normalizeGoals('leads')).toEqual({})
  })

  it('goes through parseAgentPayload on both create and patch', () => {
    expect(
      parseAgentPayload({ goals: { leads_per_day: 5, bogus: 0 } }, { partial: true }),
    ).toEqual({ values: { goals: { leads_per_day: 5 } } })
  })
})

describe('the agent decides (101)', () => {
  it('reads what it does with "ok" and the follow-up hours', () => {
    const r = parseAgentPayload({ quando_nada_a_responder: 'reagir', retomar_horas: 48 }, { partial: true })
    expect(r).toEqual({ values: { quando_nada_a_responder: 'reagir', retomar_horas: 23 } })
  })

  it('refuses an unknown choice', () => {
    expect(parseAgentPayload({ quando_nada_a_responder: 'gritar' }, { partial: true })).toHaveProperty('error')
  })

  it('turns the follow-up off with null', () => {
    expect(parseAgentPayload({ retomar_horas: null }, { partial: true })).toEqual({
      values: { retomar_horas: null },
    })
  })
})

describe('parseSites', () => {
  it('keeps the domain of each address', () => {
    expect(parseSites('https://www.Clinica.com.br/contato\nagenda.exemplo.com, clinica.com.br')).toEqual([
      'clinica.com.br',
      'agenda.exemplo.com',
    ])
  })

  it('refuses something that is not a domain', () => {
    expect(parseSites(['clinica'])).toBeNull()
    expect(parseSites(42)).toBeNull()
  })

  it('an empty list means any site', () => {
    expect(parseSites('')).toEqual([])
  })
})

describe('mais de um horário (108)', () => {
  it('aceita e normaliza os horários a mais', () => {
    const r = parseAgentPayload({ faixas_extras: [{ dias: [1, 2], inicio: '16:00', fim: '20:00' }] }, { partial: true })
    expect('values' in r && r.values.faixas_extras).toEqual([{ dias: [1, 2], inicio: '16:00', fim: '20:00' }])
  })

  it('recusa um horário sem dia ou com hora inválida', () => {
    expect(parseAgentPayload({ faixas_extras: [{ dias: [], inicio: '16:00', fim: '20:00' }] }, { partial: true })).toHaveProperty('error')
    expect(parseAgentPayload({ faixas_extras: [{ dias: [1], inicio: '25:00', fim: '20:00' }] }, { partial: true })).toHaveProperty('error')
    expect(parseAgentPayload({ faixas_extras: 'x' }, { partial: true })).toHaveProperty('error')
  })
})
