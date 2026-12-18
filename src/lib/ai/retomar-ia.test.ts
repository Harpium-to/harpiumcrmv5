import { describe, expect, it } from 'vitest'

import { iaPodeVoltar } from './retomar-ia'

const agora = new Date('2026-12-18T20:00:00Z')

describe('iaPodeVoltar', () => {
  it('comes back after 12 hours without the team writing', () => {
    expect(iaPodeVoltar({ pausadaDesde: '2026-12-17T10:00:00Z', ultimaDaEquipe: '2026-12-18T07:59:00Z', agora })).toBe(true)
  })

  it('stays off while the team wrote in the last 12 hours', () => {
    expect(iaPodeVoltar({ pausadaDesde: '2026-12-17T10:00:00Z', ultimaDaEquipe: '2026-12-18T09:00:00Z', agora })).toBe(false)
  })

  it('counts from the handoff when the team never wrote', () => {
    expect(iaPodeVoltar({ pausadaDesde: '2026-12-18T10:00:00Z', ultimaDaEquipe: null, agora })).toBe(false)
    expect(iaPodeVoltar({ pausadaDesde: '2026-12-18T07:00:00Z', ultimaDaEquipe: null, agora })).toBe(true)
  })

  it('uses the later of the two: a recent handoff after an old team message waits', () => {
    expect(iaPodeVoltar({ pausadaDesde: '2026-12-18T15:00:00Z', ultimaDaEquipe: '2026-12-10T10:00:00Z', agora })).toBe(false)
  })

  it('stays off with nothing to count from', () => {
    expect(iaPodeVoltar({ pausadaDesde: null, ultimaDaEquipe: null, agora })).toBe(false)
  })
})
