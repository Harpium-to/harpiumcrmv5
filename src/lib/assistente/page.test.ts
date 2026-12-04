import { describe, expect, it } from 'vitest'

import { parsePage } from './page'

describe('parsePage', () => {
  it('names the screen the person is on, Radar included', () => {
    expect(parsePage({ path: '/radar' }).screen).toBe('Radar (monitoramento)')
    expect(parsePage({ path: '/relatorios/vendas' }).screen).toBe('Relatórios')
    expect(parsePage({ path: '/nada' }).screen).toBeNull()
    expect(parsePage(null)).toEqual({ screen: null, target: null })
  })

  it('points at the conversation open in the inbox', () => {
    const id = '4b1f6a2e-1111-4222-8333-944455556666'
    expect(parsePage({ path: '/inbox', search: `c=${id}` }).target).toEqual({ kind: 'conversation', id })
    expect(parsePage({ path: '/inbox', search: 'c=nope' }).target).toBeNull()
  })
})
