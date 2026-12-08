import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { SupabaseClient } from '@supabase/supabase-js'

// ---------------------------------------------------------------------
// The order photos are asked in (Fase 2): the CRM's own number decides,
// a source that fails hands over, and the agency number only asks
// within its daily allowance.
// ---------------------------------------------------------------------

const answers = new Map<string, string | null | Error>()
const asked: string[] = []

vi.mock('@/lib/uazapi/api', () => ({
  getUazapiAvatar: vi.fn(async (srv: { token: string }) => {
    asked.push(srv.token)
    const a = answers.get(srv.token)
    if (a instanceof Error) throw a
    return a ?? null
  }),
}))

import { limiteDiarioAgencia, perguntarFoto, type FonteFoto } from './fontes'

let allowance = true
const admin = {
  rpc: vi.fn(async () => ({ data: allowance, error: null })),
} as unknown as SupabaseClient

const own: FonteFoto = { kind: 'uazapi', srv: { baseUrl: 'https://u', token: 'own' } }
const reader: FonteFoto = { kind: 'leitor', srv: { baseUrl: 'https://u', token: 'reader' } }
const agency: FonteFoto = { kind: 'agencia', srv: { baseUrl: 'https://u', token: 'agency' } }

beforeEach(() => {
  answers.clear()
  asked.length = 0
  allowance = true
})

describe('perguntarFoto', () => {
  it('the first source that answers decides', async () => {
    answers.set('own', 'https://pic/own.jpg')
    expect(await perguntarFoto(admin, [own, reader, agency], '5511999999999')).toBe('https://pic/own.jpg')
    expect(asked).toEqual(['own'])
  })

  it('"no picture" from the CRM\'s own number is final', async () => {
    answers.set('own', null)
    answers.set('agency', 'https://pic/agency.jpg')
    expect(await perguntarFoto(admin, [own, agency], '5511999999999')).toBeNull()
    expect(asked).toEqual(['own'])
  })

  it('a source that fails hands over to the next', async () => {
    answers.set('own', new Error('down'))
    answers.set('reader', 'https://pic/reader.jpg')
    expect(await perguntarFoto(admin, [own, reader], '5511999999999')).toBe('https://pic/reader.jpg')
    expect(asked).toEqual(['own', 'reader'])
  })

  it('the agency number asks only within its daily allowance', async () => {
    answers.set('agency', 'https://pic/agency.jpg')
    expect(await perguntarFoto(admin, [agency], '5511999999999')).toBe('https://pic/agency.jpg')
    allowance = false
    asked.length = 0
    await expect(perguntarFoto(admin, [agency], '5511999999999')).rejects.toThrow(/limite diário/)
    expect(asked).toEqual([])
  })

  it('throws when nothing could answer', async () => {
    answers.set('own', new Error('down'))
    await expect(perguntarFoto(admin, [own], '5511999999999')).rejects.toThrow('down')
    await expect(perguntarFoto(admin, [], '5511999999999')).rejects.toThrow()
  })
})

describe('limiteDiarioAgencia', () => {
  it('300 a day unless set', () => {
    expect(limiteDiarioAgencia({})).toBe(300)
    expect(limiteDiarioAgencia({ FOTOS_AGENCIA_LIMITE_DIA: '120' })).toBe(120)
    expect(limiteDiarioAgencia({ FOTOS_AGENCIA_LIMITE_DIA: 'x' })).toBe(300)
  })
})
