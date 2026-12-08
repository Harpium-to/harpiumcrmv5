-- ============================================================
-- 100_prazo_setor_whatsapp.sql — the setor deadline (078) also on
-- WhatsApp, counting the same wait as "Sem resposta".
--
-- See docs/plano-alerta-sem-resposta.md (Fase 5). Builds on 078 (the
-- deadline), 096 (awaiting_reply_since), 097 (contact_ai_blocked), 098
-- (tested numbers) and 099 (wait_alerts and its sender).
--
--   1. wait_alerts.level accepts 0: the setor deadline. 1 and 2 stay
--      the "sem resposta" rule's levels, and wait_alert_candidates()
--      leaves level 0 out of the levels a wait already has. The sender
--      (wait_alert_pending, 099) delivers both kinds.
--
--   2. atendimento_tick(), part (a): the deadline counts from
--      LEAST(awaiting_reply_since, needs_human_since), so a message
--      nobody answered counts, not only the AI's handoff; it counts
--      from the owner getting it when that came later, and a new wait
--      can be warned about again. Contacts "IA nunca responde" never
--      count. Its warning, besides the bell, queues a WhatsApp for the
--      same people (the CRM's owner and admins, and who has it) who
--      have a tested number: a wait_alerts mark of level 0. Part (b),
--      the setor queues, is unchanged.
--
-- Idempotent — safe to re-run.
-- ============================================================


-- ------------------------------------------------------------
-- 1. Level 0
-- ------------------------------------------------------------
DO $$
DECLARE
  v_name TEXT;
BEGIN
  FOR v_name IN
    SELECT conname
      FROM pg_constraint
     WHERE conrelid = 'public.wait_alerts'::regclass
       AND contype = 'c'
       AND pg_get_constraintdef(oid) ILIKE '%level%'
  LOOP
    EXECUTE format('ALTER TABLE public.wait_alerts DROP CONSTRAINT %I', v_name);
  END LOOP;
  ALTER TABLE public.wait_alerts
    ADD CONSTRAINT wait_alerts_level_check CHECK (level IN (0, 1, 2));
END $$;

COMMENT ON COLUMN public.wait_alerts.level IS
  '1 and 2: the "sem resposta" rule (099). 0: the setor deadline (078, 100).';


-- ------------------------------------------------------------
-- 2. wait_alert_candidates: level 0 is not one of the rule's
-- ------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.wait_alert_candidates(p_limit INT DEFAULT 300)
RETURNS TABLE (
  conversation_id    UUID,
  account_id         UUID,
  contact_id         UUID,
  contact_name       TEXT,
  contact_phone      TEXT,
  assigned_agent_id  UUID,
  assigned_name      TEXT,
  team_id            UUID,
  team_name          TEXT,
  wait_started_at    TIMESTAMPTZ,
  last_customer_text TEXT,
  rule               JSONB,
  hours              JSONB,
  timezone           TEXT,
  crm_name           TEXT,
  manager_user_id    UUID,
  marked_levels      SMALLINT[]
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  WITH rules AS (
    SELECT s.account_id,
           s.wait_alert AS rule,
           (s.wait_alert -> 'levels' -> 0 ->> 'minutes')::INT AS first_minutes,
           jsonb_array_length(s.wait_alert -> 'levels') AS level_count,
           COALESCE(s.wait_alert -> 'scope' ->> 'assigned', 'todas') AS assigned_scope,
           COALESCE(s.wait_alert -> 'scope' -> 'team_ids', '[]'::jsonb) AS team_ids,
           COALESCE(s.wait_alert -> 'scope' -> 'skip_tag_ids', '[]'::jsonb) AS skip_tag_ids,
           (s.wait_alert ->> 'since')::TIMESTAMPTZ AS since
      FROM inbox_settings s
     WHERE s.wait_alert IS NOT NULL
       AND (s.wait_alert ->> 'enabled')::BOOLEAN
  ),
  waits AS (
    SELECT c.id, c.account_id, c.contact_id, c.assigned_agent_id, c.team_id,
           LEAST(c.awaiting_reply_since, c.needs_human_since) AS wait_start,
           r.rule, r.first_minutes, r.level_count, r.assigned_scope, r.team_ids, r.skip_tag_ids, r.since
      FROM conversations c
      JOIN rules r ON r.account_id = c.account_id
     WHERE c.status <> 'closed'
       AND (c.awaiting_reply_since IS NOT NULL OR c.needs_human_since IS NOT NULL)
  )
  SELECT w.id,
         w.account_id,
         w.contact_id,
         NULLIF(btrim(ct.name), ''),
         ct.phone,
         w.assigned_agent_id,
         (SELECT NULLIF(btrim(pr.full_name), '')
            FROM profiles pr
           WHERE pr.user_id = w.assigned_agent_id
           LIMIT 1),
         w.team_id,
         t.name,
         w.wait_start,
         wait_alert_last_customer(w.id),
         w.rule,
         st.business_hours,
         st.timezone,
         a.name,
         a.manager_user_id,
         marks.levels
    FROM waits w
    JOIN contacts ct ON ct.id = w.contact_id
    JOIN accounts a ON a.id = w.account_id
    LEFT JOIN account_setup st ON st.account_id = w.account_id
    LEFT JOIN teams t ON t.id = w.team_id
    CROSS JOIN LATERAL (
      SELECT COALESCE(array_agg(DISTINCT wa.level), ARRAY[]::SMALLINT[]) AS levels
        FROM wait_alerts wa
       WHERE wa.conversation_id = w.id
         AND wa.wait_started_at = w.wait_start
         AND wa.level > 0
    ) marks
   WHERE a.status IN ('onboarding', 'active')
     AND w.wait_start < now() - make_interval(mins => w.first_minutes)
     AND w.wait_start > now() - INTERVAL '7 days'
     AND (w.since IS NULL OR w.wait_start >= w.since)
     AND cardinality(marks.levels) < w.level_count
     AND NOT contact_ai_blocked(w.contact_id)
     AND (w.assigned_scope = 'todas'
          OR (w.assigned_scope = 'com_responsavel' AND w.assigned_agent_id IS NOT NULL)
          OR (w.assigned_scope = 'sem_responsavel' AND w.assigned_agent_id IS NULL))
     AND (jsonb_array_length(w.team_ids) = 0
          OR w.team_id::TEXT IN (SELECT jsonb_array_elements_text(w.team_ids)))
     AND NOT EXISTS (
           SELECT 1 FROM contact_tags ctg
            WHERE ctg.contact_id = w.contact_id
              AND ctg.tag_id::TEXT IN (SELECT jsonb_array_elements_text(w.skip_tag_ids)))
   ORDER BY w.wait_start
   LIMIT GREATEST(1, LEAST(COALESCE(p_limit, 300), 1000));
$$;

ALTER FUNCTION public.wait_alert_candidates(INT) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.wait_alert_candidates(INT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.wait_alert_candidates(INT) TO service_role;


-- ------------------------------------------------------------
-- 3. atendimento_tick: the Phase 1 wait, and WhatsApp
-- ------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.atendimento_tick(p_limit INT DEFAULT 200)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  r        RECORD;
  v_next   UUID;
  v_moved  JSONB := '[]'::jsonb;
  v_alerts INT := 0;
  v_contact TEXT;
BEGIN
  -- a) Past the deadline: the customer waits (a message nobody answered,
  --    096, or the AI's handoff, 058), the conversation is owned, in a
  --    setor with a deadline, and was not warned about since this
  --    deadline's clock started (the wait, or the owner getting it,
  --    whichever came later). A contact "IA nunca responde" (097) never
  --    counts.
  FOR r IN
    SELECT c.id, c.account_id, c.contact_id, c.assigned_agent_id, c.team_id,
           t.name AS team_name, t.sla_minutes, t.sla_action,
           LEAST(c.awaiting_reply_since, c.needs_human_since) AS wait_start
      FROM conversations c
      JOIN teams t ON t.id = c.team_id
     WHERE c.status <> 'closed'
       AND c.assigned_agent_id IS NOT NULL
       AND (c.awaiting_reply_since IS NOT NULL OR c.needs_human_since IS NOT NULL)
       AND t.active
       AND t.sla_minutes IS NOT NULL
       -- The deadline's clock: the wait, or the owner getting it if later.
       AND GREATEST(LEAST(c.awaiting_reply_since, c.needs_human_since), c.assigned_at)
           < now() - make_interval(mins => t.sla_minutes)
       AND (c.sla_alerted_at IS NULL
            OR c.sla_alerted_at < GREATEST(LEAST(c.awaiting_reply_since, c.needs_human_since), c.assigned_at))
       AND NOT contact_ai_blocked(c.contact_id)
     ORDER BY LEAST(c.awaiting_reply_since, c.needs_human_since)
     LIMIT p_limit
     FOR UPDATE OF c SKIP LOCKED
  LOOP
    v_next := NULL;
    IF r.sla_action = 'proximo' THEN
      v_next := pick_next_attendant(r.account_id, r.team_id, r.assigned_agent_id);
    END IF;

    IF v_next IS NOT NULL THEN
      PERFORM set_config('harpium.transfer_source', 'prazo', true);
      PERFORM set_config('harpium.transfer_note',
        'Sem resposta em ' || r.sla_minutes || ' min', true);
      PERFORM set_config('harpium.transfer_actor', '', true);
      -- assigned_at restarts with the new owner (076), so the new
      -- owner gets a deadline of their own.
      UPDATE conversations
         SET assigned_agent_id = v_next,
             updated_at = now()
       WHERE id = r.id;
      PERFORM set_config('harpium.transfer_source', '', true);
      PERFORM set_config('harpium.transfer_note', '', true);
      v_moved := v_moved || jsonb_build_array(jsonb_build_object(
        'conversation_id', r.id, 'account_id', r.account_id, 'contact_id', r.contact_id,
        'from_user_id', r.assigned_agent_id, 'to_user_id', v_next, 'team_id', r.team_id,
        'source', 'prazo'));
    ELSE
      SELECT COALESCE(NULLIF(name, ''), phone) INTO v_contact FROM contacts WHERE id = r.contact_id;
      INSERT INTO notifications (account_id, user_id, type, conversation_id, contact_id, title, body)
      SELECT r.account_id, am.user_id, 'conversation_overdue', r.id, r.contact_id,
             'Conversa passou do prazo',
             'A conversa com ' || COALESCE(v_contact, 'um contato') || ' está sem resposta há mais de '
               || r.sla_minutes || ' min · ' || r.team_name
        FROM account_members am
       WHERE am.account_id = r.account_id
         AND (am.role IN ('owner', 'admin') OR am.user_id = r.assigned_agent_id);
      -- The same people on WhatsApp, those with a tested number (098):
      -- a mark of level 0 that the "sem resposta" sender (099) delivers,
      -- grouped with the others of the same number.
      INSERT INTO wait_alerts (account_id, conversation_id, wait_started_at, level,
                               recipient, user_id, phone, whatsapp)
      SELECT r.account_id, r.id, r.wait_start, 0,
             'user:' || am.user_id, am.user_id, maw.phone, 'pending'
        FROM account_members am
        JOIN member_alert_whatsapp maw
          ON maw.account_id = am.account_id
         AND maw.user_id = am.user_id
         AND maw.verified_at IS NOT NULL
        JOIN accounts a ON a.id = am.account_id
       WHERE am.account_id = r.account_id
         AND (am.role IN ('owner', 'admin') OR am.user_id = r.assigned_agent_id)
         AND a.status IN ('onboarding', 'active')
      ON CONFLICT ON CONSTRAINT wait_alerts_once DO NOTHING;
      UPDATE conversations SET sla_alerted_at = now() WHERE id = r.id;
      v_alerts := v_alerts + 1;
    END IF;
  END LOOP;

  -- b) Setor queues: conversations waiting without an owner in a setor
  --    that picks people, now that someone of it may be available.
  FOR r IN
    SELECT c.id, c.account_id, c.contact_id, c.team_id
      FROM conversations c
      JOIN teams t ON t.id = c.team_id
     WHERE c.status <> 'closed'
       AND c.assigned_agent_id IS NULL
       AND t.active
       AND t.mode <> 'fila'
     ORDER BY COALESCE(c.needs_human_since, c.updated_at)
     LIMIT p_limit
     FOR UPDATE OF c SKIP LOCKED
  LOOP
    v_next := pick_next_attendant(r.account_id, r.team_id, NULL);
    CONTINUE WHEN v_next IS NULL;
    PERFORM set_config('harpium.transfer_source', 'rodizio', true);
    PERFORM set_config('harpium.transfer_note', '', true);
    PERFORM set_config('harpium.transfer_actor', '', true);
    UPDATE conversations SET assigned_agent_id = v_next, updated_at = now() WHERE id = r.id;
    PERFORM set_config('harpium.transfer_source', '', true);
    v_moved := v_moved || jsonb_build_array(jsonb_build_object(
      'conversation_id', r.id, 'account_id', r.account_id, 'contact_id', r.contact_id,
      'from_user_id', NULL, 'to_user_id', v_next, 'team_id', r.team_id,
      'source', 'rodizio'));
  END LOOP;

  RETURN jsonb_build_object('alerted', v_alerts, 'moved', v_moved);
END;
$$;

ALTER FUNCTION public.atendimento_tick(INT) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.atendimento_tick(INT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.atendimento_tick(INT) TO service_role;
