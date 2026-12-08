import { describe, expect, it } from 'vitest'

import { conectoresPrompt, consultaParaMensagem, parseConsultaMarker } from './marcador'

// ---------------------------------------------------------------------
// How the agent asks for a lookup (Fase 5): the marker never reaches the
// customer, only a known connector is called, and the result comes back
// as a system note on the customer's side of the transcript.
// ---------------------------------------------------------------------

describe('parseConsultaMarker', () => {
  it('takes the marker out and keeps the request', () => {
    const r = parseConsultaMarker(
      'Só um instante, vou verificar.\n[[CONSULTAR agenda_clinica {"paciente":"Ana","data":{"dia":10}}]]',
      ['agenda_clinica'],
    )
    expect(r.text).toBe('Só um instante, vou verificar.')
    expect(r.consulta).toEqual({ slug: 'agenda_clinica', entrada: { paciente: 'Ana', data: { dia: 10 } } })
  })

  it('strips markers for unknown connectors without calling them', () => {
    const r = parseConsultaMarker('Vou ver. [[CONSULTAR outro {"a":1}]]', ['agenda_clinica'])
    expect(r.text).toBe('Vou ver.')
    expect(r.consulta).toBeNull()
  })

  it('keeps one lookup per reply, and survives broken JSON', () => {
    const r = parseConsultaMarker('[[CONSULTAR a {oops}]] [[CONSULTAR b {"x":1}]]', ['a', 'b'])
    expect(r.consulta).toEqual({ slug: 'a', entrada: {} })
    expect(r.text).toBe('')
  })

  it('leaves a reply with no marker alone', () => {
    expect(parseConsultaMarker('Olá!', ['a'])).toEqual({ text: 'Olá!', consulta: null })
  })
})

describe('prompt and result', () => {
  it('lists each connector with its fields', () => {
    const p = conectoresPrompt([
      {
        id: '1',
        slug: 'agenda_clinica',
        nome: 'Agenda da clínica',
        descricao: 'Horários livres.',
        campos: [{ nome: 'data', descricao: 'dia', obrigatorio: false }],
      },
    ])
    expect(p).toContain('agenda_clinica: Agenda da clínica. Horários livres.')
    expect(p).toContain('"data" (dia, opcional)')
    expect(p).toContain('[[CONSULTAR')
  })

  it('hands the result back as a marked user turn', () => {
    const ok = consultaParaMensagem({ conector: 'Agenda', ok: true, texto: 'livre: 14h', erro: null })
    expect(ok.role).toBe('user')
    expect(ok.content).toContain('Nota do sistema')
    expect(ok.content).toContain('livre: 14h')
    const fail = consultaParaMensagem({ conector: 'Agenda', ok: false, texto: null, erro: 'Falta o campo "data".' })
    expect(fail.content).toContain('não deu certo: Falta o campo "data".')
  })
})
