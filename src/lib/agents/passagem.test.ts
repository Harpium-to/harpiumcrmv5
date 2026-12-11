import { describe, expect, it } from 'vitest'
import { colegasParaPassar, parsePassagem, passagemPrompt, resolvePassagem } from './passagem'
import type { Agent } from './types'

const agente = (id: string, name: string, extra: Partial<Agent> = {}) =>
  ({ id, name, department: '', objective: null, ...extra }) as Agent

const atendimento = agente('a1', 'Atendimento', { department: 'atendimento', objective: 'Dúvidas gerais.' })
const agenda = agente('a2', 'Gerenciador de Agenda', { department: 'operacoes', objective: 'Marca e remarca horários.' })
const vendas = agente('a3', 'Vendas', { department: 'comercial' })

describe('parsePassagem', () => {
  it('tira o marcador e diz para quem', () => {
    expect(parsePassagem('[[AGENTE Gerenciador de Agenda]]')).toEqual({ text: '', alvo: 'Gerenciador de Agenda' })
    expect(parsePassagem('Já te passo. [[ agente: Vendas ]]')).toEqual({ text: 'Já te passo.', alvo: 'Vendas' })
  })

  it('sem marcador, nada muda', () => {
    expect(parsePassagem('Oi, tudo bem?')).toEqual({ text: 'Oi, tudo bem?', alvo: null })
  })
})

describe('resolvePassagem', () => {
  const colegas = [agenda, vendas]

  it('acha pelo nome, sem ligar para acento e maiúscula', () => {
    expect(resolvePassagem('gerenciador de agenda', colegas)).toBe(agenda)
  })

  it('acha pelo setor ou por parte do nome, se for um só', () => {
    expect(resolvePassagem('comercial', colegas)).toBe(vendas)
    expect(resolvePassagem('Agenda', colegas)).toBe(agenda)
  })

  it('nome que não é de ninguém não passa', () => {
    expect(resolvePassagem('Financeiro', colegas)).toBeNull()
    expect(resolvePassagem(null, colegas)).toBeNull()
  })
})

describe('colegasParaPassar e passagemPrompt', () => {
  it('lista os outros agentes, não o próprio', () => {
    const colegas = colegasParaPassar(atendimento, [atendimento, agenda])
    expect(colegas).toEqual([agenda])
    const prompt = passagemPrompt(colegas)!
    expect(prompt).toContain('- Gerenciador de Agenda (setor operacoes): Marca e remarca horários.')
    expect(prompt).toContain('[[AGENTE Name]]')
  })

  it('sozinho, não há bloco', () => {
    expect(passagemPrompt(colegasParaPassar(atendimento, [atendimento]))).toBeNull()
  })
})
