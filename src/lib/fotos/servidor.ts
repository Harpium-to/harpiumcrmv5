// ============================================================
// Which server hosts the "só fotos" connections (Fases 2b, 2c e 6).
//
// Two servers speak the same HTTP contract (src/lib/uazapi/api.ts):
//
//   - the Harpium's UAZAPI, from UAZAPI_BASE_URL / UAZAPI_ADMIN_TOKEN
//     (the one the unofficial path already uses);
//   - Harpium Conecta, our own Baileys server (conecta/), from
//     CONECTA_BASE_URL / CONECTA_ADMIN_TOKEN.
//
// FOTOS_SERVIDOR=conecta puts new photo readers on Conecta (no cost
// per number). Anything else, or Conecta not set up, keeps UAZAPI.
// A reader already created stays where it was: its row keeps the
// address, and the admin token is only needed to create one.
// ============================================================

import { hostedUazapi, type HostedUazapi } from '@/lib/uazapi/hosted'

export type ServidorKind = 'uazapi' | 'conecta'

export interface ServidorFotos extends HostedUazapi {
  kind: ServidorKind
}

function clean(url: string | undefined): string | null {
  const v = url?.trim().replace(/\/+$/, '')
  return v ? v : null
}

/** Harpium Conecta, when its address and admin token are set. */
export function conectaServer(
  env: Record<string, string | undefined> = process.env,
): HostedUazapi | null {
  const baseUrl = clean(env.CONECTA_BASE_URL)
  const adminToken = env.CONECTA_ADMIN_TOKEN?.trim()
  if (!baseUrl || !adminToken) return null
  return { baseUrl, adminToken }
}

/** Where a new photo reader is created, or null when neither server is set up. */
export function servidorParaLeitor(
  env: Record<string, string | undefined> = process.env,
): ServidorFotos | null {
  const conecta = conectaServer(env)
  if (env.FOTOS_SERVIDOR?.trim().toLowerCase() === 'conecta' && conecta) {
    return { kind: 'conecta', ...conecta }
  }
  const uazapi = hostedUazapi(env)
  if (uazapi) return { kind: 'uazapi', ...uazapi }
  return conecta ? { kind: 'conecta', ...conecta } : null
}

/** The admin token for a server address we host, or null. */
export function adminTokenFor(
  baseUrl: string,
  env: Record<string, string | undefined> = process.env,
): string | null {
  const url = clean(baseUrl)
  if (!url) return null
  const conecta = conectaServer(env)
  if (conecta && conecta.baseUrl === url) return conecta.adminToken
  const uazapi = hostedUazapi(env)
  if (uazapi && uazapi.baseUrl === url) return uazapi.adminToken
  return null
}
