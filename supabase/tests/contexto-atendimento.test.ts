// ============================================================
// 088 — Contexto do contato para quem atende.
//
// The AI's reading of a conversation is read by the CRM's members and
// written only by the server. conversation_situations answers, for
// many conversations at once, what the deals and leads say and what
// the AI read — and only for conversations the caller can see.
// ============================================================

import { beforeAll, describe, expect, it } from 'vitest'

import { asUser, errorCode, sql } from './harness'
import { buildWorld, U, type World } from './world'

interface Sit {
  conversation_id: string
  ganho: boolean
  aberto: boolean
  perdido: boolean
  lead: boolean
  ia_situacao: string | null
  ia_situacao_dados: string | null
}

describe('088 — contexto do atendimento', () => {
  let w: World
  let ana: string
  let bia: string
  let duda: string
  let convAna: string
  let convBia: string
  let convDuda: string

  beforeAll(async () => {
    w = await buildWorld()
    ;[{ id: ana }] = await sql<{ id: string }>(w.db, `SELECT id FROM contacts WHERE name = 'Ana'`)
    ;[{ id: duda }] = await sql<{ id: string }>(w.db, `SELECT id FROM contacts WHERE name = 'Duda'`)
    ;[{ id: bia }] = await sql<{ id: string }>(
      w.db,
      `INSERT INTO contacts (user_id, account_id, phone, name) VALUES ($1, $2, '5511900000003', 'Bia') RETURNING id`,
      [U.alice, w.A],
    )
    const conv = async (user: string, account: string, contact: string) =>
      (
        await sql<{ id: string }>(
          w.db,
          `INSERT INTO conversations (user_id, account_id, contact_id, status) VALUES ($1, $2, $3, 'open') RETURNING id`,
          [user, account, contact],
        )
      )[0].id
    convAna = await conv(U.alice, w.A, ana)
    convBia = await conv(U.alice, w.A, bia)
    convDuda = await conv(U.dave, w.D, duda)

    const [{ id: pipe }] = await sql<{ id: string }>(
      w.db,
      `INSERT INTO pipelines (user_id, account_id, name) VALUES ($1, $2, 'Vendas') RETURNING id`,
      [U.alice, w.A],
    )
    const [{ id: stage }] = await sql<{ id: string }>(
      w.db,
      `INSERT INTO pipeline_stages (pipeline_id, name, position) VALUES ($1, 'Novo', 0) RETURNING id`,
      [pipe],
    )
    // Ana bought once and is negotiating again.
    await sql(
      w.db,
      `INSERT INTO deals (user_id, account_id, pipeline_id, stage_id, contact_id, title, status) VALUES
         ($1, $2, $3, $4, $5, 'Plano mensal', 'won'),
         ($1, $2, $3, $4, $5, 'Plano anual', 'open')`,
      [U.alice, w.A, pipe, stage, ana],
    )
    // Bia arrived through a form.
    await sql(w.db, `INSERT INTO leads (account_id, source, contact_id) VALUES ($1, 'site', $2)`, [w.A, bia])

    // The server read Ana's conversation.
    await sql(
      w.db,
      `INSERT INTO conversation_contexts (conversation_id, account_id, situacao, situacao_dados, assunto)
       VALUES ($1, $2, 'cliente', 'cliente', 'Quer remarcar a aula')`,
      [convAna, w.A],
    )
  })

  const situations = (userId: string, ids: string[]) =>
    asUser<Sit>(w.db, userId, 'SELECT * FROM conversation_situations($1::uuid[])', [ids])

  it('says what the deals and leads say, and what the AI read', async () => {
    const rows = await situations(U.bob, [convAna, convBia])
    const byId = new Map(rows.map((r) => [r.conversation_id, r]))
    expect(byId.get(convAna)).toMatchObject({
      ganho: true, aberto: true, perdido: false, lead: false, ia_situacao: 'cliente', ia_situacao_dados: 'cliente',
    })
    expect(byId.get(convBia)).toMatchObject({
      ganho: false, aberto: false, perdido: false, lead: true, ia_situacao: null,
    })
  })

  it('answers only about conversations the caller can see', async () => {
    expect(await situations(U.dave, [convAna, convBia])).toEqual([])
    expect((await situations(U.alice, [convAna, convDuda])).map((r) => r.conversation_id)).toEqual([convAna])
    expect(await situations(U.otto, [convAna])).toEqual([])
  })

  it('members read the reading; another CRM does not', async () => {
    const q = 'SELECT count(*)::int AS n FROM conversation_contexts WHERE conversation_id = $1'
    for (const u of [U.alice, U.bob, U.carol]) {
      expect((await asUser<{ n: number }>(w.db, u, q, [convAna]))[0].n).toBe(1)
    }
    expect((await asUser<{ n: number }>(w.db, U.dave, q, [convAna]))[0].n).toBe(0)
  })

  it('nobody writes it from the browser — only the server', async () => {
    expect(
      await errorCode(
        asUser(
          w.db,
          U.alice,
          `INSERT INTO conversation_contexts (conversation_id, account_id, situacao, situacao_dados)
           VALUES ($1, $2, 'cliente', 'cliente')`,
          [convBia, w.A],
        ),
      ),
    ).toBe('42501')
    expect(
      await errorCode(
        asUser(w.db, U.alice, `UPDATE conversation_contexts SET situacao = 'outro_assunto' WHERE conversation_id = $1`, [
          convAna,
        ]),
      ),
    ).toBe('42501')
  })

  it('only known situations', async () => {
    expect(
      await errorCode(
        sql(
          w.db,
          `INSERT INTO conversation_contexts (conversation_id, account_id, situacao, situacao_dados)
           VALUES ($1, $2, 'vip', 'cliente')`,
          [convBia, w.A],
        ),
      ),
    ).toBe('23514')
  })

  it('goes with its conversation', async () => {
    await sql(w.db, 'DELETE FROM conversations WHERE id = $1', [convAna])
    const [{ n }] = await sql<{ n: number }>(
      w.db,
      'SELECT count(*)::int AS n FROM conversation_contexts WHERE conversation_id = $1',
      [convAna],
    )
    expect(n).toBe(0)
  })

  it('AI use accepts "context", keeping the other modes', async () => {
    await sql(
      w.db,
      `INSERT INTO ai_usage_log (account_id, mode, provider, model, prompt_tokens, completion_tokens, total_tokens) VALUES
         ($1, 'context', 'openai', 'm', 1, 1, 2), ($1, 'assistant', 'openai', 'm', 1, 1, 2),
         ($1, 'draft', 'openai', 'm', 1, 1, 2), ($1, 'auto_reply', 'openai', 'm', 1, 1, 2)`,
      [w.A],
    )
    expect(
      await errorCode(
        sql(
          w.db,
          `INSERT INTO ai_usage_log (account_id, mode, provider, model, prompt_tokens, completion_tokens, total_tokens)
           VALUES ($1, 'nope', 'openai', 'm', 1, 1, 2)`,
          [w.A],
        ),
      ),
    ).toBe('23514')
  })
})
