import { describe, expect, it } from 'vitest'
import { cleanRewrite, REWRITE_MAX_CHARS, rewriteUserMessage, shouldOfferRewrite } from './reescrever'

describe('shouldOfferRewrite', () => {
  it('oferece para uma frase de verdade', () => {
    expect(shouldOfferRewrite('oi tudo bem, vc pode vir amanha as 10?')).toBe(true)
  })

  it('não oferece para textos curtos, emojis ou uma palavra só', () => {
    expect(shouldOfferRewrite('ok')).toBe(false)
    expect(shouldOfferRewrite('👍👍👍👍👍👍👍👍')).toBe(false)
    expect(shouldOfferRewrite('obrigadaaaa')).toBe(false)
    expect(shouldOfferRewrite('   ')).toBe(false)
  })

  it('não oferece para o "/" das respostas rápidas', () => {
    expect(shouldOfferRewrite('/boas vindas cliente')).toBe(false)
  })

  it('não oferece acima do limite', () => {
    expect(shouldOfferRewrite('a b '.repeat(REWRITE_MAX_CHARS))).toBe(false)
  })
})

describe('rewriteUserMessage', () => {
  it('põe o texto entre as marcas', () => {
    expect(rewriteUserMessage('  oi  ')).toBe('<texto>\noi\n</texto>')
  })
})

describe('cleanRewrite', () => {
  it('devolve o texto como veio quando já está limpo', () => {
    expect(cleanRewrite('Olá! Pode vir amanhã às 10h?')).toBe('Olá! Pode vir amanhã às 10h?')
  })

  it('tira marcas, prefixo e aspas em volta', () => {
    expect(cleanRewrite('<texto>\nOlá, tudo bem?\n</texto>')).toBe('Olá, tudo bem?')
    expect(cleanRewrite('Texto reescrito: Olá, tudo bem?')).toBe('Olá, tudo bem?')
    expect(cleanRewrite('"Olá, tudo bem?"')).toBe('Olá, tudo bem?')
    expect(cleanRewrite('“Olá, tudo bem?”')).toBe('Olá, tudo bem?')
  })

  it('não mexe em aspas que fazem parte do texto', () => {
    expect(cleanRewrite('"Plano A" ou "Plano B"?')).toBe('"Plano A" ou "Plano B"?')
  })

  it('vazio continua vazio', () => {
    expect(cleanRewrite('   ')).toBe('')
  })
})
