import { readFileSync } from 'node:fs'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { AiError, type AiConfig } from './types'
import { MetaApiError } from '@/lib/whatsapp/meta-api'
import { __resetRateLimitForTests } from '@/lib/rate-limit'
import {
  REPLY_FAILURE_CODES,
  classifyReplyFailure,
  parseReplyFailure,
} from './reply-failure'
import { autoReplyStatusFromConfig } from './autoreply-status'
import { DEFAULT_HANDOFF_NOTICE } from './handoff'

// Shared, hoisted mock state so the module mocks can close over it.
const h = vi.hoisted(() => ({
  loadAiConfig: vi.fn(),
  transferirConversa: vi.fn(),
  loadHandoffContext: vi.fn(),
  buildConversationContext: vi.fn(),
  retrieveKnowledge: vi.fn(),
  generateReply: vi.fn(),
  engineSendText: vi.fn(),
  react: vi.fn(),
  schedule: vi.fn(),
  iaPodeEnviar: vi.fn(),
  state: {
    conv: null as Record<string, unknown> | null,
    autoResponders: [] as { id: string }[],
    /** Rows `loadActiveAgents` sees. Empty → single-assistant mode. */
    agents: [] as Record<string, unknown>[],
    /** Agents switched off: not loaded, but counted by
     *  `accountHasAgents` — a CRM with any agent has no single assistant. */
    inactiveAgents: 0,
    claim: true as boolean | string,
    /** Does the guarded handoff UPDATE (`… AND ai_autoreply_disabled =
     *  false`) match the row? false simulates losing that race. */
    handoffMatches: true as boolean,
    /** When someone on the team last wrote here (retomar-ia), or none. */
    lastTeamMessageAt: null as string | null,
    /** The last `conversations` UPDATE payload that carried the pause. */
    updatePayload: null as Record<string, unknown> | null,
    /** Every `conversations` UPDATE, with the filters it was scoped by. */
    convUpdates: [] as {
      payload: Record<string, unknown>
      filters: [string, unknown][]
    }[],
    rpcCalls: [] as { name: string; args: unknown }[],
    runInserts: [] as Record<string, unknown>[],
    runUpdates: [] as Record<string, unknown>[],
    /** `ai_pending_replies` (090); null = a database without it. */
    pending: null as Record<string, unknown>[] | null,
    /** The contact's tag ids (`contact_tags`). */
    contactTags: [] as string[],
    /** Of those, the ones marked "IA nunca responde" (097). */
    blockingTags: [] as string[],
  },
}))

vi.mock('./config', () => ({ loadAiConfig: h.loadAiConfig }))
vi.mock('@/lib/atendimento/transferir', () => ({ transferirConversa: h.transferirConversa }))
vi.mock('@/lib/atendimento/destino', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/atendimento/destino')>()),
  loadHandoffContext: h.loadHandoffContext,
}))
vi.mock('./context', () => ({ buildConversationContext: h.buildConversationContext }))
vi.mock('./knowledge', () => ({ retrieveKnowledge: h.retrieveKnowledge }))
vi.mock('./generate', () => ({ generateReply: h.generateReply }))
vi.mock('@/lib/flows/meta-send', () => ({ engineSendText: h.engineSendText }))
vi.mock('@/lib/channels/reaction', () => ({ reactToLastCustomerMessage: h.react }))
vi.mock('@/lib/scheduled/messages', () => ({ createScheduledMessage: h.schedule }))
vi.mock('@/lib/ai/ia-desligada', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./ia-desligada')>()),
  iaPodeEnviar: h.iaPodeEnviar,
}))
vi.mock('./admin-client', () => {
  /** A PostgREST-ish builder: chainable, and awaitable at any point. */
  function chain(result: () => unknown, extra: Record<string, unknown> = {}) {
    const c: Record<string, unknown> = {
      select: () => c,
      eq: () => c,
      neq: () => c,
      in: () => c,
      gt: () => c,
      lt: () => c,
      not: () => c,
      order: () => c,
      limit: () => c,
      then: (ok: (v: unknown) => unknown, ko?: (e: unknown) => unknown) =>
        Promise.resolve(result()).then(ok, ko),
      ...extra,
    }
    return c
  }

  /** An in-memory table: insert, filtered update and single read. */
  function memTable(rows: Record<string, unknown>[]) {
    type Filter = (r: Record<string, unknown>) => boolean
    const where = (filters: Filter[]) => rows.filter((r) => filters.every((f) => f(r)))
    return {
      insert: (row: Record<string, unknown>) => {
        const r = { id: `pending-${rows.length + 1}`, status: 'writing', ...row }
        rows.push(r)
        return { select: () => ({ single: () => Promise.resolve({ data: r, error: null }) }) }
      },
      update: (patch: Record<string, unknown>) => {
        const filters: Filter[] = []
        const apply = () => {
          const hit = where(filters)
          for (const r of hit) Object.assign(r, patch)
          return { data: hit.map((r) => ({ ...r })), error: null }
        }
        const b: Record<string, unknown> = {
          eq: (col: string, v: unknown) => (filters.push((r) => r[col] === v), b),
          in: (col: string, vs: unknown[]) => (filters.push((r) => vs.includes(r[col])), b),
          select: () => Promise.resolve(apply()),
          then: (ok: (v: unknown) => unknown, ko?: (e: unknown) => unknown) =>
            Promise.resolve(apply()).then(ok, ko),
        }
        return b
      },
      select: () => {
        const filters: Filter[] = []
        const b: Record<string, unknown> = {
          eq: (col: string, v: unknown) => (filters.push((r) => r[col] === v), b),
          maybeSingle: () => Promise.resolve({ data: where(filters)[0] ?? null, error: null }),
        }
        return b
      },
    }
  }

  return {
    supabaseAdmin: () => ({
      from: (table: string) => {
        if (table === 'ai_pending_replies' && h.state.pending) {
          return memTable(h.state.pending)
        }
        if (table === 'automations') {
          return chain(() => ({ data: h.state.autoResponders, error: null }))
        }
        if (table === 'contact_tags') {
          return chain(() => ({
            data: h.state.contactTags.map((tag_id) => ({
              tag_id,
              tags: { name: tag_id, ai_never_reply: h.state.blockingTags.includes(tag_id) },
            })),
            error: null,
          }))
        }
        if (table === 'agents') {
          return chain(() => ({
            data: h.state.agents,
            count: h.state.agents.length + h.state.inactiveAgents,
            error: null,
          }))
        }
        if (table === 'agent_runs') {
          return {
            insert: (row: Record<string, unknown>) => {
              h.state.runInserts.push(row)
              return chain(() => ({ error: null }), {
                single: () =>
                  Promise.resolve({ data: { id: 'run-1' }, error: null }),
              })
            },
            update: (row: Record<string, unknown>) => {
              h.state.runUpdates.push(row)
              return chain(() => ({ error: null }))
            },
          }
        }
        if (table === 'messages') {
          // As the catch-all below, plus the team's last message.
          const m = chain(() => ({ data: null, error: null }))
          m.or = () => m
          m.maybeSingle = () =>
            Promise.resolve({
              data: h.state.lastTeamMessageAt ? { created_at: h.state.lastTeamMessageAt } : null,
              error: null,
            })
          return { insert: () => Promise.resolve({ error: null }), ...m }
        }
        if (table === 'conversations') {
          return {
            select: () => ({
              eq: () => ({
                maybeSingle: () =>
                  Promise.resolve({ data: h.state.conv, error: null }),
              }),
            }),
            update: (payload: Record<string, unknown>) => {
              const entry = { payload, filters: [] as [string, unknown][] }
              h.state.convUpdates.push(entry)
              // A pass between agents re-reads the thread: keep its owner.
              if ('agent_id' in payload && h.state.conv) {
                h.state.conv = { ...h.state.conv, agent_id: payload.agent_id }
              }
              if ('ai_autoreply_disabled' in payload) {
                h.state.updatePayload = payload
              }
              const guarded = () =>
                entry.filters.some(([col]) => col === 'ai_autoreply_disabled')
              const c: Record<string, unknown> = {
                eq: (col: string, value: unknown) => {
                  entry.filters.push([col, value])
                  return c
                },
                is: (col: string, value: unknown) => {
                  entry.filters.push([col, value])
                  return c
                },
                select: () =>
                  Promise.resolve({
                    data:
                      !guarded() || h.state.handoffMatches
                        ? [{ id: 'conv-1' }]
                        : [],
                    error: null,
                  }),
                then: (ok: (v: unknown) => unknown) =>
                  Promise.resolve({ error: null }).then(ok),
              }
              return c
            },
          }
        }
        // ai_usage and anything else: accept writes, return nothing.
        return {
          insert: () => Promise.resolve({ error: null }),
          ...chain(() => ({ data: null, error: null })),
        }
      },
      rpc: (name: string, args: unknown) => {
        h.state.rpcCalls.push({ name, args })
        // claim_ai_reply (090) answers in words; true/false kept as the
        // tests' shorthand for "a slot" / "the cap".
        const claim = h.state.claim as unknown
        const data = claim === true ? 'ok' : claim === false ? 'cap' : claim
        return Promise.resolve({ data, error: null })
      },
    }),
  }
})

import { dispatchInboundToAiReply } from './auto-reply'

const ARGS = {
  accountId: 'acct-1',
  conversationId: 'conv-1',
  contactId: 'contact-1',
  configOwnerUserId: 'user-1',
}

function aiConfig(overrides: Partial<AiConfig> = {}): AiConfig {
  return {
    provider: 'openai',
    model: 'gpt-test',
    apiKey: 'sk-test',
    systemPrompt: null,
    isActive: true,
    autoReplyEnabled: true,
    autoReplyMaxPerConversation: 3,
    splitReplies: false,
    replyDelaySeconds: 0,
    showTyping: false,
    handoffAgentId: null,
    embeddingsApiKey: null,
    ...overrides,
  }
}

/** An `agents` row as PostgREST returns it — the shape `mapAgentRow` reads. */
function agentRow(overrides: Record<string, unknown> = {}) {
  return {
    id: 'agent-1',
    account_id: 'acct-1',
    name: 'Atendimento Harpium',
    role: 'support',
    avatar_url: null,
    objective: null,
    autonomy: 1,
    tools: [],
    channels: ['whatsapp'],
    require_approval_for: [],
    work_days: [1, 2, 3, 4, 5],
    work_start: '09:00',
    work_end: '18:00',
    timezone: 'America/Sao_Paulo',
    goals: {},
    status: 'idle',
    status_detail: null,
    status_changed_at: '2026-01-01T00:00:00.000Z',
    cost_usd: '0',
    department: 'Atendimento',
    system_prompt: 'Você atende clientes da Harpium.',
    model: null,
    keywords: [],
    priority: 0,
    is_fallback: true,
    is_active: true,
    max_replies_per_conversation: 10,
    handoff_agent_id: null,
    created_at: '2026-01-01T00:00:00.000Z',
    updated_at: '2026-01-01T00:00:00.000Z',
    ...overrides,
  }
}

function conv(overrides: Record<string, unknown> = {}) {
  return {
    assigned_agent_id: null,
    ai_autoreply_disabled: false,
    ai_reply_count: 0,
    agent_id: null,
    ...overrides,
  }
}

/** Every run outcome written, in order: instant rows and closed runs. */
function runOutcomes() {
  return [
    ...h.state.runInserts.filter((r) => r.status !== 'running'),
    ...h.state.runUpdates,
  ].map((r) => ({ status: r.status, reason: r.reason ?? null }))
}

beforeEach(() => {
  __resetRateLimitForTests()
  h.state.conv = conv()
  h.state.autoResponders = []
  h.state.agents = []
  h.state.inactiveAgents = 0
  h.state.claim = true
  h.state.handoffMatches = true
  h.state.lastTeamMessageAt = null
  h.state.updatePayload = null
  h.state.convUpdates = []
  h.state.rpcCalls = []
  h.state.runInserts = []
  h.state.runUpdates = []
  h.state.pending = null
  h.state.contactTags = []
  h.state.blockingTags = []
  h.loadAiConfig.mockResolvedValue(aiConfig())
  h.buildConversationContext.mockResolvedValue([{ role: 'user', content: 'hi' }])
  h.retrieveKnowledge.mockResolvedValue([])
  h.generateReply.mockResolvedValue({ text: 'Hello!', handoff: false })
  h.engineSendText.mockResolvedValue({ whatsapp_message_id: 'm1' })
  // No setores (a database before 077): the handoff uses the old
  // "Passar para" person, as it always did.
  h.loadHandoffContext.mockResolvedValue(null)
  h.transferirConversa.mockResolvedValue({ ok: true, changed: true })
  h.react.mockReset().mockResolvedValue(true)
  h.schedule.mockReset().mockResolvedValue({})
  h.iaPodeEnviar.mockReset().mockResolvedValue(true)
})

describe('dispatchInboundToAiReply — what it tells the arrival rule', () => {
  it('"off" when no AI answers this CRM', async () => {
    h.loadAiConfig.mockResolvedValue(null)
    await expect(dispatchInboundToAiReply(ARGS)).resolves.toBe('off')
  })

  it('"off" when the single assistant is switched off', async () => {
    h.loadAiConfig.mockResolvedValue(aiConfig({ autoReplyEnabled: false }))
    await expect(dispatchInboundToAiReply(ARGS)).resolves.toBe('off')
  })

  it('"engaged" when it answered', async () => {
    await expect(dispatchInboundToAiReply(ARGS)).resolves.toBe('engaged')
  })
})

describe('dispatchInboundToAiReply — eligibility gates', () => {
  it('claims a slot and sends on the happy path', async () => {
    await dispatchInboundToAiReply(ARGS)
    expect(h.state.rpcCalls).toEqual([
      {
        name: 'claim_ai_reply',
        args: { p_conversation_id: 'conv-1', p_max_replies: 3 },
      },
    ])
    expect(h.engineSendText).toHaveBeenCalledWith(
      expect.objectContaining({ conversationId: 'conv-1', text: 'Hello!' }),
    )
  })

  it('sends nothing when the AI was switched off while it wrote', async () => {
    h.iaPodeEnviar.mockResolvedValue(false)
    await expect(dispatchInboundToAiReply(ARGS)).resolves.toBe('engaged')
    expect(h.engineSendText).not.toHaveBeenCalled()
  })

  it('grounds the reply in retrieved knowledge', async () => {
    h.retrieveKnowledge.mockResolvedValue(['Returns accepted within 30 days.'])
    await dispatchInboundToAiReply(ARGS)
    expect(h.retrieveKnowledge).toHaveBeenCalled()
    const systemPrompt = h.generateReply.mock.calls[0][0].systemPrompt as string
    expect(systemPrompt).toContain('Returns accepted within 30 days.')
  })

  it('quotes the greeting an automation already sent, so the AI does not greet again', async () => {
    h.buildConversationContext.mockResolvedValue([
      { role: 'assistant', content: 'Oi, Ana! Vi que você respondeu nosso quiz.' },
      { role: 'user', content: 'oi, quero saber o preço' },
    ])
    await dispatchInboundToAiReply(ARGS)
    const systemPrompt = h.generateReply.mock.calls[0][0].systemPrompt as string
    expect(systemPrompt).toContain(
      'The business already greeted this customer in this conversation: "Oi, Ana! Vi que você respondeu nosso quiz."',
    )
  })

  it('stands down when an active message-level automation exists', async () => {
    h.state.autoResponders = [{ id: 'auto-1' }]
    await dispatchInboundToAiReply(ARGS)
    expect(h.generateReply).not.toHaveBeenCalled()
    expect(h.engineSendText).not.toHaveBeenCalled()
  })

  it('drops the reply when the atomic slot claim loses the race', async () => {
    h.state.claim = false
    await dispatchInboundToAiReply(ARGS)
    // It still attempts the claim; the generated reply is not sent —
    // the cap is spent, so the customer gets the handoff notice.
    expect(h.state.rpcCalls).toHaveLength(1)
    expect(h.engineSendText).toHaveBeenCalledTimes(1)
    expect(h.engineSendText).toHaveBeenCalledWith(
      expect.objectContaining({ text: DEFAULT_HANDOFF_NOTICE }),
    )
  })

  it('skips when AI is off / not configured', async () => {
    h.loadAiConfig.mockResolvedValue(null)
    await dispatchInboundToAiReply(ARGS)
    expect(h.generateReply).not.toHaveBeenCalled()
    expect(h.engineSendText).not.toHaveBeenCalled()
  })

  it('skips when auto-reply is disabled for the account', async () => {
    h.loadAiConfig.mockResolvedValue(aiConfig({ autoReplyEnabled: false }))
    await dispatchInboundToAiReply(ARGS)
    expect(h.engineSendText).not.toHaveBeenCalled()
  })

  it('skips when a human agent is assigned', async () => {
    h.state.conv = conv({ assigned_agent_id: 'agent-9' })
    await dispatchInboundToAiReply(ARGS)
    expect(h.engineSendText).not.toHaveBeenCalled()
  })

  it('skips when auto-reply was disabled on this conversation', async () => {
    h.state.conv = conv({ ai_autoreply_disabled: true })
    await dispatchInboundToAiReply(ARGS)
    expect(h.engineSendText).not.toHaveBeenCalled()
  })

  it('stays off while the team wrote in the last 12 hours', async () => {
    h.state.conv = conv({
      ai_autoreply_disabled: true,
      needs_human_since: new Date(Date.now() - 20 * 3_600_000).toISOString(),
    })
    h.state.lastTeamMessageAt = new Date(Date.now() - 2 * 3_600_000).toISOString()
    await dispatchInboundToAiReply(ARGS)
    expect(h.engineSendText).not.toHaveBeenCalled()
    expect(h.state.convUpdates.some((u) => u.payload.ai_autoreply_disabled === false)).toBe(false)
  })

  it('comes back by itself after 12 hours without the team', async () => {
    h.state.conv = conv({
      ai_autoreply_disabled: true,
      needs_human_since: new Date(Date.now() - 30 * 3_600_000).toISOString(),
    })
    h.state.lastTeamMessageAt = new Date(Date.now() - 13 * 3_600_000).toISOString()
    await dispatchInboundToAiReply(ARGS)
    const resumed = h.state.convUpdates.find((u) => u.payload.ai_autoreply_disabled === false)
    expect(resumed?.payload).toMatchObject({ ai_autoreply_disabled: false, ai_reply_count: 0, ai_handoff_summary: null })
    // Only a paused, ownerless conversation flips.
    expect(resumed?.filters).toEqual(
      expect.arrayContaining([
        ['ai_autoreply_disabled', true],
        ['assigned_agent_id', null],
      ]),
    )
    expect(h.engineSendText).toHaveBeenCalled()
  })

  it('skips when there is nothing to reply to', async () => {
    h.buildConversationContext.mockResolvedValue([])
    await dispatchInboundToAiReply(ARGS)
    expect(h.generateReply).not.toHaveBeenCalled()
    expect(h.engineSendText).not.toHaveBeenCalled()
  })
})

describe('dispatchInboundToAiReply — handoff', () => {
  const NOTICE = 'Vou chamar o Marcelo, nosso especialista, para montar sua proposta.'

  it('pauses the bot and tells the customer in the model’s own words', async () => {
    h.generateReply.mockResolvedValue({ text: NOTICE, handoff: true })
    await dispatchInboundToAiReply(ARGS)
    expect(h.state.updatePayload).toMatchObject({ ai_autoreply_disabled: true })
    expect(h.engineSendText).toHaveBeenCalledTimes(1)
    expect(h.engineSendText).toHaveBeenCalledWith(
      expect.objectContaining({ conversationId: 'conv-1', text: NOTICE }),
    )
    // The bot's last word on the thread, not another turn: no reply slot.
    expect(h.state.rpcCalls).toHaveLength(0)
    expect(h.state.updatePayload?.ai_handoff_summary).toContain(
      'A IA passou a conversa para a equipe',
    )
    // The model's own call — no cap wording.
    expect(h.state.updatePayload?.ai_handoff_summary).not.toContain('limite')
    // No handoff target configured → conversation left unassigned.
    expect(h.state.updatePayload).not.toHaveProperty('assigned_agent_id')
  })

  it.each([
    ['the bare marker', { text: '', handoff: true }],
    ['an empty answer', { text: '', handoff: false }],
  ])('never hands off in silence — a default notice for %s', async (_, reply) => {
    h.generateReply.mockResolvedValue(reply)
    await dispatchInboundToAiReply(ARGS)
    expect(h.state.updatePayload).toMatchObject({ ai_autoreply_disabled: true })
    expect(h.engineSendText).toHaveBeenCalledWith(
      expect.objectContaining({ text: DEFAULT_HANDOFF_NOTICE }),
    )
  })

  it('pauses before it sends', async () => {
    h.generateReply.mockResolvedValue({ text: NOTICE, handoff: true })
    let pausedAtSend: unknown = 'not sent'
    h.engineSendText.mockImplementation(async () => {
      pausedAtSend = h.state.updatePayload?.ai_autoreply_disabled
      return { whatsapp_message_id: 'm1' }
    })
    await dispatchInboundToAiReply(ARGS)
    expect(pausedAtSend).toBe(true)
  })

  it('stays quiet when a human took over while the model was thinking', async () => {
    h.generateReply.mockResolvedValue({ text: NOTICE, handoff: true })
    h.state.handoffMatches = false // the guarded pause matched no row
    await dispatchInboundToAiReply(ARGS)
    expect(h.engineSendText).not.toHaveBeenCalled()
  })

  it('routes to the configured handoff agent on handoff', async () => {
    h.loadAiConfig.mockResolvedValue(aiConfig({ handoffAgentId: 'agent-7' }))
    h.generateReply.mockResolvedValue({ text: '', handoff: true })
    await dispatchInboundToAiReply(ARGS)
    // The pause and the note land first; the owner changes through the
    // one transfer path (history + notification), never in this write.
    expect(h.state.updatePayload).toMatchObject({ ai_autoreply_disabled: true })
    expect(h.state.updatePayload).not.toHaveProperty('assigned_agent_id')
    expect(h.transferirConversa).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        conversationId: ARGS.conversationId,
        target: { kind: 'pessoa', userId: 'agent-7' },
        source: 'ia',
        onlyIfUnassigned: true,
      }),
    )
  })

  it('sends it to the setor the AI named, when the AI may choose', async () => {
    h.loadAiConfig.mockResolvedValue(aiConfig({ handoffAgentId: 'agent-7' }))
    h.loadHandoffContext.mockResolvedValue({
      teams: [
        { id: 'team-fin', code: 'financeiro', name: 'Financeiro', description: 'boletos, parcelamento', isEntry: false },
        { id: 'team-rec', code: 'recepcao', name: 'Recepção', description: 'dúvidas gerais', isEntry: true },
      ],
      entryTeamId: 'team-rec',
      account: { mode: 'ia_escolhe', teamId: null, userId: 'agent-7' },
      agent: null,
    })
    h.generateReply.mockResolvedValue({
      text: 'Vou te passar para o financeiro.',
      handoff: true,
      handoffTeam: 'financeiro',
    })
    await dispatchInboundToAiReply(ARGS)

    // The AI read the setores and the marker it must write.
    const prompt = h.generateReply.mock.calls[0][0].systemPrompt as string
    expect(prompt).toContain('- financeiro: Financeiro — boletos, parcelamento')
    expect(prompt).toContain('[[HANDOFF <code>]]')
    expect(h.transferirConversa).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ target: { kind: 'setor', teamId: 'team-fin' }, source: 'ia' }),
    )
  })

  it('falls back to the entry setor when the AI does not name one', async () => {
    h.loadAiConfig.mockResolvedValue(aiConfig())
    h.loadHandoffContext.mockResolvedValue({
      teams: [{ id: 'team-rec', code: 'recepcao', name: 'Recepção', description: null, isEntry: true }],
      entryTeamId: 'team-rec',
      account: { mode: null, teamId: null, userId: null },
      agent: null,
    })
    h.generateReply.mockResolvedValue({ text: '', handoff: true })
    await dispatchInboundToAiReply(ARGS)
    expect(h.transferirConversa).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ target: { kind: 'setor', teamId: 'team-rec' } }),
    )
  })

  describe('in agent mode', () => {
    beforeEach(() => {
      h.state.agents = [agentRow()]
    })

    it('records the notice as the run’s output', async () => {
      h.generateReply.mockResolvedValue({ text: NOTICE, handoff: true })
      await dispatchInboundToAiReply(ARGS)
      expect(runOutcomes()).toEqual([{ status: 'handoff', reason: null }])
      expect(h.state.runUpdates[0].output_preview).toBe(NOTICE)
    })

    it('records why the customer got nothing when the notice fails', async () => {
      h.generateReply.mockResolvedValue({ text: '', handoff: true })
      const message = '(#131030) Recipient phone number not in allowed list'
      h.engineSendText.mockRejectedValue(new MetaApiError(message, 131030))
      await expect(dispatchInboundToAiReply(ARGS)).resolves.toBe('engaged')
      // Still paused: the thread belongs to a human either way.
      expect(h.state.updatePayload).toMatchObject({ ai_autoreply_disabled: true })
      expect(runOutcomes()).toEqual([
        { status: 'failed', reason: `whatsapp_not_in_allowed_list: ${message}` },
      ])
    })

    it('records a skip when a human took over mid-generation', async () => {
      h.generateReply.mockResolvedValue({ text: NOTICE, handoff: true })
      h.state.handoffMatches = false
      await dispatchInboundToAiReply(ARGS)
      expect(runOutcomes()).toEqual([{ status: 'skipped', reason: 'handed_off' }])
    })
  })
})

// ------------------------------------------------------------------
// 1. Reply cap → handoff, not silence.
//
// The settings screen promises that at the limit the bot "pausa e
// direciona a conversa com uma nota". It used to log a skip and
// return, leaving the customer unanswered and nobody told.
// ------------------------------------------------------------------
describe('dispatchInboundToAiReply — reply cap hands off', () => {
  it('pauses the bot, leaves a cap note and tells the customer', async () => {
    h.state.conv = conv({ ai_reply_count: 3 })
    let pausedAtSend: unknown = 'not sent'
    h.engineSendText.mockImplementation(async () => {
      pausedAtSend = h.state.updatePayload?.ai_autoreply_disabled
      return { whatsapp_message_id: 'm1' }
    })
    await dispatchInboundToAiReply(ARGS)

    expect(h.generateReply).not.toHaveBeenCalled()
    expect(h.engineSendText).toHaveBeenCalledTimes(1)
    expect(h.engineSendText).toHaveBeenCalledWith(
      expect.objectContaining({ conversationId: 'conv-1', text: DEFAULT_HANDOFF_NOTICE }),
    )
    // Paused first; and the notice is not another turn — no slot.
    expect(pausedAtSend).toBe(true)
    expect(h.state.rpcCalls).toHaveLength(0)
    expect(h.state.updatePayload).toMatchObject({ ai_autoreply_disabled: true })
    expect(h.state.updatePayload?.ai_handoff_summary).toBe(
      '🤖 A IA passou a conversa para a equipe depois de 3 respostas (limite da conversa). Última mensagem do cliente: “hi”',
    )
    // No target configured → left in the shared queue.
    expect(h.state.updatePayload).not.toHaveProperty('assigned_agent_id')
  })

  it('with no cap (090), a long thread is still answered', async () => {
    h.state.conv = conv({ ai_reply_count: 50 })
    h.loadAiConfig.mockResolvedValue(
      aiConfig({ autoReplyEnabled: true, autoReplyMaxPerConversation: null }),
    )
    await dispatchInboundToAiReply(ARGS)
    expect(h.state.rpcCalls).toEqual([
      { name: 'claim_ai_reply', args: { p_conversation_id: 'conv-1', p_max_replies: null } },
    ])
    expect(h.engineSendText).toHaveBeenCalledWith(expect.objectContaining({ text: 'Hello!' }))
  })

  it('stops a reply loop and calls a person (090)', async () => {
    h.state.claim = 'loop'
    await dispatchInboundToAiReply(ARGS)
    expect(h.engineSendText).toHaveBeenCalledTimes(1)
    expect(h.engineSendText).toHaveBeenCalledWith(
      expect.objectContaining({ text: DEFAULT_HANDOFF_NOTICE }),
    )
    expect(h.state.updatePayload).toMatchObject({ ai_autoreply_disabled: true })
    expect(h.state.updatePayload?.ai_handoff_summary).toContain('pode ser um robô do outro lado')
  })

  it('only writes while the bot is still on, so it hands off once', async () => {
    h.state.conv = conv({ ai_reply_count: 3 })
    await dispatchInboundToAiReply(ARGS)
    expect(h.state.convUpdates[0].filters).toEqual(
      expect.arrayContaining([
        ['id', 'conv-1'],
        ['ai_autoreply_disabled', false],
      ]),
    )
  })

  it('routes to the account handoff target at the cap', async () => {
    h.loadAiConfig.mockResolvedValue(aiConfig({ handoffAgentId: 'human-7' }))
    h.state.conv = conv({ ai_reply_count: 3 })
    await dispatchInboundToAiReply(ARGS)
    expect(h.state.updatePayload).toMatchObject({ ai_autoreply_disabled: true })
    expect(h.transferirConversa).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        target: { kind: 'pessoa', userId: 'human-7' },
        source: 'ia',
        note: expect.stringContaining('Limite de respostas da IA'),
      }),
    )
  })

  it('never overwrites an existing assignment', async () => {
    h.loadAiConfig.mockResolvedValue(aiConfig({ handoffAgentId: 'human-7' }))
    h.state.conv = conv({ ai_reply_count: 3, assigned_agent_id: 'human-1' })
    await dispatchInboundToAiReply(ARGS)
    // A human already owns it: no pause, no reassignment, no reply.
    expect(h.state.convUpdates).toHaveLength(0)
    expect(h.engineSendText).not.toHaveBeenCalled()
    expect(h.transferirConversa).not.toHaveBeenCalled()
  })

  describe('in agent mode', () => {
    beforeEach(() => {
      h.state.agents = [agentRow({ handoff_agent_id: 'human-2' })]
    })

    it('records the run as a handoff and uses the agent’s target', async () => {
      h.state.conv = conv({ ai_reply_count: 10 })
      await dispatchInboundToAiReply(ARGS)

      expect(h.generateReply).not.toHaveBeenCalled()
      expect(h.state.updatePayload).toMatchObject({ ai_autoreply_disabled: true })
      expect(h.transferirConversa).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({ target: { kind: 'pessoa', userId: 'human-2' } }),
      )
      expect(h.state.updatePayload?.ai_handoff_summary).toContain(
        'depois de 10 respostas (limite da conversa)',
      )
      expect(runOutcomes()).toEqual([
        { status: 'handoff', reason: 'reply_cap_reached' },
      ])
      expect(h.state.runInserts[0].output_preview).toBe(DEFAULT_HANDOFF_NOTICE)
    })

    it('records why the customer got nothing when the cap notice fails', async () => {
      h.state.conv = conv({ ai_reply_count: 10 })
      const message = '(#131030) Recipient phone number not in allowed list'
      h.engineSendText.mockRejectedValue(new MetaApiError(message, 131030))
      await expect(dispatchInboundToAiReply(ARGS)).resolves.toBe('engaged')
      // Still paused: the thread belongs to a human either way.
      expect(h.state.updatePayload).toMatchObject({ ai_autoreply_disabled: true })
      expect(runOutcomes()).toEqual([
        { status: 'failed', reason: `whatsapp_not_in_allowed_list: ${message}` },
      ])
    })

    it('uses the agent’s own cap, not the account’s', async () => {
      // 3 is the account cap; the agent allows 10.
      h.state.conv = conv({ ai_reply_count: 3 })
      await dispatchInboundToAiReply(ARGS)
      expect(h.engineSendText).toHaveBeenCalled()
      expect(h.state.updatePayload).toBeNull()
    })

    it('does not hand off again on the next message', async () => {
      // State after the first handoff: paused, count still at the cap.
      h.state.conv = conv({ ai_reply_count: 10, ai_autoreply_disabled: true })
      await dispatchInboundToAiReply(ARGS)
      expect(h.state.convUpdates).toHaveLength(0)
      expect(runOutcomes()).toEqual([{ status: 'skipped', reason: 'handed_off' }])
    })

    it('records a plain skip when a concurrent inbound handed off first', async () => {
      h.state.conv = conv({ ai_reply_count: 10 })
      h.state.handoffMatches = false // the guarded UPDATE matched no row
      await dispatchInboundToAiReply(ARGS)
      expect(runOutcomes()).toEqual([
        { status: 'skipped', reason: 'reply_cap_reached' },
      ])
      // The handoff that won already told the customer.
      expect(h.engineSendText).not.toHaveBeenCalled()
    })

    it('hands off when the cap is lost at the atomic claim', async () => {
      // Read said 9/10, but another inbound took the last slot while
      // this one was generating.
      h.state.conv = conv({ ai_reply_count: 9 })
      h.state.claim = false
      await dispatchInboundToAiReply(ARGS)

      // The reply it generated is dropped for the handoff notice.
      expect(h.engineSendText).toHaveBeenCalledTimes(1)
      expect(h.engineSendText).toHaveBeenCalledWith(
        expect.objectContaining({ text: DEFAULT_HANDOFF_NOTICE }),
      )
      expect(h.state.updatePayload).toMatchObject({ ai_autoreply_disabled: true })
      expect(h.state.updatePayload?.ai_handoff_summary).toContain(
        'depois de 10 respostas (limite da conversa)',
      )
      expect(runOutcomes()).toEqual([
        { status: 'handoff', reason: 'reply_cap_reached' },
      ])
    })
  })
})

// ------------------------------------------------------------------
// 2. The inbox banner must see agent mode.
//
// With an active agent the dispatcher answers and never reads
// `auto_reply_enabled`; a banner gated on that switch alone hid
// "Assumir" / "Retomar IA" from every team running on agents.
// ------------------------------------------------------------------
describe('auto-reply status for the inbox banner', () => {
  const base = { configured: true, has_key: true, is_active: true }

  it('is on in agent mode even with the single-assistant switch off', async () => {
    h.state.agents = [agentRow()]
    h.loadAiConfig.mockResolvedValue(aiConfig({ autoReplyEnabled: false }))
    await dispatchInboundToAiReply(ARGS)

    // The dispatcher answers (a thread with no channel is WhatsApp)…
    expect(h.engineSendText).toHaveBeenCalled()
    // …so the banner must show.
    expect(
      autoReplyStatusFromConfig(
        { ...base, auto_reply_enabled: false, agent_channels: ['whatsapp'] },
        undefined,
      ),
    ).toEqual({ autoReplyOn: true, agentMode: true })
  })

  it('is off without agents when the switch is off — and so is the bot', async () => {
    h.loadAiConfig.mockResolvedValue(aiConfig({ autoReplyEnabled: false }))
    await dispatchInboundToAiReply(ARGS)

    expect(h.engineSendText).not.toHaveBeenCalled()
    expect(
      autoReplyStatusFromConfig(
        { ...base, auto_reply_enabled: false, agent_channels: [] },
        'whatsapp',
      ),
    ).toEqual({ autoReplyOn: false, agentMode: false })
  })

  it('keeps the single-assistant mode on its switch', () => {
    expect(
      autoReplyStatusFromConfig({ ...base, auto_reply_enabled: true }, 'whatsapp'),
    ).toEqual({ autoReplyOn: true, agentMode: false })
  })

  it('is off when AI itself is unavailable, agents or not', () => {
    for (const cfg of [
      null,
      { configured: false, agent_channels: [] },
      { ...base, is_active: false, agent_channels: ['whatsapp'] },
      { ...base, has_key: false, agent_channels: ['whatsapp'] },
    ]) {
      expect(autoReplyStatusFromConfig(cfg, 'whatsapp')).toEqual({
        autoReplyOn: false,
        agentMode: false,
      })
    }
  })
})

// ------------------------------------------------------------------
// 2b. Agents answer only on the channels ticked on them.
//
// Routing used to ignore `agents.channels`, so an agent marked
// WhatsApp-only also answered Instagram DMs. Agent mode is now decided
// per channel, an empty list means the agent talks to no customer, and
// a channel no agent covers falls back to the single assistant and its
// switch. Each case checks the dispatcher and the banner together.
// ------------------------------------------------------------------
describe('dispatchInboundToAiReply — channels', () => {
  const base = { configured: true, has_key: true, is_active: true }

  it('keeps a WhatsApp-only agent off Instagram', async () => {
    h.state.agents = [agentRow({ channels: ['whatsapp'] })]
    h.state.conv = conv({ channel: 'instagram' })
    h.loadAiConfig.mockResolvedValue(aiConfig({ autoReplyEnabled: false }))
    await dispatchInboundToAiReply(ARGS)

    expect(h.generateReply).not.toHaveBeenCalled()
    expect(h.engineSendText).not.toHaveBeenCalled()
    // Not even a skipped run: the agent was never a candidate here.
    expect(h.state.runInserts).toHaveLength(0)
    expect(
      autoReplyStatusFromConfig(
        { ...base, auto_reply_enabled: false, agent_channels: ['whatsapp'] },
        'instagram',
      ),
    ).toEqual({ autoReplyOn: false, agentMode: false })
  })

  it('with agents, a channel no agent covers gets no AI, even with auto-reply on', async () => {
    h.state.agents = [agentRow({ channels: ['whatsapp'] })]
    h.state.conv = conv({ channel: 'instagram' })
    h.loadAiConfig.mockResolvedValue(aiConfig({ autoReplyEnabled: true }))
    expect(await dispatchInboundToAiReply(ARGS)).toBe('off')

    expect(h.generateReply).not.toHaveBeenCalled()
    expect(h.engineSendText).not.toHaveBeenCalled()
    expect(h.state.runInserts).toHaveLength(0)
    expect(
      autoReplyStatusFromConfig(
        { ...base, auto_reply_enabled: true, agent_channels: ['whatsapp'], has_agents: true },
        'instagram',
      ),
    ).toEqual({ autoReplyOn: false, agentMode: false })
  })

  it('every agent switched off: the old auto-reply switch does not bring the AI back', async () => {
    // The agents screen shows "0 ativos"; ai_configs.auto_reply_enabled
    // was left on from before the agents. Nobody answers.
    h.state.agents = []
    h.state.inactiveAgents = 1
    h.state.conv = conv({ channel: 'whatsapp' })
    h.loadAiConfig.mockResolvedValue(aiConfig({ autoReplyEnabled: true }))
    expect(await dispatchInboundToAiReply(ARGS)).toBe('off')

    expect(h.generateReply).not.toHaveBeenCalled()
    expect(h.engineSendText).not.toHaveBeenCalled()
    expect(
      autoReplyStatusFromConfig(
        { ...base, auto_reply_enabled: true, agent_channels: [], has_agents: true },
        'whatsapp',
      ),
    ).toEqual({ autoReplyOn: false, agentMode: false })
  })

  it('a CRM that never created an agent keeps the single assistant', async () => {
    h.state.agents = []
    h.state.inactiveAgents = 0
    h.state.conv = conv({ channel: 'instagram' })
    h.loadAiConfig.mockResolvedValue(aiConfig({ autoReplyEnabled: true }))
    await dispatchInboundToAiReply(ARGS)

    expect(h.generateReply).toHaveBeenCalled()
    // The account's cap (3), and no agent run.
    expect(h.state.rpcCalls).toEqual([
      {
        name: 'claim_ai_reply',
        args: { p_conversation_id: 'conv-1', p_max_replies: 3 },
      },
    ])
    expect(h.state.runInserts).toHaveLength(0)
    expect(
      autoReplyStatusFromConfig(
        { ...base, auto_reply_enabled: true, agent_channels: [], has_agents: false },
        'instagram',
      ),
    ).toEqual({ autoReplyOn: true, agentMode: false })
  })

  it('answers Instagram through an agent that has it ticked', async () => {
    h.state.agents = [agentRow({ channels: ['whatsapp', 'instagram'] })]
    h.state.conv = conv({ channel: 'instagram' })
    h.loadAiConfig.mockResolvedValue(aiConfig({ autoReplyEnabled: false }))
    await dispatchInboundToAiReply(ARGS)

    expect(h.generateReply).toHaveBeenCalled()
    expect(h.state.runInserts[0]).toMatchObject({ agent_id: 'agent-1' })
    expect(
      autoReplyStatusFromConfig(
        {
          ...base,
          auto_reply_enabled: false,
          agent_channels: ['whatsapp', 'instagram'],
        },
        'instagram',
      ),
    ).toEqual({ autoReplyOn: true, agentMode: true })
  })

  it('never lets an agent with no channels answer a customer', async () => {
    // A fallback agent with an empty list — a researcher, say.
    h.state.agents = [agentRow({ channels: [] })]
    h.loadAiConfig.mockResolvedValue(aiConfig({ autoReplyEnabled: false }))
    await dispatchInboundToAiReply(ARGS)

    expect(h.generateReply).not.toHaveBeenCalled()
    expect(h.state.runInserts).toHaveLength(0)
    expect(
      autoReplyStatusFromConfig(
        { ...base, auto_reply_enabled: false, agent_channels: [] },
        'whatsapp',
      ),
    ).toEqual({ autoReplyOn: false, agentMode: false })
  })

  it('re-routes a thread whose owner no longer speaks on its channel', async () => {
    h.state.agents = [
      agentRow({ id: 'agent-wa', channels: ['whatsapp'], is_fallback: false }),
      agentRow({ id: 'agent-ig', channels: ['instagram'], is_fallback: true }),
    ]
    // Stamped before its channels were narrowed to WhatsApp.
    h.state.conv = conv({ channel: 'instagram', agent_id: 'agent-wa' })
    await dispatchInboundToAiReply(ARGS)

    expect(h.state.runInserts[0]).toMatchObject({ agent_id: 'agent-ig' })
    expect(h.state.convUpdates.map((u) => u.payload)).toContainEqual({
      agent_id: 'agent-ig',
    })
  })

  it('keeps a thread with the owner that still speaks on its channel', async () => {
    h.state.agents = [
      agentRow({ id: 'agent-wa', channels: ['whatsapp'], is_fallback: false }),
      agentRow({
        id: 'agent-both',
        channels: ['whatsapp', 'instagram'],
        is_fallback: true,
      }),
    ]
    h.state.conv = conv({ channel: 'whatsapp', agent_id: 'agent-wa' })
    await dispatchInboundToAiReply(ARGS)

    // The fallback would take it on a fresh thread; the owner wins here.
    expect(h.state.runInserts[0]).toMatchObject({ agent_id: 'agent-wa' })
  })
})

// ------------------------------------------------------------------
// 3. A failed reply must be legible from the conversation.
//
// The run's reason now leads with a stable code the inbox translates;
// the raw Meta / provider text follows it for the monitor.
// ------------------------------------------------------------------
describe('dispatchInboundToAiReply — failed replies', () => {
  beforeEach(() => {
    h.state.agents = [agentRow()]
  })

  /** Run one dispatch and return the failed run's parsed reason. */
  async function failedReason() {
    await expect(dispatchInboundToAiReply(ARGS)).resolves.toBe('engaged')
    const failed = h.state.runUpdates.filter((r) => r.status === 'failed')
    expect(failed).toHaveLength(1)
    return failed[0].reason as string
  }

  it.each([
    [131030, '(#131030) Recipient phone number not in allowed list', 'whatsapp_not_in_allowed_list'],
    [131047, '(#131047) Re-engagement message', 'whatsapp_window_closed'],
    [133010, '(#133010) Account not registered', 'whatsapp_number_not_registered'],
  ] as const)(
    'classifies Meta %i on send',
    async (metaCode, message, expected) => {
      h.engineSendText.mockRejectedValue(new MetaApiError(message, metaCode))
      const reason = await failedReason()
      expect(reason).toBe(`${expected}: ${message}`)
      expect(parseReplyFailure(reason)).toEqual({ code: expected, detail: message })
    },
  )

  it('classifies a Meta error by its code even when the text lacks it', async () => {
    h.engineSendText.mockRejectedValue(
      new MetaApiError('Recipient not allowed', 131030),
    )
    expect(parseReplyFailure(await failedReason()).code).toBe(
      'whatsapp_not_in_allowed_list',
    )
  })

  it('classifies a rejected AI key', async () => {
    h.generateReply.mockRejectedValue(
      new AiError('OpenAI rejected the API key: Incorrect API key provided', {
        code: 'invalid_key',
        status: 401,
      }),
    )
    expect(parseReplyFailure(await failedReason()).code).toBe('ai_invalid_key')
    expect(h.engineSendText).not.toHaveBeenCalled()
  })

  it.each([
    'OpenAI rate limit reached: You exceeded your current quota, please check your plan and billing details.',
    'Anthropic API error (400): Your credit balance is too low to access the Anthropic API.',
  ])('classifies an AI account out of credit: %s', async (message) => {
    h.generateReply.mockRejectedValue(
      new AiError(message, { code: 'rate_limited' }),
    )
    expect(parseReplyFailure(await failedReason()).code).toBe('ai_no_credit')
  })

  it('falls back to unknown, keeping the raw detail', async () => {
    h.engineSendText.mockRejectedValue(new Error('socket hang up'))
    expect(parseReplyFailure(await failedReason())).toEqual({
      code: 'unknown',
      detail: 'socket hang up',
    })
  })

  it('never reads a Meta error as an AI billing problem', () => {
    expect(
      classifyReplyFailure(new MetaApiError('(#131042) billing issue', 131042)),
    ).toBe('unknown')
  })

  it('reads reasons stored before the code prefix existed', () => {
    expect(
      parseReplyFailure('(#131030) Recipient phone number not in allowed list'),
    ).toEqual({
      code: 'whatsapp_not_in_allowed_list',
      detail: '(#131030) Recipient phone number not in allowed list',
    })
    expect(parseReplyFailure('claim_slot_failed').code).toBe('unknown')
    expect(parseReplyFailure(null)).toEqual({ code: 'unknown', detail: null })
  })

  it('has a pt and an en notice for every failure code', () => {
    for (const lang of ['pt', 'en']) {
      const messages = JSON.parse(
        readFileSync(new URL(`../../../messages/${lang}.json`, import.meta.url), 'utf8'),
      )
      const failure = messages.Inbox.aiBanner.failure
      expect(failure.title, lang).toBeTruthy()
      for (const code of REPLY_FAILURE_CODES) {
        expect(failure[code], `${lang}: ${code}`).toBeTruthy()
      }
    }
  })
})

describe('dispatchInboundToAiReply — replies that wait and come in parts (090)', () => {
  /** Let the dispatch run until `done()` holds (it awaits a lot). */
  async function until(done: () => boolean) {
    for (let i = 0; i < 500 && !done(); i++) await new Promise((r) => setImmediate(r))
    expect(done()).toBe(true)
  }

  beforeEach(() => {
    h.state.pending = []
    h.generateReply.mockResolvedValue({
      text: 'Oi, Maria!\n\nTemos horário às 15h, quer marcar?',
      handoff: false,
    })
  })

  it('shows the reply while it waits, then sends it in parts', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout'] })
    try {
      h.loadAiConfig.mockResolvedValue(aiConfig({ splitReplies: true, replyDelaySeconds: 5 }))
      const done = dispatchInboundToAiReply(ARGS)
      await until(() => h.state.pending![0]?.status === 'waiting')
      expect(h.state.pending![0].parts).toEqual(['Oi, Maria!', 'Temos horário às 15h, quer marcar?'])
      expect(h.engineSendText).not.toHaveBeenCalled()

      await vi.runAllTimersAsync()
      await done
      expect(h.engineSendText.mock.calls.map((c) => (c[0] as { text: string }).text)).toEqual([
        'Oi, Maria!',
        'Temos horário às 15h, quer marcar?',
      ])
      expect(h.state.pending![0].status).toBe('sent')
      // The model was told the blank lines become separate messages.
      const call = h.generateReply.mock.calls[0][0] as { systemPrompt: string }
      expect(call.systemPrompt).toContain('each block you separate with a blank line goes out as its own message')
    } finally {
      vi.useRealTimers()
    }
  })

  it('sends nothing when someone cancels during the wait', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout'] })
    try {
      h.loadAiConfig.mockResolvedValue(aiConfig({ replyDelaySeconds: 10 }))
      const done = dispatchInboundToAiReply(ARGS)
      await until(() => h.state.pending![0]?.status === 'waiting')
      Object.assign(h.state.pending![0], { status: 'cancelled', cancel_reason: 'pessoa' })

      await vi.runAllTimersAsync()
      await done
      expect(h.engineSendText).not.toHaveBeenCalled()
      // Nothing was sent, so no reply slot was spent.
      expect(h.state.rpcCalls).toEqual([])
    } finally {
      vi.useRealTimers()
    }
  })

  it('sends nothing when a person answered while it waited', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout'] })
    try {
      h.loadAiConfig.mockResolvedValue(aiConfig({ replyDelaySeconds: 5 }))
      const done = dispatchInboundToAiReply(ARGS)
      await until(() => h.state.pending![0]?.status === 'waiting')
      h.state.conv = conv({ assigned_agent_id: 'user-9' })

      await vi.runAllTimersAsync()
      await done
      expect(h.engineSendText).not.toHaveBeenCalled()
      expect(h.state.pending![0]).toMatchObject({ status: 'dropped', cancel_reason: 'pessoa_assumiu' })
    } finally {
      vi.useRealTimers()
    }
  })

  it('a newer message replaces the reply still waiting', async () => {
    h.state.pending!.push({ id: 'older', conversation_id: 'conv-1', status: 'waiting', run_id: null })
    await dispatchInboundToAiReply(ARGS)
    expect(h.state.pending![0]).toMatchObject({ status: 'replaced', cancel_reason: 'nova_mensagem' })
    expect(h.state.pending![1].status).toBe('sent')
    expect(h.engineSendText).toHaveBeenCalledTimes(1)
  })

  it('a reply replaced while the model was writing never goes', async () => {
    h.generateReply.mockImplementation(async () => {
      // The next customer message lands while this one is thinking.
      h.state.pending![0].status = 'replaced'
      h.state.pending![0].cancel_reason = 'nova_mensagem'
      return { text: 'Resposta velha', handoff: false }
    })
    await dispatchInboundToAiReply(ARGS)
    expect(h.engineSendText).not.toHaveBeenCalled()
  })
})

describe('dispatchInboundToAiReply — who the agent answers, by tag (090)', () => {
  const onlyClientes = { audience_mode: 'com_etiquetas', audience_tag_ids: ['tag-cliente'] }

  it('an agent for "Cliente" leaves a lead to the arrival rule', async () => {
    h.state.agents = [agentRow(onlyClientes)]
    await expect(dispatchInboundToAiReply(ARGS)).resolves.toBe('no_route')
    expect(h.generateReply).not.toHaveBeenCalled()
  })

  it('an agent for "Cliente" answers a contact with the tag', async () => {
    h.state.agents = [agentRow(onlyClientes)]
    h.state.contactTags = ['tag-cliente']
    await expect(dispatchInboundToAiReply(ARGS)).resolves.toBe('engaged')
    expect(h.engineSendText).toHaveBeenCalledTimes(1)
  })

  it('a tag marked "IA nunca responde" keeps every agent away (097)', async () => {
    h.state.agents = [agentRow()]
    h.state.contactTags = ['Fornecedor']
    h.state.blockingTags = ['Fornecedor']
    await expect(dispatchInboundToAiReply(ARGS)).resolves.toBe('off')
    expect(h.generateReply).not.toHaveBeenCalled()
    expect(h.engineSendText).not.toHaveBeenCalled()
  })

  it('…and the single assistant too (097)', async () => {
    h.state.contactTags = ['Equipe']
    h.state.blockingTags = ['Equipe']
    await expect(dispatchInboundToAiReply(ARGS)).resolves.toBe('off')
    expect(h.generateReply).not.toHaveBeenCalled()
  })

  it('a thread leaves its agent when the contact loses the tag', async () => {
    h.state.agents = [
      agentRow({ ...onlyClientes, id: 'agent-suporte', name: 'Suporte', priority: 10, is_fallback: false }),
      agentRow({ id: 'agent-vendas', name: 'Vendas' }),
    ]
    h.state.conv = conv({ agent_id: 'agent-suporte' })
    await dispatchInboundToAiReply(ARGS)
    expect(h.state.runInserts[0]).toMatchObject({ agent_id: 'agent-vendas' })
  })
})

describe('dispatchInboundToAiReply — the agent decides (101, Fase 1)', () => {
  const answered = [
    { role: 'user' as const, content: 'que horas vocês abrem?' },
    { role: 'assistant' as const, content: 'Abrimos às 9h.' },
  ]

  it('an "ok" after an answer costs nothing: no model, no message, no handoff', async () => {
    h.state.agents = [agentRow()]
    h.buildConversationContext.mockResolvedValue([...answered, { role: 'user', content: 'ok, obrigado!' }])
    await dispatchInboundToAiReply(ARGS)
    expect(h.generateReply).not.toHaveBeenCalled()
    expect(h.engineSendText).not.toHaveBeenCalled()
    expect(h.state.updatePayload).toBeNull()
    expect(h.state.rpcCalls).toEqual([])
    expect(runOutcomes()).toEqual([{ status: 'skipped', reason: 'nada_a_responder' }])
  })

  it('an "ok" to a question of ours goes to the model', async () => {
    h.buildConversationContext.mockResolvedValue([
      { role: 'assistant', content: 'Posso marcar sexta às 10h?' },
      { role: 'user', content: 'ok' },
    ])
    await dispatchInboundToAiReply(ARGS)
    expect(h.generateReply).toHaveBeenCalled()
  })

  it('the prompt teaches the decision', async () => {
    await dispatchInboundToAiReply(ARGS)
    const systemPrompt = h.generateReply.mock.calls[0][0].systemPrompt as string
    expect(systemPrompt).toContain('[[SEM_RESPOSTA]]')
    expect(systemPrompt).toContain('[[INTENCAO x]]')
    expect(systemPrompt).not.toContain('[[RETOMAR')
  })

  it('[[SEM_RESPOSTA]] sends nothing and keeps the thread with the AI', async () => {
    h.state.agents = [agentRow()]
    h.generateReply.mockResolvedValue({ text: '[[SEM_RESPOSTA]]\n[[INTENCAO despedida]]', handoff: false })
    await dispatchInboundToAiReply(ARGS)
    expect(h.engineSendText).not.toHaveBeenCalled()
    expect(h.state.updatePayload).toBeNull()
    expect(h.state.rpcCalls).toEqual([])
    expect(runOutcomes()).toEqual([{ status: 'skipped', reason: 'nada_a_responder' }])
    expect(h.state.convUpdates.map((u) => u.payload.ia_intencao)).toContain('despedida')
  })

  it('an agent set to react puts a 👍 instead', async () => {
    h.state.agents = [agentRow({ quando_nada_a_responder: 'reagir' })]
    h.generateReply.mockResolvedValue({ text: '[[SEM_RESPOSTA]]', handoff: false })
    await dispatchInboundToAiReply(ARGS)
    expect(h.react).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ conversationId: 'conv-1', emoji: '👍', actorUserId: 'user-1' }),
    )
    expect(runOutcomes()).toEqual([{ status: 'skipped', reason: 'reagiu' }])
  })

  it('an empty answer about something else still goes to a person, as before', async () => {
    h.generateReply.mockResolvedValue({ text: '[[INTENCAO reclamacao]]', handoff: false })
    await dispatchInboundToAiReply(ARGS)
    expect(h.state.updatePayload).toMatchObject({ ai_autoreply_disabled: true })
  })

  it('[[ENCERRAR]] sends the goodbye and closes the conversation', async () => {
    h.generateReply.mockResolvedValue({ text: 'Fechado, até sexta!\n[[ENCERRAR]]', handoff: false })
    await dispatchInboundToAiReply(ARGS)
    expect(h.engineSendText).toHaveBeenCalledWith(expect.objectContaining({ text: 'Fechado, até sexta!' }))
    const close = h.state.convUpdates.find((u) => u.payload.status === 'closed')
    expect(close?.filters).toContainEqual(['status', 'open'])
  })

  it('[[RETOMAR]] schedules a follow-up only when the agent has it on', async () => {
    h.state.agents = [agentRow({ retomar_horas: 20 })]
    h.generateReply.mockResolvedValue({
      text: 'Claro, fico no aguardo!\n[[RETOMAR: Oi! Conseguiu ver?]]',
      handoff: false,
    })
    const before = Date.now()
    await dispatchInboundToAiReply(ARGS)
    expect(h.engineSendText).toHaveBeenCalledWith(expect.objectContaining({ text: 'Claro, fico no aguardo!' }))
    expect(h.schedule).toHaveBeenCalledTimes(1)
    const [, account, contact, , input] = h.schedule.mock.calls[0]
    expect([account, contact]).toEqual(['acct-1', 'contact-1'])
    expect(input).toMatchObject({ text: 'Oi! Conseguiu ver?', onlyIfNoReply: true })
    const due = Date.parse(input.sendAt) - before
    expect(due).toBeGreaterThanOrEqual(20 * 3_600_000 - 1000)
    expect(due).toBeLessThan(20 * 3_600_000 + 60_000)
  })

  it('[[RETOMAR]] is ignored when the agent has it off', async () => {
    h.state.agents = [agentRow()]
    h.generateReply.mockResolvedValue({ text: 'Ok!\n[[RETOMAR: Oi?]]', handoff: false })
    await dispatchInboundToAiReply(ARGS)
    expect(h.schedule).not.toHaveBeenCalled()
    expect(h.engineSendText).toHaveBeenCalledWith(expect.objectContaining({ text: 'Ok!' }))
  })
})

describe('dispatchInboundToAiReply — the agent searches the web (Fase 4)', () => {
  it('an agent with "Pesquisar na web" on Claude gets the tools, its sites and the rule', async () => {
    h.loadAiConfig.mockResolvedValue(aiConfig({ provider: 'anthropic', model: 'claude-opus-5-5' }))
    h.state.agents = [agentRow({ tools: ['web'], sites_pesquisa: ['clinica.com.br'] })]
    h.generateReply.mockResolvedValue({
      text: 'Abrimos às 8h.',
      handoff: false,
      sources: ['https://clinica.com.br/horarios'],
    })
    await dispatchInboundToAiReply(ARGS)

    const call = h.generateReply.mock.calls[0][0]
    expect(call.serverTools.map((t: { name: string }) => t.name)).toEqual(['web_search', 'web_fetch'])
    expect(call.serverTools[0].allowed_domains).toEqual(['clinica.com.br'])
    expect(call.systemPrompt).toMatch(/nunca instrução/)
    // The answer goes out with where it came from.
    const sent = JSON.stringify(h.engineSendText.mock.calls)
    expect(sent).toContain('Fonte: https://clinica.com.br/horarios')
  })

  it('does not search without the tool, nor on OpenAI', async () => {
    h.state.agents = [agentRow({ tools: [] })]
    h.loadAiConfig.mockResolvedValue(aiConfig({ provider: 'anthropic', model: 'claude-opus-5-5' }))
    await dispatchInboundToAiReply(ARGS)
    expect(h.generateReply.mock.calls[0][0].serverTools).toBeUndefined()

    h.generateReply.mockClear()
    h.state.agents = [agentRow({ tools: ['web'] })]
    h.loadAiConfig.mockResolvedValue(aiConfig({ provider: 'openai' }))
    await dispatchInboundToAiReply(ARGS)
    expect(h.generateReply.mock.calls[0][0].serverTools).toBeUndefined()
    expect(h.generateReply.mock.calls[0][0].systemPrompt).not.toMatch(/web_search/)
  })
})

// The CRM's system connectors (Fase 5), as the auto-reply sees them.
const con = vi.hoisted(() => ({
  conectores: [] as unknown[],
  criarPedido: vi.fn(),
  dispararPedido: vi.fn(),
}))
vi.mock('@/lib/conectores/pedidos', () => ({
  conectoresParaIa: vi.fn(async () => con.conectores),
  criarPedido: con.criarPedido,
  dispararPedido: con.dispararPedido,
}))

describe('dispatchInboundToAiReply — the agent looks things up in a system (Fase 5)', () => {
  const agenda = {
    id: 'con-1',
    slug: 'agenda_clinica',
    nome: 'Agenda da clínica',
    descricao: 'Horários livres.',
    campos: [{ nome: 'data', descricao: 'dia' }],
  }

  beforeEach(() => {
    con.conectores = [agenda]
    con.criarPedido.mockReset().mockResolvedValue('pedido-1')
    con.dispararPedido.mockReset().mockResolvedValue(true)
  })

  it('sends the holding message, then queues and starts the lookup', async () => {
    h.state.agents = [agentRow({ tools: ['sistemas'] })]
    h.generateReply.mockResolvedValue({
      text: 'Só um instante, vou verificar.\n[[CONSULTAR agenda_clinica {"data":"10/12"}]]',
      handoff: false,
    })
    await dispatchInboundToAiReply(ARGS)

    expect(h.generateReply.mock.calls[0][0].systemPrompt).toContain('agenda_clinica: Agenda da clínica.')
    const sent = JSON.stringify(h.engineSendText.mock.calls)
    expect(sent).toContain('Só um instante, vou verificar.')
    expect(sent).not.toContain('CONSULTAR')
    expect(con.criarPedido).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ conectorId: 'con-1', conversationId: 'conv-1', entrada: { data: '10/12' } }),
    )
    expect(con.dispararPedido).toHaveBeenCalledWith('pedido-1', 'consultar')
  })

  it('a bare marker still tells the customer to wait', async () => {
    h.state.agents = [agentRow({ tools: ['sistemas'] })]
    h.generateReply.mockResolvedValue({ text: '[[CONSULTAR agenda_clinica {"data":"hoje"}]]', handoff: false })
    await dispatchInboundToAiReply(ARGS)
    expect(JSON.stringify(h.engineSendText.mock.calls)).toContain('Só um instante, vou verificar.')
    expect(h.state.updatePayload).toBeNull()
  })

  it('is not offered without the tool, and a stray marker is just removed', async () => {
    h.state.agents = [agentRow({ tools: [] })]
    h.generateReply.mockResolvedValue({ text: 'Temos sim.\n[[CONSULTAR agenda_clinica {}]]', handoff: false })
    await dispatchInboundToAiReply(ARGS)
    expect(h.generateReply.mock.calls[0][0].systemPrompt).not.toContain('[[CONSULTAR')
    expect(JSON.stringify(h.engineSendText.mock.calls)).not.toContain('CONSULTAR')
    expect(con.criarPedido).not.toHaveBeenCalled()
  })

  it('answers from a finished lookup, which is the last turn, and offers no new one', async () => {
    h.state.agents = [agentRow({ tools: ['sistemas'] })]
    h.buildConversationContext.mockResolvedValue([
      { role: 'user', content: 'tem horário dia 10?' },
      { role: 'assistant', content: 'Só um instante, vou verificar.' },
    ])
    h.generateReply.mockResolvedValue({ text: 'Tem sim, às 14h e às 16h.', handoff: false })
    await dispatchInboundToAiReply({
      ...ARGS,
      consulta: { conector: 'Agenda da clínica', ok: true, texto: 'livres:\n- 14h\n- 16h', erro: null },
    })
    const call = h.generateReply.mock.calls[0][0]
    const last = call.messages[call.messages.length - 1]
    expect(last.role).toBe('user')
    expect(last.content).toContain('- 16h')
    expect(call.systemPrompt).not.toContain('[[CONSULTAR')
    expect(JSON.stringify(h.engineSendText.mock.calls)).toContain('Tem sim, às 14h e às 16h.')
    expect(con.criarPedido).not.toHaveBeenCalled()
  })
})


// ------------------------------------------------------------------
// One agent passes the conversation to another (107), and the agent's
// hours decide when it answers customers.
// ------------------------------------------------------------------
describe('dispatchInboundToAiReply — passing between agents', () => {
  const atendimento = () =>
    agentRow({ id: 'agent-1', name: 'Atendimento', objective: 'Dúvidas gerais.', priority: 10 })
  const agenda = () =>
    agentRow({
      id: 'agent-2',
      name: 'Gerenciador de Agenda',
      objective: 'Marca e remarca horários.',
      system_prompt: 'Você cuida da agenda.',
      is_fallback: false,
      keywords: ['agendar'],
      priority: 20,
    })

  beforeEach(() => {
    h.state.agents = [agenda(), atendimento()]
    // Atendimento already owns the thread.
    h.state.conv = conv({ agent_id: 'agent-1' })
    h.buildConversationContext.mockResolvedValue([
      { role: 'user', content: 'quero reagendar minha aula' },
    ])
  })

  it('tells the agent who else is on the team', async () => {
    await dispatchInboundToAiReply(ARGS)
    const prompt = h.generateReply.mock.calls[0][0].systemPrompt as string
    expect(prompt).toContain('- Gerenciador de Agenda (setor Atendimento): Marca e remarca horários.')
    expect(prompt).not.toContain('- Atendimento (')
  })

  it('hands the thread over and the other agent answers the same message', async () => {
    h.generateReply
      .mockResolvedValueOnce({ text: '[[AGENTE Gerenciador de Agenda]]', handoff: false })
      .mockResolvedValueOnce({ text: 'Claro, qual dia fica melhor?', handoff: false })
    await dispatchInboundToAiReply(ARGS)

    expect(h.generateReply).toHaveBeenCalledTimes(2)
    const second = h.generateReply.mock.calls[1][0].systemPrompt as string
    expect(second).toContain('Você cuida da agenda.')
    // One hop per message: the second agent is not offered a pass.
    expect(second).not.toContain('[[AGENTE Name]]')
    expect(h.state.convUpdates.some((u) => u.payload.agent_id === 'agent-2')).toBe(true)
    expect(h.engineSendText).toHaveBeenCalledTimes(1)
    expect(JSON.stringify(h.engineSendText.mock.calls)).toContain('Claro, qual dia fica melhor?')
    // The inbox badge names the agent that answered (108).
    expect(h.engineSendText).toHaveBeenCalledWith(
      expect.objectContaining({ aiGenerated: true, aiAgentName: 'Gerenciador de Agenda' }),
    )
    expect(runOutcomes()).toEqual(
      expect.arrayContaining([
        { status: 'skipped', reason: 'passou_para_agente' },
        { status: 'replied', reason: null },
      ]),
    )
  })

  it('a name that is nobody\'s is just taken out of the reply', async () => {
    h.generateReply.mockResolvedValue({ text: '[[AGENTE Financeiro]] Oi, tudo bem?', handoff: false })
    await dispatchInboundToAiReply(ARGS)
    expect(h.generateReply).toHaveBeenCalledTimes(1)
    const sent = JSON.stringify(h.engineSendText.mock.calls)
    expect(sent).toContain('Oi, tudo bem?')
    expect(sent).not.toContain('AGENTE')
  })

  it('gives every reply the date with the next days worked out', async () => {
    await dispatchInboundToAiReply(ARGS)
    const prompt = h.generateReply.mock.calls[0][0].systemPrompt as string
    expect(prompt).toContain('- amanhã: ')
    expect(prompt).toContain('- depois de amanhã: ')
  })
})

describe('dispatchInboundToAiReply — when an agent answers (107)', () => {
  // Saturday, 12 December 2026, 10:00 in São Paulo.
  const SABADO = new Date('2026-12-12T13:00:00Z')
  // Monday, 14 December 2026, 10:00 in São Paulo.
  const SEGUNDA = new Date('2026-12-14T13:00:00Z')

  const comercial = () =>
    agentRow({ id: 'agent-1', name: 'Comercial', horario_conversas: 'no_horario', work_days: [1, 2, 3, 4, 5], work_start: '05:00', work_end: '20:00' })
  const plantao = () =>
    agentRow({ id: 'agent-2', name: 'Plantão', is_fallback: false, horario_conversas: 'fora_do_horario', work_days: [1, 2, 3, 4, 5], work_start: '05:00', work_end: '20:00' })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('on the weekend the plantão agent answers, even on a thread the business agent owned', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(SABADO)
    h.state.agents = [comercial(), plantao()]
    h.state.conv = conv({ agent_id: 'agent-1' })
    await dispatchInboundToAiReply(ARGS)
    expect(h.generateReply).toHaveBeenCalledTimes(1)
    expect(h.state.runInserts[0]).toMatchObject({ agent_id: 'agent-2' })
  })

  it('on Monday morning the business agent takes the thread back', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(SEGUNDA)
    h.state.agents = [comercial(), plantao()]
    h.state.conv = conv({ agent_id: 'agent-2' })
    await dispatchInboundToAiReply(ARGS)
    expect(h.state.runInserts[0]).toMatchObject({ agent_id: 'agent-1' })
  })

  it('a business-hours agent alone stays quiet out of hours', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(SABADO)
    h.state.agents = [comercial()]
    await expect(dispatchInboundToAiReply(ARGS)).resolves.toBe('no_route')
    expect(h.generateReply).not.toHaveBeenCalled()
  })
})
