import { beforeEach, describe, expect, it, vi } from 'vitest'

import { fakeDb, type Row } from '@/lib/leads/fake-db.test-helper'

// ---------------------------------------------------------------------
// "Descartar" on the "esperando resposta há…" warning: both waits go,
// nothing else changes, and another CRM's conversation is untouched.
// ---------------------------------------------------------------------

let tables: Record<string, Row[]> = {}

vi.mock('@/lib/auth/account', () => ({
  requireRole: vi.fn(async () => ({ supabase: fakeDb(tables), accountId: 'acc-1', userId: 'user-1' })),
  toErrorResponse: (err: unknown) => new Response(JSON.stringify({ error: String(err) }), { status: 500 }),
}))

import { POST } from './route'

const call = (id: string) =>
  POST(new Request(`http://localhost/api/conversations/${id}/descartar-aviso`, { method: 'POST' }), {
    params: Promise.resolve({ id }),
  })

beforeEach(() => {
  tables = {
    conversations: [
      {
        id: 'conv-1',
        account_id: 'acc-1',
        needs_human_since: '2026-12-11T10:00:00Z',
        awaiting_reply_since: '2026-12-11T09:58:00Z',
        ai_autoreply_disabled: true,
        assigned_agent_id: 'user-1',
        status: 'open',
      },
      { id: 'conv-x', account_id: 'acc-2', needs_human_since: '2026-12-11T10:00:00Z', awaiting_reply_since: null },
    ],
  }
})

describe('POST /api/conversations/[id]/descartar-aviso', () => {
  it('clears both waits and keeps the rest', async () => {
    const res = await call('conv-1')
    expect(res.status).toBe(200)
    expect(tables.conversations[0]).toMatchObject({
      needs_human_since: null,
      awaiting_reply_since: null,
      ai_autoreply_disabled: true,
      assigned_agent_id: 'user-1',
      status: 'open',
    })
  })

  it("leaves another CRM's conversation alone", async () => {
    const res = await call('conv-x')
    expect(res.status).toBe(404)
    expect(tables.conversations[1].needs_human_since).toBe('2026-12-11T10:00:00Z')
  })
})
