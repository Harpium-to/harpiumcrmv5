import { describe, expect, it, vi } from 'vitest'
import { comAgente, gravarMensagem } from './agente-na-mensagem'

describe('comAgente', () => {
  it('põe o nome do agente só quando há um', () => {
    expect(comAgente({ a: 1 }, 'Atendimento')).toEqual({ a: 1, ai_agent_name: 'Atendimento' })
    expect(comAgente({ a: 1 }, null)).toEqual({ a: 1 })
    expect(comAgente({ a: 1 }, '  ')).toEqual({ a: 1 })
  })
})

describe('gravarMensagem', () => {
  it('grava de novo sem o nome num banco sem a 108', async () => {
    const insert = vi
      .fn()
      .mockResolvedValueOnce({ data: null, error: { code: 'PGRST204' } })
      .mockResolvedValueOnce({ data: { id: 'm1' }, error: null })
    const r = await gravarMensagem({ content_text: 'oi', ai_agent_name: 'Plantão' }, insert)
    expect(r.data).toEqual({ id: 'm1' })
    expect(insert.mock.calls[1][0]).toEqual({ content_text: 'oi' })
  })

  it('qualquer outro erro volta como está', async () => {
    const insert = vi.fn().mockResolvedValue({ data: null, error: { code: '23505' } })
    const r = await gravarMensagem({ ai_agent_name: 'X' }, insert)
    expect(r.error).toEqual({ code: '23505' })
    expect(insert).toHaveBeenCalledTimes(1)
  })
})
