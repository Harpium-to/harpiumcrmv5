import { describe, expect, it } from 'vitest'

import { formatAlertPhone, normalizeAlertPhone } from './telefone-aviso'

describe('normalizeAlertPhone', () => {
  it('adds Brazil to a number typed with the area code', () => {
    expect(normalizeAlertPhone('(11) 99999-1234')).toBe('5511999991234')
    expect(normalizeAlertPhone('11 3333-4444')).toBe('551133334444')
    expect(normalizeAlertPhone('011 99999-1234')).toBe('5511999991234')
  })

  it('keeps a number typed with the country code', () => {
    expect(normalizeAlertPhone('+55 11 99999-1234')).toBe('5511999991234')
    expect(normalizeAlertPhone('5511999991234')).toBe('5511999991234')
    expect(normalizeAlertPhone('+1 415 555 1234')).toBe('14155551234')
    expect(normalizeAlertPhone('00351 912 345 678')).toBe('351912345678')
  })

  it('refuses what cannot be a number', () => {
    expect(normalizeAlertPhone('')).toBeNull()
    expect(normalizeAlertPhone('   ')).toBeNull()
    expect(normalizeAlertPhone('9999-1234')).toBeNull()
    expect(normalizeAlertPhone('abc')).toBeNull()
    expect(normalizeAlertPhone('+55 11 99999-1234-5678-9')).toBeNull()
  })
})

describe('formatAlertPhone', () => {
  it('shows a Brazilian number the way people write it', () => {
    expect(formatAlertPhone('5511999991234')).toBe('+55 (11) 99999-1234')
    expect(formatAlertPhone('551133334444')).toBe('+55 (11) 3333-4444')
    expect(formatAlertPhone('14155551234')).toBe('+14155551234')
    expect(formatAlertPhone(null)).toBe('')
  })
})
