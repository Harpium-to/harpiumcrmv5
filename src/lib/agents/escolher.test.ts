import { describe, expect, it } from 'vitest'
import { composePrompt, escolherAgente } from './escolher'
import { atendeAgora } from './horario-conversas'
import type { Agent } from './types'
import type { AiConfig } from '@/lib/ai/types'

const base = {
  isActive: true,
  channels: ['whatsapp'],
  keywords: [] as string[],
  priority: 10,
  isFallback: false,
  createdAt: '2026-01-01T00:00:00Z',
  workDays: [1, 2, 3, 4, 5],
  workStart: '09:00',
  workEnd: '18:00',
  timezone: 'America/Sao_Paulo',
  horarioConversas: 'sempre',
  systemPrompt: '',
}
const agente = (id: string, extra: Partial<Agent> = {}) => ({ ...base, id, name: id, ...extra }) as Agent

// Saturday 12/12/2026 10:00 and Monday 14/12/2026 10:00 in São Paulo.
const SABADO = new Date('2026-12-12T13:00:00Z')
const SEGUNDA = new Date('2026-12-14T13:00:00Z')

describe('atendeAgora', () => {
  it('sempre atende a qualquer hora', () => {
    expect(atendeAgora(agente('a'), SABADO)).toBe(true)
  })
  it('no horário e fora do horário se alternam', () => {
    expect(atendeAgora(agente('a', { horarioConversas: 'no_horario' }), SABADO)).toBe(false)
    expect(atendeAgora(agente('a', { horarioConversas: 'no_horario' }), SEGUNDA)).toBe(true)
    expect(atendeAgora(agente('a', { horarioConversas: 'fora_do_horario' }), SABADO)).toBe(true)
    expect(atendeAgora(agente('a', { horarioConversas: 'fora_do_horario' }), SEGUNDA)).toBe(false)
  })
})

describe('escolherAgente', () => {
  const comercial = agente('comercial', { isFallback: true, horarioConversas: 'no_horario' })
  const plantao = agente('plantao', { horarioConversas: 'fora_do_horario' })
  const agenda = agente('agenda', { keywords: ['agendar'], priority: 20 })

  it('fora do horário, o plantão pega o que não tem palavra-chave', () => {
    expect(escolherAgente([comercial, plantao], { channel: 'whatsapp', said: 'oi', now: SABADO }).agent).toBe(plantao)
  })
  it('no horário, o agente padrão volta', () => {
    expect(escolherAgente([comercial, plantao], { channel: 'whatsapp', said: 'oi', now: SEGUNDA }).agent).toBe(comercial)
  })
  it('o dono da conversa continua, se ainda pode atender', () => {
    const r = escolherAgente([comercial, agenda], { channel: 'whatsapp', said: 'quero agendar', ownerId: 'comercial', now: SEGUNDA })
    expect(r.agent).toBe(comercial)
    expect(r.equipe).toEqual([comercial, agenda])
  })
  it('sem dono, a palavra-chave decide', () => {
    expect(escolherAgente([comercial, agenda], { channel: 'whatsapp', said: 'quero agendar', now: SEGUNDA }).agent).toBe(agenda)
  })
  it('ninguém no horário, ninguém responde', () => {
    expect(escolherAgente([comercial], { channel: 'whatsapp', said: 'oi', now: SABADO }).agent).toBeNull()
  })
})

describe('composePrompt', () => {
  it('junta o contexto da empresa e o papel do agente', () => {
    const config = { systemPrompt: 'Studio de pilates.' } as AiConfig
    expect(composePrompt(config, agente('a', { systemPrompt: 'Você agenda.' }))).toBe(
      'Studio de pilates.\n\nYour specific role in this conversation:\nVocê agenda.',
    )
    expect(composePrompt(config, null)).toBe('Studio de pilates.')
  })
})

describe('plantão com dois horários (108)', () => {
  const faixas = { workDays: [1, 2, 3, 4, 5], workStart: '06:00', workEnd: '11:00', faixasExtras: [{ dias: [1, 2, 3, 4, 5], inicio: '16:00', fim: '20:00' }] }
  const comercial = agente('comercial', { ...faixas, isFallback: true, horarioConversas: 'no_horario' })
  const plantao = agente('plantao', { ...faixas, horarioConversas: 'fora_do_horario' })
  const sexta = (hhmm: string) => new Date(`2026-12-11T${hhmm}:00-03:00`)

  it('no intervalo do almoço responde o plantão; de manhã e à tarde, o comercial', () => {
    const quem = (h: string) => escolherAgente([comercial, plantao], { channel: 'whatsapp', said: 'oi', now: sexta(h) }).agent?.id
    expect(quem('09:00')).toBe('comercial')
    expect(quem('12:30')).toBe('plantao')
    expect(quem('17:00')).toBe('comercial')
    expect(quem('22:00')).toBe('plantao')
  })
})
