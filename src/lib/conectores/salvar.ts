// ============================================================
// A connector as the agency saves it (Fase 5): checked here, before it
// reaches the database, with the same rules the engine runs by. Pure
// except for encrypting the login.
// ============================================================

import { encrypt } from '@/lib/whatsapp/encryption'
import { ConectorErro, normalizarDominio, validarCampos, validarPassos, type Campo, type Passo } from './motor'

export const SLUG = /^[a-z0-9_]{2,40}$/

export interface ConectorSalvo {
  slug: string
  nome: string
  descricao: string
  dominio: string
  campos: Campo[]
  passos: Passo[]
}

/** "Agenda da Clínica" → "agenda_da_clinica". Pure. */
export function slugDe(nome: string): string {
  return nome
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 40)
}

function texto(v: unknown, max: number): string {
  return typeof v === 'string' ? v.trim().slice(0, max) : ''
}

/** A JSON list typed in a textarea, or the list itself. */
function lista(v: unknown, oque: string): unknown {
  if (typeof v !== 'string') return v
  try {
    return JSON.parse(v)
  } catch {
    throw new ConectorErro(`${oque}: JSON inválido.`)
  }
}

/** Check a whole connector from the request body. Throws ConectorErro. Pure. */
export function lerConector(body: unknown): ConectorSalvo {
  const b = (body && typeof body === 'object' ? body : {}) as Record<string, unknown>
  const nome = texto(b.nome, 80)
  if (!nome) throw new ConectorErro('Dê um nome ao conector.')
  const slug = texto(b.slug, 40).toLowerCase() || slugDe(nome)
  if (!SLUG.test(slug)) throw new ConectorErro('O apelido usa só letras minúsculas, números e _ (2 a 40).')
  const dominio = normalizarDominio(texto(b.dominio, 200))
  if (!dominio) throw new ConectorErro('Informe o domínio do sistema (ex.: app.sistema.com.br).')
  const campos = validarCampos(lista(b.campos ?? [], 'Campos'))
  const passos = validarPassos(lista(b.passos, 'Passos'), dominio, campos)
  return { slug, nome, descricao: texto(b.descricao, 300), dominio, campos, passos }
}

/**
 * The login to save: `undefined` keeps the saved one, `null` clears it,
 * a string is the new one, encrypted.
 */
export function loginDoCorpo(body: unknown): string | null | undefined {
  const b = (body && typeof body === 'object' ? body : {}) as Record<string, unknown>
  if (b.limparLogin === true) return null
  const usuario = typeof b.usuario === 'string' ? b.usuario.trim() : ''
  const senha = typeof b.senha === 'string' ? b.senha : ''
  if (!usuario && !senha) return undefined
  if (usuario.length > 200 || senha.length > 200) throw new ConectorErro('Login longo demais.')
  return encrypt(JSON.stringify({ usuario, senha }))
}
