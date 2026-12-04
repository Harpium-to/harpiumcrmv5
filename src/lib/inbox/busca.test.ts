import { describe, expect, it } from 'vitest'

import { likePattern, snippet } from './busca'

describe('likePattern', () => {
  it('wraps the text and keeps % and _ literal', () => {
    expect(likePattern(' boleto ')).toBe('%boleto%')
    expect(likePattern('50%_off')).toBe('%50\\%\\_off%')
  })
})

describe('snippet', () => {
  it('cuts around the match, accents and case aside', () => {
    const text = 'Oi! Segue a proposta. O orçamento ficou em R$ 1.200 e vale até sexta.'
    expect(snippet(text, 'ORCAMENTO', 10)).toEqual({
      before: '…oposta. O ',
      match: 'orçamento',
      after: ' ficou em …',
    })
    expect(snippet('curto', 'nada')).toEqual({ before: 'curto', match: '', after: '' })
  })
})
