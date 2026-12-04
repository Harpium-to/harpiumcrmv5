import { describe, expect, it } from 'vitest'

import { fold, matchQuickReplies, moveHighlight, slashQuery } from './slash'

describe('slashQuery', () => {
  it('reads the search after a leading "/"', () => {
    expect(slashQuery('/')).toBe('')
    expect(slashQuery('/preço')).toBe('preço')
    expect(slashQuery('/preço do plano')).toBe('preço do plano')
  })

  it('is not a search without the "/" at the start, on a second line or when long', () => {
    expect(slashQuery('oi /preço')).toBeNull()
    expect(slashQuery('/preço\nmais')).toBeNull()
    expect(slashQuery(`/${'a'.repeat(41)}`)).toBeNull()
  })
})

describe('fold', () => {
  it('ignores case, accents and repeated spaces', () => {
    expect(fold('  Preço   AÇÃO ')).toBe('preco acao')
  })
})

describe('matchQuickReplies', () => {
  const items = [
    { title: 'Endereço', content_text: 'Rua das Flores, 10' },
    { title: 'Tabela de preços', content_text: 'Segue a tabela' },
    { title: 'Preço do plano', content_text: 'O plano custa…' },
    { title: 'Boas-vindas', content_text: 'Olá {{primeiro_nome}}! Veja nosso preço' },
  ]

  it('puts the names that start with the search first, then names, then text', () => {
    expect(matchQuickReplies(items, 'preco').map((i) => i.title)).toEqual([
      'Preço do plano',
      'Tabela de preços',
      'Boas-vindas',
    ])
  })

  it('shows everything for an empty search, up to the limit', () => {
    expect(matchQuickReplies(items, '', 2).map((i) => i.title)).toEqual(['Endereço', 'Tabela de preços'])
  })

  it('finds nothing when nothing matches', () => {
    expect(matchQuickReplies(items, 'xyz')).toEqual([])
  })
})

describe('moveHighlight', () => {
  it('wraps at both ends', () => {
    expect(moveHighlight(0, -1, 3)).toBe(2)
    expect(moveHighlight(2, 1, 3)).toBe(0)
    expect(moveHighlight(0, 1, 0)).toBe(0)
  })
})
