// ============================================================
// Migrations 102–104 — contact pictures, system connectors and the
// Harpium Conecta server (docs/plano-agente-autonomo.md, Fases 2b, 2c,
// 5 and 6).
//
// Everything is service-role only: a signed-in user reads or writes
// none of it, not even in their own CRM. The agency number's daily
// allowance is taken atomically, and a lookup is run and answered once.
// ============================================================

import { beforeAll, describe, expect, it } from 'vitest'

import { applyMigration, asUser, errorCode, sql } from './harness'
import { buildWorld, U, type World } from './world'

describe('102–104 — service-role only, run once', () => {
  let w: World
  let conector: string

  beforeAll(async () => {
    w = await buildWorld()
    ;[{ id: conector }] = await sql<{ id: string }>(
      w.db,
      `INSERT INTO conectores_sistema (account_id, slug, nome, dominio) VALUES ($1, 'agenda', 'Agenda', 'app.x.com.br') RETURNING id`,
      [w.A],
    )
  })

  it('no signed-in user reaches the tables, not even the owner', async () => {
    for (const table of [
      'foto_leitores',
      'conectores_sistema',
      'conectores_acessos',
      'conectores_pedidos',
      'conecta_instancias',
      'conecta_credenciais',
      'conecta_chaves',
      'conecta_mensagens',
    ]) {
      expect(await errorCode(asUser(w.db, U.alice, `SELECT * FROM ${table}`)), table).toBe('42501')
    }
    expect(await errorCode(asUser(w.db, U.alice, 'SELECT foto_agencia_reservar(10)'))).toBe('42501')
  })

  it('the agency allowance runs out for the day', async () => {
    expect(await sql(w.db, 'SELECT foto_agencia_reservar(2) AS ok')).toEqual([{ ok: false }])
    await sql(
      w.db,
      `INSERT INTO foto_leitores (escopo, base_url, webhook_token, ativo) VALUES ('agencia', 'https://u', 'tok', true)`,
    )
    const take = async () => (await sql<{ ok: boolean }>(w.db, 'SELECT foto_agencia_reservar(2) AS ok'))[0].ok
    expect([await take(), await take(), await take()]).toEqual([true, true, false])
  })

  it('one reader per CRM, and a CRM reader needs its CRM', async () => {
    const add = (escopo: string, account: string | null, token: string) =>
      sql(w.db, `INSERT INTO foto_leitores (escopo, account_id, base_url, webhook_token) VALUES ($1, $2, 'https://u', $3)`, [
        escopo,
        account,
        token,
      ])
    await add('crm', w.A, 'a1')
    expect(await errorCode(add('crm', w.A, 'a2'))).toBe('23505')
    expect(await errorCode(add('crm', null, 'a3'))).toBe('23514')
    expect(await errorCode(add('agencia', null, 'a4'))).toBe('23505')
  })

  it('a connector handle is plain', async () => {
    const add = (slug: string) =>
      sql(w.db, `INSERT INTO conectores_sistema (account_id, slug, nome, dominio) VALUES ($1, $2, 'x', 'x.com')`, [w.A, slug])
    expect(await errorCode(add('Com Espaço'))).toBe('23514')
    expect(await errorCode(add('agenda'))).toBe('23505')
  })

  it('a lookup runs once and is answered once', async () => {
    const [{ id }] = await sql<{ id: string }>(
      w.db,
      `INSERT INTO conectores_pedidos (account_id, conector_id, conversation_id, contact_id, sender_user_id)
       VALUES ($1, $2, gen_random_uuid(), gen_random_uuid(), $3) RETURNING id`,
      [w.A, conector, U.alice],
    )
    const claim = () =>
      sql(w.db, `UPDATE conectores_pedidos SET status = 'rodando' WHERE id = $1 AND status = 'pendente' RETURNING id`, [id])
    expect(await claim()).toHaveLength(1)
    expect(await claim()).toHaveLength(0)
    await sql(w.db, `UPDATE conectores_pedidos SET status = 'feito', finished_at = now() WHERE id = $1`, [id])
    const answer = () =>
      sql(
        w.db,
        `UPDATE conectores_pedidos SET respondido_em = now()
         WHERE id = $1 AND status IN ('feito', 'erro') AND respondido_em IS NULL RETURNING id`,
        [id],
      )
    expect(await answer()).toHaveLength(1)
    expect(await answer()).toHaveLength(0)
  })

  it('re-running the migrations changes nothing', async () => {
    for (const f of ['102_leitor_fotos.sql', '103_conectores_sistema.sql', '104_harpium_conecta.sql']) {
      await applyMigration(w.db, f)
    }
    expect(await sql(w.db, 'SELECT count(*)::int AS n FROM conectores_sistema')).toEqual([{ n: 1 }])
  })
})
