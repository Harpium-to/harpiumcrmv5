-- ============================================================
-- 095_dia_a_dia.sql — lote C of docs/plano-crm-dia-a-dia.md
--
-- C1 — "Meu dia" e tarefas
--   1. contact_tasks.deal_id / conversation_id: a task can belong to a
--      deal or a conversation besides its contact, so it shows on the
--      deal card and in the conversation's panel. Both must be in the
--      task's own CRM (trigger), and both go NULL with what they point
--      to.
--   2. idx_contact_tasks_account_open: the Tarefas list (every open
--      task of the CRM, soonest first).
--   3. meu_dia_followups(): the person's conversations where the team
--      wrote last and the customer went quiet — "follow-ups sugeridos".
--      SECURITY INVOKER: it reads through the caller's RLS.
--
-- C5 — Funil
--   4. pipeline_stages.stale_after_days: how many days a deal may sit
--      in the stage before its card (and Meu dia) calls it stuck. NULL
--      is the app's default (7). The entry date is deals.stage_changed_at
--      (093).
--   5. deals.lost_reason: why it was lost, asked when it is marked
--      lost, and counted in a report.
--
-- C2 — Caixa de entrada mais rápida
--   6. conversation_user_state: each person's snooze, pin and "marcar
--      como não lida" of a conversation (own rows only). A customer
--      message ends every snooze on it (trigger on messages).
--   7. contact_notes.mentions: the conversation's "Nota interna" is a
--      contact note; naming a colleague with @ notifies them.
--   8. notifications.type gains 'snooze_ended' and 'mention'.
--   9. emit_snooze_returns(): the scheduler tells the person when a
--      snooze runs out (once per snooze).
--  10. Realtime for conversation_user_state and contact_notes.
--
-- C6 — Contatos
--  11. contact_segments: a filter of the Contacts screen saved with a
--      name, shared by the CRM's team.
--  12. filter_contacts(): the Contacts list filtered by origin,
--      temperature, who answers the conversation, "sem conversa há X
--      dias", tags and search — paged and counted in one query (like
--      025). SECURITY INVOKER.
--  13. contact_sources(): the origins in use, for the filter's list.
--  14. find_duplicate_contacts(): groups of contacts that look like the
--      same person (same email, same phone ending, same full name).
--  15. merge_contacts(keep, drop): one contact absorbs the other —
--      everything that points to the dropped one (found in the catalog,
--      so tables added later are covered too) moves to the kept one;
--      two conversations become one; empty fields are filled in; a note
--      records what was merged.
--
-- C7 — Mais inteligente
--  16. messages.transcript: a received audio as text, written by
--      "Transcrever" or, when the CRM turns it on
--      (ai_configs.auto_transcribe), by the scheduler. Its cost is an
--      ai_usage_log row of source 'transcription' (the Custos screen),
--      priced from ai_model_prices (gpt-4o-mini-transcribe).
--      pending_auto_transcriptions(): the scheduler's list.
--
-- Safe to apply before the code (nothing reads it yet) and idempotent.
-- ============================================================

-- ------------------------------------------------------------
-- 1. Tasks linked to a deal or a conversation
-- ------------------------------------------------------------
ALTER TABLE public.contact_tasks
  ADD COLUMN IF NOT EXISTS deal_id UUID REFERENCES public.deals(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS conversation_id UUID REFERENCES public.conversations(id) ON DELETE SET NULL;

COMMENT ON COLUMN public.contact_tasks.deal_id IS
  'The deal this task moves forward (095). Shown on the deal card.';
COMMENT ON COLUMN public.contact_tasks.conversation_id IS
  'The conversation it came from (095), e.g. "Lembrar amanhã".';

CREATE INDEX IF NOT EXISTS idx_contact_tasks_deal
  ON public.contact_tasks (deal_id)
  WHERE deal_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_contact_tasks_conversation
  ON public.contact_tasks (conversation_id)
  WHERE conversation_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_contact_tasks_account_open
  ON public.contact_tasks (account_id, due_at)
  WHERE done_at IS NULL;

-- A link to another CRM's deal or conversation is refused: RLS only
-- checks the task's own account_id.
CREATE OR REPLACE FUNCTION public.contact_tasks_check_links()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NEW.deal_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM deals d WHERE d.id = NEW.deal_id AND d.account_id = NEW.account_id
  ) THEN
    RAISE EXCEPTION 'contact_tasks: deal % is not in this CRM', NEW.deal_id
      USING ERRCODE = '23503';
  END IF;
  IF NEW.conversation_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM conversations c WHERE c.id = NEW.conversation_id AND c.account_id = NEW.account_id
  ) THEN
    RAISE EXCEPTION 'contact_tasks: conversation % is not in this CRM', NEW.conversation_id
      USING ERRCODE = '23503';
  END IF;
  RETURN NEW;
END;
$$;

ALTER FUNCTION public.contact_tasks_check_links() OWNER TO postgres;
REVOKE EXECUTE ON FUNCTION public.contact_tasks_check_links() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS contact_tasks_check_links ON public.contact_tasks;
CREATE TRIGGER contact_tasks_check_links
  BEFORE INSERT OR UPDATE OF deal_id, conversation_id, account_id ON public.contact_tasks
  FOR EACH ROW EXECUTE FUNCTION public.contact_tasks_check_links();

-- ------------------------------------------------------------
-- 3. Follow-ups sugeridos
--
-- Open conversations of the caller (assigned to them) where the last
-- message is the team's, older than p_min_hours and younger than 30
-- days, in a conversation the customer has written in. Left out: a
-- contact who opted out, and a conversation that already has an open
-- task (someone already plans to come back to it).
-- ------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.meu_dia_followups(
  p_account   UUID,
  p_min_hours INTEGER DEFAULT 48,
  p_limit     INTEGER DEFAULT 10
)
RETURNS TABLE (
  conversation_id UUID,
  contact_id      UUID,
  last_ours_at    TIMESTAMPTZ,
  last_text       TEXT
)
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = public
AS $$
  SELECT c.id, c.contact_id, lm.created_at, lm.content_text
    FROM conversations c
    CROSS JOIN LATERAL (
      SELECT m.sender_type, m.created_at, m.content_text
        FROM messages m
       WHERE m.conversation_id = c.id
       ORDER BY m.created_at DESC, m.id DESC
       LIMIT 1
    ) lm
   WHERE c.account_id = p_account
     AND c.assigned_agent_id = auth.uid()
     AND c.status IN ('open', 'pending')
     AND lm.sender_type <> 'customer'
     AND lm.created_at <= now() - make_interval(hours => GREATEST(COALESCE(p_min_hours, 48), 1))
     AND lm.created_at >= now() - interval '30 days'
     AND EXISTS (
       SELECT 1 FROM messages mc
        WHERE mc.conversation_id = c.id AND mc.sender_type = 'customer'
     )
     AND NOT EXISTS (
       SELECT 1 FROM contacts ct
        WHERE ct.id = c.contact_id AND ct.opted_out_at IS NOT NULL
     )
     AND NOT EXISTS (
       SELECT 1 FROM contact_tasks t
        WHERE t.conversation_id = c.id AND t.done_at IS NULL
     )
   ORDER BY lm.created_at
   LIMIT GREATEST(1, LEAST(COALESCE(p_limit, 10), 50));
$$;

REVOKE EXECUTE ON FUNCTION public.meu_dia_followups(UUID, INTEGER, INTEGER) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.meu_dia_followups(UUID, INTEGER, INTEGER) TO authenticated;

-- ------------------------------------------------------------
-- 4. How long a deal may sit in a stage
-- ------------------------------------------------------------
ALTER TABLE public.pipeline_stages
  ADD COLUMN IF NOT EXISTS stale_after_days INTEGER;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conrelid = 'public.pipeline_stages'::regclass
       AND conname = 'pipeline_stages_stale_after_days_check'
  ) THEN
    ALTER TABLE public.pipeline_stages
      ADD CONSTRAINT pipeline_stages_stale_after_days_check
      CHECK (stale_after_days IS NULL OR stale_after_days BETWEEN 1 AND 365);
  END IF;
END $$;

COMMENT ON COLUMN public.pipeline_stages.stale_after_days IS
  'Days a deal may stay in this stage before it reads as stuck (095). NULL: the app default.';

-- ------------------------------------------------------------
-- 5. Why a deal was lost
-- ------------------------------------------------------------
ALTER TABLE public.deals
  ADD COLUMN IF NOT EXISTS lost_reason TEXT;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conrelid = 'public.deals'::regclass
       AND conname = 'deals_lost_reason_check'
  ) THEN
    ALTER TABLE public.deals
      ADD CONSTRAINT deals_lost_reason_check
      CHECK (lost_reason IS NULL OR char_length(btrim(lost_reason)) BETWEEN 1 AND 200);
  END IF;
END $$;

COMMENT ON COLUMN public.deals.lost_reason IS
  'Why it was lost (095), asked when the deal is marked lost.';

-- ============================================================
-- C2 — Caixa de entrada mais rápida
-- ============================================================

-- ------------------------------------------------------------
-- 6. Each person's own state of a conversation: snoozed, pinned,
--    marked unread. Personal — pinning a conversation does not pin it
--    for the colleague who also sees it.
-- ------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.conversation_user_state (
  conversation_id    UUID NOT NULL REFERENCES public.conversations(id) ON DELETE CASCADE,
  user_id            UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  -- Taken from the conversation by the trigger below, never trusted
  -- from the client.
  account_id         UUID NOT NULL REFERENCES public.accounts(id) ON DELETE CASCADE,
  -- Hidden from the list until then, or until the customer writes.
  snoozed_until      TIMESTAMPTZ,
  -- When emit_snooze_returns() told the person it came back.
  snooze_notified_at TIMESTAMPTZ,
  pinned_at          TIMESTAMPTZ,
  -- "Marcar como não lida": shown as unread until the person opens it.
  marked_unread_at   TIMESTAMPTZ,
  updated_at         TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (conversation_id, user_id)
);

CREATE INDEX IF NOT EXISTS idx_conversation_user_state_user
  ON public.conversation_user_state (user_id, account_id);

-- What emit_snooze_returns() scans.
CREATE INDEX IF NOT EXISTS idx_conversation_user_state_snooze_due
  ON public.conversation_user_state (snoozed_until)
  WHERE snoozed_until IS NOT NULL AND snooze_notified_at IS NULL;

CREATE OR REPLACE FUNCTION public.conversation_user_state_touch()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  SELECT c.account_id INTO NEW.account_id
    FROM conversations c WHERE c.id = NEW.conversation_id;
  IF NEW.account_id IS NULL THEN
    RAISE EXCEPTION 'conversation not found' USING ERRCODE = '23503';
  END IF;
  NEW.updated_at := NOW();
  -- A new snooze is a new promise to come back: it notifies again.
  IF TG_OP = 'INSERT' OR NEW.snoozed_until IS DISTINCT FROM OLD.snoozed_until THEN
    NEW.snooze_notified_at := NULL;
  END IF;
  RETURN NEW;
END;
$$;

ALTER FUNCTION public.conversation_user_state_touch() OWNER TO postgres;

DROP TRIGGER IF EXISTS conversation_user_state_touch ON public.conversation_user_state;
CREATE TRIGGER conversation_user_state_touch
  BEFORE INSERT OR UPDATE ON public.conversation_user_state
  FOR EACH ROW EXECUTE FUNCTION public.conversation_user_state_touch();

ALTER TABLE public.conversation_user_state ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS conversation_user_state_select ON public.conversation_user_state;
DROP POLICY IF EXISTS conversation_user_state_insert ON public.conversation_user_state;
DROP POLICY IF EXISTS conversation_user_state_update ON public.conversation_user_state;
DROP POLICY IF EXISTS conversation_user_state_delete ON public.conversation_user_state;

CREATE POLICY conversation_user_state_select ON public.conversation_user_state FOR SELECT
  USING (user_id = auth.uid() AND is_account_member(account_id));
CREATE POLICY conversation_user_state_insert ON public.conversation_user_state FOR INSERT
  WITH CHECK (user_id = auth.uid() AND is_account_member(account_id));
CREATE POLICY conversation_user_state_update ON public.conversation_user_state FOR UPDATE
  USING (user_id = auth.uid() AND is_account_member(account_id))
  WITH CHECK (user_id = auth.uid() AND is_account_member(account_id));
CREATE POLICY conversation_user_state_delete ON public.conversation_user_state FOR DELETE
  USING (user_id = auth.uid() AND is_account_member(account_id));

COMMENT ON TABLE public.conversation_user_state IS
  'Per person: snoozed, pinned, marked unread (095). Only the person sees their own rows.';

-- The customer writing again ends every snooze on that conversation:
-- it is back in the list with its unread count, and the message alert
-- (C3) does the telling.
CREATE OR REPLACE FUNCTION public.conversation_user_state_wake()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  UPDATE conversation_user_state
     SET snoozed_until = NULL
   WHERE conversation_id = NEW.conversation_id
     AND snoozed_until IS NOT NULL;
  RETURN NULL;
END;
$$;

ALTER FUNCTION public.conversation_user_state_wake() OWNER TO postgres;

DROP TRIGGER IF EXISTS conversation_user_state_wake ON public.messages;
CREATE TRIGGER conversation_user_state_wake
  AFTER INSERT ON public.messages
  FOR EACH ROW
  WHEN (NEW.sender_type = 'customer')
  EXECUTE FUNCTION public.conversation_user_state_wake();

-- ------------------------------------------------------------
-- 7. Internal notes mention a colleague
--    The conversation's "Nota interna" is a contact note (one
--    conversation per contact in a CRM), so it also shows in the
--    contact's notes. Naming someone in it notifies them.
-- ------------------------------------------------------------
ALTER TABLE public.contact_notes
  ADD COLUMN IF NOT EXISTS mentions UUID[] NOT NULL DEFAULT '{}';

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conrelid = 'public.contact_notes'::regclass
       AND conname = 'contact_notes_mentions_check'
  ) THEN
    ALTER TABLE public.contact_notes
      ADD CONSTRAINT contact_notes_mentions_check
      CHECK (cardinality(mentions) <= 20);
  END IF;
END $$;

COMMENT ON COLUMN public.contact_notes.mentions IS
  'Colleagues named with @ (095); each gets a "mention" notification.';

CREATE OR REPLACE FUNCTION public.contact_notes_notify_mentions()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_actor UUID := COALESCE(auth.uid(), NEW.user_id);
  v_name  TEXT;
BEGIN
  SELECT NULLIF(btrim(p.full_name), '') INTO v_name
    FROM profiles p WHERE p.user_id = v_actor LIMIT 1;

  INSERT INTO notifications (account_id, user_id, type, conversation_id, contact_id, actor_user_id, title, body)
  SELECT NEW.account_id,
         m.user_id,
         'mention',
         (SELECT c.id FROM conversations c
           WHERE c.account_id = NEW.account_id AND c.contact_id = NEW.contact_id
           LIMIT 1),
         NEW.contact_id,
         v_actor,
         COALESCE(v_name, 'Alguém da equipe') || ' mencionou você',
         left(NEW.note_text, 200)
    FROM account_members m
   WHERE m.account_id = NEW.account_id
     AND m.user_id = ANY (NEW.mentions)
     AND m.user_id IS DISTINCT FROM v_actor;
  RETURN NULL;
END;
$$;

ALTER FUNCTION public.contact_notes_notify_mentions() OWNER TO postgres;

DROP TRIGGER IF EXISTS contact_notes_notify_mentions ON public.contact_notes;
CREATE TRIGGER contact_notes_notify_mentions
  AFTER INSERT ON public.contact_notes
  FOR EACH ROW
  WHEN (cardinality(NEW.mentions) > 0)
  EXECUTE FUNCTION public.contact_notes_notify_mentions();

-- ------------------------------------------------------------
-- 8. notifications.type gains 'snooze_ended' and 'mention'
--    (rebuilt from what the constraint holds today — see 060).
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

  v_types := v_types || ARRAY['conversation_assigned', 'snooze_ended', 'mention'];

  EXECUTE format(
    'ALTER TABLE public.notifications ADD CONSTRAINT notifications_type_check CHECK (type IN (%s))',
    (SELECT string_agg(quote_literal(t), ', ' ORDER BY t)
     FROM (SELECT DISTINCT unnest(v_types) AS t) AS distinct_types)
  );
END $$;

-- ------------------------------------------------------------
-- 9. A snooze that ran out: one notification to the person, if the
--    conversation is still open and they are still on the team.
--    Stamped in the same statement that picks it, so two overlapping
--    scheduler runs cannot tell twice. Called by /api/automations/cron.
-- ------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.emit_snooze_returns(p_limit INT DEFAULT 200)
RETURNS INT
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_count INT;
BEGIN
  WITH due AS (
    SELECT s.conversation_id, s.user_id
      FROM conversation_user_state s
     WHERE s.snoozed_until IS NOT NULL
       AND s.snooze_notified_at IS NULL
       AND s.snoozed_until <= NOW()
     ORDER BY s.snoozed_until
     LIMIT GREATEST(COALESCE(p_limit, 200), 1)
     FOR UPDATE SKIP LOCKED
  ),
  claimed AS (
    UPDATE conversation_user_state s
       SET snooze_notified_at = NOW()
      FROM due
     WHERE s.conversation_id = due.conversation_id
       AND s.user_id = due.user_id
    RETURNING s.account_id, s.conversation_id, s.user_id
  ),
  sent AS (
    INSERT INTO notifications (account_id, user_id, type, conversation_id, contact_id, title, body)
    SELECT cl.account_id,
           cl.user_id,
           'snooze_ended',
           cl.conversation_id,
           cv.contact_id,
           'Voltou: ' || COALESCE(NULLIF(btrim(ct.name), ''), ct.phone, 'conversa'),
           'A conversa que você adiou voltou para a caixa de entrada.'
      FROM claimed cl
      JOIN conversations cv ON cv.id = cl.conversation_id
      LEFT JOIN contacts ct ON ct.id = cv.contact_id
     WHERE cv.status <> 'closed'
       AND EXISTS (
         SELECT 1 FROM account_members m
          WHERE m.account_id = cl.account_id AND m.user_id = cl.user_id
       )
    RETURNING 1
  )
  SELECT count(*) INTO v_count FROM sent;
  RETURN v_count;
END;
$$;

ALTER FUNCTION public.emit_snooze_returns(INT) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.emit_snooze_returns(INT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.emit_snooze_returns(INT) TO service_role;

-- ------------------------------------------------------------
-- 10. Realtime: the list follows snoozes and pins made in another tab;
--     a note written by a colleague shows in the open conversation.
-- ------------------------------------------------------------
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_publication WHERE pubname = 'supabase_realtime') THEN
    IF NOT EXISTS (
      SELECT 1 FROM pg_publication_tables
       WHERE pubname = 'supabase_realtime' AND schemaname = 'public'
         AND tablename = 'conversation_user_state'
    ) THEN
      ALTER PUBLICATION supabase_realtime ADD TABLE public.conversation_user_state;
    END IF;
    IF NOT EXISTS (
      SELECT 1 FROM pg_publication_tables
       WHERE pubname = 'supabase_realtime' AND schemaname = 'public'
         AND tablename = 'contact_notes'
    ) THEN
      ALTER PUBLICATION supabase_realtime ADD TABLE public.contact_notes;
    END IF;
  END IF;
END $$;

-- ------------------------------------------------------------
-- 11. Saved segments of the Contacts screen
-- ------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.contact_segments (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id  UUID NOT NULL REFERENCES public.accounts(id) ON DELETE CASCADE,
  name        TEXT NOT NULL CHECK (char_length(btrim(name)) BETWEEN 1 AND 60),
  -- {search, tagIds, source, temperature, owner, quietDays}: what the
  -- screen's filters hold. "owner": "mine" means whoever opens it.
  filters     JSONB NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(filters) = 'object'),
  created_by  UUID REFERENCES auth.users(id) ON DELETE SET NULL DEFAULT auth.uid(),
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_contact_segments_account_name
  ON public.contact_segments (account_id, lower(btrim(name)));

ALTER TABLE public.contact_segments ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS contact_segments_select ON public.contact_segments;
DROP POLICY IF EXISTS contact_segments_insert ON public.contact_segments;
DROP POLICY IF EXISTS contact_segments_update ON public.contact_segments;
DROP POLICY IF EXISTS contact_segments_delete ON public.contact_segments;

CREATE POLICY contact_segments_select ON public.contact_segments FOR SELECT
  USING (is_account_member(account_id));
CREATE POLICY contact_segments_insert ON public.contact_segments FOR INSERT
  WITH CHECK (is_account_member(account_id, 'agent'));
CREATE POLICY contact_segments_update ON public.contact_segments FOR UPDATE
  USING (is_account_member(account_id, 'agent'))
  WITH CHECK (is_account_member(account_id, 'agent'));
CREATE POLICY contact_segments_delete ON public.contact_segments FOR DELETE
  USING (is_account_member(account_id, 'agent'));

COMMENT ON TABLE public.contact_segments IS
  'A Contacts filter saved with a name (095), shared by the CRM''s team.';

-- ------------------------------------------------------------
-- 12. The Contacts list with every filter, paged and counted
-- ------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.filter_contacts(
  p_search      TEXT    DEFAULT NULL,
  p_tag_ids     UUID[]  DEFAULT NULL,
  -- '' = contacts with no origin.
  p_source      TEXT    DEFAULT NULL,
  p_temperature TEXT    DEFAULT NULL,
  -- NULL: anyone. 'none': nobody answers the conversation (or there is
  -- none). Otherwise a user id.
  p_owner       TEXT    DEFAULT NULL,
  -- No message for at least this many days (counted from the contact's
  -- creation when there never was a conversation).
  p_quiet_days  INT     DEFAULT NULL,
  p_limit       INT     DEFAULT 25,
  p_offset      INT     DEFAULT 0
)
RETURNS TABLE (contact contacts, total_count BIGINT)
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = public
AS $$
  WITH matched AS (
    SELECT c.id, c.created_at
    FROM contacts c
    -- One conversation per (account, contact) — 036.
    LEFT JOIN conversations cv
      ON cv.contact_id = c.id AND cv.account_id = c.account_id
    WHERE (
        p_search IS NULL
        OR c.name ILIKE '%' || p_search || '%'
        OR c.phone ILIKE '%' || p_search || '%'
        OR c.email ILIKE '%' || p_search || '%'
      )
      AND (
        p_tag_ids IS NULL OR cardinality(p_tag_ids) = 0
        OR EXISTS (
          SELECT 1 FROM contact_tags ct
           WHERE ct.contact_id = c.id AND ct.tag_id = ANY (p_tag_ids)
        )
      )
      AND (
        p_source IS NULL
        OR (p_source = '' AND NULLIF(btrim(c.source), '') IS NULL)
        OR c.source = p_source
      )
      AND (p_temperature IS NULL OR c.temperature = p_temperature)
      AND (
        p_owner IS NULL
        OR (p_owner = 'none' AND cv.assigned_agent_id IS NULL)
        OR cv.assigned_agent_id::text = p_owner
      )
      AND (
        p_quiet_days IS NULL
        OR COALESCE(cv.last_message_at, c.created_at)
           < NOW() - make_interval(days => GREATEST(p_quiet_days, 0))
      )
  ),
  page AS (
    SELECT id, count(*) OVER () AS total_count
    FROM matched
    ORDER BY created_at DESC, id
    LIMIT LEAST(GREATEST(p_limit, 1), 1000) OFFSET GREATEST(p_offset, 0)
  )
  SELECT c AS contact, page.total_count
  FROM page
  JOIN contacts c ON c.id = page.id
  ORDER BY c.created_at DESC, c.id;
$$;

ALTER FUNCTION public.filter_contacts(TEXT, UUID[], TEXT, TEXT, TEXT, INT, INT, INT) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.filter_contacts(TEXT, UUID[], TEXT, TEXT, TEXT, INT, INT, INT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.filter_contacts(TEXT, UUID[], TEXT, TEXT, TEXT, INT, INT, INT) TO authenticated;

-- ------------------------------------------------------------
-- 13. The origins in use, most common first
-- ------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.contact_sources()
RETURNS TABLE (source TEXT, total BIGINT)
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = public
AS $$
  SELECT btrim(c.source) AS source, count(*) AS total
    FROM contacts c
   WHERE NULLIF(btrim(c.source), '') IS NOT NULL
   GROUP BY btrim(c.source)
   ORDER BY count(*) DESC, btrim(c.source)
   LIMIT 100;
$$;

ALTER FUNCTION public.contact_sources() OWNER TO postgres;
REVOKE ALL ON FUNCTION public.contact_sources() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.contact_sources() TO authenticated;

-- ------------------------------------------------------------
-- 14. Contacts that look like the same person
--
-- The phone is already unique per CRM (022), so a duplicate is the
-- same number written another way (with or without 55, with or without
-- the 9) — the last 8 digits match — or the same email, or the same
-- full name (two words at least). The person decides; nothing merges
-- by itself.
-- ------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.find_duplicate_contacts(p_limit INT DEFAULT 50)
RETURNS TABLE (reason TEXT, contact_ids UUID[])
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = public
AS $$
  WITH base AS (
    SELECT c.id, c.created_at,
           NULLIF(lower(btrim(c.email)), '') AS email_key,
           CASE WHEN length(c.phone_normalized) BETWEEN 10 AND 13
                THEN right(c.phone_normalized, 8) END AS phone_key,
           CASE WHEN btrim(c.name) ~ '\S+\s+\S+'
                THEN lower(regexp_replace(btrim(c.name), '\s+', ' ', 'g')) END AS name_key
      FROM contacts c
  ),
  groups AS (
    SELECT 'phone' AS reason, array_agg(id ORDER BY created_at, id) AS ids, max(created_at) AS newest
      FROM base WHERE phone_key IS NOT NULL GROUP BY phone_key HAVING count(*) > 1
    UNION ALL
    SELECT 'email', array_agg(id ORDER BY created_at, id), max(created_at)
      FROM base WHERE email_key IS NOT NULL GROUP BY email_key HAVING count(*) > 1
    UNION ALL
    SELECT 'name', array_agg(id ORDER BY created_at, id), max(created_at)
      FROM base WHERE name_key IS NOT NULL GROUP BY name_key HAVING count(*) > 1
  ),
  -- The same set found twice (same phone and same name) shows once,
  -- under the strongest reason.
  ranked AS (
    SELECT reason, ids, newest,
           row_number() OVER (
             PARTITION BY ids
             ORDER BY CASE reason WHEN 'phone' THEN 0 WHEN 'email' THEN 1 ELSE 2 END
           ) AS rn
      FROM groups
     WHERE cardinality(ids) <= 10
  )
  SELECT reason, ids
    FROM ranked
   WHERE rn = 1
   ORDER BY newest DESC
   LIMIT LEAST(GREATEST(p_limit, 1), 200);
$$;

ALTER FUNCTION public.find_duplicate_contacts(INT) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.find_duplicate_contacts(INT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.find_duplicate_contacts(INT) TO authenticated;

-- ------------------------------------------------------------
-- 15. Merge two contacts
-- ------------------------------------------------------------

-- Every row that points to p_table's row p_drop (through a one-column
-- foreign key, found in the catalog) is moved to p_keep. A row that
-- would break a unique rule — the kept one already has that tag, that
-- field value, that person's pin — is left behind, so the foreign
-- key's own ON DELETE decides (gone with the dropped row, or NULL);
-- with no ON DELETE action it is deleted, the kept one's copy wins.
CREATE OR REPLACE FUNCTION public.merge_repoint_references(
  p_table REGCLASS,
  p_keep  UUID,
  p_drop  UUID
)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  fk     RECORD;
  v_ctid TID;
  v_rows TID[];
BEGIN
  FOR fk IN
    SELECT con.conrelid::regclass AS tbl, att.attname AS col, con.confdeltype AS on_delete
      FROM pg_constraint con
      JOIN pg_attribute att
        ON att.attrelid = con.conrelid AND att.attnum = con.conkey[1]
     WHERE con.contype = 'f'
       AND con.confrelid = p_table
       AND cardinality(con.conkey) = 1
  LOOP
    BEGIN
      EXECUTE format('UPDATE %s SET %I = $1 WHERE %I = $2', fk.tbl, fk.col, fk.col)
        USING p_keep, p_drop;
    EXCEPTION WHEN unique_violation THEN
      -- One row at a time, to keep what can move.
      EXECUTE format('SELECT array_agg(ctid) FROM %s WHERE %I = $1', fk.tbl, fk.col)
        INTO v_rows USING p_drop;
      FOREACH v_ctid IN ARRAY COALESCE(v_rows, '{}'::tid[]) LOOP
        BEGIN
          EXECUTE format('UPDATE %s SET %I = $1 WHERE ctid = $2', fk.tbl, fk.col)
            USING p_keep, v_ctid;
        EXCEPTION WHEN unique_violation THEN
          IF fk.on_delete IN ('a', 'r') THEN
            EXECUTE format('DELETE FROM %s WHERE ctid = $1', fk.tbl) USING v_ctid;
          END IF;
        END;
      END LOOP;
    END;
  END LOOP;
END;
$$;

ALTER FUNCTION public.merge_repoint_references(REGCLASS, UUID, UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.merge_repoint_references(REGCLASS, UUID, UUID) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.merge_contacts(p_keep UUID, p_drop UUID)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_keep       contacts%ROWTYPE;
  v_drop       contacts%ROWTYPE;
  v_conv_keep  conversations%ROWTYPE;
  v_conv_drop  conversations%ROWTYPE;
  v_merged_conv BOOLEAN := false;
  v_last       RECORD;
  v_uid        UUID := auth.uid();
  v_rank       JSONB := '{"cold":0,"warm":1,"hot":2}'::jsonb;
  v_note       TEXT;
BEGIN
  IF p_keep IS NULL OR p_drop IS NULL OR p_keep = p_drop THEN
    RAISE EXCEPTION 'Escolha dois contatos diferentes.' USING ERRCODE = '22023';
  END IF;

  -- Locked in a fixed order, so two merges of the same pair wait.
  PERFORM 1 FROM contacts WHERE id IN (p_keep, p_drop) ORDER BY id FOR UPDATE;
  SELECT * INTO v_keep FROM contacts WHERE id = p_keep;
  SELECT * INTO v_drop FROM contacts WHERE id = p_drop;

  IF v_keep.id IS NULL OR v_drop.id IS NULL OR v_keep.account_id IS DISTINCT FROM v_drop.account_id
     OR NOT is_account_member(v_keep.account_id, 'agent') THEN
    RAISE EXCEPTION 'Contato não encontrado.' USING ERRCODE = '42501';
  END IF;

  -- Two conversations become one: the dropped one's messages, notes,
  -- tasks… move into the kept one, which keeps its own status and who
  -- answers it.
  SELECT * INTO v_conv_keep FROM conversations
   WHERE account_id = v_keep.account_id AND contact_id = p_keep;
  SELECT * INTO v_conv_drop FROM conversations
   WHERE account_id = v_keep.account_id AND contact_id = p_drop;

  IF v_conv_keep.id IS NOT NULL AND v_conv_drop.id IS NOT NULL THEN
    PERFORM merge_repoint_references('public.conversations'::regclass, v_conv_keep.id, v_conv_drop.id);

    SELECT content_text, created_at INTO v_last
      FROM messages WHERE conversation_id = v_conv_keep.id
     ORDER BY created_at DESC LIMIT 1;

    UPDATE conversations
       SET unread_count      = COALESCE(v_conv_keep.unread_count, 0) + COALESCE(v_conv_drop.unread_count, 0),
           last_message_text = COALESCE(v_last.content_text, last_message_text),
           last_message_at   = GREATEST(last_message_at, v_conv_drop.last_message_at, v_last.created_at)
     WHERE id = v_conv_keep.id;

    DELETE FROM conversations WHERE id = v_conv_drop.id;
    v_merged_conv := true;
  END IF;

  -- Everything else that points to the dropped contact.
  PERFORM merge_repoint_references('public.contacts'::regclass, p_keep, p_drop);

  DELETE FROM contacts WHERE id = p_drop;

  -- The kept contact's empty fields take the dropped one's (after the
  -- delete: the Instagram id is unique per CRM).
  UPDATE contacts SET
    name           = COALESCE(NULLIF(btrim(name), ''), v_drop.name),
    email          = COALESCE(NULLIF(btrim(email), ''), v_drop.email),
    company        = COALESCE(NULLIF(btrim(company), ''), v_drop.company),
    city           = COALESCE(NULLIF(btrim(city), ''), v_drop.city),
    instagram      = COALESCE(NULLIF(btrim(instagram), ''), v_drop.instagram),
    instagram_id   = COALESCE(instagram_id, v_drop.instagram_id),
    job_title      = COALESCE(NULLIF(btrim(job_title), ''), v_drop.job_title),
    segment        = COALESCE(NULLIF(btrim(segment), ''), v_drop.segment),
    website        = COALESCE(NULLIF(btrim(website), ''), v_drop.website),
    source         = COALESCE(NULLIF(btrim(source), ''), v_drop.source),
    avatar_url     = COALESCE(NULLIF(btrim(avatar_url), ''), v_drop.avatar_url),
    owner_agent_id = COALESCE(owner_agent_id, v_drop.owner_agent_id),
    potential      = GREATEST(potential, v_drop.potential),
    -- The warmer of the two.
    temperature    = CASE
                       WHEN COALESCE((v_rank ->> v_drop.temperature)::int, -1)
                            > COALESCE((v_rank ->> temperature)::int, -1)
                       THEN v_drop.temperature ELSE temperature END,
    -- Whoever asked not to receive messages still doesn't.
    opted_out_at   = COALESCE(opted_out_at, v_drop.opted_out_at),
    created_at     = LEAST(created_at, v_drop.created_at)
  WHERE id = p_keep;

  -- What was merged stays written on the contact.
  IF v_uid IS NOT NULL THEN
    v_note := 'Contato juntado com este: '
      || COALESCE(NULLIF(btrim(v_drop.name), ''), 'sem nome')
      || ' · ' || v_drop.phone
      || COALESCE(' · ' || NULLIF(btrim(v_drop.email), ''), '');
    INSERT INTO contact_notes (contact_id, user_id, account_id, note_text)
    VALUES (p_keep, v_uid, v_keep.account_id, v_note);
  END IF;

  RETURN jsonb_build_object(
    'ok', true,
    'kept', p_keep,
    'removed', p_drop,
    'merged_conversation', v_merged_conv
  );
END;
$$;

ALTER FUNCTION public.merge_contacts(UUID, UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.merge_contacts(UUID, UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.merge_contacts(UUID, UUID) TO authenticated;

-- ------------------------------------------------------------
-- 16. Received audio as text
-- ------------------------------------------------------------
ALTER TABLE public.messages
  ADD COLUMN IF NOT EXISTS transcript TEXT,
  -- When it was tried (done or not); with no transcript, it failed and
  -- transcript_error says why. The scheduler never tries twice.
  ADD COLUMN IF NOT EXISTS transcript_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS transcript_error TEXT;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conrelid = 'public.messages'::regclass AND conname = 'messages_transcript_size_check'
  ) THEN
    ALTER TABLE public.messages
      ADD CONSTRAINT messages_transcript_size_check
      CHECK ((transcript IS NULL OR char_length(transcript) <= 20000)
         AND (transcript_error IS NULL OR char_length(transcript_error) <= 300));
  END IF;
END $$;

COMMENT ON COLUMN public.messages.transcript IS
  'A received audio as text (095): read instead of heard, and found by the search.';

-- The scheduler's queue: recent customer audio not tried yet.
CREATE INDEX IF NOT EXISTS idx_messages_audio_to_transcribe
  ON public.messages (created_at)
  WHERE content_type = 'audio' AND sender_type = 'customer' AND transcript_at IS NULL;

ALTER TABLE public.ai_configs
  ADD COLUMN IF NOT EXISTS auto_transcribe BOOLEAN NOT NULL DEFAULT false;

COMMENT ON COLUMN public.ai_configs.auto_transcribe IS
  'Every received audio becomes text by itself (095). Needs an OpenAI key (the chat key when the provider is OpenAI, else the embeddings key).';

-- The cost of each transcription, in the Custos screen.
ALTER TABLE public.ai_usage_log DROP CONSTRAINT IF EXISTS ai_usage_log_source_check;
ALTER TABLE public.ai_usage_log ADD CONSTRAINT ai_usage_log_source_check CHECK (
  source IS NULL OR source IN (
    'auto_reply', 'agent', 'harpi', 'draft', 'context', 'deal_suggestion',
    'reports', 'radar', 'automation', 'knowledge', 'playground', 'factory',
    'transcription'    -- áudio em texto (095)
  )
);

-- Audio input tokens (the agency corrects it on its page).
INSERT INTO public.ai_model_prices (provider, model, input_usd, output_usd)
VALUES ('openai', 'gpt-4o-mini-transcribe', 3.00, 5.00)
ON CONFLICT (provider, model) DO NOTHING;

-- Customer audio of the last hours, in CRMs that turned the automatic
-- transcription on, not tried yet. For the scheduler (service role).
CREATE OR REPLACE FUNCTION public.pending_auto_transcriptions(p_limit INT DEFAULT 10)
RETURNS TABLE (message_id UUID, account_id UUID)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT m.id, cv.account_id
    FROM messages m
    JOIN conversations cv ON cv.id = m.conversation_id
    JOIN ai_configs ac ON ac.account_id = cv.account_id AND ac.auto_transcribe
   WHERE m.content_type = 'audio'
     AND m.sender_type = 'customer'
     AND m.transcript_at IS NULL
     AND m.media_url IS NOT NULL
     AND m.created_at > now() - interval '6 hours'
   ORDER BY m.created_at
   LIMIT LEAST(GREATEST(p_limit, 1), 50);
$$;

ALTER FUNCTION public.pending_auto_transcriptions(INT) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.pending_auto_transcriptions(INT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.pending_auto_transcriptions(INT) TO service_role;
