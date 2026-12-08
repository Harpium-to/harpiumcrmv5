import { describe, expect, it } from 'vitest'

import { parseUazapiConnection, parseUazapiInbound } from './parse'

// ---------------------------------------------------------------------
// Harpium Conecta (conecta/, Fase 6) speaks UAZAPI's webhook shape so
// this parser reads it unchanged. These bodies are what Conecta's
// paraUazapi (conecta/src/payload.ts) produces — pinned here so a
// change on either side shows up.
// ---------------------------------------------------------------------

const texto = {
  EventType: 'messages',
  instanceName: 'harpium-abc',
  message: {
    chatid: '5511999990000@s.whatsapp.net',
    chatlid: '123456789012345@lid',
    sender: '123456789012345@lid',
    sender_pn: '5511999990000@s.whatsapp.net',
    sender_lid: '123456789012345@lid',
    fromMe: false,
    wasSentByApi: false,
    isGroup: false,
    messageid: 'ABC',
    messageType: 'Conversation',
    text: 'oi',
    senderName: 'Maria',
    messageTimestamp: 1765200000000,
    buttonOrListid: null,
  },
}

describe('Conecta → CRM webhook contract', () => {
  it('a text from the customer', () => {
    expect(parseUazapiInbound(texto)).toEqual([
      {
        counterpartPhone: '5511999990000',
        counterpartLid: '123456789012345',
        text: 'oi',
        externalId: 'ABC',
        name: 'Maria',
        fromMe: false,
        mediaKind: null,
        interactiveReplyId: null,
        sentAt: new Date(1765200000000).toISOString(),
      },
    ])
  })

  it('a numbered-menu reply comes back as the option id', () => {
    const [m] = parseUazapiInbound({
      ...texto,
      message: { ...texto.message, text: '1', buttonOrListid: 'op_manha' },
    })
    expect(m.interactiveReplyId).toBe('op_manha')
  })

  it('a photo with caption', () => {
    const [m] = parseUazapiInbound({
      ...texto,
      message: { ...texto.message, messageType: 'ImageMessage', text: 'foto' },
    })
    expect(m.mediaKind).toBe('image')
    expect(m.text).toBe('foto')
  })

  it('our own sends and reactions never come in', () => {
    expect(parseUazapiInbound({ ...texto, message: { ...texto.message, wasSentByApi: true } })).toEqual([])
    expect(parseUazapiInbound({ ...texto, message: { ...texto.message, reaction: '👍' } })).toEqual([])
  })

  it('connection changes', () => {
    expect(
      parseUazapiConnection({
        EventType: 'connection',
        instance: { status: 'disconnected', lastDisconnectReason: 'loggedOut', name: 'harpium-abc' },
        type: 'loggedOut',
      }),
    ).toEqual({ status: 'disconnected', reason: 'loggedOut' })
  })
})
