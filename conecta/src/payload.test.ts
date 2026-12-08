// node --test dist/ — the webhook body the CRM parses, and menus as text.

import assert from 'node:assert/strict'
import { test } from 'node:test'

import type { WAMessage } from 'baileys'

import { escolhaPorResposta, escolhasDoMenu, paraUazapi, textoDoMenu } from './payload.js'

const base = (over: Partial<WAMessage>): WAMessage =>
  ({
    key: { remoteJid: '5511999990000@s.whatsapp.net', fromMe: false, id: 'ABC' },
    messageTimestamp: 1765200000,
    pushName: 'Maria',
    message: { conversation: 'oi' },
    ...over,
  }) as WAMessage

test('a text from the customer, in UAZAPI shape', () => {
  const body = paraUazapi(base({}), { pelaApi: false, pn: '5511999990000@s.whatsapp.net', lid: null })
  assert.deepEqual(body, {
    EventType: 'messages',
    message: {
      chatid: '5511999990000@s.whatsapp.net',
      chatlid: null,
      sender: '5511999990000@s.whatsapp.net',
      sender_pn: '5511999990000@s.whatsapp.net',
      sender_lid: null,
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
  })
})

test('a chat addressed by LID keeps the number as chatid', () => {
  const msg = base({ key: { remoteJid: '123456789012345@lid', fromMe: false, id: 'L1' } })
  const body = paraUazapi(msg, { pelaApi: false, pn: '5511999990000@s.whatsapp.net', lid: '123456789012345@lid' })
  const m = (body as { message: Record<string, unknown> }).message
  assert.equal(m.chatid, '5511999990000@s.whatsapp.net')
  assert.equal(m.chatlid, '123456789012345@lid')
})

test('media with caption, wrapped in an ephemeral message', () => {
  const msg = base({ message: { ephemeralMessage: { message: { imageMessage: { caption: 'foto' } } } } })
  const m = (paraUazapi(msg, { pelaApi: false, pn: null, lid: null }) as { message: Record<string, unknown> }).message
  assert.equal(m.messageType, 'ImageMessage')
  assert.equal(m.text, 'foto')
})

test('the operator typing on the phone is fromMe, without a sender', () => {
  const msg = base({ key: { remoteJid: '5511999990000@s.whatsapp.net', fromMe: true, id: 'M1' } })
  const m = (paraUazapi(msg, { pelaApi: false, pn: '5511999990000@s.whatsapp.net', lid: null }) as {
    message: Record<string, unknown>
  }).message
  assert.equal(m.fromMe, true)
  assert.equal(m.sender, null)
  assert.equal(m.senderName, null)
})

test('protocol noise and status updates are not messages', () => {
  assert.equal(paraUazapi(base({ message: { protocolMessage: {} } }), { pelaApi: false, pn: null, lid: null }), null)
  assert.equal(
    paraUazapi(base({ key: { remoteJid: 'status@broadcast', id: 'S' } }), { pelaApi: false, pn: null, lid: null }),
    null,
  )
})

test('a menu goes as numbered text and the reply comes back as the option id', () => {
  const choices = ['[Horários]', 'Manhã|op_manha|8h às 12h', 'Tarde|op_tarde']
  assert.equal(
    textoDoMenu('Qual horário?', choices),
    'Qual horário?\n\n*Horários*\n1. Manhã — 8h às 12h\n2. Tarde\n\n_Responda com o número da opção._',
  )
  const escolhas = escolhasDoMenu(choices)
  assert.deepEqual(escolhas, [
    { label: 'Manhã', id: 'op_manha' },
    { label: 'Tarde', id: 'op_tarde' },
  ])
  assert.equal(escolhaPorResposta('2', escolhas)?.id, 'op_tarde')
  assert.equal(escolhaPorResposta('manha', escolhas)?.id, 'op_manha')
  assert.equal(escolhaPorResposta('3', escolhas), null)

  const reply = base({ message: { conversation: '1' } })
  const m = (paraUazapi(reply, { pelaApi: false, pn: null, lid: null, escolhas }) as {
    message: Record<string, unknown>
  }).message
  assert.equal(m.buttonOrListid, 'op_manha')
})
