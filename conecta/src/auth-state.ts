// Baileys' auth state kept in Supabase (migration 104) instead of a
// folder of files: Baileys says useMultiFileAuthState is not for
// production, and a container on Railway loses its disk on redeploy.
// Same shape as useMultiFileAuthState — creds plus a key store whose
// `set` persists before it resolves; null deletes.

import {
  BufferJSON,
  initAuthCreds,
  proto,
  type AuthenticationCreds,
  type AuthenticationState,
  type SignalDataSet,
  type SignalDataTypeMap,
} from 'baileys'

import type { Db } from './db.js'

export async function useSupabaseAuthState(
  db: Db,
  instanciaId: string,
): Promise<{ state: AuthenticationState; saveCreds: () => Promise<void> }> {
  const saved = await db.lerCredenciais(instanciaId)
  const creds: AuthenticationCreds = saved ? JSON.parse(saved, BufferJSON.reviver) : initAuthCreds()

  const state: AuthenticationState = {
    creds,
    keys: {
      async get<T extends keyof SignalDataTypeMap>(type: T, ids: string[]) {
        const found = await db.lerChaves(instanciaId, type, ids)
        const out: { [id: string]: SignalDataTypeMap[T] } = {}
        for (const [id, json] of found) {
          let value = JSON.parse(json, BufferJSON.reviver)
          if (type === 'app-state-sync-key' && value) {
            value = proto.Message.AppStateSyncKeyData.fromObject(value)
          }
          if (value !== null && value !== undefined) out[id] = value as SignalDataTypeMap[T]
        }
        return out
      },
      async set(data: SignalDataSet) {
        const writes: { tipo: string; chave: string; json: string }[] = []
        const deletes = new Map<string, string[]>()
        for (const tipo of Object.keys(data) as (keyof SignalDataTypeMap)[]) {
          const entries = data[tipo] ?? {}
          for (const chave of Object.keys(entries)) {
            const value = entries[chave]
            if (value) writes.push({ tipo, chave, json: JSON.stringify(value, BufferJSON.replacer) })
            else deletes.set(tipo, [...(deletes.get(tipo) ?? []), chave])
          }
        }
        if (writes.length) await db.gravarChaves(instanciaId, writes)
        for (const [tipo, chaves] of deletes) await db.apagarChaves(instanciaId, tipo, chaves)
      },
    },
  }

  return {
    state,
    saveCreds: () => db.salvarCredenciais(instanciaId, JSON.stringify(state.creds, BufferJSON.replacer)),
  }
}
