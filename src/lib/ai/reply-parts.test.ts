import { describe, expect, it } from 'vitest'

import { clampDelaySeconds, splitReply, typingMs } from './reply-parts'

describe('splitReply', () => {
  it('keeps a one-paragraph reply whole', () => {
    expect(splitReply('Oi, Maria! O horário das 15h está livre.')).toEqual([
      'Oi, Maria! O horário das 15h está livre.',
    ])
  })

  it('splits at blank lines and trims each part', () => {
    expect(splitReply('Oi, Maria!\n\n  O horário das 15h está livre.  \n\n\nQuer que eu marque?')).toEqual([
      'Oi, Maria!',
      'O horário das 15h está livre.',
      'Quer que eu marque?',
    ])
  })

  it('never splits a list written one item per line', () => {
    const list = 'Temos:\n- Corte\n- Escova\n- Coloração'
    expect(splitReply(`Claro!\n\n${list}`)).toEqual(['Claro!', list])
  })

  it('joins a tiny part to its neighbour', () => {
    expect(splitReply('Ok!\n\nVou ver aqui para você.')).toEqual(['Ok! Vou ver aqui para você.'])
    expect(splitReply('Vou ver aqui para você.\n\n😊')).toEqual(['Vou ver aqui para você. 😊'])
  })

  it('never sends more than four messages', () => {
    const text = ['Primeira ideia.', 'Segunda ideia.', 'Terceira ideia aqui.', 'Quarta.', 'Quinta ideia.', 'Sexta ideia, a última.'].join('\n\n')
    const parts = splitReply(text)
    expect(parts).toHaveLength(4)
    // Nothing is lost: every idea is still there, in order.
    expect(parts.join('\n\n')).toBe(text)
  })

  it('accepts Windows line breaks', () => {
    expect(splitReply('Oi, tudo bem?\r\n\r\nPosso ajudar?')).toEqual(['Oi, tudo bem?', 'Posso ajudar?'])
  })

  it('gives nothing for an empty reply', () => {
    expect(splitReply('  \n\n ')).toEqual([])
  })
})

describe('typingMs', () => {
  it('stays between one and four seconds', () => {
    expect(typingMs('Ok')).toBe(1000)
    expect(typingMs('x'.repeat(80))).toBe(2000)
    expect(typingMs('x'.repeat(5000))).toBe(4000)
  })
})

describe('clampDelaySeconds', () => {
  it('keeps the wait inside 0–30 s', () => {
    expect(clampDelaySeconds(5)).toBe(5)
    expect(clampDelaySeconds('10')).toBe(10)
    expect(clampDelaySeconds(-3)).toBe(0)
    expect(clampDelaySeconds(90)).toBe(30)
    expect(clampDelaySeconds(null)).toBe(0)
    expect(clampDelaySeconds('abc')).toBe(0)
  })
})
