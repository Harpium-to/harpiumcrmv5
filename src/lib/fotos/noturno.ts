// ============================================================
// The nightly catch-up of contact pictures (Fase 2, migration 102).
//
// Pictures come in as people write (the webhooks) and as the Inbox
// shows a conversation. Contacts already in the CRM who are not
// talking right now still have a letter: between 1h and 6h (São Paulo)
// each cron tick takes a few CRMs and asks for a few of their pictures.
//
// Slow on purpose — what the community recommends so a number is not
// restricted: only contacts who wrote at least once, each at most once
// a week (contatos_para_foto), a handful per CRM per tick, never a
// sweep. The agency number has its own daily allowance on top
// (foto_agencia_reservar).
// ============================================================

import type { SupabaseClient } from '@supabase/supabase-js'

import { refreshContactAvatars } from '@/lib/contacts/avatar'

import { fontesDeFoto } from './fontes'

/** [start, end) hour in São Paulo. */
export const NOITE = { inicio: 1, fim: 6 } as const
/** CRMs per tick. */
const CONTAS_POR_TICK = 4
/** Contacts per CRM per tick. */
const CONTATOS_POR_CONTA = 5

/** The hour (0–23) in São Paulo. Pure. */
export function horaSaoPaulo(now: Date): number {
  const h = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/Sao_Paulo',
    hour: 'numeric',
    hourCycle: 'h23',
  }).format(now)
  return Number(h) % 24
}

/** Inside the night window? Pure. */
export function eNoite(now: Date): boolean {
  const h = horaSaoPaulo(now)
  return h >= NOITE.inicio && h < NOITE.fim
}

async function ids(q: PromiseLike<{ data: unknown; error: unknown }>): Promise<string[]> {
  const { data, error } = await q
  if (error || !Array.isArray(data)) return []
  return (data as { account_id: string | null }[]).map((r) => r.account_id).filter((v): v is string => !!v)
}

function shuffle<T>(list: T[]): T[] {
  const a = [...list]
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1))
    ;[a[i], a[j]] = [a[j], a[i]]
  }
  return a
}

/** CRMs that have something to ask through tonight. */
async function contasComFonte(admin: SupabaseClient): Promise<string[]> {
  const contas = new Set<string>([
    ...(await ids(admin.from('uazapi_config').select('account_id').eq('enabled', true).eq('status', 'connected'))),
    ...(await ids(admin.from('foto_leitores').select('account_id').eq('escopo', 'crm').eq('status', 'connected'))),
  ])
  const { data: agencia } = await admin
    .from('foto_leitores')
    .select('ativo, status')
    .eq('escopo', 'agencia')
    .maybeSingle()
  if (agencia?.ativo && agencia.status === 'connected') {
    for (const id of await ids(admin.from('whatsapp_config').select('account_id').eq('status', 'connected'))) {
      contas.add(id)
    }
  }
  return [...contas]
}

export interface FotosNoturnasResult {
  contas: number
  fotos: number
}

/** One tick of the catch-up. null outside the night. Never throws. */
export async function processarFotosNoturnas(
  admin: SupabaseClient,
  opts: { deadline: number; now?: Date },
): Promise<FotosNoturnasResult | null> {
  const now = opts.now ?? new Date()
  if (!eNoite(now)) return null
  const result: FotosNoturnasResult = { contas: 0, fotos: 0 }
  try {
    for (const accountId of shuffle(await contasComFonte(admin)).slice(0, CONTAS_POR_TICK)) {
      if (Date.now() >= opts.deadline) break
      const { data, error } = await admin.rpc('contatos_para_foto', {
        p_account: accountId,
        p_limite: CONTATOS_POR_CONTA,
      })
      if (error) {
        // 102 not applied yet: nothing to do tonight.
        console.warn('[fotos noturnas] candidates:', error.message)
        return result
      }
      const contactIds = ((data ?? []) as { id: string }[]).map((r) => r.id)
      if (contactIds.length === 0) continue
      const fontes = await fontesDeFoto(admin, accountId)
      if (fontes.length === 0) continue
      result.contas++
      const found = await refreshContactAvatars(admin, accountId, fontes, contactIds, now.getTime())
      result.fotos += found.size
    }
  } catch (err) {
    console.error('[fotos noturnas] failed:', err instanceof Error ? err.message : err)
  }
  return result
}
