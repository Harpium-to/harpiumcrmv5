import { describe, expect, it } from 'vitest'

import { proximasAcoes, type ProximaAcaoInput } from './proxima-acao'

const now = new Date('2026-12-04T12:00:00Z')
const base: ProximaAcaoInput = {
  situacao: 'negociacao',
  temNegocioAberto: true,
  temHorarioMarcado: true,
  agendaDisponivel: true,
  ultimaDe: 'customer',
  ultimaEm: '2026-12-04T11:00:00Z',
  temTarefaAberta: false,
  now,
}

const kinds = (i: Partial<ProximaAcaoInput>) => proximasAcoes({ ...base, ...i }).map((a) => a.kind)

describe('proximasAcoes', () => {
  it('suggests nothing when everything is in place', () => {
    expect(kinds({})).toEqual([])
  })

  it('suggests a follow-up after a quiet day since the team wrote — unless a task is there', () => {
    expect(proximasAcoes({ ...base, ultimaDe: 'team', ultimaEm: '2026-12-02T10:00:00Z' })).toEqual([
      { kind: 'followup', motivo: 'O cliente não responde há 2 dias.' },
    ])
    expect(kinds({ ultimaDe: 'team', ultimaEm: '2026-12-04T00:00:00Z' })).toEqual([])
    expect(kinds({ ultimaDe: 'team', ultimaEm: '2026-12-01T10:00:00Z', temTarefaAberta: true })).toEqual([])
  })

  it('suggests a deal for whoever wants to be a customer, and a time when the agenda is free', () => {
    expect(kinds({ situacao: 'quer_ser_cliente', temNegocioAberto: false, temHorarioMarcado: false })).toEqual([
      'negocio',
      'horario',
    ])
    expect(kinds({ situacao: 'outro_assunto', temNegocioAberto: false, temHorarioMarcado: false })).toEqual([])
    expect(kinds({ situacao: 'cliente', temNegocioAberto: false })).toEqual([])
    expect(kinds({ situacao: 'negociacao', temHorarioMarcado: false, agendaDisponivel: false })).toEqual([])
    // Never talked: no deal yet.
    expect(kinds({ situacao: 'sem_historico', temNegocioAberto: false, ultimaDe: null, ultimaEm: null })).toEqual([])
  })

  it('keeps the two most urgent', () => {
    expect(
      kinds({
        situacao: 'quer_ser_cliente',
        temNegocioAberto: false,
        temHorarioMarcado: false,
        ultimaDe: 'team',
        ultimaEm: '2026-12-01T10:00:00Z',
      }),
    ).toEqual(['followup', 'negocio'])
  })
})
