// ============================================================
// The "só fotos" connection (migration 102, Fases 2b e 2c).
//
// A WhatsApp Web-like connection whose only job is to ask WhatsApp for
// contact pictures, which the official API never hands out:
//
//   escopo 'crm'      on the CRM's own number (coexistence: the owner
//                     links it as a device of the WhatsApp Business app);
//   escopo 'agencia'  the agency's lookup number, last resort for CRMs
//                     with no connection of their own.
//
// It never sends anything and its webhook only takes connection events
// (setUazapiConnectionWebhook): messages keep arriving through the
// official API only. Pairing is the same as the unofficial path — a QR
// code, or an 8-digit code typed on the phone.
//
// Always used with the service-role client: the table is closed to the
// API roles. Callers check who may do what.
// ============================================================

import { randomBytes } from 'node:crypto'

import type { SupabaseClient } from '@supabase/supabase-js'

import { isMissingTable } from '@/lib/auth/account-context'
import {
  connectUazapiInstance,
  createUazapiInstance,
  disconnectUazapiInstance,
  getUazapiStatus,
  setUazapiConnectionWebhook,
  type UazapiServer,
} from '@/lib/uazapi/api'
import { decrypt, encrypt } from '@/lib/whatsapp/encryption'

import { adminTokenFor, servidorParaLeitor } from './servidor'

export type Escopo = { escopo: 'crm'; accountId: string } | { escopo: 'agencia' }

export interface LeitorRow {
  id: string
  escopo: 'crm' | 'agencia'
  account_id: string | null
  base_url: string
  instance_token: string | null
  instance_name: string | null
  webhook_token: string
  status: string
  paired_phone: string | null
  ativo: boolean
  teste_em: string | null
  teste_resultado: TesteResultado | null
}

export interface TesteResultado {
  total: number
  comFoto: number
  semFoto: number
  erros: number
  /** With a reference connection (the CRM's own UAZAPI): pictures it had. */
  referencia: number | null
  /** …and how many of those the agency number also got. */
  acertos: number | null
}

/** What the screens show. */
export interface LeitorStatus {
  /** Migration applied and a server to create the connection on. */
  available: boolean
  configured: boolean
  status: string
  connected: boolean
  qrcode: string | null
  paircode: string | null
  phone: string | null
  profileName: string | null
}

export class LeitorError extends Error {
  constructor(
    message: string,
    public status: number = 400,
  ) {
    super(message)
  }
}

const COLUMNS =
  'id, escopo, account_id, base_url, instance_token, instance_name, webhook_token, status, paired_phone, ativo, teste_em, teste_resultado'

/** The connection's row, or null (none yet, or 102 not applied). */
export async function carregarLeitor(admin: SupabaseClient, e: Escopo): Promise<LeitorRow | null> {
  let q = admin.from('foto_leitores').select(COLUMNS).eq('escopo', e.escopo)
  if (e.escopo === 'crm') q = q.eq('account_id', e.accountId)
  const { data, error } = await q.maybeSingle()
  if (error) {
    if (isMissingTable(error)) return null
    throw error
  }
  return (data as LeitorRow | null) ?? null
}

/** The server to ask through, or null when the row has no usable token. */
export function leitorServer(row: Pick<LeitorRow, 'base_url' | 'instance_token'> | null): UazapiServer | null {
  if (!row?.base_url || !row.instance_token) return null
  try {
    return { baseUrl: row.base_url, token: decrypt(row.instance_token) }
  } catch {
    return null
  }
}

async function tableExists(admin: SupabaseClient): Promise<boolean> {
  const { error } = await admin.from('foto_leitores').select('id').limit(1)
  return !isMissingTable(error)
}

function emptyStatus(available: boolean, configured: boolean, status = 'disconnected'): LeitorStatus {
  return {
    available,
    configured,
    status,
    connected: false,
    qrcode: null,
    paircode: null,
    phone: null,
    profileName: null,
  }
}

/** Live state, with the QR or code while pairing. Caches it in the row. */
export async function statusLeitor(admin: SupabaseClient, e: Escopo): Promise<LeitorStatus> {
  const row = await carregarLeitor(admin, e)
  const srv = leitorServer(row)
  if (!row || !srv) {
    const available = Boolean(servidorParaLeitor()) && (row ? true : await tableExists(admin))
    return emptyStatus(available, Boolean(row), row?.status ?? 'disconnected')
  }
  const live = await getUazapiStatus(srv)
  const status = live.connected ? 'connected' : live.status
  if (status !== row.status || (live.connected && live.phone !== row.paired_phone)) {
    await admin
      .from('foto_leitores')
      .update({
        status,
        ...(live.connected ? { paired_phone: live.phone } : {}),
        updated_at: new Date().toISOString(),
      })
      .eq('id', row.id)
  }
  return {
    available: true,
    configured: true,
    status,
    connected: live.connected,
    qrcode: live.qrcode,
    paircode: live.paircode,
    phone: live.phone,
    profileName: live.profileName,
  }
}

/**
 * Start (or restart) pairing: create the row and the instance when
 * needed, point the webhook at connection events only, and ask for a
 * QR — or, with `phone`, for the 8-digit code.
 */
export async function conectarLeitor(
  admin: SupabaseClient,
  e: Escopo,
  opts: { origin: string; phone?: string | null; createdBy?: string | null },
): Promise<{ mode: 'qr' | 'paircode' }> {
  if (!(await tableExists(admin))) {
    throw new LeitorError('Esta opção ainda não foi ativada (falta a atualização do banco).', 503)
  }
  let row = await carregarLeitor(admin, e)
  if (!row) {
    const servidor = servidorParaLeitor()
    if (!servidor) throw new LeitorError('O servidor de conexões não está configurado.', 503)
    const { data, error } = await admin
      .from('foto_leitores')
      .insert({
        escopo: e.escopo,
        account_id: e.escopo === 'crm' ? e.accountId : null,
        base_url: servidor.baseUrl,
        webhook_token: randomBytes(24).toString('hex'),
        created_by: opts.createdBy ?? null,
      })
      .select(COLUMNS)
      .single()
    if (error) {
      // Two clicks at once: the other one created it.
      if (error.code === '23505') row = await carregarLeitor(admin, e)
      else throw error
    } else {
      row = data as LeitorRow
    }
    if (!row) throw new LeitorError('Não consegui preparar a conexão. Tente de novo.', 500)
  }

  let srv = leitorServer(row)
  if (!srv) {
    const adminToken = adminTokenFor(row.base_url)
    if (!adminToken) throw new LeitorError('O servidor de conexões não está configurado.', 503)
    const name =
      row.instance_name ?? (e.escopo === 'crm' ? `fotos-${e.accountId.slice(0, 8)}` : 'fotos-agencia')
    const created = await createUazapiInstance(row.base_url, adminToken, name)
    const { error } = await admin
      .from('foto_leitores')
      .update({
        instance_token: encrypt(created.token),
        instance_name: created.instanceName,
        updated_at: new Date().toISOString(),
      })
      .eq('id', row.id)
    if (error) throw new LeitorError(`Conexão criada, mas não consegui salvar: ${error.message}`, 500)
    srv = { baseUrl: row.base_url, token: created.token }
  }

  await setUazapiConnectionWebhook(
    srv,
    `${opts.origin.replace(/\/+$/, '')}/api/fotos/leitor/webhook/${row.webhook_token}`,
  )
  const phone = opts.phone?.replace(/\D/g, '') || undefined
  await connectUazapiInstance(srv, phone)
  await admin
    .from('foto_leitores')
    .update({ status: 'connecting', updated_at: new Date().toISOString() })
    .eq('id', row.id)
  return { mode: phone ? 'paircode' : 'qr' }
}

/** Unlink the device. The instance stays, so linking again is one QR. */
export async function desconectarLeitor(admin: SupabaseClient, e: Escopo): Promise<void> {
  const row = await carregarLeitor(admin, e)
  const srv = leitorServer(row)
  if (!row) return
  if (srv) await disconnectUazapiInstance(srv)
  await admin
    .from('foto_leitores')
    .update({
      status: 'disconnected',
      paired_phone: null,
      ...(e.escopo === 'agencia' ? { ativo: false } : {}),
      updated_at: new Date().toISOString(),
    })
    .eq('id', row.id)
}
