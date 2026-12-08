import { describe, expect, it } from 'vitest'

import { instrucoes, lerResposta, LIMITES, pedido, transcricao } from './prompt'

describe('transcricao', () => {
  it('who said what and when, in Brasília time, media as a word', () => {
    const t = transcricao(
      [
        { sender_type: 'customer', content_type: 'text', content_text: 'oi, quero a 2ª via', created_at: '2026-10-12T17:03:00Z' },
        { sender_type: 'bot', content_type: 'template', content_text: null, template_name: 'boas_vindas', created_at: '2026-10-12T17:04:00Z' },
        { sender_type: 'customer', content_type: 'audio', content_text: null, created_at: '2026-10-12T17:05:00Z' },
        { sender_type: 'agent', content_type: 'image', content_text: 'segue o boleto', created_at: '2026-10-12T17:06:00Z' },
        { sender_type: 'customer', content_type: 'audio', content_text: null, transcript: 'recebi, obrigado', created_at: '2026-10-12T17:07:00Z' },
      ],
      new Map([['boas_vindas', 'Olá {{1}}, tudo bem?']]),
    )
    expect(t).toBe(
      [
        '[12/10 14:03] Cliente: oi, quero a 2ª via',
        '[12/10 14:04] Empresa: Olá …, tudo bem?',
        '[12/10 14:05] Cliente: [áudio]',
        '[12/10 14:06] Empresa: [foto] segue o boleto',
        '[12/10 14:07] Cliente: [áudio] recebi, obrigado',
      ].join('\n'),
    )
  })
})

describe('instrucoes / pedido', () => {
  it('tells the AI what the data says and asks for JSON', () => {
    const s = instrucoes('cliente')
    expect(s).toContain('Pelos dados do CRM, a situação é: cliente (tem negócio ganho)')
    expect(s).toContain('"situacao"')
    expect(s).toContain('outro_assunto')
  })

  it('puts the business, the data, the notes and the conversation in one message', () => {
    const p = pedido({
      perfil: 'Nome: Ana',
      notas: [{ note_text: 'Pagou adiantado', created_at: '2026-10-12T17:00:00Z' }],
      sobreEmpresa: 'Escola de dança',
      conversa: '[12/10 14:03] Cliente: oi',
    })
    expect(p).toContain('Sobre a empresa')
    expect(p).toContain('Escola de dança')
    expect(p).toContain('Dados do CRM sobre a pessoa:\nNome: Ana')
    expect(p).toContain('- 12/10: Pagou adiantado')
    expect(p.endsWith('Conversa (da mais antiga para a mais nova):\n[12/10 14:03] Cliente: oi')).toBe(true)
  })

  it('a bare contact and no business text', () => {
    const p = pedido({ perfil: null, notas: [], sobreEmpresa: null, conversa: 'x' })
    expect(p).toContain('Nenhum além do telefone.')
    expect(p).not.toContain('Sobre a empresa')
    expect(p).not.toContain('Notas')
  })
})

describe('lerResposta', () => {
  it('reads the JSON, even wrapped in a code block', () => {
    const raw = '```json\n{"situacao":"cliente","assunto":"Quer a 2ª via","historico":"Matriculou em 12/10.","como_tratar":"Suporte."}\n```'
    expect(lerResposta(raw, 'negociacao')).toEqual({
      situacao: 'cliente',
      assunto: 'Quer a 2ª via',
      historico: 'Matriculou em 12/10.',
      como_tratar: 'Suporte.',
      etiqueta: null,
    })
  })

  it('suggests only a tag of the CRM, as the CRM writes it (090)', () => {
    const tags = ['Cliente', 'Lead quente', 'Fornecedor']
    const base = { situacao: 'cliente', assunto: 'Quer a 2ª via' }
    expect(lerResposta(JSON.stringify({ ...base, etiqueta: 'cliente' }), 'cliente', tags)?.etiqueta).toBe('Cliente')
    expect(lerResposta(JSON.stringify({ ...base, etiqueta: 'VIP' }), 'cliente', tags)?.etiqueta).toBeNull()
    expect(lerResposta(JSON.stringify({ ...base, etiqueta: null }), 'cliente', tags)?.etiqueta).toBeNull()
    // With no list, nothing is suggested.
    expect(lerResposta(JSON.stringify({ ...base, etiqueta: 'Cliente' }), 'cliente')?.etiqueta).toBeNull()
  })

  it('a made-up situation becomes the data’s; long text is cut', () => {
    const r = lerResposta(JSON.stringify({ situacao: 'vip', assunto: 'x'.repeat(500) }), 'negociacao')
    expect(r?.situacao).toBe('negociacao')
    expect(r?.assunto).toHaveLength(LIMITES.assunto)
    expect(r?.historico).toBeNull()
  })

  it('nothing readable → null', () => {
    expect(lerResposta('Não sei dizer.', 'cliente')).toBeNull()
    expect(lerResposta('{quebrado', 'cliente')).toBeNull()
    expect(lerResposta('{"situacao":"cliente"}', 'cliente')).toBeNull()
    expect(lerResposta('[1,2]', 'cliente')).toBeNull()
  })
})
