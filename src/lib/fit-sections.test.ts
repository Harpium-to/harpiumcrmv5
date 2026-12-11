import { describe, expect, it } from 'vitest'
import { fitSections } from './fit-sections'

const base = { moreWidth: 80, gap: 4 }

describe('fitSections', () => {
  it('everything fits: no "Mais"', () => {
    expect(
      fitSections({ ...base, widths: [100, 100, 100], available: 308, activeIndex: 0 }),
    ).toEqual({ visible: [0, 1, 2], overflow: [] })
  })

  it('keeps the order and leaves room for "Mais"', () => {
    // room = 400 - 80 - 4 = 316 → three pills of 100 (308) fit.
    expect(
      fitSections({ ...base, widths: [100, 100, 100, 100, 100], available: 400, activeIndex: 1 }),
    ).toEqual({ visible: [0, 1, 2], overflow: [3, 4] })
  })

  it('the selected section is never hidden in the menu', () => {
    expect(
      fitSections({ ...base, widths: [100, 100, 100, 100, 100], available: 400, activeIndex: 4 }),
    ).toEqual({ visible: [0, 1, 4], overflow: [2, 3] })
  })

  it('a wide selected section pushes out more than one', () => {
    expect(
      fitSections({ ...base, widths: [100, 100, 100, 100, 200], available: 400, activeIndex: 4 }),
    ).toEqual({ visible: [0, 4], overflow: [1, 2, 3] })
  })

  it('no room at all still shows the selected one', () => {
    expect(
      fitSections({ ...base, widths: [100, 100, 100], available: 50, activeIndex: 2 }),
    ).toEqual({ visible: [2], overflow: [0, 1] })
  })
})
