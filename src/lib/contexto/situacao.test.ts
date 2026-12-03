import { describe, expect, it } from 'vitest'

import {
  AUTO_MAX_IDADE_MS,
  isSituacao,
  precisaLer,
  situacaoExibida,
  situacaoPelosDados,
  VOLTA_MS,
  type ContextoGuardado,
} from './situacao'

const nada = { ganho: false, aberto: false, perdido: false, lead: false }

describe('situacaoPelosDados', () => {
  it('won → customer, even with an open deal (a customer buying again)', () => {
    expect(situacaoPelosDados({ ...nada, ganho: true, aberto: true, lead: true })).toBe('cliente')
  })
  it('open → negotiating; only lost → did not close', () => {
    expect(situacaoPelosDados({ ...nada, aberto: true, perdido: true })).toBe('negociacao')
    expect(situacaoPelosDados({ ...nada, perdido: true, lead: true })).toBe('nao_fechou')
  })
  it('a lead with no deal → wants to be a customer; nothing → no history', () => {
    expect(situacaoPelosDados({ ...nada, lead: true })).toBe('quer_ser_cliente')
    expect(situacaoPelosDados(nada)).toBe('sem_historico')
  })
})

describe('situacaoExibida', () => {
  it('the AI wins while the data is what it read', () => {
    expect(situacaoExibida('negociacao', { situacao: 'cliente', situacaoDados: 'negociacao' })).toBe('cliente')
    expect(situacaoExibida('sem_historico', { situacao: 'outro_assunto', situacaoDados: 'sem_historico' })).toBe(
      'outro_assunto',
    )
  })
  it('the data wins once it changed after the AI read', () => {
    expect(situacaoExibida('cliente', { situacao: 'quer_ser_cliente', situacaoDados: 'sem_historico' })).toBe(
      'cliente',
    )
    expect(situacaoExibida('negociacao', null)).toBe('negociacao')
  })
  it('knows its values', () => {
    expect(isSituacao('cliente')).toBe(true)
    expect(isSituacao('vip')).toBe(false)
    expect(isSituacao(null)).toBe(false)
  })
})

describe('precisaLer', () => {
  const agora = Date.parse('2026-12-03T18:00:00Z')
  const at = (h: number) => new Date(agora - h * 3600_000).toISOString()
  const lido: ContextoGuardado = { situacao: 'cliente', situacao_dados: 'cliente', ultima_mensagem_em: at(10) }

  it('a conversation never read, with something from the customer', () => {
    expect(precisaLer({ contexto: null, dados: 'cliente', ultimaDoCliente: at(1), depois: [], agora })).toBe(true)
  })

  it('nothing from the customer, nothing to read', () => {
    expect(precisaLer({ contexto: null, dados: 'cliente', ultimaDoCliente: null, depois: [], agora })).toBe(false)
  })

  it('an old conversation is read only by the button', () => {
    const old = new Date(agora - AUTO_MAX_IDADE_MS - 1).toISOString()
    expect(precisaLer({ contexto: null, dados: 'cliente', ultimaDoCliente: old, depois: [], agora })).toBe(false)
  })

  it('the data changed since it was read', () => {
    expect(precisaLer({ contexto: lido, dados: 'negociacao', ultimaDoCliente: at(9), depois: [], agora })).toBe(true)
  })

  it('the customer came back after 6 hours without messages', () => {
    const depois = [
      { sender_type: 'agent', created_at: at(10) },
      { sender_type: 'customer', created_at: at(3) },
    ]
    expect(precisaLer({ contexto: lido, dados: 'cliente', ultimaDoCliente: at(3), depois, agora })).toBe(true)
  })

  it('a conversation that kept going is not read again by itself', () => {
    const depois = [
      { sender_type: 'agent', created_at: at(10) },
      { sender_type: 'customer', created_at: at(9) },
      { sender_type: 'agent', created_at: at(5) },
      { sender_type: 'customer', created_at: at(1) },
    ]
    expect(precisaLer({ contexto: lido, dados: 'cliente', ultimaDoCliente: at(1), depois, agora })).toBe(false)
  })

  it('only the customer coming back counts, not the business writing after a pause', () => {
    const depois = [
      { sender_type: 'agent', created_at: at(10) },
      { sender_type: 'bot', created_at: at(2) },
      { sender_type: 'customer', created_at: at(1) },
    ]
    expect(VOLTA_MS).toBe(6 * 3600_000)
    expect(precisaLer({ contexto: lido, dados: 'cliente', ultimaDoCliente: at(1), depois, agora })).toBe(false)
  })
})
