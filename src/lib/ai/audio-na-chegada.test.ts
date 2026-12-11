import { beforeEach, describe, expect, it, vi } from 'vitest'

// ---------------------------------------------------------------------
// A customer's audio the moment it arrives (plano IA áudio, Fases 2–3):
// when it is turned into text, what happens when it can't be, and the
// arrival rule for a photo the AI won't answer.
// ---------------------------------------------------------------------

const h = vi.hoisted(() => ({
  config: null as { autoReplyEnabled: boolean } | null,
  agents: [] as { id: string; channels: string[] }[],
  /** The CRM created agents (on or off): no single assistant then. */
  hasAgents: false,
  channel: 'whatsapp',
  key: 'sk-openai' as string | null,
  claimed: true,
  transcribe: vi.fn(),
  chegada: vi.fn(),
}))

vi.mock('./config', () => ({ loadAiConfig: async () => h.config }))
vi.mock('@/lib/agents/store', () => ({
  loadActiveAgents: async () => h.agents,
  accountHasAgents: async () => h.hasAgents || h.agents.length > 0,
}))
vi.mock('@/lib/agents/routing', () => ({
  agentsForChannel: (team: { channels: string[] }[], channel: string) =>
    team.filter((a) => a.channels.includes(channel)),
}))
vi.mock('@/lib/channels/send-text', () => ({ channelOf: async () => h.channel }))
vi.mock('@/lib/atendimento/chegada', () => ({ aplicarChegada: h.chegada }))
vi.mock('./transcricao', () => ({
  FAILURE_TEXT: { no_key: 'Falta a chave da OpenAI do CRM.' },
  loadTranscribeKey: async () => (h.key ? { provider: 'openai', key: h.key } : null),
  claimTranscription: async () => h.claimed,
  transcribeMessage: h.transcribe,
}))

import { audioNaChegada, midiaSemResposta, planoDoAudio } from './audio-na-chegada'

/** ai_configs (auto_transcribe) and the writes to messages. */
function fakeDb(autoTranscribe: boolean) {
  const updates: Record<string, unknown>[] = []
  const db = {
    from(table: string) {
      const b = {
        select: () => b,
        eq: () => b,
        is: () => b,
        update: (row: Record<string, unknown>) => {
          updates.push({ table, ...row })
          return b
        },
        maybeSingle: async () => ({ data: { auto_transcribe: autoTranscribe }, error: null }),
        then: (res: (v: unknown) => unknown) => Promise.resolve({ data: null, error: null }).then(res),
      }
      return b
    },
  }
  return { db: db as never, updates }
}

const ARGS = { accountId: 'acc-1', conversationId: 'conv-1', messageId: 'msg-1' }

beforeEach(() => {
  h.config = { autoReplyEnabled: true }
  h.agents = []
  h.hasAgents = false
  h.channel = 'whatsapp'
  h.key = 'sk-openai'
  h.claimed = true
  h.transcribe.mockReset()
  h.chegada.mockReset()
})

describe('planoDoAudio', () => {
  it('transcribes when the AI answers or the CRM transcribes by itself, with a key', () => {
    expect(planoDoAudio({ iaAtende: true, autoTranscrever: false, temChave: true })).toBe('transcrever')
    expect(planoDoAudio({ iaAtende: false, autoTranscrever: true, temChave: true })).toBe('transcrever')
  })

  it('with no AI and the switch off, leaves the audio alone (decision 1a)', () => {
    expect(planoDoAudio({ iaAtende: false, autoTranscrever: false, temChave: true })).toBe('nada')
  })

  it('without a key, the AI that would answer is told it could not hear', () => {
    expect(planoDoAudio({ iaAtende: true, autoTranscrever: false, temChave: false })).toBe('avisar_sem_chave')
    expect(planoDoAudio({ iaAtende: false, autoTranscrever: true, temChave: false })).toBe('nada')
  })
})

describe('audioNaChegada', () => {
  it('turns the audio into text when the assistant answers this channel', async () => {
    h.transcribe.mockResolvedValue({ ok: true, text: 'quero marcar para sexta' })
    const { db } = fakeDb(false)
    expect(await audioNaChegada(db, ARGS)).toEqual({
      audio: { kind: 'texto', text: 'quero marcar para sexta' },
      iaAtende: true,
    })
    expect(h.transcribe).toHaveBeenCalledWith(db, { accountId: 'acc-1', messageId: 'msg-1' })
  })

  it('an agent on this channel counts as the AI answering, even with auto-reply off', async () => {
    h.config = { autoReplyEnabled: false }
    h.agents = [{ id: 'ag-1', channels: ['whatsapp'] }]
    h.transcribe.mockResolvedValue({ ok: true, text: 'oi' })
    expect((await audioNaChegada(fakeDb(false).db, ARGS)).iaAtende).toBe(true)
  })

  it('an agent on another channel does not', async () => {
    h.config = { autoReplyEnabled: false }
    h.agents = [{ id: 'ag-1', channels: ['instagram'] }]
    const r = await audioNaChegada(fakeDb(false).db, ARGS)
    expect(r).toEqual({ audio: { kind: 'sem_texto' }, iaAtende: false })
    expect(h.transcribe).not.toHaveBeenCalled()
  })

  it('with agents all switched off, the old auto-reply does not count as the AI answering', async () => {
    h.config = { autoReplyEnabled: true }
    h.hasAgents = true
    const r = await audioNaChegada(fakeDb(false).db, ARGS)
    expect(r).toEqual({ audio: { kind: 'sem_texto' }, iaAtende: false })
  })

  it('with agents on another channel, auto-reply on does not answer this one', async () => {
    h.config = { autoReplyEnabled: true }
    h.agents = [{ id: 'ag-1', channels: ['instagram'] }]
    expect((await audioNaChegada(fakeDb(false).db, ARGS)).iaAtende).toBe(false)
  })

  it('with no AI, transcribes only when "Transcrever automaticamente" is on', async () => {
    h.config = null
    h.transcribe.mockResolvedValue({ ok: true, text: 'boa tarde' })
    expect((await audioNaChegada(fakeDb(false).db, ARGS)).audio).toEqual({ kind: 'sem_texto' })
    expect((await audioNaChegada(fakeDb(true).db, ARGS)).audio).toEqual({ kind: 'texto', text: 'boa tarde' })
  })

  it('never transcribes twice: one already taken is left to whoever took it', async () => {
    h.claimed = false
    expect((await audioNaChegada(fakeDb(false).db, ARGS)).audio).toEqual({ kind: 'sem_texto' })
    expect(h.transcribe).not.toHaveBeenCalled()
  })

  it('a failure, or an audio with no words, could not be heard', async () => {
    h.transcribe.mockResolvedValue({ ok: false, error: 'provider' })
    expect((await audioNaChegada(fakeDb(false).db, ARGS)).audio).toEqual({ kind: 'nao_ouvido' })
    h.transcribe.mockResolvedValue({ ok: true, text: '(áudio sem fala)' })
    expect((await audioNaChegada(fakeDb(false).db, ARGS)).audio).toEqual({ kind: 'nao_ouvido' })
  })

  it('without a key, the AI is told it could not hear and the team reads why under the audio', async () => {
    h.key = null
    const { db, updates } = fakeDb(false)
    expect((await audioNaChegada(db, ARGS)).audio).toEqual({ kind: 'nao_ouvido' })
    expect(updates).toEqual([
      expect.objectContaining({ table: 'messages', transcript_error: 'Falta a chave da OpenAI do CRM.' }),
    ])
    expect(h.transcribe).not.toHaveBeenCalled()
  })

  it('a transcription that throws costs the customer nothing', async () => {
    h.transcribe.mockRejectedValue(new Error('boom'))
    expect((await audioNaChegada(fakeDb(false).db, ARGS)).audio).toEqual({ kind: 'sem_texto' })
  })
})

describe('midiaSemResposta', () => {
  it('a photo nobody answers gets the arrival rule', async () => {
    const { db } = fakeDb(false)
    await midiaSemResposta(db, { accountId: 'acc-1', conversationId: 'conv-1', iaAtende: false })
    expect(h.chegada).toHaveBeenCalledWith(db, { accountId: 'acc-1', conversationId: 'conv-1', aiOutcome: 'off' })
  })

  it('a conversation the AI answers is not taken from it by a sticker', async () => {
    await midiaSemResposta(fakeDb(false).db, { accountId: 'acc-1', conversationId: 'conv-1' })
    expect(h.chegada).not.toHaveBeenCalled()
  })
})
