import { describe, expect, it } from 'vitest'

import {
  attentionCount,
  DEFAULT_PREFS,
  electTab,
  inScope,
  messageAlert,
  notificationAlert,
  parsePrefs,
  presenceOf,
  previewText,
  titleWithCount,
} from './regras'

const me = 'u-me'

describe('parsePrefs', () => {
  it('starts with the sound on and the screen notice off, and ignores junk', () => {
    expect(parsePrefs(null)).toEqual(DEFAULT_PREFS)
    expect(parsePrefs('{oops')).toEqual(DEFAULT_PREFS)
    expect(parsePrefs(JSON.stringify({ desktop: true, sound: false, scope: 'all' }))).toEqual({
      desktop: true,
      sound: false,
      scope: 'all',
    })
    expect(parsePrefs(JSON.stringify({ desktop: 'yes', scope: 'everyone' }))).toEqual(DEFAULT_PREFS)
  })
})

describe('messageAlert', () => {
  const row = (over: object = {}) => ({
    id: 'c1',
    contact_id: 'k1',
    assigned_agent_id: null,
    unread_count: 1,
    last_message_text: 'Oi,\n  tem horário amanhã?',
    last_message_at: '2026-12-04T12:00:00Z',
    needs_human_since: null,
    ...over,
  })

  it('pings when the unread count goes up, not for other changes', () => {
    const a = messageAlert(undefined, row(), { userId: me, scope: 'mine_and_free' })
    expect(a).toEqual({
      key: 'm:c1:1:2026-12-04T12:00:00Z',
      conversationId: 'c1',
      contactId: 'k1',
      preview: 'Oi, tem horário amanhã?',
      waiting: false,
    })
    // A tag or a transfer touches the row with the same count.
    expect(messageAlert(1, row(), { userId: me, scope: 'all' })).toBeNull()
    // Reading it brings the count down.
    expect(messageAlert(3, row({ unread_count: 0 }), { userId: me, scope: 'all' })).toBeNull()
    expect(messageAlert(1, row({ unread_count: 2 }), { userId: me, scope: 'all' })?.key).toBe(
      'm:c1:2:2026-12-04T12:00:00Z',
    )
  })

  it('follows the person\'s choice of whose conversations ping', () => {
    const someoneElses = row({ assigned_agent_id: 'u-other' })
    const mine = row({ assigned_agent_id: me })
    expect(messageAlert(0, someoneElses, { userId: me, scope: 'mine_and_free' })).toBeNull()
    expect(messageAlert(0, someoneElses, { userId: me, scope: 'all' })).not.toBeNull()
    expect(messageAlert(0, row(), { userId: me, scope: 'mine' })).toBeNull()
    expect(messageAlert(0, mine, { userId: me, scope: 'mine' })).not.toBeNull()
    expect(inScope(null, me, 'mine_and_free')).toBe(true)
  })

  it('says when the AI handed it over', () => {
    expect(
      messageAlert(0, row({ needs_human_since: '2026-12-04T11:59:00Z' }), { userId: me, scope: 'all' })?.waiting,
    ).toBe(true)
  })
})

describe('notificationAlert', () => {
  it('only for conversations that came to you, unread', () => {
    expect(
      notificationAlert({
        id: 'n1',
        type: 'conversation_assigned',
        title: 'Conversa para você',
        body: 'Pelo rodízio, a conversa com Ana ficou com você',
        conversation_id: 'c1',
        read_at: null,
      }),
    ).toEqual({
      key: 'n:n1',
      conversationId: 'c1',
      title: 'Conversa para você',
      body: 'Pelo rodízio, a conversa com Ana ficou com você',
    })
    expect(notificationAlert({ id: 'n2', type: 'team_queue', conversation_id: 'c2' })?.title).toBe(
      'Conversa para você',
    )
    expect(notificationAlert({ id: 'n3', type: 'radar', title: 'Radar' })).toBeNull()
    expect(notificationAlert({ id: 'n4', type: 'conversation_assigned', read_at: '2026-12-04T12:00:00Z' })).toBeNull()
  })
})

describe('electTab', () => {
  it('lets exactly one tab ping: none if someone is looking, else the one in front', () => {
    expect(electTab([])).toBeNull()
    expect(
      electTab([
        { tabId: 'b', presence: 'background' },
        { tabId: 'a', presence: 'background' },
      ]),
    ).toEqual({ tabId: 'a', presence: 'background' })
    expect(
      electTab([
        { tabId: 'a', presence: 'background' },
        { tabId: 'z', presence: 'focused' },
      ]),
    ).toEqual({ tabId: 'z', presence: 'focused' })
    expect(
      electTab([
        { tabId: 'a', presence: 'focused' },
        { tabId: 'b', presence: 'viewing' },
      ]),
    ).toBeNull()
  })

  it('knows where a tab is', () => {
    const base = { visible: true, focused: true, openConversationId: 'c1', conversationId: 'c1' }
    expect(presenceOf(base)).toBe('viewing')
    expect(presenceOf({ ...base, conversationId: 'c2' })).toBe('focused')
    expect(presenceOf({ ...base, focused: false })).toBe('background')
    expect(presenceOf({ ...base, visible: false })).toBe('background')
    expect(presenceOf({ ...base, conversationId: null })).toBe('focused')
  })
})

describe('tab title', () => {
  it('counts each conversation once and replaces the old count', () => {
    expect(attentionCount(['a', 'b'], ['b', 'c'])).toBe(3)
    expect(titleWithCount('Conversas | Harpium CRM', 3)).toBe('(3) Conversas | Harpium CRM')
    expect(titleWithCount('(3) Conversas | Harpium CRM', 0)).toBe('Conversas | Harpium CRM')
    expect(titleWithCount('(99+) Harpium', 120)).toBe('(99+) Harpium')
  })

  it('keeps the notice short', () => {
    expect(previewText('a'.repeat(200))).toHaveLength(120)
    expect(previewText(null)).toBe('')
  })
})
