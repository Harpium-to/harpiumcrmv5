import { describe, expect, it } from 'vitest'

import {
  appendConversations,
  CONVERSATION_FIRST_PAGE,
  CONVERSATION_PAGE,
  conversationRange,
  mergeNewest,
  pageWasFull,
  prependOlder,
  refreshConversations,
} from './paginas'

const msg = (id: string, at: string) => ({ id, created_at: `2026-12-04T${at}:00Z` })

describe('conversationRange', () => {
  it('shows a short first page, then reads big pages behind it', () => {
    expect(conversationRange(0)).toEqual([0, CONVERSATION_FIRST_PAGE - 1])
    expect(conversationRange(1)).toEqual([CONVERSATION_FIRST_PAGE, CONVERSATION_FIRST_PAGE + CONVERSATION_PAGE - 1])
    expect(conversationRange(2)[0]).toBe(CONVERSATION_FIRST_PAGE + CONVERSATION_PAGE)
  })

  it('knows a short page was the last', () => {
    expect(pageWasFull(100, 100)).toBe(true)
    expect(pageWasFull(37, 100)).toBe(false)
  })
})

describe('prependOlder', () => {
  it('puts the older messages before, without repeating any', () => {
    const now = [msg('c', '10:02'), msg('d', '10:03')]
    expect(prependOlder(now, [msg('a', '10:00'), msg('b', '10:01'), msg('c', '10:02')]).map((m) => m.id)).toEqual([
      'a',
      'b',
      'c',
      'd',
    ])
    expect(prependOlder(now, [msg('c', '10:02')])).toBe(now)
  })
})

describe('mergeNewest', () => {
  it('keeps what was opened further back when the newest page is read again', () => {
    const current = [msg('a', '09:00'), msg('b', '09:30'), msg('c', '10:00'), msg('temp-1', '10:05')]
    const newest = [msg('c', '10:00'), msg('d', '10:04')]
    expect(mergeNewest(current, newest).map((m) => m.id)).toEqual(['a', 'b', 'c', 'd'])
  })

  it('is just the newest page for a conversation opened now', () => {
    const newest = [msg('x', '10:00')]
    expect(mergeNewest([], newest)).toBe(newest)
    expect(mergeNewest([msg('a', '09:00')], [])).toEqual([])
  })
})

describe('conversations', () => {
  const c = (id: string) => ({ id })

  it('adds the older ones from the background after the rest', () => {
    const now = [c('1'), c('2')]
    expect(appendConversations(now, [c('2'), c('3')])).toEqual([c('1'), c('2'), c('3')])
    expect(appendConversations(now, [c('1')])).toBe(now)
  })

  it('puts the newest page on top when the list is read again, keeping the older ones', () => {
    expect(refreshConversations([c('1'), c('2'), c('3')], [c('3'), c('1')])).toEqual([c('3'), c('1'), c('2')])
  })
})
