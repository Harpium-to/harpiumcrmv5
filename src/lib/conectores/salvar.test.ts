import { describe, expect, it } from 'vitest'

import { lerConector, slugDe } from './salvar'

describe('lerConector', () => {
  const base = {
    nome: 'Agenda da Clínica',
    dominio: 'https://app.clinica.com.br/login',
    campos: '[{"nome":"paciente","descricao":"nome"}]',
    passos: '[{"acao":"abrir","url":"https://app.clinica.com.br/?q={{paciente}}"},{"acao":"ler","seletor":"h1","nome":"nome"}]',
  }

  it('reads the textareas and fills the handle from the name', () => {
    const c = lerConector(base)
    expect(c.slug).toBe('agenda_da_clinica')
    expect(c.dominio).toBe('app.clinica.com.br')
    expect(c.campos).toHaveLength(1)
    expect(c.passos).toHaveLength(2)
  })

  it('says what is wrong', () => {
    expect(() => lerConector({ ...base, passos: '[' })).toThrow(/JSON inválido/)
    expect(() => lerConector({ ...base, dominio: '' })).toThrow(/domínio/)
    expect(() => lerConector({ ...base, slug: 'Com Espaço' })).toThrow(/apelido/)
  })

  it('slugs names', () => {
    expect(slugDe('  Situação do Pedido! ')).toBe('situacao_do_pedido')
  })
})
