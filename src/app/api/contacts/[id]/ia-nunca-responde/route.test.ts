import { beforeEach, describe, expect, it, vi } from 'vitest'

import { fakeDb, type Row } from '@/lib/leads/fake-db.test-helper'

// ---------------------------------------------------------------------
// The inbox's right-click "IA nunca responde": a shortcut to the tags
// marked that way (097). Pinned: it reuses the CRM's own tag (or makes
// one), "Deixar a IA responder" takes every marked tag off, and nothing
// reaches a contact of another CRM.
// ---------------------------------------------------------------------

let tables: Record<string, Row[]> = {}

vi.mock('@/lib/auth/account', () => ({
  requireRole: vi.fn(async () => ({ accountId: 'acc-1', userId: 'user-1' })),
  toErrorResponse: (err: unknown) => new Response(JSON.stringify({ error: String(err) }), { status: 500 }),
}))

vi.mock('@/lib/ai/admin-client', () => ({
  supabaseAdmin: () => fakeDb(tables),
}))

import { POST } from './route'

function call(id: string, body: unknown) {
  return POST(
    new Request(`http://localhost/api/contacts/${id}/ia-nunca-responde`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    }),
    { params: Promise.resolve({ id }) },
  )
}

const tagsOf = (contactId: string) =>
  tables.contact_tags.filter((l) => l.contact_id === contactId).map((l) => l.tag_id)

beforeEach(() => {
  tables = {
    contacts: [
      { id: 'c-1', account_id: 'acc-1' },
      { id: 'c-other', account_id: 'acc-2' },
    ],
    tags: [{ id: 't-vip', account_id: 'acc-1', name: 'VIP', ai_never_reply: false }],
    contact_tags: [{ id: 'l-1', contact_id: 'c-1', tag_id: 't-vip' }],
  }
})

describe('POST /api/contacts/[id]/ia-nunca-responde', () => {
  it('creates the "IA nunca responde" tag when the CRM has none, and puts it on', async () => {
    const res = await call('c-1', { ligar: true })
    expect(res.status).toBe(200)
    const created = tables.tags.find((t) => t.name === 'IA nunca responde')
    expect(created).toMatchObject({ account_id: 'acc-1', ai_never_reply: true })
    expect(tagsOf('c-1')).toEqual(['t-vip', created!.id])
  })

  it('reuses a tag already marked "IA nunca responde"', async () => {
    tables.tags.push({ id: 't-fornecedor', account_id: 'acc-1', name: 'Fornecedor', ai_never_reply: true })
    await call('c-1', { ligar: true })
    expect(tables.tags).toHaveLength(2)
    expect(tagsOf('c-1')).toContain('t-fornecedor')
  })

  it('marks an unmarked tag with that name instead of making a second one', async () => {
    tables.tags.push({ id: 't-nome', account_id: 'acc-1', name: 'ia nunca responde', ai_never_reply: false })
    await call('c-1', { ligar: true })
    expect(tables.tags).toHaveLength(2)
    expect(tables.tags.find((t) => t.id === 't-nome')?.ai_never_reply).toBe(true)
    expect(tagsOf('c-1')).toContain('t-nome')
  })

  it('"Deixar a IA responder" takes off every marked tag and keeps the others', async () => {
    tables.tags.push(
      { id: 't-a', account_id: 'acc-1', name: 'IA nunca responde', ai_never_reply: true },
      { id: 't-b', account_id: 'acc-1', name: 'Fornecedor', ai_never_reply: true },
    )
    tables.contact_tags.push(
      { id: 'l-2', contact_id: 'c-1', tag_id: 't-a' },
      { id: 'l-3', contact_id: 'c-1', tag_id: 't-b' },
    )
    const res = await call('c-1', { ligar: false })
    expect(res.status).toBe(200)
    expect(tagsOf('c-1')).toEqual(['t-vip'])
  })

  it('refuses a contact of another CRM', async () => {
    const res = await call('c-other', { ligar: true })
    expect(res.status).toBe(404)
    expect(tables.contact_tags).toHaveLength(1)
  })

  it('asks for ligar', async () => {
    const res = await call('c-1', {})
    expect(res.status).toBe(400)
  })
})
