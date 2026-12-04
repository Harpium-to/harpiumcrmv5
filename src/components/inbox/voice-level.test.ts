import { describe, expect, it } from 'vitest'

import { levelOf } from './voice-level'

describe('levelOf', () => {
  it('is zero for silence and for no samples', () => {
    expect(levelOf(new Uint8Array(64).fill(128))).toBe(0)
    expect(levelOf(new Uint8Array(0))).toBe(0)
  })

  it('grows with the voice and stops at 1', () => {
    const quiet = levelOf(Uint8Array.from({ length: 64 }, (_, i) => (i % 2 ? 132 : 124)))
    const loud = levelOf(Uint8Array.from({ length: 64 }, (_, i) => (i % 2 ? 255 : 0)))
    expect(quiet).toBeGreaterThan(0)
    expect(quiet).toBeLessThan(0.5)
    expect(loud).toBe(1)
  })
})
