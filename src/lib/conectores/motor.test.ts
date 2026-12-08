import { describe, expect, it } from 'vitest'

import {
  ConectorErro,
  noDominio,
  normalizarDominio,
  resultadoParaTexto,
  rodarPassos,
  validarCampos,
  validarEntrada,
  validarPassos,
  type Pagina,
} from './motor'

// ---------------------------------------------------------------------
// The step engine (Fase 5): a connector only opens its own domain, the
// login only goes into "preencher", and errors never carry the login.
// ---------------------------------------------------------------------

const D = 'app.clinica.com.br'
const campos = validarCampos([{ nome: 'paciente', descricao: 'nome do paciente' }])

function fakePagina(dom: Record<string, string | string[] | string[][]>) {
  const log: string[] = []
  const pagina: Pagina = {
    abrir: async (url) => void log.push(`abrir ${url}`),
    preencher: async (s, v) => void log.push(`preencher ${s}=${v}`),
    clicar: async (s) => void log.push(`clicar ${s}`),
    esperar: async (s) => s in dom,
    existe: async (s) => s in dom,
    ler: async (s) => (typeof dom[s] === 'string' ? (dom[s] as string) : null),
    lerTodos: async (s) => (Array.isArray(dom[s]) ? (dom[s] as string[]) : []),
    lerTabela: async (s) => (Array.isArray(dom[s]) ? (dom[s] as string[][]) : []),
  }
  return { pagina, log }
}

describe('domains', () => {
  it('accepts the domain and its subdomains only', () => {
    expect(noDominio('https://app.clinica.com.br/x', D)).toBe(true)
    expect(noDominio('https://api.app.clinica.com.br/x', D)).toBe(true)
    expect(noDominio('https://clinica.com.br/x', D)).toBe(false)
    expect(noDominio('https://app.clinica.com.br.evil.com/x', D)).toBe(false)
    expect(noDominio('javascript:alert(1)', D)).toBe(false)
  })

  it('normalises what is typed', () => {
    expect(normalizarDominio('https://App.Clinica.com.br/login')).toBe(D)
    expect(normalizarDominio('app.clinica.com.br')).toBe(D)
    expect(normalizarDominio('nada')).toBeNull()
  })
})

describe('validarPassos', () => {
  it('refuses an address off the domain', () => {
    expect(() =>
      validarPassos([{ acao: 'abrir', url: 'https://outro.com/' }, { acao: 'ler', seletor: 'h1', nome: 'x' }], D, campos),
    ).toThrow(ConectorErro)
  })

  it('keeps the login out of addresses', () => {
    expect(() =>
      validarPassos(
        [{ acao: 'abrir', url: `https://${D}/?u={{usuario}}` }, { acao: 'ler', seletor: 'h1', nome: 'x' }],
        D,
        campos,
      ),
    ).toThrow(/não é um campo/)
  })

  it('refuses unknown fields and connectors that read nothing', () => {
    expect(() => validarPassos([{ acao: 'preencher', seletor: '#a', valor: '{{cpf}}' }], D, campos)).toThrow(/cpf/)
    expect(() => validarPassos([{ acao: 'abrir', url: `https://${D}/` }], D, campos)).toThrow(/ler alguma coisa/)
  })

  it('reserves usuario and senha', () => {
    expect(() => validarCampos([{ nome: 'senha', descricao: 'x' }])).toThrow(/reservado/)
  })
})

describe('validarEntrada', () => {
  it('asks for required fields', () => {
    expect(() => validarEntrada(campos, {})).toThrow(/paciente/)
    expect(validarEntrada(campos, { paciente: ' Ana ' })).toEqual({ paciente: 'Ana' })
  })
})

describe('rodarPassos', () => {
  const passos = validarPassos(
    [
      { acao: 'abrir', url: `https://${D}/login` },
      {
        acao: 'se_existir',
        seletor: '#usuario',
        passos: [
          { acao: 'preencher', seletor: '#usuario', valor: '{{usuario}}' },
          { acao: 'preencher', seletor: '#senha', valor: '{{senha}}' },
          { acao: 'clicar', seletor: 'button' },
        ],
      },
      { acao: 'abrir', url: `https://${D}/busca?q={{paciente}}` },
      { acao: 'ler', seletor: 'h1', nome: 'titulo' },
      { acao: 'ler_tabela', seletor: 'table', nome: 'agenda' },
    ],
    D,
    campos,
  )
  const login = { usuario: 'recepcao', senha: 's3nh4-forte' }

  it('logs in when the form is there, fills the fields and reads', async () => {
    const { pagina, log } = fakePagina({ '#usuario': '', h1: 'Ana Souza', table: [['10/12', '14h']] })
    const r = await rodarPassos(pagina, passos, {
      dominio: D,
      valores: { paciente: 'Ana Souza' },
      login,
      deadline: Date.now() + 5_000,
    })
    expect(log).toContain('preencher #senha=s3nh4-forte')
    expect(log).toContain(`abrir https://${D}/busca?q=Ana%20Souza`)
    expect(r).toEqual({ titulo: 'Ana Souza', agenda: [['10/12', '14h']] })
  })

  it('skips the login when the saved session is still on', async () => {
    const { pagina, log } = fakePagina({ h1: 'x', table: [] })
    await rodarPassos(pagina, passos, { dominio: D, valores: { paciente: 'a' }, login, deadline: Date.now() + 5_000 })
    expect(log.some((l) => l.startsWith('preencher'))).toBe(false)
  })

  it('never puts the login in an error', async () => {
    const { pagina } = fakePagina({ '#usuario': '' })
    pagina.preencher = async () => {
      throw new Error('timeout filling with s3nh4-forte')
    }
    await expect(
      rodarPassos(pagina, passos, { dominio: D, valores: { paciente: 'a' }, login, deadline: Date.now() + 5_000 }),
    ).rejects.toThrow(/•••/)
    await expect(
      rodarPassos(pagina, passos, { dominio: D, valores: { paciente: 'a' }, login, deadline: Date.now() + 5_000 }),
    ).rejects.not.toThrow(/s3nh4/)
  })

  it('stops at the deadline', async () => {
    const { pagina } = fakePagina({})
    await expect(
      rodarPassos(pagina, passos, { dominio: D, valores: { paciente: 'a' }, login: null, deadline: Date.now() - 1 }),
    ).rejects.toThrow(/demorou/)
  })
})

describe('resultadoParaTexto', () => {
  it('lays out text, lists and tables, and says what was empty', () => {
    const t = resultadoParaTexto({ nome: 'Ana', horarios: ['14h', '15h'], agenda: [['10/12', 'Dra. Bia']], vazio: null })
    expect(t).toContain('nome: Ana')
    expect(t).toContain('- 15h')
    expect(t).toContain('10/12 | Dra. Bia')
    expect(t).toContain('vazio: (nada encontrado)')
  })

  it('caps the size', () => {
    expect(resultadoParaTexto({ x: 'a'.repeat(5000) }, 100)).toContain('(…cortado)')
  })
})
