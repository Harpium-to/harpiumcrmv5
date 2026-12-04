import { describe, expect, it, vi } from 'vitest'
import type { SupabaseClient } from '@supabase/supabase-js'

import { agentsUsingTag, deleteTag, TagDeleteError, uniqueAutomations } from './usage'

describe('agentsUsingTag', () => {
  const T = 'tag-1'

  it('lists the agents that choose their audience by the tag', () => {
    const out = agentsUsingTag(
      [
        { id: 'a', name: 'SDR', audience_mode: 'com_etiquetas', audience_tag_ids: [T, 'tag-2'] },
        { id: 'b', name: ' ', audience_mode: 'sem_etiquetas', audience_tag_ids: [T] },
        { id: 'c', name: 'Todos', audience_mode: 'todos', audience_tag_ids: [T] },
        { id: 'd', name: 'Outro', audience_mode: 'com_etiquetas', audience_tag_ids: ['tag-2'] },
      ],
      T,
    )
    expect(out.agents).toEqual([
      { id: 'a', name: 'SDR', onlyTag: false },
      { id: 'b', name: 'Agente sem nome', onlyTag: true },
    ])
    // Kept the id but answers everyone: cleaned without asking.
    expect(out.otherAgentIds).toEqual(['c'])
  })
})

describe('uniqueAutomations', () => {
  it('names each automation once, in name order', () => {
    expect(
      uniqueAutomations([
        { id: '2', name: 'Boas-vindas' },
        { id: '1', name: 'Avisar time' },
        { id: '2', name: 'Boas-vindas' },
        { id: '3', name: null },
      ]),
    ).toEqual([
      { id: '3', name: 'Automação sem nome' },
      { id: '1', name: 'Avisar time' },
      { id: '2', name: 'Boas-vindas' },
    ])
  })
})

describe('deleteTag', () => {
  function fakeDb(deleted: { id: string }[] | null, agentRows: { id: string; audience_tag_ids: string[] }[] = []) {
    const updates: { id: string; values: unknown }[] = []
    const del = vi.fn()
    const db = {
      from: (table: string) => {
        if (table === 'tags') {
          return {
            delete: () => {
              del()
              const chain = {
                eq: () => chain,
                select: async () => ({ data: deleted, error: null }),
              }
              return chain
            },
          }
        }
        return {
          select: () => ({ in: async () => ({ data: agentRows, error: null }) }),
          update: (values: unknown) => ({
            eq: async (_col: string, id: string) => {
              updates.push({ id, values })
              return { error: null }
            },
          }),
        }
      },
    } as unknown as SupabaseClient
    return { db, del, updates }
  }

  it('refuses while an agent depends on this tag alone', async () => {
    const { db, del } = fakeDb([{ id: 't' }])
    await expect(
      deleteTag(db, 'acc', 't', { agents: [{ id: 'a', name: 'SDR', onlyTag: true }], otherAgentIds: [] }),
    ).rejects.toMatchObject({ reason: 'agent-only-tag' })
    expect(del).not.toHaveBeenCalled()
  })

  it('says so when nothing was deleted (not an admin)', async () => {
    const { db } = fakeDb([])
    const err = await deleteTag(db, 'acc', 't', { agents: [], otherAgentIds: [] }).catch((e) => e)
    expect(err).toBeInstanceOf(TagDeleteError)
    expect(err.reason).toBe('not-deleted')
  })

  it('takes the tag out of the agents that kept it', async () => {
    const { db, updates } = fakeDb(
      [{ id: 't' }],
      [
        { id: 'a', audience_tag_ids: ['t', 'x'] },
        { id: 'c', audience_tag_ids: ['t'] },
      ],
    )
    await deleteTag(db, 'acc', 't', { agents: [{ id: 'a', name: 'SDR', onlyTag: false }], otherAgentIds: ['c'] })
    expect(updates).toEqual([
      { id: 'a', values: { audience_tag_ids: ['x'] } },
      { id: 'c', values: { audience_tag_ids: [] } },
    ])
  })
})
