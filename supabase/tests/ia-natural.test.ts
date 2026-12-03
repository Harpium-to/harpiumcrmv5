// ============================================================
// 090 — IA com respostas mais naturais.
//
// The reply cap is optional and a fixed anti-loop rule always holds;
// replies on their way are read by the CRM's members and written only
// by the server; agents choose who they answer by tag; the Contexto
// keeps the tag it suggests.
// ============================================================

import { beforeAll, describe, expect, it } from 'vitest'

import { asUser, errorCode, sql } from './harness'
import { buildWorld, U, type World } from './world'

describe('090 — IA natural', () => {
  let w: World
  let conv: string
  let contact: string

  beforeAll(async () => {
    w = await buildWorld()
    ;[{ id: contact }] = await sql<{ id: string }>(w.db, `SELECT id FROM contacts WHERE name = 'Ana'`)
    ;[{ id: conv }] = await sql<{ id: string }>(
      w.db,
      `INSERT INTO conversations (user_id, account_id, contact_id, status) VALUES ($1, $2, $3, 'open') RETURNING id`,
      [U.alice, w.A, contact],
    )
  })

  const claim = async (max: number | null) =>
    (await sql<{ r: string }>(w.db, 'SELECT public.claim_ai_reply($1, $2) AS r', [conv, max]))[0].r

  describe('claim_ai_reply', () => {
    it('with no cap, keeps answering a normal conversation', async () => {
      await sql(w.db, `UPDATE conversations SET ai_reply_count = 50, ai_burst_count = 0, ai_burst_started_at = NULL WHERE id = $1`, [conv])
      expect(await claim(null)).toBe('ok')
      const [row] = await sql<{ ai_reply_count: number; ai_burst_count: number }>(
        w.db,
        'SELECT ai_reply_count, ai_burst_count FROM conversations WHERE id = $1',
        [conv],
      )
      expect(row).toEqual({ ai_reply_count: 51, ai_burst_count: 1 })
    })

    it('a cap that is reached says "cap"', async () => {
      await sql(w.db, `UPDATE conversations SET ai_reply_count = 3, ai_burst_count = 0 WHERE id = $1`, [conv])
      expect(await claim(3)).toBe('cap')
      expect(await claim(4)).toBe('ok')
    })

    it('8 replies within 3 minutes is a loop, even with no cap', async () => {
      await sql(w.db, `UPDATE conversations SET ai_reply_count = 0, ai_burst_count = 0, ai_burst_started_at = NULL WHERE id = $1`, [conv])
      for (let i = 0; i < 8; i++) expect(await claim(null)).toBe('ok')
      expect(await claim(null)).toBe('loop')
    })

    it('the window starts again after 3 minutes', async () => {
      await sql(
        w.db,
        `UPDATE conversations SET ai_burst_count = 8, ai_burst_started_at = now() - interval '4 minutes' WHERE id = $1`,
        [conv],
      )
      expect(await claim(null)).toBe('ok')
      const [{ ai_burst_count }] = await sql<{ ai_burst_count: number }>(
        w.db,
        'SELECT ai_burst_count FROM conversations WHERE id = $1',
        [conv],
      )
      expect(ai_burst_count).toBe(1)
    })

    it('only the server claims', async () => {
      expect(await errorCode(asUser(w.db, U.alice, 'SELECT public.claim_ai_reply($1, NULL)', [conv]))).toBe('42501')
    })

    it('the caps accept "sem limite"', async () => {
      await sql(w.db, `UPDATE ai_configs SET auto_reply_max_per_conversation = NULL WHERE account_id = $1`, [w.A])
      const [{ id: agent }] = await sql<{ id: string }>(
        w.db,
        `INSERT INTO agents (account_id, name, system_prompt) VALUES ($1, 'Suporte', 'oi') RETURNING id`,
        [w.A],
      )
      const [row] = await sql<{ max_replies_per_conversation: number | null }>(
        w.db,
        'SELECT max_replies_per_conversation FROM agents WHERE id = $1',
        [agent],
      )
      // New agents start with no cap.
      expect(row.max_replies_per_conversation).toBeNull()
    })
  })

  describe('ai_pending_replies', () => {
    let pending: string

    beforeAll(async () => {
      ;[{ id: pending }] = await sql<{ id: string }>(
        w.db,
        `INSERT INTO ai_pending_replies (account_id, conversation_id, contact_id, agent_name, status, parts, send_at)
         VALUES ($1, $2, $3, 'Vendas', 'waiting', ARRAY['Oi!', 'Tudo bem?'], now() + interval '5 seconds') RETURNING id`,
        [w.A, conv, contact],
      )
    })

    it('members of the CRM see the reply on its way; another CRM does not', async () => {
      const q = 'SELECT agent_name, parts FROM ai_pending_replies WHERE id = $1'
      for (const u of [U.alice, U.bob, U.carol]) {
        expect(await asUser(w.db, u, q, [pending])).toEqual([{ agent_name: 'Vendas', parts: ['Oi!', 'Tudo bem?'] }])
      }
      expect(await asUser(w.db, U.dave, q, [pending])).toEqual([])
      expect(await asUser(w.db, U.otto, q, [pending])).toEqual([])
    })

    it('nobody cancels or writes it from the browser — the server does', async () => {
      expect(
        await errorCode(asUser(w.db, U.alice, `UPDATE ai_pending_replies SET status = 'cancelled' WHERE id = $1`, [pending])),
      ).toBe('42501')
      expect(
        await errorCode(
          asUser(
            w.db,
            U.alice,
            `INSERT INTO ai_pending_replies (account_id, conversation_id) VALUES ($1, $2)`,
            [w.A, conv],
          ),
        ),
      ).toBe('42501')
    })

    it('only known statuses, and the wait stays within 30 s', async () => {
      expect(
        await errorCode(sql(w.db, `UPDATE ai_pending_replies SET status = 'talvez' WHERE id = $1`, [pending])),
      ).toBe('23514')
      expect(
        await errorCode(sql(w.db, `UPDATE agents SET reply_delay_seconds = 31 WHERE account_id = $1`, [w.A])),
      ).toBe('23514')
    })

    it('updated_at moves with every change (the scheduler reads it)', async () => {
      await sql(w.db, `UPDATE ai_pending_replies SET updated_at = now() - interval '1 hour' WHERE id = $1`, [pending])
      await sql(w.db, `UPDATE ai_pending_replies SET status = 'sending' WHERE id = $1`, [pending])
      const [{ fresh }] = await sql<{ fresh: boolean }>(
        w.db,
        `SELECT updated_at > now() - interval '1 minute' AS fresh FROM ai_pending_replies WHERE id = $1`,
        [pending],
      )
      expect(fresh).toBe(true)
    })
  })

  describe('agents by tag and the suggested tag', () => {
    it('an agent answers everyone unless told otherwise, and only known modes', async () => {
      const [{ id: agent, audience_mode, audience_tag_ids }] = await sql<{
        id: string
        audience_mode: string
        audience_tag_ids: string[]
      }>(
        w.db,
        `INSERT INTO agents (account_id, name, system_prompt) VALUES ($1, 'Vendas', 'oi')
         RETURNING id, audience_mode, audience_tag_ids`,
        [w.A],
      )
      expect(audience_mode).toBe('todos')
      expect(audience_tag_ids).toEqual([])
      expect(
        await errorCode(sql(w.db, `UPDATE agents SET audience_mode = 'alguns' WHERE id = $1`, [agent])),
      ).toBe('23514')
      // The new delivery settings start off: nothing changes by itself.
      const [d] = await sql<{ split_replies: boolean; reply_delay_seconds: number; show_typing: boolean }>(
        w.db,
        'SELECT split_replies, reply_delay_seconds, show_typing FROM agents WHERE id = $1',
        [agent],
      )
      expect(d).toEqual({ split_replies: false, reply_delay_seconds: 0, show_typing: false })
    })

    it('the Contexto keeps a suggested tag, cleared when the tag is deleted', async () => {
      const [{ id: tag }] = await sql<{ id: string }>(
        w.db,
        `INSERT INTO tags (user_id, account_id, name, color) VALUES ($1, $2, 'Cliente', '#10b981') RETURNING id`,
        [U.alice, w.A],
      )
      await sql(
        w.db,
        `INSERT INTO conversation_contexts (conversation_id, account_id, situacao, situacao_dados, etiqueta_sugerida_id)
         VALUES ($1, $2, 'cliente', 'sem_historico', $3)`,
        [conv, w.A, tag],
      )
      await sql(w.db, 'DELETE FROM tags WHERE id = $1', [tag])
      const [{ etiqueta_sugerida_id }] = await sql<{ etiqueta_sugerida_id: string | null }>(
        w.db,
        'SELECT etiqueta_sugerida_id FROM conversation_contexts WHERE conversation_id = $1',
        [conv],
      )
      expect(etiqueta_sugerida_id).toBeNull()
    })
  })
})
