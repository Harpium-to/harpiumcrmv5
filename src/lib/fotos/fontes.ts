// ============================================================
// Where a CRM can ask for a contact's WhatsApp picture, in order
// (docs/plano-agente-autonomo.md, Fase 2):
//
//   1. the CRM's own UAZAPI connection (the unofficial path);
//   2. its "só fotos" reader, on the same number as the official API;
//   3. the agency's lookup number — only when it is on, and within its
//      daily allowance (foto_agencia_reservar, migration 102);
//   4. none: the contact keeps the letter.
//
// The first source that answers decides: "no picture" from the CRM's
// own number is final (the person hides it, and a stranger's number
// would not see it either). A source that fails hands over to the next.
// ============================================================

import type { SupabaseClient } from '@supabase/supabase-js'

import { getUazapiAvatar, type UazapiServer } from '@/lib/uazapi/api'
import { getUazapiConfig, isUazapiReady } from '@/lib/uazapi/config'
import { decrypt } from '@/lib/whatsapp/encryption'

import { carregarLeitor, leitorServer } from './leitor'

export type FonteKind = 'uazapi' | 'leitor' | 'agencia'

export interface FonteFoto {
  kind: FonteKind
  srv: UazapiServer
}

/** Pictures the agency number asks for per day, across every CRM. */
export function limiteDiarioAgencia(env: Record<string, string | undefined> = process.env): number {
  const n = Number(env.FOTOS_AGENCIA_LIMITE_DIA)
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 300
}

/** This CRM's sources, best first. Never throws: a broken one is left out. */
export async function fontesDeFoto(admin: SupabaseClient, accountId: string): Promise<FonteFoto[]> {
  const out: FonteFoto[] = []
  try {
    const cfg = await getUazapiConfig(admin, accountId)
    if (cfg && isUazapiReady(cfg) && cfg.status === 'connected' && cfg.base_url && cfg.instance_token) {
      out.push({ kind: 'uazapi', srv: { baseUrl: cfg.base_url, token: decrypt(cfg.instance_token) } })
    }
  } catch (err) {
    console.warn('[fotos] own connection unreadable:', err instanceof Error ? err.message : err)
  }
  try {
    const leitor = await carregarLeitor(admin, { escopo: 'crm', accountId })
    const srv = leitor?.status === 'connected' ? leitorServer(leitor) : null
    if (srv) out.push({ kind: 'leitor', srv })
  } catch (err) {
    console.warn('[fotos] reader unreadable:', err instanceof Error ? err.message : err)
  }
  try {
    const agencia = await carregarLeitor(admin, { escopo: 'agencia' })
    const srv = agencia?.ativo && agencia.status === 'connected' ? leitorServer(agencia) : null
    if (srv) out.push({ kind: 'agencia', srv })
  } catch (err) {
    console.warn('[fotos] agency number unreadable:', err instanceof Error ? err.message : err)
  }
  return out
}

async function reservarAgencia(admin: SupabaseClient): Promise<boolean> {
  const { data, error } = await admin.rpc('foto_agencia_reservar', { p_limite: limiteDiarioAgencia() })
  if (error) {
    console.warn('[fotos] agency allowance unreadable:', error.message)
    return false
  }
  return data === true
}

/**
 * Ask the sources in order. The picture's temporary link, or null when
 * there is none to show. Throws only when no source could answer.
 */
export async function perguntarFoto(
  admin: SupabaseClient,
  fontes: FonteFoto[],
  number: string,
): Promise<string | null> {
  let lastError: unknown = null
  for (const fonte of fontes) {
    if (fonte.kind === 'agencia' && !(await reservarAgencia(admin))) {
      lastError ??= new Error('limite diário do número da agência')
      continue
    }
    try {
      return await getUazapiAvatar(fonte.srv, number)
    } catch (err) {
      lastError = err
    }
  }
  throw lastError ?? new Error('nenhuma conexão para pedir a foto')
}
