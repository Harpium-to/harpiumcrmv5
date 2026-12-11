import { describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/flows/admin-client', () => ({ supabaseAdmin: () => null }))

import { iaPodeEnviar } from './ia-desligada'

// ---------------------------------------------------------------------
// The send-time gate: may an AI text leave this CRM right now?
// The agents screen is the switch once a CRM has agents; the single
// assistant's auto-reply counts only for a CRM that never created one.
// ---------------------------------------------------------------------

const ACC = 'acc-1'

type Cfg = { is_active: boolean; auto_reply_enabled: boolean }
type AgentRow = { id: string; is_active: boolean }

function fakeDb(cfg: Cfg | null, agents: AgentRow[], opts: { agentsError?: boolean } = {}) {
  return {
    from(table: string) {
      const filters: [string, unknown][] = []
      const rows = () =>
        table === 'agents'
          ? agents.filter((a) => filters.every(([col, v]) => col === 'account_id' || (a as never)[col] === v))
          : []
      const b = {
        select: () => b,
        eq: (col: string, v: unknown) => {
          filters.push([col, v])
          return b
        },
        maybeSingle: async () => {
          if (table === 'ai_configs') return { data: cfg, error: null }
          const r = rows()[0]
          return { data: r ?? null, error: opts.agentsError ? { message: 'x' } : null }
        },
        then: (res: (v: unknown) => unknown) =>
          Promise.resolve(
            opts.agentsError
              ? { count: null, error: { message: 'x' } }
              : { count: rows().length, error: null },
          ).then(res),
      }
      return b
    },
  } as never
}

describe('iaPodeEnviar', () => {
  it('a CRM without agents follows the auto-reply switch', async () => {
    expect(await iaPodeEnviar(fakeDb({ is_active: true, auto_reply_enabled: true }, []), ACC)).toBe(true)
    expect(await iaPodeEnviar(fakeDb({ is_active: true, auto_reply_enabled: false }, []), ACC)).toBe(false)
  })

  it('every agent off: nothing goes, even with the old auto-reply switch left on', async () => {
    const db = fakeDb({ is_active: true, auto_reply_enabled: true }, [{ id: 'ag-1', is_active: false }])
    expect(await iaPodeEnviar(db, ACC)).toBe(false)
  })

  it('an active agent lets the AI speak, whatever the old switch says', async () => {
    const db = fakeDb({ is_active: true, auto_reply_enabled: false }, [{ id: 'ag-1', is_active: true }])
    expect(await iaPodeEnviar(db, ACC)).toBe(true)
  })

  it('the master switch off blocks everything', async () => {
    const db = fakeDb({ is_active: false, auto_reply_enabled: true }, [{ id: 'ag-1', is_active: true }])
    expect(await iaPodeEnviar(db, ACC)).toBe(false)
  })

  it('given an agent, that agent must still be active', async () => {
    const agents = [
      { id: 'ag-1', is_active: false },
      { id: 'ag-2', is_active: true },
    ]
    const cfg = { is_active: true, auto_reply_enabled: true }
    expect(await iaPodeEnviar(fakeDb(cfg, agents), ACC, 'ag-1')).toBe(false)
    expect(await iaPodeEnviar(fakeDb(cfg, agents), ACC, 'ag-2')).toBe(true)
  })

  it('fails closed when the agents cannot be read', async () => {
    const db = fakeDb({ is_active: true, auto_reply_enabled: true }, [], { agentsError: true })
    expect(await iaPodeEnviar(db, ACC)).toBe(false)
  })
})
