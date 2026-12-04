import { describe, expect, it } from 'vitest'

import { insertMention, matchMembers, mentionQuery, mentionsIn, noteSegments } from './notas'

const team = [
  { user_id: 'u1', full_name: 'Ana Paula', email: 'ana@x.com' },
  { user_id: 'u2', full_name: 'João Silva', email: 'joao@x.com' },
  { user_id: 'u3', full_name: '', email: 'bia@x.com' },
]

describe('mentionQuery', () => {
  it('finds the "@…" being typed, only after a space or at the start', () => {
    expect(mentionQuery('oi @an', 6)).toEqual({ start: 3, query: 'an' })
    expect(mentionQuery('@', 1)).toEqual({ start: 0, query: '' })
    expect(mentionQuery('email@x', 7)).toBeNull()
    expect(mentionQuery('@ana\nok', 7)).toBeNull()
    expect(mentionQuery('sem arroba', 10)).toBeNull()
  })
})

describe('matchMembers', () => {
  it('matches any word of the name or the e-mail, accents aside', () => {
    expect(matchMembers(team, 'jo').map((m) => m.user_id)).toEqual(['u2'])
    expect(matchMembers(team, 'silv').map((m) => m.user_id)).toEqual(['u2'])
    expect(matchMembers(team, 'joão').map((m) => m.user_id)).toEqual(['u2'])
    expect(matchMembers(team, 'bia').map((m) => m.user_id)).toEqual(['u3'])
    expect(matchMembers(team, '').length).toBe(3)
  })
})

describe('insertMention and mentionsIn', () => {
  it('writes the name in and knows who the text still names', () => {
    const r = insertMention('fala @an', 5, 8, 'Ana Paula')
    expect(r).toEqual({ text: 'fala @Ana Paula ', caret: 16 })
    expect(mentionsIn(`${r.text}e @João Silva`, team)).toEqual(['u1', 'u2'])
    expect(mentionsIn('fala Ana Paula', team)).toEqual([])
    expect(mentionsIn('@bia@x.com olha', team)).toEqual(['u3'])
  })
})

describe('noteSegments', () => {
  it('marks the mentions, the longest name first', () => {
    expect(noteSegments('oi @Ana Paula e @Ana', ['Ana', 'Ana Paula'])).toEqual([
      { text: 'oi ', mention: false },
      { text: '@Ana Paula', mention: true },
      { text: ' e ', mention: false },
      { text: '@Ana', mention: true },
    ])
    expect(noteSegments('nada', [])).toEqual([{ text: 'nada', mention: false }])
  })
})
