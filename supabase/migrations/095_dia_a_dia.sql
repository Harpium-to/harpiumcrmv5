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
