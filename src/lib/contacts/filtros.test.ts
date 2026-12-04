import { describe, expect, it } from 'vitest'

import {
  EMPTY_FILTERS,
  activeFilterCount,
  exportQuery,
  filterArgs,
  filterChips,
  parseFilters,
  resolveOwner,
  sameFilters,
  segmentFilters,
  usesNewFilters,
} from './filtros'

const ME = '00000000-0000-4000-8000-0000000000a1'
const TAG = '00000000-0000-4000-8000-0000000000f1'

describe('contact filters', () => {
  it('knows which filters need the new search (095)', () => {
    expect(usesNewFilters(EMPTY_FILTERS)).toBe(false)
    expect(usesNewFilters({ ...EMPTY_FILTERS, tagIds: [TAG], search: 'ana' })).toBe(false)
    expect(usesNewFilters({ ...EMPTY_FILTERS, quietDays: 30 })).toBe(true)
    expect(usesNewFilters({ ...EMPTY_FILTERS, source: '' })).toBe(true)
    expect(activeFilterCount({ ...EMPTY_FILTERS, tagIds: [TAG], owner: 'mine' })).toBe(2)
  })

  it('turns "mine" into the person who looks', () => {
    expect(resolveOwner('mine', ME)).toBe(ME)
    expect(resolveOwner('none', ME)).toBe('none')
    expect(resolveOwner('not-a-uuid', ME)).toBeNull()
    expect(filterArgs({ ...EMPTY_FILTERS, owner: 'mine', search: '  ana ' }, ME, { limit: 25, offset: 50 })).toEqual({
      p_search: 'ana',
      p_tag_ids: null,
      p_source: null,
      p_temperature: null,
      p_owner: ME,
      p_quiet_days: null,
      p_limit: 25,
      p_offset: 50,
    })
  })

  it('reads a saved segment without trusting it', () => {
    expect(
      parseFilters({ tagIds: [TAG, TAG, 'x'], temperature: 'boiling', owner: 'mine', quietDays: '30', source: ' Quiz ' }),
    ).toEqual({ search: '', tagIds: [TAG], source: 'Quiz', temperature: null, owner: 'mine', quietDays: 30 })
    expect(parseFilters(null)).toEqual(EMPTY_FILTERS)
    expect(parseFilters({ quietDays: 0 }).quietDays).toBeNull()
  })

  it('stores only what is set, and compares by it', () => {
    const f = { ...EMPTY_FILTERS, temperature: 'hot' as const, quietDays: 15 }
    expect(segmentFilters(f)).toEqual({ temperature: 'hot', quietDays: 15 })
    expect(sameFilters(f, parseFilters(segmentFilters(f)))).toBe(true)
    expect(sameFilters(f, EMPTY_FILTERS)).toBe(false)
  })

  it('exports the filters as shown, or only the selection', () => {
    expect(exportQuery({ ...EMPTY_FILTERS, owner: 'mine', quietDays: 30, tagIds: [TAG] }, ME)).toBe(
      `tags=${TAG}&owner=${ME}&quiet=30`,
    )
    expect(exportQuery({ ...EMPTY_FILTERS, owner: 'mine' }, ME, ['a', 'b'])).toBe('ids=a%2Cb')
  })

  it('names the chips', () => {
    const chips = filterChips(
      { ...EMPTY_FILTERS, source: '', temperature: 'warm', owner: ME, quietDays: 60 },
      { member: (id) => (id === ME ? 'Alice' : undefined) },
    )
    expect(chips.map((c) => c.label)).toEqual(['Sem origem', 'Morno', 'De Alice', 'Sem conversa há 60+ dias'])
  })
})
