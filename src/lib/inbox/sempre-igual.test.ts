import { describe, expect, it } from 'vitest'

import { isRepeatedText, normalizeTyped } from './sempre-igual'

describe('normalizeTyped', () => {
  it('ignores case, spaces and line breaks, as the database does', () => {
    expect(normalizeTyped('  Olá!\n\nNosso  horário é   das 8h às 18h. ')).toBe('olá! nosso horário é das 8h às 18h.')
    expect(normalizeTyped(null)).toBe('')
  })
})

describe('isRepeatedText', () => {
  const repeated = 'Olá! Nosso horário é das 8h às 18h.'

  it('matches the message typed again, however it was spaced', () => {
    expect(isRepeatedText('olá!  nosso horário é das 8h às 18h.', repeated)).toBe(true)
    expect(isRepeatedText('Olá!\nNosso horário é das 8h às 18h.\n', repeated)).toBe(true)
  })

  it('does not match a different or partial message, or an empty one', () => {
    expect(isRepeatedText('Olá! Nosso horário é das 9h às 18h.', repeated)).toBe(false)
    expect(isRepeatedText('Olá!', repeated)).toBe(false)
    expect(isRepeatedText('', '')).toBe(false)
    expect(isRepeatedText('Oi', null)).toBe(false)
  })
})
