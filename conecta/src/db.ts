// The tables of migration 104, through the Supabase service role.
// Everything sensitive goes in sealed (src/cripto.ts).

import { createClient, type SupabaseClient } from '@supabase/supabase-js'

import type { Cipher } from './cripto.js'

export interface Instancia {
  id: string
  nome: string
  webhook_url: string | null
  webhook_eventos: string[]
  webhook_excluir: string[]
  status: string
  telefone: string | null
  nome_perfil: string | null
}

const COLS = 'id, nome, webhook_url, webhook_eventos, webhook_excluir, status, telefone, nome_perfil'
const KEEP_MESSAGES_MS = 7 * 24 * 60 * 60 * 1000

export function makeDb(url: string, serviceKey: string, cipher: Cipher) {
  const sb: SupabaseClient = createClient(url, serviceKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  })

  function check<T>(res: { data: T; error: { message: string } | null }): T {
    if (res.error) throw new Error(res.error.message)
    return res.data
  }

  return {
    async criarInstancia(nome: string, tokenHash: string): Promise<Instancia> {
      return check(
        await sb.from('conecta_instancias').insert({ nome, token_hash: tokenHash }).select(COLS).single(),
      ) as Instancia
    },
    async instanciaPorToken(tokenHash: string): Promise<Instancia | null> {
      return check(
        await sb.from('conecta_instancias').select(COLS).eq('token_hash', tokenHash).maybeSingle(),
      ) as Instancia | null
    },
    async atualizarInstancia(id: string, patch: Partial<Omit<Instancia, 'id'>>): Promise<void> {
      check(
        await sb
          .from('conecta_instancias')
          .update({ ...patch, updated_at: new Date().toISOString() })
          .eq('id', id),
      )
    },
    /** Instances with a saved device: reconnected when Conecta starts. */
    async instanciasPareadas(): Promise<Instancia[]> {
      const ids = (check(await sb.from('conecta_credenciais').select('instancia_id')) ?? []) as {
        instancia_id: string
      }[]
      if (ids.length === 0) return []
      return (check(
        await sb.from('conecta_instancias').select(COLS).in('id', ids.map((r) => r.instancia_id)),
      ) ?? []) as Instancia[]
    },

    // ---- device credentials and Signal keys --------------------------
    async lerCredenciais(id: string): Promise<string | null> {
      const row = check(
        await sb.from('conecta_credenciais').select('dados').eq('instancia_id', id).maybeSingle(),
      ) as { dados: string } | null
      return row ? cipher.open(row.dados) : null
    },
    async salvarCredenciais(id: string, json: string): Promise<void> {
      check(
        await sb.from('conecta_credenciais').upsert({
          instancia_id: id,
          dados: cipher.seal(json),
          updated_at: new Date().toISOString(),
        }),
      )
    },
    async lerChaves(id: string, tipo: string, chaves: string[]): Promise<Map<string, string>> {
      const out = new Map<string, string>()
      for (let i = 0; i < chaves.length; i += 200) {
        const rows = (check(
          await sb
            .from('conecta_chaves')
            .select('chave, valor')
            .eq('instancia_id', id)
            .eq('tipo', tipo)
            .in('chave', chaves.slice(i, i + 200)),
        ) ?? []) as { chave: string; valor: string }[]
        for (const r of rows) out.set(r.chave, cipher.open(r.valor))
      }
      return out
    },
    async gravarChaves(id: string, rows: { tipo: string; chave: string; json: string }[]): Promise<void> {
      const now = new Date().toISOString()
      for (let i = 0; i < rows.length; i += 200) {
        check(
          await sb.from('conecta_chaves').upsert(
            rows.slice(i, i + 200).map((r) => ({
              instancia_id: id,
              tipo: r.tipo,
              chave: r.chave,
              valor: cipher.seal(r.json),
              updated_at: now,
            })),
          ),
        )
      }
    },
    async apagarChaves(id: string, tipo: string, chaves: string[]): Promise<void> {
      for (let i = 0; i < chaves.length; i += 200) {
        check(
          await sb
            .from('conecta_chaves')
            .delete()
            .eq('instancia_id', id)
            .eq('tipo', tipo)
            .in('chave', chaves.slice(i, i + 200)),
        )
      }
    },
    /** Logged out: the device is gone, start over with a new QR. */
    async apagarSessao(id: string): Promise<void> {
      check(await sb.from('conecta_chaves').delete().eq('instancia_id', id))
      check(await sb.from('conecta_credenciais').delete().eq('instancia_id', id))
    },

    // ---- recent messages ----------------------------------------------
    async salvarMensagem(id: string, msgId: string, json: string, pelaApi: boolean): Promise<void> {
      check(
        await sb.from('conecta_mensagens').upsert({
          instancia_id: id,
          id: msgId,
          dados: cipher.seal(json),
          pela_api: pelaApi,
        }),
      )
    },
    async lerMensagem(id: string, msgId: string): Promise<{ json: string; pelaApi: boolean } | null> {
      const row = check(
        await sb
          .from('conecta_mensagens')
          .select('dados, pela_api')
          .eq('instancia_id', id)
          .eq('id', msgId)
          .maybeSingle(),
      ) as { dados: string; pela_api: boolean } | null
      return row ? { json: cipher.open(row.dados), pelaApi: row.pela_api } : null
    },
    async limparMensagensAntigas(): Promise<void> {
      check(
        await sb
          .from('conecta_mensagens')
          .delete()
          .lt('created_at', new Date(Date.now() - KEEP_MESSAGES_MS).toISOString()),
      )
    },
  }
}

export type Db = ReturnType<typeof makeDb>
