import { describe, it, expect } from 'vitest'
import { fakeDb, type Row } from '@/lib/leads/fake-db.test-helper'
import { AUDIO_UNHEARD, buildConversationContext, messageText, templatePreview, withoutMediaMark } from './context'

/**
 * `messages` rows as the database returns them: newest first
 * (created_at DESC). The fake ignores order(), so the fixture is
 * written in that order already.
 */
function db(messages: Row[], extra: Record<string, Row[]> = {}) {
  return fakeDb({
    messages: messages.map((m) => ({ conversation_id: 'conv-1', content_type: 'text', ...m })),
    conversations: [{ id: 'conv-1', account_id: 'acc-1' }],
    message_templates: [],
    ...extra,
  })
}

describe('buildConversationContext', () => {
  it('maps sender_type to role and returns chronological order', async () => {
    const out = await buildConversationContext(
      db([
        { sender_type: 'customer', content_text: 'third' },
        { sender_type: 'agent', content_text: 'second' },
        { sender_type: 'customer', content_text: 'first' },
      ]),
      'conv-1',
    )
    expect(out).toEqual([
      { role: 'user', content: 'first' },
      { role: 'assistant', content: 'second' },
      { role: 'user', content: 'third' },
    ])
  })

  it('treats bot messages as assistant', async () => {
    const out = await buildConversationContext(
      db([{ sender_type: 'bot', content_text: 'auto reply' }]),
      'conv-1',
    )
    expect(out).toEqual([{ role: 'assistant', content: 'auto reply' }])
  })

  it('drops empty / whitespace-only messages', async () => {
    const out = await buildConversationContext(
      db([
        { sender_type: 'customer', content_text: '   ' },
        { sender_type: 'customer', content_text: null },
        { sender_type: 'customer', content_text: 'real' },
      ]),
      'conv-1',
    )
    expect(out).toEqual([{ role: 'user', content: 'real' }])
  })

  it('reads a greeting sent as a template, buttons, and media as its mark', async () => {
    const out = await buildConversationContext(
      db(
        [
          { sender_type: 'customer', content_type: 'image', content_text: null },
          { sender_type: 'customer', content_type: 'interactive', content_text: 'Quero agendar' },
          {
            sender_type: 'bot',
            content_type: 'interactive',
            content_text: null,
            interactive_payload: { kind: 'buttons', body: 'Prefere manhã ou tarde?' },
          },
          { sender_type: 'bot', content_type: 'template', content_text: null, template_name: 'boas_vindas' },
        ],
        {
          message_templates: [
            { account_id: 'acc-1', name: 'boas_vindas', body_text: 'Oi {{1}}, tudo bem? Aqui é da Planejados Silva.' },
            { account_id: 'acc-2', name: 'boas_vindas', body_text: 'De outra conta' },
          ],
        },
      ),
      'conv-1',
    )
    expect(out).toEqual([
      { role: 'assistant', content: 'Oi …, tudo bem? Aqui é da Planejados Silva.' },
      { role: 'assistant', content: 'Prefere manhã ou tarde?' },
      { role: 'user', content: 'Quero agendar' },
      { role: 'user', content: '[foto]' },
    ])
  })

  it('a caption is read with its photo, so the AI answers the caption and not the message before', async () => {
    const out = await buildConversationContext(
      db([
        { sender_type: 'customer', content_type: 'image', content_text: 'quanto custa esse?' },
        { sender_type: 'customer', content_type: 'text', content_text: 'bom dia' },
      ]),
      'conv-1',
    )
    expect(out.at(-1)).toEqual({ role: 'user', content: '[foto] quanto custa esse?' })
  })

  it('an audio reads as what the customer said', async () => {
    const out = await buildConversationContext(
      db([
        { sender_type: 'customer', content_type: 'audio', content_text: null, transcript: 'quero marcar para sexta' },
        { sender_type: 'agent', content_type: 'text', content_text: 'Oi! Como posso ajudar?' },
      ]),
      'conv-1',
    )
    expect(out).toEqual([
      { role: 'assistant', content: 'Oi! Como posso ajudar?' },
      { role: 'user', content: '[áudio] quero marcar para sexta' },
    ])
  })
})

describe('messageText — media', () => {
  const audio = (over: Record<string, unknown> = {}) =>
    messageText({ sender_type: 'customer', content_type: 'audio', content_text: null, ...over } as never)

  it('an audio with text, without it yet, and one that could not be heard', () => {
    expect(audio({ transcript: ' quero marcar ' })).toBe('[áudio] quero marcar')
    expect(audio()).toBe('[áudio]')
    expect(audio({ transcript_error: 'A OpenAI não conseguiu transcrever esse áudio.' })).toBe(AUDIO_UNHEARD)
  })

  it('a file with its caption or name, and without', () => {
    const m = (content_type: string, content_text: string | null) =>
      messageText({ sender_type: 'customer', content_type, content_text })
    expect(m('image', 'esse aqui')).toBe('[foto] esse aqui')
    expect(m('image', null)).toBe('[foto]')
    expect(m('video', 'olha')).toBe('[vídeo] olha')
    expect(m('document', 'contrato.pdf')).toBe('[documento] contrato.pdf')
  })
})

describe('withoutMediaMark', () => {
  it('leaves what was said, for routing and search', () => {
    expect(withoutMediaMark('[áudio] quero marcar')).toBe('quero marcar')
    expect(withoutMediaMark('[foto] quanto custa?')).toBe('quanto custa?')
    expect(withoutMediaMark('[foto]')).toBe('')
    expect(withoutMediaMark(AUDIO_UNHEARD)).toBe('')
    expect(withoutMediaMark('oi [foto]')).toBe('oi [foto]')
  })
})

describe('messageText', () => {
  it('names a template it cannot find', () => {
    expect(
      messageText({ sender_type: 'bot', content_type: 'template', content_text: null, template_name: 'x' }),
    ).toBe('[modelo de mensagem "x"]')
  })

  it('prefers the stored text', () => {
    expect(
      messageText(
        { sender_type: 'bot', content_type: 'template', content_text: 'Olá Ana', template_name: 'x' },
        new Map([['x', 'Olá {{1}}']]),
      ),
    ).toBe('Olá Ana')
  })

  it('templatePreview hides the placeholders', () => {
    expect(templatePreview('Olá {{1}}, seu horário é {{ 2 }}.')).toBe('Olá …, seu horário é ….')
  })
})
