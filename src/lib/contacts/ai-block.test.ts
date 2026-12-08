import { describe, expect, it } from 'vitest'
import type { SupabaseClient } from '@supabase/supabase-js'

import { aiBlockedAmong, aiBlockingTag, blockingTagOf, contactAiBlocked } from './ai-block'

/** A client whose every query answers `result`, recording the filters. */
function dbAnswering(result: { data: unknown; error: unknown } | (() => never)) {
  const calls: unknown[][] = []
  const chain: Record<string, unknown> = {}
  for (const m of ['select', 'eq', 'in', 'limit']) {
    chain[m] = (...args: unknown[]) => {
      calls.push([m, ...args])
      return chain
    }
  }
  chain.then = (resolve: (v: unknown) => unknown, reject: (e: unknown) => unknown) => {
    try {
      return Promise.resolve(typeof result === 'function' ? result() : result).then(resolve, reject)
    } catch (err) {
      return Promise.reject(err).then(resolve, reject)
    }
  }
  const db = { from: () => chain } as unknown as SupabaseClient
  return { db, calls }
}

describe('aiBlockingTag', () => {
  it('names the tag that blocks, scoped to the account and the flag', async () => {
    const { db, calls } = dbAnswering({
      data: [{ contact_id: 'c1', tags: { name: 'Fornecedor', account_id: 'a1', ai_never_reply: true } }],
      error: null,
    })
    expect(await aiBlockingTag(db, 'a1', 'c1')).toBe('Fornecedor')
    expect(calls).toContainEqual(['eq', 'tags.account_id', 'a1'])
    expect(calls).toContainEqual(['eq', 'tags.ai_never_reply', true])
    expect(await contactAiBlocked(db, 'a1', 'c1')).toBe(true)
  })

  it('ignores a row whose tag is not marked, whatever the filter did', async () => {
    const { db } = dbAnswering({ data: [{ contact_id: 'c1', tags: { name: 'Cliente' } }, { tag_id: 't1' }], error: null })
    expect(await aiBlockingTag(db, 'a1', 'c1')).toBeNull()
  })

  it('fails open: no column yet (before 097), an error or a throw is "not blocked"', async () => {
    expect(await aiBlockingTag(dbAnswering({ data: null, error: { code: '42703' } }).db, 'a1', 'c1')).toBeNull()
    expect(
      await contactAiBlocked(
        dbAnswering(() => {
          throw new Error('boom')
        }).db,
        'a1',
        'c1',
      ),
    ).toBe(false)
  })
})

describe('aiBlockedAmong', () => {
  it('returns the blocked contacts of the list', async () => {
    const { db } = dbAnswering({
      data: [
        { contact_id: 'c1', tags: { ai_never_reply: true } },
        { contact_id: 'c2', tags: [{ ai_never_reply: true }] },
        { contact_id: 'c3', tags: { ai_never_reply: false } },
      ],
      error: null,
    })
    expect([...(await aiBlockedAmong(db, 'a1', ['c1', 'c2', 'c3', 'c1']))].sort()).toEqual(['c1', 'c2'])
  })

  it('an error leaves everyone unblocked', async () => {
    const { db } = dbAnswering({ data: null, error: { message: 'x' } })
    expect((await aiBlockedAmong(db, 'a1', ['c1'])).size).toBe(0)
  })
})

describe('blockingTagOf', () => {
  it('finds the first marked tag among the ones the inbox has', () => {
    expect(blockingTagOf(null)).toBeNull()
    expect(blockingTagOf([{ name: 'VIP' }, { name: 'Equipe', ai_never_reply: true }])).toBe('Equipe')
    expect(blockingTagOf([{ name: 'VIP', ai_never_reply: false }])).toBeNull()
  })
})
