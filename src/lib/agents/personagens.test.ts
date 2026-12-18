import { describe, expect, it } from 'vitest'

import { PERSONAGENS, ehPersonagem, personagemPadrao } from './personagens'

describe('personagens', () => {
  it('gives a department its character', () => {
    expect(personagemPadrao({ department: 'vendas' })?.id).toBe('bia')
    expect(personagemPadrao({ department: 'prospeccao' })?.id).toBe('leo')
  })
  it('keeps the icon where there is no character yet', () => {
    expect(personagemPadrao({ department: 'financeiro' })).toBeNull()
    expect(personagemPadrao({ department: null })).toBeNull()
  })
  it('tells a character from an uploaded photo', () => {
    expect(ehPersonagem('/agentes/bia.png')).toBe(true)
    expect(ehPersonagem('https://x.supabase.co/storage/v1/object/public/avatars/a.png')).toBe(false)
    expect(ehPersonagem(null)).toBe(false)
  })
  it('has a unique id and picture per character', () => {
    expect(new Set(PERSONAGENS.map((p) => p.id)).size).toBe(PERSONAGENS.length)
    expect(new Set(PERSONAGENS.map((p) => p.url)).size).toBe(PERSONAGENS.length)
  })
})
