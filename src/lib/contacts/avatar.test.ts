import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { SupabaseClient } from '@supabase/supabase-js'

import {
  AVATAR_RECHECK_MS,
  AVATAR_RETRY_MS,
  avatarCheckDue,
  avatarNumber,
  avatarObjectPath,
  ownAvatarPath,
  refreshContactAvatar,
  refreshContactAvatars,
} from './avatar'

// ---------------------------------------------------------------------
// The contact's WhatsApp picture (087): asked through UAZAPI at most
// once a week, copied to our bucket, and never over a picture someone
// else put there.
// ---------------------------------------------------------------------

const ACC = 'acc-1'
const NOW = Date.parse('2026-12-03T12:00:00.000Z')
const DAY = 24 * 60 * 60 * 1000
const STORAGE = 'https://db.example.supabase.co/storage/v1/object/public/chat-media/'
const SRV = { baseUrl: 'https://uaz.example/', token: 'inst-token' }

interface ContactRow {
  id: string
  account_id: string
  phone: string | null
  avatar_url: string | null
  avatar_checked_at: string | null
}

let contacts: ContactRow[]
let uploads: { path: string; size: number; contentType: string }[]
let removed: string[]
/** What WhatsApp has for the number: a picture's bytes, none, or an error. */
let picture: { bytes: Uint8Array; type: string } | null | 'error'
let uazapiCalls: { url: string; body: unknown; token: string | null }[]

/** `avatar_checked_at.is.null,avatar_checked_at.lt."<iso>"`, as the code writes it. */
function matchesOr(row: ContactRow, expr: string): boolean {
  const m = expr.match(/^avatar_checked_at\.is\.null,avatar_checked_at\.lt\."([^"]+)"$/)
  if (!m) throw new Error(`unexpected filter ${expr}`)
  return row.avatar_checked_at === null || row.avatar_checked_at < m[1]
}

function fakeAdmin(): SupabaseClient {
  const db = {
    from(table: string) {
      if (table !== 'contacts') throw new Error(`unexpected table ${table}`)
      return {
        select() {
          const filters: [keyof ContactRow, unknown][] = []
          const q = {
            eq(col: keyof ContactRow, value: unknown) {
              filters.push([col, value])
              return q
            },
            async maybeSingle() {
              const row = contacts.find((r) => filters.every(([c, v]) => r[c] === v))
              return { data: row ? { ...row } : null, error: null }
            },
          }
          return q
        },
        update(patch: Partial<ContactRow>) {
          const filters: [keyof ContactRow, unknown][] = []
          let or: string | null = null
          const apply = () => {
            const rows = contacts.filter(
              (r) => filters.every(([c, v]) => r[c] === v) && (!or || matchesOr(r, or)),
            )
            for (const r of rows) Object.assign(r, patch)
            return rows
          }
          const q = {
            eq(col: keyof ContactRow, value: unknown) {
              filters.push([col, value])
              return q
            },
            or(expr: string) {
              or = expr
              return q
            },
            async select() {
              return { data: apply().map((r) => ({ id: r.id })), error: null }
            },
            then(resolve: (v: { error: null }) => void) {
              apply()
              resolve({ error: null })
            },
          }
          return q
        },
      }
    },
    storage: {
      from: () => ({
        async upload(path: string, body: Buffer, opts: { contentType: string }) {
          uploads.push({ path, size: body.byteLength, contentType: opts.contentType })
          return { error: null }
        },
        async remove(paths: string[]) {
          removed.push(...paths)
          return { error: null }
        },
        getPublicUrl: (path: string) => ({ data: { publicUrl: STORAGE + path } }),
      }),
    },
  }
  return db as unknown as SupabaseClient
}

beforeEach(() => {
  contacts = [
    { id: 'c-1', account_id: ACC, phone: '+55 11 99999-0000', avatar_url: null, avatar_checked_at: null },
    { id: 'c-2', account_id: 'acc-2', phone: '+5511988887777', avatar_url: null, avatar_checked_at: null },
  ]
  uploads = []
  removed = []
  uazapiCalls = []
  picture = { bytes: new Uint8Array([0xff, 0xd8, 1, 2, 3]), type: 'image/jpeg' }
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string | URL, init?: RequestInit) => {
      const url = String(input)
      if (url === 'https://uaz.example/chat/avatar') {
        uazapiCalls.push({
          url,
          body: JSON.parse(String(init?.body)),
          token: new Headers(init?.headers).get('token'),
        })
        if (picture === 'error') return new Response('{"error":"boom"}', { status: 500 })
        return Response.json({ url: picture ? 'https://pps.whatsapp.net/v/t61/x.jpg?oe=1' : '' })
      }
      if (url.startsWith('https://pps.whatsapp.net/') && picture && picture !== 'error') {
        return new Response(picture.bytes.slice().buffer, { headers: { 'content-type': picture.type } })
      }
      return new Response('not found', { status: 404 })
    }),
  )
})

afterEach(() => {
  vi.unstubAllGlobals()
})

const refresh = (id = 'c-1', now = NOW) => refreshContactAvatar(fakeAdmin(), ACC, SRV, id, now)

describe('the rules', () => {
  it('asks again after a week, and a contact never asked is due', () => {
    expect(avatarCheckDue(null, NOW)).toBe(true)
    expect(avatarCheckDue(new Date(NOW - 3 * DAY).toISOString(), NOW)).toBe(false)
    expect(avatarCheckDue(new Date(NOW - 8 * DAY).toISOString(), NOW)).toBe(true)
    expect(avatarCheckDue('nonsense', NOW)).toBe(true)
  })

  it('asks WhatsApp about digits only', () => {
    expect(avatarNumber('+55 (11) 99999-0000')).toBe('5511999990000')
    expect(avatarNumber('1234')).toBeNull()
    expect(avatarNumber(null)).toBeNull()
  })

  it('knows its own pictures, and only for this CRM', () => {
    const path = avatarObjectPath(ACC, 'c-1', 'abc123', 'jpg')
    expect(path).toBe('account-acc-1/contatos/c-1-abc123.jpg')
    expect(ownAvatarPath(STORAGE + path, ACC)).toBe(path)
    expect(ownAvatarPath(STORAGE + path, 'acc-2')).toBeNull()
    expect(ownAvatarPath(`${STORAGE}account-acc-1/1700000000-wa_x.jpg`, ACC)).toBeNull()
    expect(ownAvatarPath('https://example.com/me.png', ACC)).toBeNull()
    expect(ownAvatarPath('not a url', ACC)).toBeNull()
  })
})

describe('one contact', () => {
  it('copies the picture into the CRM and remembers when it asked', async () => {
    const r = await refresh()
    expect(r.outcome).toBe('updated')
    expect(uazapiCalls).toEqual([
      { url: 'https://uaz.example/chat/avatar', body: { number: '5511999990000', preview: true }, token: 'inst-token' },
    ])
    expect(uploads).toHaveLength(1)
    expect(uploads[0].path).toMatch(/^account-acc-1\/contatos\/c-1-[0-9a-f]{16}\.jpg$/)
    expect(uploads[0].contentType).toBe('image/jpeg')
    expect(contacts[0].avatar_url).toBe(STORAGE + uploads[0].path)
    expect(r.avatarUrl).toBe(contacts[0].avatar_url)
    expect(contacts[0].avatar_checked_at).toBe(new Date(NOW).toISOString())
  })

  it('does not ask again within the week', async () => {
    await refresh()
    const again = await refresh('c-1', NOW + 2 * DAY)
    expect(again.outcome).toBe('skipped')
    expect(uazapiCalls).toHaveLength(1)
  })

  it('the same picture a week later is kept as it is', async () => {
    await refresh()
    const before = contacts[0].avatar_url
    const r = await refresh('c-1', NOW + 8 * DAY)
    expect(r.outcome).toBe('unchanged')
    expect(uploads).toHaveLength(1)
    expect(removed).toEqual([])
    expect(contacts[0].avatar_url).toBe(before)
  })

  it('a new picture replaces ours, and the old file goes', async () => {
    await refresh()
    const oldPath = uploads[0].path
    picture = { bytes: new Uint8Array([0xff, 0xd8, 9, 9, 9]), type: 'image/jpeg' }
    const r = await refresh('c-1', NOW + 8 * DAY)
    expect(r.outcome).toBe('updated')
    expect(uploads).toHaveLength(2)
    expect(contacts[0].avatar_url).toBe(STORAGE + uploads[1].path)
    expect(removed).toEqual([oldPath])
  })

  it('a picture removed or hidden clears ours, and is asked again next week', async () => {
    await refresh()
    const oldPath = uploads[0].path
    picture = null
    const r = await refresh('c-1', NOW + 8 * DAY)
    expect(r).toEqual({ outcome: 'none', avatarUrl: null })
    expect(contacts[0].avatar_url).toBeNull()
    expect(removed).toEqual([oldPath])
    expect(avatarCheckDue(contacts[0].avatar_checked_at, NOW + 9 * DAY)).toBe(false)
  })

  it('never touches a picture someone else put there', async () => {
    contacts[0].avatar_url = 'https://example.com/foto-da-planilha.png'
    const r = await refresh()
    expect(r).toEqual({ outcome: 'skipped', avatarUrl: 'https://example.com/foto-da-planilha.png' })
    expect(uazapiCalls).toEqual([])
    expect(contacts[0].avatar_checked_at).toBeNull()
  })

  it('two deliveries at once ask WhatsApp once', async () => {
    const [a, b] = await Promise.all([refresh(), refresh()])
    expect([a.outcome, b.outcome].sort()).toEqual(['skipped', 'updated'])
    expect(uazapiCalls).toHaveLength(1)
  })

  it('a failure is tried again in an hour, not in a week', async () => {
    picture = 'error'
    const r = await refresh()
    expect(r.outcome).toBe('failed')
    expect(contacts[0].avatar_url).toBeNull()
    const checked = contacts[0].avatar_checked_at
    expect(avatarCheckDue(checked, NOW + AVATAR_RETRY_MS / 2)).toBe(false)
    expect(avatarCheckDue(checked, NOW + AVATAR_RETRY_MS)).toBe(true)
    expect(Date.parse(checked!)).toBe(NOW - AVATAR_RECHECK_MS + AVATAR_RETRY_MS)
  })

  it('keeps only pictures', async () => {
    picture = { bytes: new TextEncoder().encode('<html>'), type: 'text/html' }
    expect((await refresh()).outcome).toBe('failed')
    expect(uploads).toEqual([])
  })

  it('leaves out a contact with no number, and one from another CRM', async () => {
    contacts[0].phone = null
    expect((await refresh()).outcome).toBe('skipped')
    expect((await refresh('c-2')).outcome).toBe('skipped')
    expect(contacts[1].avatar_checked_at).toBeNull()
    expect(uazapiCalls).toEqual([])
  })
})

describe('several contacts', () => {
  it('returns only the new pictures, asking once per contact', async () => {
    contacts.push(
      { id: 'c-3', account_id: ACC, phone: '+5511977776666', avatar_url: null, avatar_checked_at: new Date(NOW - DAY).toISOString() },
      { id: 'c-4', account_id: ACC, phone: '+5511966665555', avatar_url: null, avatar_checked_at: null },
    )
    const found = await refreshContactAvatars(fakeAdmin(), ACC, SRV, ['c-1', 'c-1', 'c-3', 'c-4', 'c-2'], NOW)
    expect([...found.keys()].sort()).toEqual(['c-1', 'c-4'])
    expect(uazapiCalls).toHaveLength(2)
    expect(found.get('c-4')).toBe(contacts.find((c) => c.id === 'c-4')!.avatar_url)
  })
})
