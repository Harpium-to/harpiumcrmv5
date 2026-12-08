import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { generateReply, parseGeneration } from './generate'
import { AiError, type AiConfig } from './types'

function config(overrides: Partial<AiConfig> = {}): AiConfig {
  return {
    provider: 'openai',
    model: 'gpt-test',
    apiKey: 'sk-test',
    systemPrompt: null,
    isActive: true,
    autoReplyEnabled: false,
    autoReplyMaxPerConversation: 3,
    splitReplies: false,
    replyDelaySeconds: 0,
    showTyping: false,
    handoffAgentId: null,
    embeddingsApiKey: null,
    ...overrides,
  }
}

function okResponse(json: unknown): Response {
  return {
    ok: true,
    status: 200,
    json: async () => json,
  } as unknown as Response
}

function errResponse(status: number, json: unknown): Response {
  return {
    ok: false,
    status,
    json: async () => json,
  } as unknown as Response
}

beforeEach(() => {
  vi.stubGlobal('fetch', vi.fn())
})
afterEach(() => vi.unstubAllGlobals())

describe('parseGeneration', () => {
  it('returns text with no handoff', () => {
    expect(parseGeneration('Hello there')).toEqual({
      text: 'Hello there',
      handoff: false,
      usage: null,
    })
  })

  it('detects + strips the handoff sentinel', () => {
    expect(parseGeneration('[[HANDOFF]]')).toEqual({
      text: '',
      handoff: true,
      usage: null,
    })
    expect(parseGeneration('Let me get a human [[HANDOFF]]')).toEqual({
      text: 'Let me get a human',
      handoff: true,
      usage: null,
    })
  })

  it('reads the setor named in the marker and strips it', () => {
    expect(parseGeneration('Vou te passar para o financeiro. [[HANDOFF financeiro]]')).toEqual({
      text: 'Vou te passar para o financeiro.',
      handoff: true,
      handoffTeam: 'financeiro',
      usage: null,
    })
    // A misspelt marker still never reaches the customer.
    expect(parseGeneration('Já te passo para a doutora [[HANDOFF: Dra. Ana]]')).toEqual({
      text: 'Já te passo para a doutora',
      handoff: true,
      handoffTeam: 'Dra. Ana',
      usage: null,
    })
    expect(parseGeneration('[[ handoff ]]')).toEqual({ text: '', handoff: true, usage: null })
  })

  it('passes usage straight through', () => {
    const usage = { promptTokens: 10, completionTokens: 5, totalTokens: 15 }
    expect(parseGeneration('Hi', usage)).toEqual({
      text: 'Hi',
      handoff: false,
      usage,
    })
  })
})

describe('generateReply — OpenAI', () => {
  it('calls the chat completions endpoint and returns the reply', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      okResponse({
        choices: [{ message: { content: 'Sure — happy to help!' } }],
        usage: { prompt_tokens: 42, completion_tokens: 8, total_tokens: 50 },
      }),
    )
    vi.stubGlobal('fetch', fetchMock)

    const res = await generateReply({
      config: config({ provider: 'openai' }),
      systemPrompt: 'sys',
      messages: [{ role: 'user', content: 'Hi' }],
    })

    expect(res).toEqual({
      text: 'Sure — happy to help!',
      handoff: false,
      usage: { promptTokens: 42, completionTokens: 8, totalTokens: 50 },
    })
    const [url, opts] = fetchMock.mock.calls[0]
    expect(url).toContain('api.openai.com')
    expect(opts.headers.Authorization).toBe('Bearer sk-test')
  })

  it('maps a 401 to an invalid_key AiError', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        errResponse(401, { error: { message: 'Incorrect API key' } }),
      ),
    )

    await expect(
      generateReply({
        config: config(),
        systemPrompt: 'sys',
        messages: [{ role: 'user', content: 'Hi' }],
      }),
    ).rejects.toMatchObject({ code: 'invalid_key', status: 401 })
  })

  it('throws on an empty completion', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(okResponse({ choices: [{ message: { content: '' } }] })),
    )
    await expect(
      generateReply({
        config: config(),
        systemPrompt: 'sys',
        messages: [{ role: 'user', content: 'Hi' }],
      }),
    ).rejects.toBeInstanceOf(AiError)
  })
})

describe('generateReply — Anthropic', () => {
  it('calls the messages endpoint with the version header and parses text blocks', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      okResponse({
        content: [{ type: 'text', text: 'Hi there!' }],
        usage: { input_tokens: 30, output_tokens: 6 },
      }),
    )
    vi.stubGlobal('fetch', fetchMock)

    const res = await generateReply({
      config: config({ provider: 'anthropic', apiKey: 'sk-ant-x' }),
      systemPrompt: 'sys',
      messages: [{ role: 'user', content: 'Hello' }],
    })

    // Anthropic reports input/output only — total is summed by normalizeUsage.
    expect(res).toEqual({
      text: 'Hi there!',
      handoff: false,
      usage: { promptTokens: 30, completionTokens: 6, totalTokens: 36 },
    })
    const [url, opts] = fetchMock.mock.calls[0]
    expect(url).toContain('api.anthropic.com')
    expect(opts.headers['x-api-key']).toBe('sk-ant-x')
    expect(opts.headers['anthropic-version']).toBeTruthy()
  })

  it('detects handoff in the model output', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        okResponse({ content: [{ type: 'text', text: '[[HANDOFF]]' }] }),
      ),
    )
    const res = await generateReply({
      config: config({ provider: 'anthropic' }),
      systemPrompt: 'sys',
      messages: [{ role: 'user', content: 'I want to speak to a person' }],
    })
    expect(res.handoff).toBe(true)
    expect(res.text).toBe('')
  })

  it('drops a leading assistant turn so the payload starts on the customer', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValue(okResponse({ content: [{ type: 'text', text: 'ok' }] }))
    vi.stubGlobal('fetch', fetchMock)

    await generateReply({
      config: config({ provider: 'anthropic' }),
      systemPrompt: 'sys',
      messages: [
        { role: 'assistant', content: 'Welcome!' },
        { role: 'user', content: 'Hi' },
      ],
    })

    const body = JSON.parse(fetchMock.mock.calls[0][1].body)
    expect(body.messages[0].role).toBe('user')
    expect(body.messages).toHaveLength(1)
  })
  it('sends no tools unless asked', async () => {
    const fetchMock = vi.fn().mockResolvedValue(okResponse({ content: [{ type: 'text', text: 'ok' }] }))
    vi.stubGlobal('fetch', fetchMock)
    await generateReply({
      config: config({ provider: 'anthropic' }),
      systemPrompt: 'sys',
      messages: [{ role: 'user', content: 'Hi' }],
    })
    expect(JSON.parse(fetchMock.mock.calls[0][1].body)).not.toHaveProperty('tools')
  })
})

describe('generateReply — Anthropic web search (Fase 4)', () => {
  const tools = [{ type: 'web_search_20260209', name: 'web_search', max_uses: 3 }]

  it('sends the tools, keeps the answer after the search, and counts the searches', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      okResponse({
        stop_reason: 'end_turn',
        content: [
          { type: 'text', text: 'Vou procurar.' },
          { type: 'server_tool_use', id: 's1', name: 'web_search', input: { query: 'x' } },
          { type: 'web_search_tool_result', tool_use_id: 's1', content: [] },
          { type: 'text', text: 'Abrimos às 8h.', citations: [{ url: 'https://clinica.com.br/h' }] },
        ],
        usage: { input_tokens: 100, output_tokens: 20, server_tool_use: { web_search_requests: 2 } },
      }),
    )
    vi.stubGlobal('fetch', fetchMock)

    const res = await generateReply({
      config: config({ provider: 'anthropic', model: 'claude-opus-5-5' }),
      systemPrompt: 'sys',
      messages: [{ role: 'user', content: 'Que horas abre?' }],
      serverTools: tools,
    })

    expect(JSON.parse(fetchMock.mock.calls[0][1].body).tools).toEqual(tools)
    expect(res.text).toBe('Abrimos às 8h.')
    expect(res.sources).toEqual(['https://clinica.com.br/h'])
    expect(res.usage).toMatchObject({ promptTokens: 100, completionTokens: 20, webSearches: 2 })
  })

  it('resumes a paused turn by sending the paused message back, and sums the usage', async () => {
    const paused = [
      { type: 'server_tool_use', id: 's1', name: 'web_search', input: { query: 'x' } },
    ]
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        okResponse({
          stop_reason: 'pause_turn',
          content: paused,
          usage: { input_tokens: 50, output_tokens: 5, server_tool_use: { web_search_requests: 1 } },
        }),
      )
      .mockResolvedValueOnce(
        okResponse({
          stop_reason: 'end_turn',
          content: [
            { type: 'web_search_tool_result', tool_use_id: 's1', content: [] },
            { type: 'text', text: 'Fica na Rua A.' },
          ],
          usage: { input_tokens: 60, output_tokens: 10 },
        }),
      )
    vi.stubGlobal('fetch', fetchMock)

    const res = await generateReply({
      config: config({ provider: 'anthropic', model: 'claude-opus-5-5' }),
      systemPrompt: 'sys',
      messages: [{ role: 'user', content: 'Onde fica?' }],
      serverTools: tools,
    })

    expect(fetchMock).toHaveBeenCalledTimes(2)
    const second = JSON.parse(fetchMock.mock.calls[1][1].body)
    expect(second.messages).toEqual([
      { role: 'user', content: 'Onde fica?' },
      { role: 'assistant', content: paused },
    ])
    expect(res.text).toBe('Fica na Rua A.')
    expect(res.usage).toMatchObject({ promptTokens: 110, completionTokens: 15, webSearches: 1 })
  })

  it('never sends the tools to OpenAI', async () => {
    const fetchMock = vi.fn().mockResolvedValue(okResponse({ choices: [{ message: { content: 'ok' } }] }))
    vi.stubGlobal('fetch', fetchMock)
    await generateReply({
      config: config({ provider: 'openai' }),
      systemPrompt: 'sys',
      messages: [{ role: 'user', content: 'Hi' }],
      serverTools: tools,
    })
    expect(JSON.parse(fetchMock.mock.calls[0][1].body)).not.toHaveProperty('tools')
  })
})
