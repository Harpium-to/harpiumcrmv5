import { describe, expect, it } from 'vitest'

import {
  decisaoPrompt,
  ficaQuieto,
  parseDecisao,
  soAgradece,
  soConfirmacao,
  toRetomarHoras,
} from './decisao'
import type { ChatMessage } from './types'

const u = (content: string): ChatMessage => ({ role: 'user', content })
const a = (content: string): ChatMessage => ({ role: 'assistant', content })

describe('parseDecisao', () => {
  it('cuts every marker and reads what it says', () => {
    const d = parseDecisao('Fechado, até sexta!\n[[ENCERRAR]]\n[[INTENCAO agendamento]]')
    expect(d).toEqual({
      text: 'Fechado, até sexta!',
      semResposta: false,
      encerrar: true,
      intencao: 'agendamento',
      retomar: null,
    })
  })

  it('reads a silent turn', () => {
    const d = parseDecisao('[[SEM_RESPOSTA]]\n[[INTENÇÃO: agradecimento]]')
    expect(d.text).toBe('')
    expect(d.semResposta).toBe(true)
    expect(d.intencao).toBe('agradecimento')
    expect(ficaQuieto(d)).toBe(true)
  })

  it('accepts accents and odd spacing in the intent', () => {
    expect(parseDecisao('Oi [[ INTENCAO  Preço ]]').intencao).toBe('preco')
    expect(parseDecisao('Oi [[INTENCAO reclamação]]').intencao).toBe('reclamacao')
  })

  it('ignores an intent it does not know', () => {
    expect(parseDecisao('Oi [[INTENCAO fofoca]]').intencao).toBeNull()
  })

  it('keeps the follow-up text and drops a marker left open at the end', () => {
    const d = parseDecisao('Claro, fico no aguardo!\n[[RETOMAR: Oi! Conseguiu ver a proposta?]]\n[[INTEN')
    expect(d.text).toBe('Claro, fico no aguardo!')
    expect(d.retomar).toBe('Oi! Conseguiu ver a proposta?')
  })

  it('an empty answer about something else is not silence', () => {
    expect(ficaQuieto(parseDecisao('[[INTENCAO pergunta]]'))).toBe(false)
    expect(ficaQuieto(parseDecisao(''))).toBe(false)
  })

  it('an empty answer to a thanks is silence', () => {
    expect(ficaQuieto(parseDecisao('[[INTENCAO agradecimento]]'))).toBe(true)
  })
})

describe('soAgradece', () => {
  it.each(['ok', 'Ok!', 'obrigado', 'Muito obrigada!!', 'blz', 'valeu 👍', '👍', '🙏🙏', 'ok, obrigado', 'tá bom', 'Perfeito, até mais'])(
    '"%s" only acknowledges',
    (text) => expect(soAgradece(text)).toBe(true),
  )

  it.each([
    'ok, e quanto custa?',
    'ok mas eu queria remarcar',
    'tudo bem',
    'bom dia',
    'sim',
    'oi',
    '...',
    'vou ver e te falo',
    '[áudio] ok',
    'ok '.repeat(30),
  ])('"%s" is not only an acknowledgement', (text) => expect(soAgradece(text)).toBe(false))
})

describe('soConfirmacao', () => {
  it('an "ok" after an answer needs nothing', () => {
    expect(soConfirmacao([u('qual o horário?'), a('Abrimos das 9h às 18h.'), u('ok obrigado')])).toBe(true)
  })

  it('several acknowledgements in a row need nothing', () => {
    expect(soConfirmacao([u('oi'), a('Marquei para sexta às 10h.'), u('ok'), u('👍')])).toBe(true)
  })

  it('an "ok" to a question of ours goes to the model', () => {
    expect(soConfirmacao([u('quero marcar'), a('Posso marcar sexta às 10h?'), u('ok')])).toBe(false)
  })

  it('a question waiting before the "ok" goes to the model', () => {
    expect(soConfirmacao([a('Segue o orçamento.'), u('quanto fica parcelado'), u('ok')])).toBe(false)
  })

  it('a first message goes to the model', () => {
    expect(soConfirmacao([u('ok')])).toBe(false)
  })

  it('nothing new from the customer goes to the model', () => {
    expect(soConfirmacao([u('oi'), a('Olá!')])).toBe(false)
  })
})

describe('toRetomarHoras', () => {
  it('stays inside the 24-hour window', () => {
    expect(toRetomarHoras(20)).toBe(20)
    expect(toRetomarHoras('48')).toBe(23)
    expect(toRetomarHoras(0)).toBeNull()
    expect(toRetomarHoras(null)).toBeNull()
    expect(toRetomarHoras('abc')).toBeNull()
  })
})

describe('decisaoPrompt', () => {
  it('mentions the follow-up only when it is on', () => {
    expect(decisaoPrompt({ retomarHoras: null })).not.toContain('RETOMAR')
    expect(decisaoPrompt({ retomarHoras: 20 })).toContain('em 20 h')
  })
})
