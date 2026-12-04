import { describe, expect, it } from 'vitest'

import { inboxKey, isBusyTarget, neighbor } from './atalhos'

const body = { tagName: 'BODY', closest: () => null }

describe('inboxKey', () => {
  it('reads J, K, P, E and N only outside boxes and without modifiers', () => {
    expect(inboxKey({ key: 'j' }, body)).toBe('next')
    expect(inboxKey({ key: 'K' }, body)).toBe('prev')
    expect(inboxKey({ key: 'p' }, body)).toBe('take')
    expect(inboxKey({ key: 'e' }, body)).toBe('close')
    expect(inboxKey({ key: 'n' }, body)).toBe('note')
    expect(inboxKey({ key: 'x' }, body)).toBeNull()
    expect(inboxKey({ key: 'j', metaKey: true }, body)).toBeNull()
    expect(inboxKey({ key: 'j', defaultPrevented: true }, body)).toBeNull()
    expect(inboxKey({ key: 'j' }, { tagName: 'TEXTAREA' })).toBeNull()
  })

  it('leaves dialogs and menus alone', () => {
    expect(isBusyTarget({ tagName: 'BUTTON', closest: () => ({}) })).toBe(true)
    expect(isBusyTarget({ tagName: 'DIV', isContentEditable: true })).toBe(true)
    expect(isBusyTarget(body)).toBe(false)
  })
})

describe('neighbor', () => {
  const ids = ['a', 'b', 'c']
  it('steps through the list and stops at the ends', () => {
    expect(neighbor(ids, 'a', 1)).toBe('b')
    expect(neighbor(ids, 'b', -1)).toBe('a')
    expect(neighbor(ids, 'c', 1)).toBe('c')
    expect(neighbor(ids, 'a', -1)).toBe('a')
    expect(neighbor(ids, null, 1)).toBe('a')
    expect(neighbor(ids, 'zz', -1)).toBe('c')
    expect(neighbor([], 'a', 1)).toBeNull()
  })
})
