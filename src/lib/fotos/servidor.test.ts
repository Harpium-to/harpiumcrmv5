import { describe, expect, it } from 'vitest'

import { adminTokenFor, conectaServer, servidorParaLeitor } from './servidor'

const UAZ = { UAZAPI_BASE_URL: 'https://uaz.example/', UAZAPI_ADMIN_TOKEN: 'uaz-admin' }
const CON = { CONECTA_BASE_URL: 'https://conecta.example', CONECTA_ADMIN_TOKEN: 'con-admin' }

describe('servidorParaLeitor', () => {
  it('UAZAPI by default', () => {
    expect(servidorParaLeitor({ ...UAZ, ...CON })).toEqual({
      kind: 'uazapi',
      baseUrl: 'https://uaz.example',
      adminToken: 'uaz-admin',
    })
  })
  it('Conecta when asked and set up', () => {
    expect(servidorParaLeitor({ ...UAZ, ...CON, FOTOS_SERVIDOR: 'conecta' })?.kind).toBe('conecta')
    expect(servidorParaLeitor({ ...UAZ, FOTOS_SERVIDOR: 'conecta' })?.kind).toBe('uazapi')
  })
  it('Conecta alone, or nothing', () => {
    expect(servidorParaLeitor(CON)?.kind).toBe('conecta')
    expect(servidorParaLeitor({})).toBeNull()
  })
})

describe('adminTokenFor', () => {
  it('only for the servers we host', () => {
    expect(adminTokenFor('https://uaz.example', { ...UAZ, ...CON })).toBe('uaz-admin')
    expect(adminTokenFor('https://conecta.example/', { ...UAZ, ...CON })).toBe('con-admin')
    expect(adminTokenFor('https://other.example', { ...UAZ, ...CON })).toBeNull()
    expect(conectaServer({ CONECTA_BASE_URL: 'https://x' })).toBeNull()
  })
})
