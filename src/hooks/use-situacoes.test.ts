import { describe, expect, it } from 'vitest'

import { situacaoDaLinha } from './use-situacoes'

const row = {
  conversation_id: 'c1',
  ganho: false,
  aberto: false,
  perdido: false,
  lead: false,
  ia_situacao: null,
  ia_situacao_dados: null,
}

describe('situacaoDaLinha', () => {
  it('the data alone', () => {
    expect(situacaoDaLinha({ ...row, ganho: true, aberto: true })).toBe('cliente')
    expect(situacaoDaLinha({ ...row, lead: true })).toBe('quer_ser_cliente')
    expect(situacaoDaLinha(row)).toBe('sem_historico')
  })

  it('the AI’s reading while the data is what it read', () => {
    expect(
      situacaoDaLinha({ ...row, aberto: true, ia_situacao: 'cliente', ia_situacao_dados: 'negociacao' }),
    ).toBe('cliente')
  })

  it('the data once it changed, or when the reading is unreadable', () => {
    expect(
      situacaoDaLinha({ ...row, ganho: true, ia_situacao: 'quer_ser_cliente', ia_situacao_dados: 'sem_historico' }),
    ).toBe('cliente')
    expect(situacaoDaLinha({ ...row, aberto: true, ia_situacao: 'vip', ia_situacao_dados: 'negociacao' })).toBe(
      'negociacao',
    )
  })
})
