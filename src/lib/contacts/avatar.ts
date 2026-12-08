import { createHash } from 'node:crypto'

import type { SupabaseClient } from '@supabase/supabase-js'

import { fontesDeFoto, perguntarFoto, type FonteFoto } from '@/lib/fotos/fontes'
import type { UazapiServer } from '@/lib/uazapi/api'
import { baseMime } from '@/lib/uazapi/media'

// ============================================================
// The contact's WhatsApp profile picture (migration 087).
//
// `contacts.avatar_url` was always shown by the Inbox, but nothing
// filled it, so every contact was a letter. Through UAZAPI the CRM can
// ask WhatsApp for the picture; the link it gets back is temporary, so
// the file is copied into the `chat-media` bucket (023), under the
// account's folder, as received media already is (src/lib/uazapi/media.ts).
//
//   who asks    a message arriving (the UAZAPI webhook), and the Inbox
//               for the conversations it shows (/api/contacts/avatars)
//   how often   at most once a week per contact, an hour after a
//               failure — `avatar_checked_at` is moved *before* asking,
//               so two deliveries at once never ask twice
//   what stays  a picture someone else put in `avatar_url` (the API,
//               an import) is never touched; only ours is replaced or,
//               when the person removes or hides theirs, cleared
//
// The official API (Meta) never hands out the customer's picture: those
// contacts are asked through the CRM's "só fotos" reader or, last, the
// agency's lookup number (102, src/lib/fotos/fontes.ts). With none of
// them they keep their letter.
// ============================================================

const BUCKET = 'chat-media'

/** Ask again after this long: people change their picture now and then. */
export const AVATAR_RECHECK_MS = 7 * 24 * 60 * 60 * 1000
/** After a failure (UAZAPI or the download), try again this soon. */
export const AVATAR_RETRY_MS = 60 * 60 * 1000
/** A preview is a few KB; anything this big is not one. */
const MAX_BYTES = 5 * 1024 * 1024
/** Contacts per call to /api/contacts/avatars: each is a UAZAPI call plus a small download. */
export const AVATARS_PER_CALL = 20
/** UAZAPI takes 10 calls a second per instance: stay well under. */
const CONCURRENCY = 4

const EXT: Record<string, string> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
}

/** Due for a (new) look: never asked, or asked over a week ago. Pure. */
export function avatarCheckDue(checkedAt: string | null | undefined, now: number = Date.now()): boolean {
  if (!checkedAt) return true
  const t = Date.parse(checkedAt)
  return !Number.isFinite(t) || now - t >= AVATAR_RECHECK_MS
}

/** The number to ask WhatsApp about: digits only, or null. Pure. */
export function avatarNumber(phone: string | null | undefined): string | null {
  const digits = (phone ?? '').replace(/\D/g, '')
  return digits.length >= 8 && digits.length <= 15 ? digits : null
}

/** Where a contact's picture lives in the bucket; the hash names the picture itself. Pure. */
export function avatarObjectPath(accountId: string, contactId: string, hash: string, ext: string): string {
  return `account-${accountId}/contatos/${contactId}-${hash}.${ext}`
}

/**
 * The object path when `url` is a picture this code stored for this
 * account (so it may be replaced or removed), else null. Pure.
 */
export function ownAvatarPath(url: string | null | undefined, accountId: string): string | null {
  if (!url) return null
  let pathname: string
  try {
    pathname = new URL(url).pathname
  } catch {
    return null
  }
  const prefix = `/storage/v1/object/public/${BUCKET}/`
  if (!pathname.startsWith(prefix)) return null
  const path = decodeURIComponent(pathname.slice(prefix.length))
  const mine = `account-${accountId}/contatos/`
  if (!path.startsWith(mine) || !/^[A-Za-z0-9_.-]+$/.test(path.slice(mine.length))) return null
  return path
}

export type AvatarOutcome =
  /** A new picture is in `avatar_url`. */
  | 'updated'
  /** The same picture as before. */
  | 'unchanged'
  /** No picture to show (none, hidden, or removed — ours was cleared). */
  | 'none'
  /** Not asked: not due, not ours to manage, no number, or asked by someone else. */
  | 'skipped'
  /** Asking or copying failed; it is tried again in an hour. */
  | 'failed'

export interface AvatarResult {
  outcome: AvatarOutcome
  avatarUrl: string | null
}

interface ContactAvatarRow {
  id: string
  phone: string | null
  avatar_url: string | null
  avatar_checked_at: string | null
}

/** One connection, or the CRM's sources in order (src/lib/fotos/fontes.ts). */
export type AvatarSource = UazapiServer | FonteFoto[]

function asFontes(source: AvatarSource): FonteFoto[] {
  return Array.isArray(source) ? source : [{ kind: 'uazapi', srv: source }]
}

async function removeObject(admin: SupabaseClient, path: string | null) {
  if (!path) return
  const { error } = await admin.storage.from(BUCKET).remove([path])
  if (error) console.warn('[contact avatar] old picture not removed:', error.message)
}

/**
 * Bring one contact's WhatsApp picture up to date. Never throws.
 * `admin` is the service-role client (the webhook has no session).
 */
export async function refreshContactAvatar(
  admin: SupabaseClient,
  accountId: string,
  source: AvatarSource,
  contactId: string,
  now: number = Date.now(),
): Promise<AvatarResult> {
  const skipped: AvatarResult = { outcome: 'skipped', avatarUrl: null }
  try {
    const { data, error } = await admin
      .from('contacts')
      .select('id, phone, avatar_url, avatar_checked_at')
      .eq('id', contactId)
      .eq('account_id', accountId)
      .maybeSingle()
    // An error here is also "087 not applied yet": nothing to do.
    if (error || !data) return skipped
    const row = data as ContactAvatarRow

    const current = row.avatar_url || null
    const currentPath = ownAvatarPath(current, accountId)
    // Someone put a picture there on purpose: leave it.
    if (current && !currentPath) return { outcome: 'skipped', avatarUrl: current }
    if (!avatarCheckDue(row.avatar_checked_at, now)) return { outcome: 'skipped', avatarUrl: current }
    const number = avatarNumber(row.phone)
    if (!number) return { outcome: 'skipped', avatarUrl: current }

    // Claim it: only the caller that moves the date asks.
    const cutoff = new Date(now - AVATAR_RECHECK_MS).toISOString()
    const claim = await admin
      .from('contacts')
      .update({ avatar_checked_at: new Date(now).toISOString() })
      .eq('id', row.id)
      .or(`avatar_checked_at.is.null,avatar_checked_at.lt."${cutoff}"`)
      .select('id')
    if (claim.error || !claim.data || claim.data.length === 0) {
      return { outcome: 'skipped', avatarUrl: current }
    }

    try {
      const link = await perguntarFoto(admin, asFontes(source), number)
      if (!link) {
        if (current) {
          await admin.from('contacts').update({ avatar_url: null }).eq('id', row.id)
          await removeObject(admin, currentPath)
        }
        return { outcome: 'none', avatarUrl: null }
      }

      const res = await fetch(link)
      if (!res.ok) throw new Error(`download HTTP ${res.status}`)
      const mime = baseMime(res.headers.get('content-type')) ?? 'image/jpeg'
      const ext = EXT[mime]
      if (!ext) throw new Error(`type ${mime}`)
      const body = Buffer.from(await res.arrayBuffer())
      if (body.byteLength === 0 || body.byteLength > MAX_BYTES) {
        throw new Error(`size ${body.byteLength}`)
      }

      const hash = createHash('sha256').update(body).digest('hex').slice(0, 16)
      const path = avatarObjectPath(accountId, row.id, hash, ext)
      if (path === currentPath) return { outcome: 'unchanged', avatarUrl: current }

      const { error: upErr } = await admin.storage
        .from(BUCKET)
        .upload(path, body, { contentType: mime, upsert: true })
      if (upErr) throw new Error(`upload: ${upErr.message}`)
      const avatarUrl = admin.storage.from(BUCKET).getPublicUrl(path).data.publicUrl
      const { error: saveErr } = await admin
        .from('contacts')
        .update({ avatar_url: avatarUrl })
        .eq('id', row.id)
      if (saveErr) {
        await removeObject(admin, path)
        throw new Error(`save: ${saveErr.message}`)
      }
      await removeObject(admin, currentPath)
      return { outcome: 'updated', avatarUrl }
    } catch (err) {
      console.warn('[contact avatar] failed:', err instanceof Error ? err.message : err)
      // Not a week: the next message, or the next look at the Inbox
      // an hour from now, tries again.
      await admin
        .from('contacts')
        .update({ avatar_checked_at: new Date(now - AVATAR_RECHECK_MS + AVATAR_RETRY_MS).toISOString() })
        .eq('id', row.id)
      return { outcome: 'failed', avatarUrl: current }
    }
  } catch (err) {
    console.error('[contact avatar] lookup failed:', err instanceof Error ? err.message : err)
    return skipped
  }
}

/**
 * Several contacts, a few at a time. Returns the ones that got a new
 * picture, by contact id. Never throws.
 */
export async function refreshContactAvatars(
  admin: SupabaseClient,
  accountId: string,
  source: AvatarSource,
  contactIds: string[],
  now: number = Date.now(),
): Promise<Map<string, string>> {
  const queue = [...new Set(contactIds)]
  const found = new Map<string, string>()
  const worker = async () => {
    for (let id = queue.shift(); id; id = queue.shift()) {
      const r = await refreshContactAvatar(admin, accountId, source, id, now)
      if (r.outcome === 'updated' && r.avatarUrl) found.set(id, r.avatarUrl)
    }
  }
  await Promise.all(Array.from({ length: Math.min(CONCURRENCY, queue.length) }, worker))
  return found
}

/**
 * After a message arrives on the official API: the contact's picture,
 * when it is due, through whatever this CRM can ask (src/lib/fotos).
 * Cheap when it is not due — one read. Never throws.
 */
export async function refreshAvatarAfterInbound(
  admin: SupabaseClient,
  accountId: string,
  contactId: string,
  now: number = Date.now(),
): Promise<void> {
  try {
    const { data } = await admin
      .from('contacts')
      .select('avatar_url, avatar_checked_at')
      .eq('id', contactId)
      .eq('account_id', accountId)
      .maybeSingle()
    if (!data) return
    const row = data as { avatar_url: string | null; avatar_checked_at: string | null }
    if (row.avatar_url && !ownAvatarPath(row.avatar_url, accountId)) return
    if (!avatarCheckDue(row.avatar_checked_at, now)) return
    const fontes = await fontesDeFoto(admin, accountId)
    if (fontes.length === 0) return
    await refreshContactAvatar(admin, accountId, fontes, contactId, now)
  } catch (err) {
    console.warn('[contact avatar] after inbound:', err instanceof Error ? err.message : err)
  }
}
