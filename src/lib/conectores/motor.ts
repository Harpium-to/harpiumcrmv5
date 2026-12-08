// ============================================================
// The step engine of a system connector (migration 103, Fase 5).
//
// A connector is a recorded path — open, fill, click, wait, read —
// that runs the same way every time. The agent only supplies the
// declared fields; it never chooses what to click. Pure: it drives
// any `Pagina` (the Browserbase one in browserbase.ts, a fake in the
// tests).
//
//   {{campo}}             a declared field (URL-encoded inside `abrir`)
//   {{usuario}} {{senha}} the login, only inside `preencher`
//
// Every address must be on the connector's domain (or a subdomain);
// the driver also blocks navigation anywhere else.
// ============================================================

export type Passo =
  | { acao: 'abrir'; url: string }
  | { acao: 'preencher'; seletor: string; valor: string }
  | { acao: 'clicar'; seletor: string }
  | { acao: 'esperar'; seletor: string; ms?: number }
  | { acao: 'ler'; seletor: string; nome: string; todos?: boolean }
  | { acao: 'ler_tabela'; seletor: string; nome: string }
  | { acao: 'se_existir'; seletor: string; passos: Passo[] }

export interface Campo {
  nome: string
  descricao: string
  obrigatorio?: boolean
}

export interface Pagina {
  abrir(url: string): Promise<void>
  preencher(seletor: string, valor: string): Promise<void>
  clicar(seletor: string): Promise<void>
  /** true when it appeared within `ms`. */
  esperar(seletor: string, ms: number): Promise<boolean>
  existe(seletor: string): Promise<boolean>
  ler(seletor: string): Promise<string | null>
  lerTodos(seletor: string): Promise<string[]>
  lerTabela(seletor: string): Promise<string[][]>
}

export type Valor = string | string[] | string[][] | null
export type Resultado = Record<string, Valor>

export class ConectorErro extends Error {}

const NOME = /^[a-z][a-z0-9_]{0,39}$/
const MAX_PASSOS = 40
const ESPERA_PADRAO_MS = 10_000
const ESPERA_MAX_MS = 20_000

/** Is `url` on `dominio` (or a subdomain), over https/http? Pure. */
export function noDominio(url: string, dominio: string): boolean {
  let host: string
  try {
    const u = new URL(url)
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return false
    host = u.hostname.toLowerCase()
  } catch {
    return false
  }
  const d = dominio.toLowerCase().replace(/^\.+/, '')
  return host === d || host.endsWith(`.${d}`)
}

/** A domain as typed ("https://app.x.com.br/login" → "app.x.com.br"), or null. Pure. */
export function normalizarDominio(raw: string): string | null {
  const t = raw.trim().toLowerCase()
  if (!t) return null
  try {
    const host = new URL(t.includes('://') ? t : `https://${t}`).hostname
    return /^[a-z0-9.-]+\.[a-z]{2,}$/.test(host) ? host : null
  } catch {
    return null
  }
}

function isObj(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v)
}

function str(v: unknown): string | null {
  return typeof v === 'string' && v.trim() ? v.trim() : null
}

/** Check and type the fields as saved. Throws ConectorErro with the first problem. */
export function validarCampos(raw: unknown): Campo[] {
  if (!Array.isArray(raw)) throw new ConectorErro('Os campos precisam ser uma lista.')
  const out: Campo[] = []
  for (const c of raw) {
    if (!isObj(c)) throw new ConectorErro('Cada campo precisa de nome e descrição.')
    const nome = str(c.nome)
    if (!nome || !NOME.test(nome)) {
      throw new ConectorErro(`Nome de campo inválido: "${String(c.nome)}" (use letras minúsculas, números e _).`)
    }
    if (nome === 'usuario' || nome === 'senha') throw new ConectorErro(`"${nome}" é reservado para o login.`)
    out.push({ nome, descricao: str(c.descricao) ?? nome, obrigatorio: c.obrigatorio !== false })
  }
  if (out.length > 8) throw new ConectorErro('No máximo 8 campos.')
  return out
}

/** Check and type the steps as saved. Throws ConectorErro with the first problem. */
export function validarPassos(raw: unknown, dominio: string, campos: Campo[], nivel = 0): Passo[] {
  if (!Array.isArray(raw)) throw new ConectorErro('Os passos precisam ser uma lista.')
  if (nivel > 2) throw new ConectorErro('"se_existir" dentro de "se_existir" demais.')
  const nomes = new Set(campos.map((c) => c.nome))
  const usados = (texto: string, permiteLogin: boolean) => {
    for (const m of texto.matchAll(/\{\{\s*([a-z_][a-z0-9_]*)\s*\}\}/g)) {
      const n = m[1]
      if ((n === 'usuario' || n === 'senha') && permiteLogin) continue
      if (!nomes.has(n)) throw new ConectorErro(`{{${n}}} não é um campo deste conector.`)
    }
  }
  const out: Passo[] = []
  for (const p of raw) {
    if (!isObj(p)) throw new ConectorErro('Cada passo precisa de uma "acao".')
    const seletor = str(p.seletor)
    switch (p.acao) {
      case 'abrir': {
        const url = str(p.url)
        if (!url) throw new ConectorErro('"abrir" precisa de url.')
        usados(url, false)
        if (!noDominio(url.replace(/\{\{[^}]*\}\}/g, 'x'), dominio)) {
          throw new ConectorErro(`"${url}" está fora do domínio ${dominio}.`)
        }
        out.push({ acao: 'abrir', url })
        break
      }
      case 'preencher': {
        const valor = typeof p.valor === 'string' ? p.valor : null
        if (!seletor || valor === null) throw new ConectorErro('"preencher" precisa de seletor e valor.')
        usados(valor, true)
        out.push({ acao: 'preencher', seletor, valor })
        break
      }
      case 'clicar':
        if (!seletor) throw new ConectorErro('"clicar" precisa de seletor.')
        out.push({ acao: 'clicar', seletor })
        break
      case 'esperar': {
        if (!seletor) throw new ConectorErro('"esperar" precisa de seletor.')
        const ms = typeof p.ms === 'number' && p.ms > 0 ? Math.min(p.ms, ESPERA_MAX_MS) : undefined
        out.push({ acao: 'esperar', seletor, ...(ms ? { ms } : {}) })
        break
      }
      case 'ler':
      case 'ler_tabela': {
        const nome = str(p.nome)
        if (!seletor || !nome || !NOME.test(nome)) {
          throw new ConectorErro(`"${p.acao}" precisa de seletor e de um nome (letras minúsculas, números e _).`)
        }
        out.push(
          p.acao === 'ler'
            ? { acao: 'ler', seletor, nome, ...(p.todos === true ? { todos: true } : {}) }
            : { acao: 'ler_tabela', seletor, nome },
        )
        break
      }
      case 'se_existir':
        if (!seletor) throw new ConectorErro('"se_existir" precisa de seletor.')
        out.push({ acao: 'se_existir', seletor, passos: validarPassos(p.passos, dominio, campos, nivel + 1) })
        break
      default:
        throw new ConectorErro(`Ação desconhecida: "${String(p.acao)}".`)
    }
  }
  if (nivel === 0 && contar(out) > MAX_PASSOS) throw new ConectorErro(`No máximo ${MAX_PASSOS} passos.`)
  if (nivel === 0 && !out.some(function temLeitura(p): boolean {
    return p.acao === 'ler' || p.acao === 'ler_tabela' || (p.acao === 'se_existir' && p.passos.some(temLeitura))
  })) {
    throw new ConectorErro('O conector precisa ler alguma coisa ("ler" ou "ler_tabela").')
  }
  return out
}

function contar(passos: Passo[]): number {
  return passos.reduce((n, p) => n + 1 + (p.acao === 'se_existir' ? contar(p.passos) : 0), 0)
}

/** The fields the agent sent, checked against the declared ones. Pure. */
export function validarEntrada(campos: Campo[], entrada: unknown): Record<string, string> {
  const e = isObj(entrada) ? entrada : {}
  const out: Record<string, string> = {}
  for (const c of campos) {
    const v = e[c.nome]
    const s = typeof v === 'number' ? String(v) : typeof v === 'string' ? v.trim() : ''
    if (!s && c.obrigatorio !== false) throw new ConectorErro(`Falta o campo "${c.nome}".`)
    if (s.length > 200) throw new ConectorErro(`O campo "${c.nome}" está longo demais.`)
    out[c.nome] = s
  }
  return out
}

function preencherModelo(
  texto: string,
  valores: Record<string, string>,
  opts: { url?: boolean; login?: { usuario: string; senha: string } | null },
): string {
  return texto.replace(/\{\{\s*([a-z_][a-z0-9_]*)\s*\}\}/g, (_, n: string) => {
    if ((n === 'usuario' || n === 'senha') && opts.login) return opts.login[n as 'usuario' | 'senha']
    const v = valores[n] ?? ''
    return opts.url ? encodeURIComponent(v) : v
  })
}

/**
 * Run the steps. Returns what was read, by name. Throws ConectorErro
 * with a message that never contains the login.
 */
export async function rodarPassos(
  pagina: Pagina,
  passos: Passo[],
  ctx: {
    dominio: string
    valores: Record<string, string>
    login: { usuario: string; senha: string } | null
    deadline: number
  },
): Promise<Resultado> {
  const resultado: Resultado = {}
  const segredos = [ctx.login?.senha, ctx.login?.usuario].filter((s): s is string => !!s && s.length >= 3)
  const limpar = (msg: string) => segredos.reduce((m, s) => m.split(s).join('•••'), msg)

  const rodar = async (lista: Passo[]): Promise<void> => {
    for (const p of lista) {
      if (Date.now() > ctx.deadline) throw new ConectorErro('A consulta demorou demais.')
      try {
        switch (p.acao) {
          case 'abrir': {
            const url = preencherModelo(p.url, ctx.valores, { url: true })
            if (!noDominio(url, ctx.dominio)) throw new ConectorErro('Endereço fora do domínio do conector.')
            await pagina.abrir(url)
            break
          }
          case 'preencher':
            await pagina.preencher(p.seletor, preencherModelo(p.valor, ctx.valores, { login: ctx.login }))
            break
          case 'clicar':
            await pagina.clicar(p.seletor)
            break
          case 'esperar': {
            const ms = Math.min(p.ms ?? ESPERA_PADRAO_MS, Math.max(0, ctx.deadline - Date.now()))
            if (!(await pagina.esperar(p.seletor, ms))) {
              throw new ConectorErro(`Não apareceu: ${p.seletor}`)
            }
            break
          }
          case 'ler':
            resultado[p.nome] = p.todos ? await pagina.lerTodos(p.seletor) : await pagina.ler(p.seletor)
            break
          case 'ler_tabela':
            resultado[p.nome] = await pagina.lerTabela(p.seletor)
            break
          case 'se_existir':
            if (await pagina.existe(p.seletor)) await rodar(p.passos)
            break
        }
      } catch (err) {
        if (err instanceof ConectorErro) throw new ConectorErro(limpar(err.message))
        const msg = err instanceof Error ? err.message.split('\n')[0] : String(err)
        throw new ConectorErro(limpar(`Passo "${p.acao}" falhou: ${msg}`.slice(0, 300)))
      }
    }
  }

  await rodar(passos)
  return resultado
}

/** What the agent reads: the result as text, capped. Pure. */
export function resultadoParaTexto(r: Resultado, max = 4000): string {
  const partes: string[] = []
  for (const [nome, v] of Object.entries(r)) {
    if (v === null || (Array.isArray(v) && v.length === 0)) {
      partes.push(`${nome}: (nada encontrado)`)
    } else if (typeof v === 'string') {
      partes.push(`${nome}: ${v}`)
    } else if (v.every((x) => typeof x === 'string')) {
      partes.push(`${nome}:\n${(v as string[]).map((x) => `- ${x}`).join('\n')}`)
    } else {
      partes.push(`${nome}:\n${(v as string[][]).map((row) => row.join(' | ')).join('\n')}`)
    }
  }
  const text = partes.join('\n\n')
  return text.length > max ? `${text.slice(0, max)}\n(…cortado)` : text
}
