import { describe, expect, it, vi } from 'vitest'

import { audioFileName, audioSource, GROQ_TRANSCRIBE_MODEL, parseTranscription, TRANSCRIBE_MODEL, transcribeAudio } from './transcricao'

const STORAGE = 'https://abc.supabase.co'

describe('audioFileName', () => {
  it('names the file by its type, so OpenAI knows the format', () => {
    expect(audioFileName('audio/ogg; codecs=opus')).toBe('audio.ogg')
    expect(audioFileName('audio/mpeg')).toBe('audio.mp3')
    expect(audioFileName('AUDIO/MP4')).toBe('audio.m4a')
    expect(audioFileName('audio/aac')).toBe('audio.m4a')
  })

  it('falls back to ogg, what WhatsApp sends', () => {
    expect(audioFileName(null)).toBe('audio.ogg')
    expect(audioFileName('application/octet-stream')).toBe('audio.ogg')
  })
})

describe('parseTranscription', () => {
  it('takes the text and the tokens to bill', () => {
    expect(
      parseTranscription({
        text: '  Oi, queria marcar para sexta.  ',
        usage: { type: 'tokens', input_tokens: 120, output_tokens: 15, total_tokens: 135 },
      }),
    ).toEqual({
      text: 'Oi, queria marcar para sexta.',
      usage: { promptTokens: 120, completionTokens: 15, totalTokens: 135 },
    })
  })

  it('keeps the text when the usage is by duration or missing', () => {
    expect(parseTranscription({ text: 'Oi', usage: { type: 'duration', seconds: 4 } })).toEqual({
      text: 'Oi',
      usage: null,
    })
    expect(parseTranscription({ text: '' })).toEqual({ text: '', usage: null })
  })

  it('refuses an answer without text', () => {
    expect(parseTranscription(null)).toBeNull()
    expect(parseTranscription({ error: { message: 'x' } })).toBeNull()
  })
})

describe('audioSource', () => {
  it("reads the official API's audio through Meta, by its id", () => {
    expect(audioSource('/api/whatsapp/media/1234567890', STORAGE)).toEqual({ kind: 'meta', mediaId: '1234567890' })
  })

  it("reads the CRM's own storage and Meta's CDNs", () => {
    const own = `${STORAGE}/storage/v1/object/public/media/a.ogg`
    expect(audioSource(own, STORAGE)).toEqual({ kind: 'url', url: own })
    const cdn = 'https://lookaside.fbsbx.com/whatsapp_business/attachments/?mid=1'
    expect(audioSource(cdn, STORAGE)).toEqual({ kind: 'url', url: cdn })
    expect(audioSource('https://mmg.whatsapp.net/v/t62/x.enc', STORAGE)?.kind).toBe('url')
  })

  it('refuses any other address — a message row is no reason to fetch it', () => {
    expect(audioSource('https://evil.example.com/a.ogg', STORAGE)).toBeNull()
    expect(audioSource('http://lookaside.fbsbx.com/a.ogg', STORAGE)).toBeNull()
    expect(audioSource('https://fbsbx.com.evil.com/a.ogg', STORAGE)).toBeNull()
    expect(audioSource('http://169.254.169.254/latest/meta-data', STORAGE)).toBeNull()
    expect(audioSource('/api/whatsapp/media/../../secret', STORAGE)).toBeNull()
    expect(audioSource('/api/whatsapp/media/..', STORAGE)).toBeNull()
    expect(audioSource('not a url', STORAGE)).toBeNull()
    expect(audioSource(`${STORAGE}/a.ogg`, null)).toBeNull()
  })
})

describe('transcribeAudio', () => {
  const audio = { bytes: new Uint8Array([79, 103, 103, 83]), mimeType: 'audio/ogg; codecs=opus' }

  it('sends the audio with a time limit and reads the text', async () => {
    const fetchMock = vi.fn(async (_url: string, init: RequestInit) => {
      expect(init.signal).toBeInstanceOf(AbortSignal)
      const form = init.body as FormData
      expect((form.get('file') as File).name).toBe('audio.ogg')
      return new Response(JSON.stringify({ text: ' quero marcar ', usage: { type: 'tokens', input_tokens: 10, output_tokens: 3 } }))
    })
    vi.stubGlobal('fetch', fetchMock)
    try {
      expect(await transcribeAudio('sk-test', audio)).toEqual({
        text: 'quero marcar',
        usage: { promptTokens: 10, completionTokens: 3, totalTokens: 13 },
      })
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('a late or failing OpenAI is null, never an exception', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => {
      throw Object.assign(new Error('late'), { name: 'TimeoutError' })
    }))
    try {
      expect(await transcribeAudio('sk-test', audio)).toBeNull()
    } finally {
      vi.unstubAllGlobals()
    }
    vi.stubGlobal('fetch', vi.fn(async () => new Response('nope', { status: 401 })))
    try {
      expect(await transcribeAudio('sk-test', audio)).toBeNull()
    } finally {
      vi.unstubAllGlobals()
    }
  })
})

describe('Groq, the free transcription', () => {
  it('a bare string is still an OpenAI key; a Groq key goes to Groq with Whisper', async () => {
    const calls: { url: string; model: string | null }[] = []
    const fetchMock = vi.fn(async (url: string, init: { body: FormData }) => {
      calls.push({ url, model: init.body.get('model') as string | null })
      return new Response(JSON.stringify({ text: ' oi ' }), { status: 200 })
    })
    vi.stubGlobal('fetch', fetchMock)
    const audio = { bytes: new Uint8Array([1, 2, 3]), mimeType: 'audio/ogg; codecs=opus' }
    expect(await transcribeAudio('sk-x', audio)).toEqual({ text: 'oi', usage: null })
    expect(await transcribeAudio({ provider: 'groq', key: 'gsk-x' }, audio)).toEqual({ text: 'oi', usage: null })
    expect(calls).toEqual([
      { url: 'https://api.openai.com/v1/audio/transcriptions', model: TRANSCRIBE_MODEL },
      { url: 'https://api.groq.com/openai/v1/audio/transcriptions', model: GROQ_TRANSCRIBE_MODEL },
    ])
    vi.unstubAllGlobals()
  })
})
