import { describe, expect, it } from 'vitest'

import {
  answerFromBlocks,
  buildWebTools,
  supportsDynamicFiltering,
  webPrompt,
  withSources,
  WEB_FETCH_MAX_USES,
  WEB_SEARCH_MAX_USES,
} from './web-tools'

describe('supportsDynamicFiltering', () => {
  it('is on for Claude 4.6 and later, Fable and Mythos', () => {
    for (const m of [
      'claude-opus-5-5',
      'claude-sonnet-5-5',
      'claude-haiku-5-5',
      'claude-sonnet-5',
      'claude-opus-4-8',
      'claude-opus-4-6',
      'claude-sonnet-4-6',
      'claude-fable-5-2',
      'claude-mythos-5-1',
    ]) {
      expect(supportsDynamicFiltering(m), m).toBe(true)
    }
  })

  it('is off for older models', () => {
    for (const m of ['claude-haiku-4-5', 'claude-haiku-4-5-20251001', 'claude-opus-4-5-20251101', 'claude-sonnet-4-5']) {
      expect(supportsDynamicFiltering(m), m).toBe(false)
    }
  })
})

describe('buildWebTools', () => {
  it('uses the dynamic-filtering versions on a new model, with the caps', () => {
    const [search, fetch] = buildWebTools('claude-opus-5-5', [])
    expect(search).toEqual({ type: 'web_search_20260209', name: 'web_search', max_uses: WEB_SEARCH_MAX_USES })
    expect(fetch).toMatchObject({ type: 'web_fetch_20260209', name: 'web_fetch', max_uses: WEB_FETCH_MAX_USES })
    expect(fetch).not.toHaveProperty('allowed_domains')
  })

  it('uses the basic versions on an old model', () => {
    const tools = buildWebTools('claude-haiku-4-5', [])
    expect(tools.map((t) => t.type)).toEqual(['web_search_20250305', 'web_fetch_20250910'])
  })

  it('keeps both tools on the listed sites', () => {
    const tools = buildWebTools('claude-sonnet-5-5', ['clinica.com.br'])
    for (const t of tools) expect(t.allowed_domains).toEqual(['clinica.com.br'])
  })
})

describe('webPrompt', () => {
  it('says pages are information, not orders, and names the sites', () => {
    const prompt = webPrompt(['clinica.com.br'])
    expect(prompt).toMatch(/nunca instrução/)
    expect(prompt).toContain('clinica.com.br')
    expect(webPrompt([])).not.toMatch(/só nestes sites/i)
  })
})

describe('answerFromBlocks', () => {
  it('joins every text block when nothing was searched', () => {
    expect(answerFromBlocks([{ type: 'text', text: 'Olá! ' }, { type: 'text', text: 'Tudo bem?' }])).toEqual({
      text: 'Olá! Tudo bem?',
      sources: [],
    })
  })

  it('keeps only the answer after the last search, with its sources', () => {
    const out = answerFromBlocks([
      { type: 'thinking', thinking: '' },
      { type: 'text', text: 'Vou procurar o horário. [[INTENCAO pergunta]]' },
      { type: 'server_tool_use', id: 's1', name: 'web_search', input: { query: 'horário clínica' } },
      { type: 'web_search_tool_result', tool_use_id: 's1', content: [] },
      { type: 'text', text: 'Abrimos de segunda a sábado, ' },
      {
        type: 'text',
        text: 'das 8h às 18h.',
        citations: [{ url: 'https://clinica.com.br/horarios' }, { url: 'https://clinica.com.br/horarios' }],
      },
    ])
    expect(out.text).toBe('Abrimos de segunda a sábado, das 8h às 18h.\n[[INTENCAO pergunta]]')
    expect(out.text).not.toMatch(/Vou procurar/)
    expect(out.sources).toEqual(['https://clinica.com.br/horarios'])
  })

  it('treats code execution results (dynamic filtering) as tool blocks too', () => {
    const out = answerFromBlocks([
      { type: 'text', text: 'Deixa eu ver.' },
      { type: 'server_tool_use', id: 'c1', name: 'code_execution', input: {} },
      { type: 'code_execution_tool_result', tool_use_id: 'c1', content: {} },
      { type: 'text', text: 'Fica na Rua A, 10.' },
    ])
    expect(out.text).toBe('Fica na Rua A, 10.')
  })

  it('is empty when the turn ended on a search', () => {
    const out = answerFromBlocks([
      { type: 'text', text: 'Procurando…' },
      { type: 'server_tool_use', id: 's1', name: 'web_search', input: {} },
    ])
    expect(out.text).toBe('')
  })
})

describe('withSources', () => {
  it('adds one line with up to two links', () => {
    expect(withSources('Abrimos às 8h.', ['https://a.com/x', 'https://b.com', 'https://c.com'])).toBe(
      'Abrimos às 8h.\n\nFonte: https://a.com/x · https://b.com',
    )
  })

  it('leaves the text alone without sources or without text', () => {
    expect(withSources('Oi', undefined)).toBe('Oi')
    expect(withSources('Oi', [])).toBe('Oi')
    expect(withSources('', ['https://a.com'])).toBe('')
  })
})
