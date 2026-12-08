import { describe, expect, it } from 'vitest'

import { eNoite, horaSaoPaulo } from './noturno'

describe('night window (São Paulo)', () => {
  it('reads the hour in São Paulo', () => {
    expect(horaSaoPaulo(new Date('2026-12-08T05:30:00Z'))).toBe(2)
    expect(horaSaoPaulo(new Date('2026-12-08T03:00:00Z'))).toBe(0)
  })
  it('1h to 6h only', () => {
    expect(eNoite(new Date('2026-12-08T03:59:00Z'))).toBe(false) // 0:59
    expect(eNoite(new Date('2026-12-08T04:00:00Z'))).toBe(true) // 1:00
    expect(eNoite(new Date('2026-12-08T08:59:00Z'))).toBe(true) // 5:59
    expect(eNoite(new Date('2026-12-08T09:00:00Z'))).toBe(false) // 6:00
  })
})
