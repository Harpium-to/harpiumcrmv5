import { describe, expect, it } from 'vitest'

import {
  AUTO_MAX_IDADE_MS,
  isSituacao,
  precisaLer,
  RELER_MIN_MS,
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

  describe('a button or a few messages since (090)', () => {
    const min = (m: number) => new Date(agora - m * 60_000).toISOString()
    // Read 20 minutes ago, right after "Oi".
    const recente: ContextoGuardado = {
      situacao: 'sem_historico',
      situacao_dados: 'sem_historico',
      ultima_mensagem_em: min(21),
      gerado_em: min(20),
    }

    it('a tapped button ("Já sou cliente") reads again', () => {
      const depois = [{ sender_type: 'customer', created_at: min(2), interactive_reply_id: 'ja_sou_cliente' }]
      expect(precisaLer({ contexto: recente, dados: 'sem_historico', ultimaDoCliente: min(2), depois, agora })).toBe(true)
    })

    it('three customer messages read again; two do not', () => {
      const tres = [min(5), min(4), min(3)].map((created_at) => ({ sender_type: 'customer', created_at }))
      expect(precisaLer({ contexto: recente, dados: 'sem_historico', ultimaDoCliente: min(3), depois: tres, agora })).toBe(true)
      expect(
        precisaLer({ contexto: recente, dados: 'sem_historico', ultimaDoCliente: min(4), depois: tres.slice(0, 2), agora }),
      ).toBe(false)
    })

    it('never more than once every 10 minutes', () => {
      const lidoAgora = { ...recente, ultima_mensagem_em: min(6), gerado_em: min(5) }
      const depois = [{ sender_type: 'customer', created_at: min(1), interactive_reply_id: 'x' }]
      expect(RELER_MIN_MS).toBe(10 * 60_000)
      expect(precisaLer({ contexto: lidoAgora, dados: 'sem_historico', ultimaDoCliente: min(1), depois, agora })).toBe(false)
    })
  })
})
