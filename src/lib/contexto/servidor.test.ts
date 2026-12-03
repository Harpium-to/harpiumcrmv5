import { beforeEach, describe, expect, it, vi } from 'vitest'

import { fakeDb, type Row } from '@/lib/leads/fake-db.test-helper'

// ---------------------------------------------------------------------
// The context of one conversation, server side: where it stands
// (estadoDoContexto) and the reading itself (lerConversa), against an
// in-memory database. The AI is faked; what it is asked is pinned in
// prompt.test.ts.
// ---------------------------------------------------------------------

let answer: string
let asked: { systemPrompt: string; messages: { role: string; content: string }[] }[]

vi.mock('@/lib/ai/generate', () => ({
  generateReply: vi.fn(async (args: { systemPrompt: string; messages: { role: string; content: string }[] }) => {
    asked.push(args)
    return { text: answer, handoff: false, usage: { promptTokens: 100, completionTokens: 20, totalTokens: 120 } }
  }),
}))

import {
  estadoDoContexto,
  lerConversa,
  RespostaInvalidaError,
  SemMensagensError,
} from './servidor'

const ACC = 'acc-1'
const AGORA = Date.parse('2026-12-03T18:00:00Z')
const h = (horas: number) => new Date(AGORA - horas * 3600_000).toISOString()
const config = {
  provider: 'openai' as const,
  model: 'gpt',
  apiKey: 'k',
  systemPrompt: 'Somos uma escola de dança.',
  isActive: true,
  autoReplyEnabled: false,
  autoReplyMaxPerConversation: 5,
  splitReplies: false,
  replyDelaySeconds: 0,
  showTyping: false,
  handoffAgentId: null,
  embeddingsApiKey: null,
}

/** Newest first, as the database answers the reads that order that way. */
function world(): Record<string, Row[]> {
  return {
    conversations: [{ id: 'conv-1', account_id: ACC, contact_id: 'ct-1' }],
    contacts: [{ id: 'ct-1', account_id: ACC, name: 'Ana', phone: '5563999990000' }],
    messages: [
      { conversation_id: 'conv-1', sender_type: 'customer', content_type: 'text', content_text: 'preciso da 2ª via do boleto', created_at: h(1) },
      { conversation_id: 'conv-1', sender_type: 'agent', content_type: 'text', content_text: 'oi Ana!', created_at: h(30) },
      { conversation_id: 'conv-1', sender_type: 'customer', content_type: 'text', content_text: 'oi', created_at: h(31) },
    ],
    deals: [{ id: 'd1', account_id: ACC, contact_id: 'ct-1', title: 'Plano mensal', stage_id: null, status: 'open' }],
    leads: [],
    contact_notes: [{ account_id: ACC, contact_id: 'ct-1', note_text: 'Paga por boleto', created_at: h(48) }],
    conversation_contexts: [],
    custom_fields: [],
    contact_custom_values: [],
    contact_tags: [],
    tags: [],
    pipeline_stages: [],
    message_templates: [],
  }
}

let tables: Record<string, Row[]>
beforeEach(() => {
  tables = world()
  asked = []
  answer = JSON.stringify({
    situacao: 'cliente',
    assunto: 'Quer a 2ª via do boleto',
    historico: 'Plano mensal em negociação; paga por boleto.',
    como_tratar: 'É aluna: tratar como suporte.',
  })
})

const args = { accountId: ACC, conversationId: 'conv-1', contactId: 'ct-1' }

describe('estadoDoContexto', () => {
  it('never read: the data situation, and it should be read', async () => {
    expect(await estadoDoContexto(fakeDb(tables), { ...args, agora: AGORA })).toMatchObject({
      situacao: 'negociacao',
      dados: 'negociacao',
      contexto: null,
      ler: true,
    })
  })

  it('a reading shows its situation, and is not read again while nothing changed', async () => {
    tables.conversation_contexts.push({
      conversation_id: 'conv-1', account_id: ACC, situacao: 'cliente', situacao_dados: 'negociacao',
      assunto: 'x', historico: null, como_tratar: null, ultima_mensagem_em: h(1), gerado_em: h(1),
    })
    expect(await estadoDoContexto(fakeDb(tables), { ...args, agora: AGORA })).toMatchObject({
      situacao: 'cliente',
      ler: false,
    })
  })

  it('the customer came back after 6 hours: read again', async () => {
    tables.conversation_contexts.push({
      conversation_id: 'conv-1', account_id: ACC, situacao: 'cliente', situacao_dados: 'negociacao',
      assunto: 'x', historico: null, como_tratar: null, ultima_mensagem_em: h(30), gerado_em: h(30),
    })
    expect((await estadoDoContexto(fakeDb(tables), { ...args, agora: AGORA })).ler).toBe(true)
  })

  it('a deal won after the reading: the data shows, and it is read again', async () => {
    tables.conversation_contexts.push({
      conversation_id: 'conv-1', account_id: ACC, situacao: 'quer_ser_cliente', situacao_dados: 'negociacao',
      assunto: 'x', historico: null, como_tratar: null, ultima_mensagem_em: h(1), gerado_em: h(1),
    })
    tables.deals[0].status = 'won'
    expect(await estadoDoContexto(fakeDb(tables), { ...args, agora: AGORA })).toMatchObject({
      situacao: 'cliente',
      dados: 'cliente',
      ler: true,
    })
  })
})

describe('lerConversa', () => {
  it('asks the AI with the data, the notes and the conversation, and stores the answer', async () => {
    const db = fakeDb(tables)
    const r = await lerConversa(db, db, { ...args, userId: 'u-1', config })
    expect(r.dados).toBe('negociacao')
    expect(r.usage?.totalTokens).toBe(120)

    expect(asked).toHaveLength(1)
    expect(asked[0].systemPrompt).toContain('negociacao (tem negócio aberto)')
    const msg = asked[0].messages[0].content
    expect(msg).toContain('Somos uma escola de dança.')
    expect(msg).toContain('Negócio aberto: Plano mensal')
    expect(msg).toContain('Paga por boleto')
    // Oldest first: the old "oi" before today's request.
    expect(msg.indexOf('Cliente: oi')).toBeLessThan(msg.indexOf('2ª via do boleto'))

    expect(tables.conversation_contexts).toEqual([
      expect.objectContaining({
        conversation_id: 'conv-1',
        account_id: ACC,
        situacao: 'cliente',
        situacao_dados: 'negociacao',
        assunto: 'Quer a 2ª via do boleto',
        ultima_mensagem_em: h(1),
        gerado_por: 'u-1',
      }),
    ])
  })

  it('reading again replaces the reading', async () => {
    const db = fakeDb(tables)
    await lerConversa(db, db, { ...args, userId: 'u-1', config })
    answer = JSON.stringify({ situacao: 'outro_assunto', assunto: 'É fornecedor' })
    await lerConversa(db, db, { ...args, userId: 'u-2', config })
    expect(tables.conversation_contexts).toHaveLength(1)
    expect(tables.conversation_contexts[0]).toMatchObject({ situacao: 'outro_assunto', gerado_por: 'u-2' })
  })

  it('nothing from the customer yet: nothing to read, nothing spent', async () => {
    tables.messages = tables.messages.filter((m) => m.sender_type !== 'customer')
    const db = fakeDb(tables)
    await expect(lerConversa(db, db, { ...args, userId: 'u-1', config })).rejects.toBeInstanceOf(SemMensagensError)
    expect(asked).toHaveLength(0)
  })

  it('an answer that is not the JSON asked for stores nothing', async () => {
    answer = 'Desculpe, não consegui.'
    const db = fakeDb(tables)
    await expect(lerConversa(db, db, { ...args, userId: 'u-1', config })).rejects.toBeInstanceOf(
      RespostaInvalidaError,
    )
    expect(tables.conversation_contexts).toEqual([])
  })
})
