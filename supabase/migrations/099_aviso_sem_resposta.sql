-- ============================================================
-- 099_aviso_sem_resposta.sql — warn the team when a customer waits
-- too long without a reply.
--
-- See docs/plano-alerta-sem-resposta.md (Fase 4, §4.1, §5.2, §5.5).
-- Builds on 096 (conversations.awaiting_reply_since), 097 (tags "IA
-- nunca responde") and 098 (the team's WhatsApp numbers, team_alerts).
--
--   1. inbox_settings.wait_alert — the CRM's rule, off by default:
--        {
--          "enabled": true,
--          "levels": [
--            { "minutes": 15, "to": { "kind": "responsavel" } },
--            { "minutes": 60, "to": { "kind": "gestores" } }
--          ],
--          "scope": { "assigned": "todas", "team_ids": [], "skip_tag_ids": [] },
--          "business_hours_only": true,
--          "show_excerpt": true,
--          "since": "2026-12-08T12:00:00Z"
--        }
--      kind: responsavel (whoever has the conversation; nobody = the
--      gestores), gestores (owner and admins), gestor_agencia (the
--      agency's manager of this CRM), pessoas (+ user_ids), numero
--      (+ phone, digits). `since` is when it was turned on (the API
--      sets it): what was already waiting then is not warned, so
--      turning it on does not ring a bell for every old conversation.
--      wait_alert_valid() is the CHECK.
--
--   2. wait_alerts — one mark per conversation, wait, level and
--      recipient, unique: a level warns each person once per wait,
--      however many scheduler passes run at once. The mark also says
--      what happened on WhatsApp (sent, skipped and why), for "why
--      didn't it arrive?".
--
--   3. Notification type 'cliente_esperando' (the bell).
--
--   4. wait_alert_candidates() — open conversations whose wait passed
--      the rule's first level on the clock and still miss a level.
--      The code counts business hours, picks the recipients and sends
--      (src/lib/atendimento/sem-resposta.ts, from /api/automations/cron).
--      Left out: a contact with a tag "IA nunca responde" (supplier,
--      the team's own numbers), what the rule's scope leaves out,
--      waits older than 7 days or than the rule (`since`), and
--      suspended or archived CRMs.
--
--   5. wait_alert_pending() — the marks whose WhatsApp is still to go
--      out, with whether the customer is still waiting.
--
-- Nothing is warned until a CRM turns the rule on. Idempotent — safe
-- to re-run.
-- ============================================================


-- ------------------------------------------------------------
-- 1. The rule
-- ------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.wait_alert_valid(p JSONB)
RETURNS BOOLEAN
LANGUAGE plpgsql
IMMUTABLE
SET search_path = public
AS $$
DECLARE
  v_level JSONB;
  v_prev  NUMERIC := 0;
  v_min   NUMERIC;
  v_kind  TEXT;
  v_scope JSONB;
BEGIN
  IF p IS NULL THEN
    RETURN TRUE;
  END IF;
  IF jsonb_typeof(p) <> 'object'
     OR jsonb_typeof(p -> 'enabled') IS DISTINCT FROM 'boolean'
     OR jsonb_typeof(p -> 'levels') IS DISTINCT FROM 'array'
     OR jsonb_array_length(p -> 'levels') NOT BETWEEN 1 AND 2 THEN
    RETURN FALSE;
  END IF;

  FOR v_level IN SELECT * FROM jsonb_array_elements(p -> 'levels') LOOP
    IF jsonb_typeof(v_level -> 'minutes') IS DISTINCT FROM 'number' THEN
      RETURN FALSE;
    END IF;
    v_min := (v_level ->> 'minutes')::NUMERIC;
    IF v_min <> trunc(v_min) OR v_min < 5 OR v_min > 1440 OR v_min <= v_prev THEN
      RETURN FALSE;
    END IF;
    v_prev := v_min;

    v_kind := v_level -> 'to' ->> 'kind';
    IF v_kind IS NULL
       OR v_kind NOT IN ('responsavel', 'gestores', 'gestor_agencia', 'pessoas', 'numero') THEN
      RETURN FALSE;
    END IF;
    IF v_kind = 'pessoas' AND (
         jsonb_typeof(v_level -> 'to' -> 'user_ids') IS DISTINCT FROM 'array'
         OR jsonb_array_length(v_level -> 'to' -> 'user_ids') NOT BETWEEN 1 AND 20) THEN
      RETURN FALSE;
    END IF;
    IF v_kind = 'numero' AND COALESCE(v_level -> 'to' ->> 'phone', '') !~ '^[1-9][0-9]{9,14}$' THEN
      RETURN FALSE;
    END IF;
  END LOOP;

  v_scope := p -> 'scope';
  IF v_scope IS NOT NULL THEN
    IF jsonb_typeof(v_scope) <> 'object' THEN
      RETURN FALSE;
    END IF;
    IF v_scope ? 'assigned'
       AND COALESCE(v_scope ->> 'assigned', '') NOT IN ('todas', 'com_responsavel', 'sem_responsavel') THEN
      RETURN FALSE;
    END IF;
    IF v_scope ? 'team_ids' AND jsonb_typeof(v_scope -> 'team_ids') <> 'array' THEN
      RETURN FALSE;
    END IF;
    IF v_scope ? 'skip_tag_ids' AND jsonb_typeof(v_scope -> 'skip_tag_ids') <> 'array' THEN
      RETURN FALSE;
    END IF;
  END IF;

  IF p ? 'business_hours_only' AND jsonb_typeof(p -> 'business_hours_only') <> 'boolean' THEN
    RETURN FALSE;
  END IF;
  IF p ? 'show_excerpt' AND jsonb_typeof(p -> 'show_excerpt') <> 'boolean' THEN
    RETURN FALSE;
  END IF;
  -- When it was turned on (set by the server): a bad date fails the cast.
  IF p ? 'since' THEN
    IF jsonb_typeof(p -> 'since') <> 'string' THEN
      RETURN FALSE;
    END IF;
    PERFORM (p ->> 'since')::TIMESTAMPTZ;
  END IF;
  RETURN TRUE;
EXCEPTION WHEN others THEN
  RETURN FALSE;
END;
$$;

ALTER TABLE inbox_settings
  ADD COLUMN IF NOT EXISTS wait_alert JSONB;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conrelid = 'public.inbox_settings'::regclass
       AND conname = 'inbox_settings_wait_alert_valid'
  ) THEN
    ALTER TABLE inbox_settings
      ADD CONSTRAINT inbox_settings_wait_alert_valid CHECK (wait_alert_valid(wait_alert));
  END IF;
END $$;

COMMENT ON COLUMN inbox_settings.wait_alert IS
  'Avisar quando o cliente ficar sem resposta (099). NULL or enabled=false: off.';


-- ------------------------------------------------------------
-- 2. wait_alerts
-- ------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.wait_alerts (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id      UUID NOT NULL REFERENCES public.accounts(id) ON DELETE CASCADE,
  conversation_id UUID NOT NULL REFERENCES public.conversations(id) ON DELETE CASCADE,
  -- The wait this is about: LEAST(awaiting_reply_since, needs_human_since).
  wait_started_at TIMESTAMPTZ NOT NULL,
  level           SMALLINT NOT NULL CHECK (level IN (1, 2)),
  -- 'user:<uuid>' or 'phone:<digits>'.
  recipient       TEXT NOT NULL
                  CHECK (recipient ~ '^(user:[0-9a-f-]{36}|phone:[0-9]{8,15})$'),
  user_id         UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  -- The WhatsApp it goes to, when there is one (a tested number).
  phone           TEXT CHECK (phone IS NULL OR phone ~ '^[0-9]{8,15}$'),
  -- none: bell only. pending: waiting for its WhatsApp (grouped with
  -- others, or after the 10-minute gap). sent / skipped / failed.
  whatsapp        TEXT NOT NULL DEFAULT 'none'
                  CHECK (whatsapp IN ('none', 'pending', 'sent', 'skipped', 'failed')),
  reason          TEXT CHECK (reason IS NULL OR char_length(reason) <= 300),
  team_alert_id   UUID REFERENCES public.team_alerts(id) ON DELETE SET NULL,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  sent_at         TIMESTAMPTZ,
  CONSTRAINT wait_alerts_once UNIQUE (conversation_id, wait_started_at, level, recipient)
);

COMMENT ON TABLE public.wait_alerts IS
  'Avisos de cliente sem resposta (099): one per conversation, wait, level and recipient.';

CREATE INDEX IF NOT EXISTS idx_wait_alerts_pending
  ON public.wait_alerts (account_id, phone)
  WHERE whatsapp = 'pending';
CREATE INDEX IF NOT EXISTS idx_wait_alerts_account_created
  ON public.wait_alerts (account_id, created_at DESC);

ALTER TABLE public.wait_alerts ENABLE ROW LEVEL SECURITY;

-- Admins read their CRM's; the server writes.
DROP POLICY IF EXISTS wait_alerts_select ON public.wait_alerts;
CREATE POLICY wait_alerts_select ON public.wait_alerts FOR SELECT
  USING (is_account_member(account_id, 'admin'));


-- ------------------------------------------------------------
-- 3. Notification type 'cliente_esperando'
-- ------------------------------------------------------------
DO $$
DECLARE
  v_name  TEXT;
  v_def   TEXT;
  v_types TEXT[] := ARRAY[]::TEXT[];
BEGIN
  FOR v_name, v_def IN
    SELECT conname, pg_get_constraintdef(oid)
    FROM pg_constraint
    WHERE conrelid = 'public.notifications'::regclass
      AND contype = 'c'
      AND pg_get_constraintdef(oid) ILIKE '%conversation_assigned%'
  LOOP
    v_types := v_types || ARRAY(
      SELECT m[1] FROM regexp_matches(v_def, '''([a-z_]+)''', 'g') AS m
    );
    EXECUTE format('ALTER TABLE public.notifications DROP CONSTRAINT %I', v_name);
  END LOOP;

  v_types := v_types || ARRAY['conversation_assigned', 'cliente_esperando'];

  EXECUTE format(
    'ALTER TABLE public.notifications ADD CONSTRAINT notifications_type_check CHECK (type IN (%s))',
    (SELECT string_agg(quote_literal(t), ', ' ORDER BY t)
     FROM (SELECT DISTINCT unnest(v_types) AS t) AS distinct_types)
  );
END $$;


-- ------------------------------------------------------------
-- 4. wait_alert_candidates
-- ------------------------------------------------------------
-- The customer's last message as the notice shows it: its text, an
-- audio's transcript (095), or what it was ("(áudio)").
CREATE OR REPLACE FUNCTION public.wait_alert_last_customer(p_conversation UUID)
RETURNS TEXT
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT COALESCE(
           NULLIF(btrim(m.content_text), ''),
           NULLIF(btrim(m.transcript), ''),
           CASE m.content_type
             WHEN 'audio' THEN '(áudio)'
             WHEN 'image' THEN '(imagem)'
             WHEN 'video' THEN '(vídeo)'
             WHEN 'document' THEN '(documento)'
             WHEN 'location' THEN '(localização)'
           END)
    FROM messages m
   WHERE m.conversation_id = p_conversation
     AND m.sender_type = 'customer'
   ORDER BY m.created_at DESC
   LIMIT 1;
$$;

ALTER FUNCTION public.wait_alert_last_customer(UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.wait_alert_last_customer(UUID) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.wait_alert_last_customer(UUID) TO service_role;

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
-- 5. wait_alert_pending
-- ------------------------------------------------------------
-- The marks whose WhatsApp has not gone out yet (grouped with others,
-- or waiting for the 10-minute gap), with what the message needs and
-- whether it still makes sense: the same wait, the rule still on.
-- Ordered so one number's marks come together.
CREATE OR REPLACE FUNCTION public.wait_alert_pending(p_limit INT DEFAULT 300)
RETURNS TABLE (
  id                 UUID,
  account_id         UUID,
  conversation_id    UUID,
  wait_started_at    TIMESTAMPTZ,
  level              SMALLINT,
  user_id            UUID,
  phone              TEXT,
  created_at         TIMESTAMPTZ,
  still_waiting      BOOLEAN,
  rule_on            BOOLEAN,
  show_excerpt       BOOLEAN,
  contact_name       TEXT,
  contact_phone      TEXT,
  assigned_name      TEXT,
  team_name          TEXT,
  last_customer_text TEXT,
  crm_name           TEXT
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT wa.id,
         wa.account_id,
         wa.conversation_id,
         wa.wait_started_at,
         wa.level,
         wa.user_id,
         wa.phone,
         wa.created_at,
         COALESCE(c.status <> 'closed'
                  AND LEAST(c.awaiting_reply_since, c.needs_human_since) = wa.wait_started_at, FALSE),
         COALESCE((s.wait_alert ->> 'enabled')::BOOLEAN, FALSE),
         COALESCE((s.wait_alert ->> 'show_excerpt')::BOOLEAN, TRUE),
         NULLIF(btrim(ct.name), ''),
         ct.phone,
         (SELECT NULLIF(btrim(pr.full_name), '')
            FROM profiles pr
           WHERE pr.user_id = c.assigned_agent_id
           LIMIT 1),
         t.name,
         wait_alert_last_customer(c.id),
         a.name
    FROM wait_alerts wa
    JOIN conversations c ON c.id = wa.conversation_id
    JOIN contacts ct ON ct.id = c.contact_id
    JOIN accounts a ON a.id = wa.account_id
    LEFT JOIN inbox_settings s ON s.account_id = wa.account_id
    LEFT JOIN teams t ON t.id = c.team_id
   WHERE wa.whatsapp = 'pending'
   ORDER BY wa.account_id, wa.phone, wa.created_at
   LIMIT GREATEST(1, LEAST(COALESCE(p_limit, 300), 1000));
$$;

ALTER FUNCTION public.wait_alert_pending(INT) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.wait_alert_pending(INT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.wait_alert_pending(INT) TO service_role;
