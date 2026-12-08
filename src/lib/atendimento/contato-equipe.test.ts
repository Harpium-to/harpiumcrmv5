import { describe, expect, it, vi } from 'vitest'

import { memoryDb } from '@/lib/testing/memory-supabase'

import { ensureTeamContact } from './contato-equipe'

const ACC = 'acc-1'

function db(contacts: Record<string, unknown>[] = [], tagResult: unknown = { data: 'tag-equipe', error: null }) {
  const mem = memoryDb({
    seed: {
      contacts: contacts.map((c) => ({ account_id: ACC, user_id: 'owner-1', ...c })),
      contact_tags: [],
      accounts: [{ id: ACC, owner_user_id: 'owner-1' }],
      whatsapp_config: [],
    },
  })
  const rpc = vi.fn(async () => tagResult)
  Object.assign(mem.client, { rpc })
  return { mem, rpc }
}

describe('ensureTeamContact', () => {
  it('creates the contact with the person name and the "Equipe" tag', async () => {
    const { mem, rpc } = db()
    const id = await ensureTeamContact(mem.client, { accountId: ACC, phone: '+55 11 99999-1234', name: 'Ana Gestora' })
    expect(rpc).toHaveBeenCalledWith('ensure_team_tag', { p_account: ACC })
    const contact = mem.rows('contacts').find((c) => c.id === id)
    expect(contact).toMatchObject({ account_id: ACC, user_id: 'owner-1', phone: '5511999991234', name: 'Ana Gestora' })
    expect(mem.rows('contact_tags')).toEqual([expect.objectContaining({ contact_id: id, tag_id: 'tag-equipe' })])
  })

  it('finds the contact the webhook would find (other ninth-digit form) and keeps its name', async () => {
    const { mem } = db([{ id: 'c-old', phone: '551199991234', name: 'Ana (já conversou)' }])
    const id = await ensureTeamContact(mem.client, { accountId: ACC, phone: '5511999991234', name: 'Ana' })
    expect(id).toBe('c-old')
    expect(mem.rows('contacts')).toHaveLength(1)
    expect(mem.rows('contacts')[0].name).toBe('Ana (já conversou)')
    expect(mem.rows('contact_tags')).toEqual([expect.objectContaining({ contact_id: 'c-old', tag_id: 'tag-equipe' })])
  })

  it('does not look at another CRM contact with the same number', async () => {
    const { mem } = db([{ id: 'c-other', account_id: 'acc-2', phone: '5511999991234' }])
    const id = await ensureTeamContact(mem.client, { accountId: ACC, phone: '5511999991234' })
    expect(id).not.toBe('c-other')
  })

  it('fails when the tag cannot be made (098 missing)', async () => {
    const { mem } = db([], { data: null, error: { message: 'function ensure_team_tag does not exist' } })
    await expect(ensureTeamContact(mem.client, { accountId: ACC, phone: '5511999991234' })).rejects.toThrow(
      /etiqueta "Equipe"/,
    )
    expect(mem.rows('contacts')).toHaveLength(0)
  })
})
