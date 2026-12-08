// ============================================================
// The 30-contact test of the agency's lookup number (Fase 2c).
//
// Before the agency number becomes the last resort for every CRM, a
// super admin runs this once: it asks the number for the pictures of
// 30 real contacts and counts how many came back. Nothing is saved but
// the counts — no picture, no number.
//
// When some CRM has its own UAZAPI connected, its contacts are used and
// asked there first: that number talks to them, so it is the reference
// ("of the pictures their own number sees, how many does ours?").
// Otherwise any recent contacts are used, and the result is only "how
// many came back".
// ============================================================

import type { SupabaseClient } from '@supabase/supabase-js'

import { avatarNumber } from '@/lib/contacts/avatar'
import { getUazapiAvatar, type UazapiServer } from '@/lib/uazapi/api'
import { decrypt } from '@/lib/whatsapp/encryption'

import { carregarLeitor, LeitorError, leitorServer, type TesteResultado } from './leitor'

export const TESTE_CONTATOS = 30
const CONCURRENCY = 3
const BUDGET_MS = 45_000

interface Alvo {
  number: string
  ref: UazapiServer | null
}

function shuffle<T>(list: T[]): T[] {
  const a = [...list]
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1))
    ;[a[i], a[j]] = [a[j], a[i]]
  }
  return a
}

async function recentNumbers(admin: SupabaseClient, accountIds: string[] | null): Promise<{ account: string; number: string }[]> {
  let q = admin
    .from('conversations')
    .select('account_id, channel, contacts(phone)')
    .not('last_message_at', 'is', null)
    .order('last_message_at', { ascending: false })
    .limit(400)
  if (accountIds) q = q.in('account_id', accountIds)
  const { data, error } = await q
  if (error) throw error
  const seen = new Set<string>()
  const out: { account: string; number: string }[] = []
  for (const row of (data ?? []) as { account_id: string; channel: string | null; contacts: unknown }[]) {
    if (row.channel && row.channel !== 'whatsapp') continue
    const contact = (Array.isArray(row.contacts) ? row.contacts[0] : row.contacts) as { phone?: string | null } | null
    const number = avatarNumber(contact?.phone)
    if (!number || seen.has(number)) continue
    seen.add(number)
    out.push({ account: row.account_id, number })
  }
  return out
}

/** Pairs of (number, reference connection or null), up to `n`. */
async function alvos(admin: SupabaseClient, n: number): Promise<Alvo[]> {
  const { data: refs } = await admin
    .from('uazapi_config')
    .select('account_id, base_url, instance_token')
    .eq('enabled', true)
    .eq('status', 'connected')
  const servers = new Map<string, UazapiServer>()
  for (const r of (refs ?? []) as { account_id: string; base_url: string | null; instance_token: string | null }[]) {
    if (!r.base_url || !r.instance_token) continue
    try {
      servers.set(r.account_id, { baseUrl: r.base_url, token: decrypt(r.instance_token) })
    } catch {
      /* unreadable: not a reference */
    }
  }
  if (servers.size > 0) {
    const withRef = await recentNumbers(admin, [...servers.keys()])
    if (withRef.length >= 10) {
      return shuffle(withRef)
        .slice(0, n)
        .map((r) => ({ number: r.number, ref: servers.get(r.account) ?? null }))
    }
  }
  return shuffle(await recentNumbers(admin, null))
    .slice(0, n)
    .map((r) => ({ number: r.number, ref: null }))
}

/** Run the test and save the counts in the agency row. */
export async function testarNumeroAgencia(admin: SupabaseClient, n: number = TESTE_CONTATOS): Promise<TesteResultado> {
  const row = await carregarLeitor(admin, { escopo: 'agencia' })
  const srv = row?.status === 'connected' ? leitorServer(row) : null
  if (!row || !srv) throw new LeitorError('Conecte o número da agência antes de testar.', 409)

  const lista = await alvos(admin, n)
  if (lista.length === 0) throw new LeitorError('Não há contatos com WhatsApp para testar ainda.', 409)

  const result: TesteResultado = { total: 0, comFoto: 0, semFoto: 0, erros: 0, referencia: null, acertos: null }
  const usesRef = lista.some((a) => a.ref)
  if (usesRef) {
    result.referencia = 0
    result.acertos = 0
  }
  const deadline = Date.now() + BUDGET_MS
  const queue = [...lista]
  const worker = async () => {
    for (let a = queue.shift(); a && Date.now() < deadline; a = queue.shift()) {
      let refHas: boolean | null = null
      if (a.ref) {
        refHas = await getUazapiAvatar(a.ref, a.number).then(
          (url) => Boolean(url),
          () => null,
        )
      }
      result.total++
      try {
        const url = await getUazapiAvatar(srv, a.number)
        if (url) result.comFoto++
        else result.semFoto++
        if (refHas === true) {
          result.referencia = (result.referencia ?? 0) + 1
          if (url) result.acertos = (result.acertos ?? 0) + 1
        }
      } catch {
        result.erros++
        if (refHas === true) result.referencia = (result.referencia ?? 0) + 1
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(CONCURRENCY, queue.length) }, worker))

  const { error } = await admin
    .from('foto_leitores')
    .update({ teste_em: new Date().toISOString(), teste_resultado: result, updated_at: new Date().toISOString() })
    .eq('id', row.id)
  if (error) console.error('[fotos teste] not saved:', error.message)
  return result
}
