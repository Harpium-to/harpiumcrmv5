import { describe, expect, it } from 'vitest'

import {
  answersConversations,
  cleanPersonName,
  parsePersonWelcome,
  PERSON_WELCOME_PATH,
  PERSON_WELCOME_STEPS,
  personWelcomeAutoOpen,
  personWelcomeExit,
} from './person'

// Each person's own welcome (Fase 4): when it opens, and where it ends.

describe('parsePersonWelcome', () => {
  it('reads the membership row', () => {
    expect(parsePersonWelcome({ welcomed_at: null, welcome_exempt: false })).toBe('open')
    expect(parsePersonWelcome({ welcomed_at: null, welcome_exempt: true })).toBe('exempt')
    expect(parsePersonWelcome({ welcomed_at: '2026-12-03T10:00:00Z', welcome_exempt: false })).toBe('seen')
  })

  it('seen wins over exempt: someone who was already here may still look at it', () => {
    expect(parsePersonWelcome({ welcomed_at: '2026-12-03T10:00:00Z', welcome_exempt: true })).toBe('seen')
  })

  it('no row means no welcome', () => {
    expect(parsePersonWelcome(null)).toBe('unavailable')
    expect(parsePersonWelcome(undefined)).toBe('unavailable')
  })
})

describe('personWelcomeAutoOpen', () => {
  const member = { viaAgency: false }

  it('opens for a new attendant or viewer', () => {
    expect(personWelcomeAutoOpen('open', { ...member, role: 'agent' })).toBe(true)
    expect(personWelcomeAutoOpen('open', { ...member, role: 'viewer' })).toBe(true)
  })

  it('never for the owner or an admin', () => {
    expect(personWelcomeAutoOpen('open', { ...member, role: 'owner' })).toBe(false)
    expect(personWelcomeAutoOpen('open', { ...member, role: 'admin' })).toBe(false)
  })

  it('never twice, never for who was already here, never without 085', () => {
    for (const status of ['seen', 'exempt', 'unavailable'] as const) {
      expect(personWelcomeAutoOpen(status, { ...member, role: 'agent' })).toBe(false)
    }
  })

  it('never through the agency, never in a suspended CRM', () => {
    expect(personWelcomeAutoOpen('open', { role: 'agent', viaAgency: true })).toBe(false)
    expect(personWelcomeAutoOpen('open', { role: 'agent', viaAgency: false, readOnly: true })).toBe(false)
  })
})

describe('the way through', () => {
  it('is three screens long, under /boas-vindas', () => {
    expect(PERSON_WELCOME_STEPS).toEqual(['you', 'receive', 'places'])
    expect(PERSON_WELCOME_PATH.startsWith('/boas-vindas/')).toBe(true)
  })

  it('ends in front of the conversations for who answers them', () => {
    expect(personWelcomeExit('agent')).toBe('/inbox')
    expect(personWelcomeExit('admin')).toBe('/inbox')
    expect(personWelcomeExit('viewer')).toBe('/dashboard')
    expect(answersConversations('viewer')).toBe(false)
    expect(answersConversations('agent')).toBe(true)
  })
})

describe('cleanPersonName', () => {
  it('trims and squeezes spaces', () => {
    expect(cleanPersonName('  Bia   Souza ')).toBe('Bia Souza')
  })

  it('refuses nothing, too much, and what is not text', () => {
    expect(cleanPersonName('   ')).toBeNull()
    expect(cleanPersonName('x'.repeat(81))).toBeNull()
    expect(cleanPersonName(42)).toBeNull()
  })
})
