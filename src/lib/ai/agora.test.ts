import { describe, expect, it } from 'vitest'
import { agoraPrompt } from './agora'

describe('agoraPrompt', () => {
  // Friday, 11 December 2026, 14:32 in São Paulo (UTC-3).
  const now = new Date('2026-12-11T17:32:00Z')

  it('gives today, tomorrow and the day after already worked out', () => {
    const p = agoraPrompt(now, 'America/Sao_Paulo')
    expect(p).toContain('sexta-feira, 11 de dezembro de 2026, 14:32')
    expect(p).toContain('- hoje: sexta-feira, 11 de dezembro')
    expect(p).toContain('- amanhã: sábado, 12 de dezembro')
    expect(p).toContain('- depois de amanhã: domingo, 13 de dezembro')
    expect(p).toContain('- segunda-feira, 14 de dezembro')
  })

  it('uses the local day, not UTC, late at night', () => {
    // 23:30 on Friday in São Paulo is already Saturday in UTC.
    const p = agoraPrompt(new Date('2026-12-12T02:30:00Z'), 'America/Sao_Paulo')
    expect(p).toContain('- hoje: sexta-feira, 11 de dezembro')
  })

  it('falls back to São Paulo on a bad zone', () => {
    expect(agoraPrompt(now, 'Nada/Disso')).toContain('sexta-feira')
  })
})
