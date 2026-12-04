-- ============================================================
-- 093 — Automações fáceis (lote A de docs/plano-crm-dia-a-dia.md).
--
-- What the automations need from the database to react to more than
-- an incoming message:
--
--   1. automations.activated_at — when it was last switched on. The
--      triggers that look back in time (customer silent, deal stuck,
--      a date) only count what happens after it, so switching one on
--      never writes to a whole backlog at once.
--   2. deals.stage_changed_at — when a deal reached its stage, for
--      "parado há N dias".
--   3. automation_events — a queue filled by triggers on the tables
--      where things happen (a tag goes on, a deal moves, is won or
--      lost, an appointment is booked or missed, a conversation is
--      closed), drained by /api/automations/cron. A tag can be added
--      from eight places, five of them in the browser: only the
--      database sees all of them. Nothing is queued unless the CRM has
--      an active automation for that event.
--   4. contact_tags.via — 'import' on tags written by a contact import,
--      which never fire "Etiqueta adicionada" (an import of 2,000 rows
--      must not become 2,000 automatic messages).
--   5. automation_fired_marks — "this automation already ran for this
--      silence / this deal in this stage / this date", so each one
--      fires once.
--   6. The look-back finders: automation_silent_conversations,
--      automation_stuck_deals, automation_dates_due.
--   7. agent_proactive_sends.automation_id — automatic messages the
--      customer did not ask for count in the same 1-a-day, 3-a-week
--      limit as the AI agents' (082), whoever sent them.
--   8. automation_suggestions — what the CRM noticed and proposes
--      (weekly, automation_detect_suggestions).
--   9. automation_results — what an automation achieved.
--  10. Notification type 'automacao'.
--
-- Safe to apply before the code: nothing reads the new pieces yet and
-- the queue only fills for automation types the old code cannot
-- create. Idempotent — safe to re-run.
-- ============================================================


-- ------------------------------------------------------------
-- 1. automations.activated_at
-- ------------------------------------------------------------

ALTER TABLE public.automations ADD COLUMN IF NOT EXISTS activated_at TIMESTAMPTZ;

UPDATE public.automations
   SET activated_at = COALESCE(updated_at, created_at, now())
 WHERE is_active AND activated_at IS NULL;

CREATE OR REPLACE FUNCTION public.stamp_automation_activated_at()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  IF NEW.is_active AND (TG_OP = 'INSERT' OR NOT COALESCE(OLD.is_active, false)) THEN
    NEW.activated_at := now();
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS stamp_automation_activated_at ON public.automations;
CREATE TRIGGER stamp_automation_activated_at
  BEFORE INSERT OR UPDATE OF is_active ON public.automations
  FOR EACH ROW EXECUTE FUNCTION public.stamp_automation_activated_at();


-- ------------------------------------------------------------
-- 2. deals.stage_changed_at
-- ------------------------------------------------------------

ALTER TABLE public.deals ADD COLUMN IF NOT EXISTS stage_changed_at TIMESTAMPTZ;

-- No history says when today's deals reached their stage; the last
-- edit is the closest honest guess (never later than the truth).
UPDATE public.deals
   SET stage_changed_at = COALESCE(updated_at, created_at, now())
 WHERE stage_changed_at IS NULL;

ALTER TABLE public.deals ALTER COLUMN stage_changed_at SET DEFAULT now();

CREATE OR REPLACE FUNCTION public.stamp_deal_stage_changed_at()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    NEW.stage_changed_at := COALESCE(NEW.stage_changed_at, now());
  ELSIF NEW.stage_id IS DISTINCT FROM OLD.stage_id THEN
    NEW.stage_changed_at := now();
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS stamp_deal_stage_changed_at ON public.deals;
CREATE TRIGGER stamp_deal_stage_changed_at
  BEFORE INSERT OR UPDATE OF stage_id ON public.deals
  FOR EACH ROW EXECUTE FUNCTION public.stamp_deal_stage_changed_at();

CREATE INDEX IF NOT EXISTS idx_deals_open_stage_changed
  ON public.deals (stage_id, stage_changed_at)
  WHERE status = 'open';


-- ------------------------------------------------------------
-- 3. The event queue
-- ------------------------------------------------------------

CREATE TABLE IF NOT EXISTS public.automation_events (
  id           UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  account_id   UUID NOT NULL REFERENCES public.accounts(id) ON DELETE CASCADE,
  -- automations.trigger_type it fires: tag_added, deal_stage_entered,
  -- deal_won, deal_lost, appointment_booked, appointment_no_show,
  -- conversation_closed.
  trigger_type TEXT NOT NULL CHECK (char_length(trigger_type) <= 40),
  contact_id   UUID REFERENCES public.contacts(id) ON DELETE CASCADE,
  -- What the trigger config is matched against (tag_id, stage_id…).
  context      JSONB NOT NULL DEFAULT '{}'::jsonb,
  status       TEXT NOT NULL DEFAULT 'pending'
               CHECK (status IN ('pending', 'running', 'done', 'failed')),
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  processed_at TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_automation_events_pending
  ON public.automation_events (created_at)
  WHERE status = 'pending';

-- The scheduler's alone (service role). Nobody reads it from a screen.
ALTER TABLE public.automation_events ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.automation_events FROM anon, authenticated;

-- Queue one event — only when the CRM has an active automation of that
-- type, so a CRM without one pays nothing but this EXISTS.
CREATE OR REPLACE FUNCTION public.automation_enqueue(
  p_account UUID,
  p_trigger TEXT,
  p_contact UUID,
  p_context JSONB
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF p_account IS NULL THEN
    RETURN;
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM automations
     WHERE account_id = p_account
       AND trigger_type = p_trigger
       AND is_active
  ) THEN
    RETURN;
  END IF;
  INSERT INTO automation_events (account_id, trigger_type, contact_id, context)
  VALUES (p_account, p_trigger, p_contact, COALESCE(p_context, '{}'::jsonb));
END;
$$;

ALTER FUNCTION public.automation_enqueue(UUID, TEXT, UUID, JSONB) OWNER TO postgres;
REVOKE EXECUTE ON FUNCTION public.automation_enqueue(UUID, TEXT, UUID, JSONB) FROM PUBLIC, anon, authenticated;


-- ------------------------------------------------------------
-- 4. "Etiqueta adicionada" — every tag that goes on, except imports
-- ------------------------------------------------------------

ALTER TABLE public.contact_tags ADD COLUMN IF NOT EXISTS via TEXT
  CHECK (via IS NULL OR via IN ('import'));

CREATE OR REPLACE FUNCTION public.contact_tags_fire_automations()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_account UUID;
BEGIN
  IF NEW.via = 'import' THEN
    RETURN NULL;
  END IF;
  SELECT account_id INTO v_account FROM contacts WHERE id = NEW.contact_id;
  PERFORM automation_enqueue(
    v_account, 'tag_added', NEW.contact_id,
    jsonb_build_object('tag_id', NEW.tag_id)
  );
  RETURN NULL;
END;
$$;

ALTER FUNCTION public.contact_tags_fire_automations() OWNER TO postgres;

DROP TRIGGER IF EXISTS contact_tags_fire_automations ON public.contact_tags;
CREATE TRIGGER contact_tags_fire_automations
  AFTER INSERT ON public.contact_tags
  FOR EACH ROW EXECUTE FUNCTION public.contact_tags_fire_automations();


-- ------------------------------------------------------------
-- 5. Funnel, agenda and service events
-- ------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.deals_fire_automations()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_ctx JSONB := jsonb_build_object(
    'deal_id', NEW.id,
    'pipeline_id', NEW.pipeline_id,
    'stage_id', NEW.stage_id
  );
BEGIN
  IF NEW.status = 'open'
     AND (TG_OP = 'INSERT' OR NEW.stage_id IS DISTINCT FROM OLD.stage_id) THEN
    PERFORM automation_enqueue(NEW.account_id, 'deal_stage_entered', NEW.contact_id, v_ctx);
  END IF;
  IF NEW.status IN ('won', 'lost')
     AND (TG_OP = 'INSERT' OR OLD.status IS DISTINCT FROM NEW.status) THEN
    PERFORM automation_enqueue(
      NEW.account_id,
      CASE NEW.status WHEN 'won' THEN 'deal_won' ELSE 'deal_lost' END,
      NEW.contact_id,
      v_ctx
    );
  END IF;
  RETURN NULL;
END;
$$;

ALTER FUNCTION public.deals_fire_automations() OWNER TO postgres;

DROP TRIGGER IF EXISTS deals_fire_automations ON public.deals;
CREATE TRIGGER deals_fire_automations
  AFTER INSERT OR UPDATE OF stage_id, status ON public.deals
  FOR EACH ROW EXECUTE FUNCTION public.deals_fire_automations();


-- An appointment counts as booked when it gets a real status (a
-- reservation waiting for a person's OK is 'pending'). Of a repeating
-- series (089) only the first one counts: the scheduler creating next
-- month's weekly sessions is not someone booking.
CREATE OR REPLACE FUNCTION public.calendar_events_fire_automations()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_ctx JSONB;
BEGIN
  IF NEW.kind <> 'appointment' OR NEW.contact_id IS NULL THEN
    RETURN NULL;
  END IF;
  v_ctx := jsonb_build_object(
    'event_id', NEW.id,
    'calendar_id', NEW.calendar_id,
    'starts_at', NEW.starts_at
  );
  IF NEW.status IN ('scheduled', 'confirmed')
     AND (TG_OP = 'INSERT' OR OLD.status = 'pending')
     AND (
       NEW.series_id IS NULL
       OR NOT EXISTS (
         SELECT 1 FROM calendar_events e
          WHERE e.series_id = NEW.series_id
            AND e.id <> NEW.id
            AND e.starts_at < NEW.starts_at
       )
     ) THEN
    PERFORM automation_enqueue(NEW.account_id, 'appointment_booked', NEW.contact_id, v_ctx);
  END IF;
  IF TG_OP = 'UPDATE' AND NEW.status = 'no_show' AND OLD.status IS DISTINCT FROM 'no_show' THEN
    PERFORM automation_enqueue(NEW.account_id, 'appointment_no_show', NEW.contact_id, v_ctx);
  END IF;
  RETURN NULL;
END;
$$;

ALTER FUNCTION public.calendar_events_fire_automations() OWNER TO postgres;

DROP TRIGGER IF EXISTS calendar_events_fire_automations ON public.calendar_events;
CREATE TRIGGER calendar_events_fire_automations
  AFTER INSERT OR UPDATE OF status ON public.calendar_events
  FOR EACH ROW EXECUTE FUNCTION public.calendar_events_fire_automations();


CREATE OR REPLACE FUNCTION public.conversations_fire_automations()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NEW.status = 'closed' AND OLD.status IS DISTINCT FROM 'closed' THEN
    PERFORM automation_enqueue(
      NEW.account_id, 'conversation_closed', NEW.contact_id,
      jsonb_build_object('conversation_id', NEW.id)
    );
  END IF;
  RETURN NULL;
END;
$$;

ALTER FUNCTION public.conversations_fire_automations() OWNER TO postgres;

DROP TRIGGER IF EXISTS conversations_fire_automations ON public.conversations;
CREATE TRIGGER conversations_fire_automations
  AFTER UPDATE OF status ON public.conversations
  FOR EACH ROW EXECUTE FUNCTION public.conversations_fire_automations();


-- ------------------------------------------------------------
-- 6. Once per silence, per stage, per date
-- ------------------------------------------------------------

CREATE TABLE IF NOT EXISTS public.automation_fired_marks (
  automation_id UUID NOT NULL REFERENCES public.automations(id) ON DELETE CASCADE,
  -- A conversation (silence), a deal (stuck) or a contact/deal (date).
  subject_id    UUID NOT NULL,
  -- What makes this occasion this one: the customer's last message
  -- (epoch when they never wrote), the moment the deal reached its
  -- stage, the date that came.
  mark          TIMESTAMPTZ NOT NULL,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (automation_id, subject_id, mark)
);

ALTER TABLE public.automation_fired_marks ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.automation_fired_marks FROM anon, authenticated;


-- amount + unit of a trigger config, in minutes (0 when unusable).
CREATE OR REPLACE FUNCTION public.automation_config_minutes(p_config JSONB)
RETURNS INTEGER
LANGUAGE sql
IMMUTABLE
SET search_path = public
AS $$
  SELECT CASE
    WHEN jsonb_typeof(p_config -> 'amount') IS DISTINCT FROM 'number' THEN 0
    WHEN (p_config ->> 'amount')::numeric <= 0 THEN 0
    ELSE LEAST(
      525600,
      ((p_config ->> 'amount')::numeric * CASE p_config ->> 'unit'
         WHEN 'days' THEN 1440
         WHEN 'hours' THEN 60
         WHEN 'minutes' THEN 1
         ELSE 0
       END)::integer
    )
  END
$$;


-- A uuid[] out of a config list, NULL when empty (= no filter).
CREATE OR REPLACE FUNCTION public.automation_config_uuids(p_config JSONB, p_key TEXT)
RETURNS UUID[]
LANGUAGE sql
IMMUTABLE
SET search_path = public
AS $$
  SELECT NULLIF(
    ARRAY(
      SELECT x::uuid
        FROM jsonb_array_elements_text(
               CASE WHEN jsonb_typeof(p_config -> p_key) = 'array' THEN p_config -> p_key ELSE '[]'::jsonb END
             ) AS x
       WHERE x ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
    ),
    '{}'::uuid[]
  )
$$;


-- "Cliente sem responder": conversations whose last message is ours
-- and that went silent for the automation's time AFTER it was switched
-- on (at most 7 days back). One row per silence not yet handled; the
-- silence is identified by the customer's last message, so the
-- automation's own follow-ups never start a new one — only the
-- customer writing again does.
CREATE OR REPLACE FUNCTION public.automation_silent_conversations(
  p_automation UUID,
  p_limit INTEGER DEFAULT 25
)
RETURNS TABLE (
  conversation_id UUID,
  contact_id      UUID,
  silence_key     TIMESTAMPTZ,
  last_ours_at    TIMESTAMPTZ
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  a          automations%ROWTYPE;
  v_minutes  INTEGER;
  v_window   INTERVAL;
  v_since    TIMESTAMPTZ;
  v_open     BOOLEAN;
  v_tags     UUID[];
  v_stages   UUID[];
BEGIN
  SELECT * INTO a FROM automations
   WHERE id = p_automation AND trigger_type = 'customer_silent' AND is_active;
  IF NOT FOUND THEN
    RETURN;
  END IF;
  v_minutes := automation_config_minutes(a.trigger_config);
  IF v_minutes < 30 THEN
    RETURN;
  END IF;
  v_window := make_interval(mins => v_minutes);
  v_since := GREATEST(COALESCE(a.activated_at, now()), now() - interval '7 days');
  v_open := (a.trigger_config ->> 'only_open') IS DISTINCT FROM 'false';
  v_tags := automation_config_uuids(a.trigger_config, 'tag_ids');
  v_stages := automation_config_uuids(a.trigger_config, 'stage_ids');

  RETURN QUERY
  SELECT c.id, c.contact_id, COALESCE(lc.created_at, 'epoch'::timestamptz), lm.created_at
    FROM conversations c
    CROSS JOIN LATERAL (
      SELECT m.sender_type, m.created_at
        FROM messages m
       WHERE m.conversation_id = c.id
       ORDER BY m.created_at DESC, m.id DESC
       LIMIT 1
    ) lm
    LEFT JOIN LATERAL (
      SELECT m.created_at
        FROM messages m
       WHERE m.conversation_id = c.id AND m.sender_type = 'customer'
       ORDER BY m.created_at DESC
       LIMIT 1
    ) lc ON true
   WHERE c.account_id = a.account_id
     AND GREATEST(c.last_message_at, c.updated_at) >= v_since - v_window - interval '1 day'
     AND (NOT v_open OR c.status IN ('open', 'pending'))
     AND lm.sender_type <> 'customer'
     AND lm.created_at <= now() - v_window
     AND lm.created_at + v_window >= v_since
     AND NOT EXISTS (
       SELECT 1 FROM contacts ct
        WHERE ct.id = c.contact_id AND ct.opted_out_at IS NOT NULL
     )
     AND (v_tags IS NULL OR EXISTS (
       SELECT 1 FROM contact_tags t WHERE t.contact_id = c.contact_id AND t.tag_id = ANY (v_tags)
     ))
     AND (v_stages IS NULL OR EXISTS (
       SELECT 1 FROM deals d
        WHERE d.contact_id = c.contact_id AND d.account_id = a.account_id
          AND d.status = 'open' AND d.stage_id = ANY (v_stages)
     ))
     AND NOT EXISTS (
       SELECT 1 FROM automation_fired_marks f
        WHERE f.automation_id = a.id
          AND f.subject_id = c.id
          AND f.mark = COALESCE(lc.created_at, 'epoch'::timestamptz)
     )
   ORDER BY lm.created_at
   LIMIT GREATEST(1, LEAST(p_limit, 100));
END;
$$;

ALTER FUNCTION public.automation_silent_conversations(UUID, INTEGER) OWNER TO postgres;
REVOKE EXECUTE ON FUNCTION public.automation_silent_conversations(UUID, INTEGER) FROM PUBLIC, anon, authenticated;


-- "Negócio parado": open deals in the stage for the automation's time,
-- crossed after it was switched on. Once per deal per arrival in the
-- stage.
CREATE OR REPLACE FUNCTION public.automation_stuck_deals(
  p_automation UUID,
  p_limit INTEGER DEFAULT 25
)
RETURNS TABLE (
  deal_id          UUID,
  contact_id       UUID,
  stage_changed_at TIMESTAMPTZ
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  a         automations%ROWTYPE;
  v_minutes INTEGER;
  v_window  INTERVAL;
  v_since   TIMESTAMPTZ;
  v_stage   UUID;
BEGIN
  SELECT * INTO a FROM automations
   WHERE id = p_automation AND trigger_type = 'deal_stuck' AND is_active;
  IF NOT FOUND THEN
    RETURN;
  END IF;
  v_minutes := automation_config_minutes(a.trigger_config);
  IF v_minutes < 60 THEN
    RETURN;
  END IF;
  BEGIN
    v_stage := (a.trigger_config ->> 'stage_id')::uuid;
  EXCEPTION WHEN others THEN
    RETURN;
  END;
  IF v_stage IS NULL THEN
    RETURN;
  END IF;
  v_window := make_interval(mins => v_minutes);
  v_since := GREATEST(COALESCE(a.activated_at, now()), now() - interval '7 days');

  RETURN QUERY
  SELECT d.id, d.contact_id, d.stage_changed_at
    FROM deals d
   WHERE d.account_id = a.account_id
     AND d.status = 'open'
     AND d.stage_id = v_stage
     AND d.stage_changed_at <= now() - v_window
     AND d.stage_changed_at + v_window >= v_since
     AND NOT EXISTS (
       SELECT 1 FROM automation_fired_marks f
        WHERE f.automation_id = a.id AND f.subject_id = d.id AND f.mark = d.stage_changed_at
     )
   ORDER BY d.stage_changed_at
   LIMIT GREATEST(1, LEAST(p_limit, 100));
END;
$$;

ALTER FUNCTION public.automation_stuck_deals(UUID, INTEGER) OWNER TO postgres;
REVOKE EXECUTE ON FUNCTION public.automation_stuck_deals(UUID, INTEGER) FROM PUBLIC, anon, authenticated;


-- A date written in a custom field: 2026-03-14, 14/03/2026 or 14/03
-- (no year: a birthday). NULL when it is not a date.
CREATE OR REPLACE FUNCTION public.automation_parse_date(p_text TEXT)
RETURNS DATE
LANGUAGE plpgsql
IMMUTABLE
SET search_path = public
AS $$
DECLARE
  m TEXT[];
BEGIN
  IF p_text IS NULL THEN
    RETURN NULL;
  END IF;
  m := regexp_match(btrim(p_text), '^(\d{4})-(\d{1,2})-(\d{1,2})');
  IF m IS NOT NULL THEN
    RETURN make_date(m[1]::int, m[2]::int, m[3]::int);
  END IF;
  m := regexp_match(btrim(p_text), '^(\d{1,2})/(\d{1,2})(?:/(\d{2,4}))?$');
  IF m IS NOT NULL THEN
    RETURN make_date(
      CASE
        WHEN m[3] IS NULL THEN 2000
        WHEN length(m[3]) = 2 THEN 2000 + m[3]::int
        ELSE m[3]::int
      END,
      m[2]::int,
      m[1]::int
    );
  END IF;
  RETURN NULL;
EXCEPTION WHEN others THEN
  RETURN NULL;
END;
$$;


-- "N dias depois de uma data": the sale (a deal won) or a date in a
-- custom field of the contact, optionally every year (a birthday).
-- Counted in the CRM's own time zone; fires on the day, from the
-- moment it was switched on, once per date.
CREATE OR REPLACE FUNCTION public.automation_dates_due(
  p_automation UUID,
  p_limit INTEGER DEFAULT 25
)
RETURNS TABLE (
  subject_id UUID,
  contact_id UUID,
  due_on     DATE
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  a        automations%ROWTYPE;
  v_tz     TEXT;
  v_today  DATE;
  v_from   DATE;
  v_days   INTEGER;
  v_source TEXT;
  v_field  UUID;
  v_yearly BOOLEAN;
BEGIN
  SELECT * INTO a FROM automations
   WHERE id = p_automation AND trigger_type = 'date_reached' AND is_active;
  IF NOT FOUND THEN
    RETURN;
  END IF;
  SELECT s.timezone INTO v_tz FROM account_setup s WHERE s.account_id = a.account_id;
  BEGIN
    v_today := (now() AT TIME ZONE COALESCE(v_tz, 'America/Sao_Paulo'))::date;
    v_from := (GREATEST(COALESCE(a.activated_at, now()), now() - interval '2 days')
               AT TIME ZONE COALESCE(v_tz, 'America/Sao_Paulo'))::date;
  EXCEPTION WHEN others THEN
    v_today := (now() AT TIME ZONE 'America/Sao_Paulo')::date;
    v_from := v_today;
  END;
  v_days := CASE
    WHEN (a.trigger_config ->> 'days') ~ '^-?\d{1,4}$' THEN (a.trigger_config ->> 'days')::integer
    ELSE 0
  END;
  v_source := COALESCE(a.trigger_config ->> 'source', 'deal_won');
  v_yearly := (a.trigger_config ->> 'yearly') = 'true';

  IF v_source = 'deal_won' THEN
    RETURN QUERY
    SELECT d.id, d.contact_id, x.due
      FROM deals d
      CROSS JOIN LATERAL (
        SELECT ((d.closed_at AT TIME ZONE COALESCE(v_tz, 'America/Sao_Paulo'))::date + v_days) AS due
      ) x
     WHERE d.account_id = a.account_id
       AND d.status = 'won'
       AND d.closed_at IS NOT NULL
       AND x.due BETWEEN v_from AND v_today
       AND NOT EXISTS (
         SELECT 1 FROM automation_fired_marks f
          WHERE f.automation_id = a.id AND f.subject_id = d.id AND f.mark = x.due::timestamptz
       )
     ORDER BY x.due
     LIMIT GREATEST(1, LEAST(p_limit, 100));
    RETURN;
  END IF;

  IF v_source = 'contact_field' THEN
    BEGIN
      v_field := (a.trigger_config ->> 'field_id')::uuid;
    EXCEPTION WHEN others THEN
      RETURN;
    END;
    IF v_field IS NULL THEN
      RETURN;
    END IF;
    RETURN QUERY
    SELECT ct.id, ct.id, x.due
      FROM contact_custom_values v
      JOIN contacts ct ON ct.id = v.contact_id AND ct.account_id = a.account_id
      CROSS JOIN LATERAL (SELECT automation_parse_date(v.value) AS d0) p
      CROSS JOIN LATERAL (
        SELECT CASE
          WHEN p.d0 IS NULL THEN NULL
          WHEN v_yearly THEN (
            -- This year's anniversary, plus the offset; 29/02 falls
            -- on 28/02 in a year without it.
            make_date(
              extract(year FROM v_today)::int,
              extract(month FROM p.d0)::int,
              LEAST(
                extract(day FROM p.d0)::int,
                extract(day FROM (make_date(extract(year FROM v_today)::int, extract(month FROM p.d0)::int, 1)
                                  + interval '1 month' - interval '1 day'))::int
              )
            ) + v_days
          )
          ELSE p.d0 + v_days
        END AS due
      ) x
     WHERE v.custom_field_id = v_field
       AND x.due IS NOT NULL
       AND x.due BETWEEN v_from AND v_today
       AND ct.opted_out_at IS NULL
       AND NOT EXISTS (
         SELECT 1 FROM automation_fired_marks f
          WHERE f.automation_id = a.id AND f.subject_id = ct.id AND f.mark = x.due::timestamptz
       )
     ORDER BY x.due
     LIMIT GREATEST(1, LEAST(p_limit, 100));
  END IF;
END;
$$;

ALTER FUNCTION public.automation_dates_due(UUID, INTEGER) OWNER TO postgres;
REVOKE EXECUTE ON FUNCTION public.automation_dates_due(UUID, INTEGER) FROM PUBLIC, anon, authenticated;


-- ------------------------------------------------------------
-- 7. One limit for every automatic message the customer did not ask for
-- ------------------------------------------------------------

ALTER TABLE public.agent_proactive_sends
  ADD COLUMN IF NOT EXISTS automation_id UUID REFERENCES public.automations(id) ON DELETE SET NULL;


-- ------------------------------------------------------------
-- 8. Suggestions
-- ------------------------------------------------------------

CREATE TABLE IF NOT EXISTS public.automation_suggestions (
  id            UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  account_id    UUID NOT NULL REFERENCES public.accounts(id) ON DELETE CASCADE,
  -- follow_up, quick_reply, welcome, out_of_office, lead_first_contact,
  -- deal_stuck, no_show, post_sale.
  kind          TEXT NOT NULL CHECK (char_length(kind) <= 40),
  -- new: on screen. dismissed: "Agora não" (may come back in 30 days).
  -- never: "Não sugerir mais". accepted: turned into an automation.
  status        TEXT NOT NULL DEFAULT 'new'
                CHECK (status IN ('new', 'dismissed', 'never', 'accepted')),
  -- The number on the card ("23 clientes…").
  amount        INTEGER NOT NULL DEFAULT 0,
  details       JSONB NOT NULL DEFAULT '{}'::jsonb
                CHECK (jsonb_typeof(details) = 'object' AND pg_column_size(details) <= 8192),
  automation_id UUID REFERENCES public.automations(id) ON DELETE SET NULL,
  decided_by    UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  decided_at    TIMESTAMPTZ,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_automation_suggestions_account
  ON public.automation_suggestions (account_id, created_at DESC);

-- One card per kind on screen at a time.
CREATE UNIQUE INDEX IF NOT EXISTS uq_automation_suggestions_new
  ON public.automation_suggestions (account_id, kind)
  WHERE status = 'new';

ALTER TABLE public.automation_suggestions ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS automation_suggestions_select ON public.automation_suggestions;
CREATE POLICY automation_suggestions_select ON public.automation_suggestions FOR SELECT
  USING (is_account_member(account_id));
-- Decisions go through the app (admin+, service role).
REVOKE INSERT, UPDATE, DELETE ON public.automation_suggestions FROM anon, authenticated;


-- When each CRM was last looked at (weekly).
CREATE TABLE IF NOT EXISTS public.automation_suggestion_scans (
  account_id UUID PRIMARY KEY REFERENCES public.accounts(id) ON DELETE CASCADE,
  scanned_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE public.automation_suggestion_scans ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.automation_suggestion_scans FROM anon, authenticated;


-- What the last 30 days of a CRM say it could automate. Only counts:
-- each row is a kind, its number and what the card needs. A kind is
-- left out when the CRM already has an active automation doing it.
CREATE OR REPLACE FUNCTION public.automation_detect_suggestions(p_account UUID)
RETURNS TABLE (kind TEXT, amount INTEGER, details JSONB)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_since TIMESTAMPTZ := now() - interval '30 days';
  v_tz    TEXT;
  v_n     INTEGER;
  v_text  TEXT;
  v_id    UUID;
  v_name  TEXT;
BEGIN
  SELECT s.timezone INTO v_tz FROM account_setup s WHERE s.account_id = p_account;
  v_tz := COALESCE(v_tz, 'America/Sao_Paulo');

  -- Customers who went quiet after our last message (2+ days).
  IF NOT EXISTS (
    SELECT 1 FROM automations
     WHERE account_id = p_account AND is_active AND trigger_type = 'customer_silent'
  ) THEN
    SELECT count(*) INTO v_n
      FROM conversations c
      CROSS JOIN LATERAL (
        SELECT m.sender_type, m.created_at FROM messages m
         WHERE m.conversation_id = c.id
         ORDER BY m.created_at DESC, m.id DESC LIMIT 1
      ) lm
     WHERE c.account_id = p_account
       AND c.last_message_at >= v_since
       AND lm.sender_type <> 'customer'
       AND lm.created_at <= now() - interval '2 days'
       AND EXISTS (
         SELECT 1 FROM messages mc
          WHERE mc.conversation_id = c.id AND mc.sender_type = 'customer'
       );
    IF v_n >= 5 THEN
      kind := 'follow_up'; amount := v_n; details := '{}'::jsonb;
      RETURN NEXT;
    END IF;
  END IF;

  -- The same message typed by hand again and again.
  SELECT x.txt, x.n INTO v_text, v_n
    FROM (
      SELECT min(m.content_text) AS txt, count(*)::int AS n
        FROM messages m
        JOIN conversations c ON c.id = m.conversation_id
       WHERE c.account_id = p_account
         AND m.sender_type = 'agent'
         AND m.created_at >= v_since
         AND m.content_text IS NOT NULL
         AND char_length(btrim(m.content_text)) BETWEEN 20 AND 1000
       GROUP BY lower(regexp_replace(btrim(m.content_text), '\s+', ' ', 'g'))
       ORDER BY count(*) DESC
       LIMIT 1
    ) x;
  IF v_n >= 8 AND NOT EXISTS (
    SELECT 1 FROM quick_replies q
     WHERE q.account_id = p_account
       AND lower(regexp_replace(btrim(COALESCE(q.content_text, '')), '\s+', ' ', 'g'))
           = lower(regexp_replace(btrim(v_text), '\s+', ' ', 'g'))
  ) THEN
    kind := 'quick_reply'; amount := v_n; details := jsonb_build_object('text', left(v_text, 1000));
    RETURN NEXT;
  END IF;

  -- The same first answer to whoever arrives.
  IF NOT EXISTS (
    SELECT 1 FROM automations
     WHERE account_id = p_account AND is_active
       AND trigger_type IN ('first_inbound_message', 'new_contact_created')
  ) THEN
    v_n := NULL;
    SELECT x.txt, x.n INTO v_text, v_n
      FROM (
        SELECT min(f.content_text) AS txt, count(*)::int AS n
          FROM conversations c
          CROSS JOIN LATERAL (
            SELECT m.content_text FROM messages m
             WHERE m.conversation_id = c.id AND m.sender_type = 'agent'
             ORDER BY m.created_at, m.id LIMIT 1
          ) f
         WHERE c.account_id = p_account
           AND c.created_at >= v_since
           AND f.content_text IS NOT NULL
           AND char_length(btrim(f.content_text)) >= 10
         GROUP BY lower(regexp_replace(btrim(f.content_text), '\s+', ' ', 'g'))
         ORDER BY count(*) DESC
         LIMIT 1
      ) x;
    IF v_n >= 5 THEN
      kind := 'welcome'; amount := v_n; details := jsonb_build_object('text', left(v_text, 1000));
      RETURN NEXT;
    END IF;
  END IF;

  -- Messages at night or at the weekend answered only hours later.
  IF NOT EXISTS (
    SELECT 1 FROM automations a
      JOIN automation_steps s ON s.automation_id = a.id
     WHERE a.account_id = p_account AND a.is_active
       AND s.step_type = 'condition'
       AND s.step_config ->> 'subject' IN ('business_hours', 'time_of_day')
  ) THEN
    SELECT count(*) INTO v_n
      FROM messages m
      JOIN conversations c ON c.id = m.conversation_id
     WHERE c.account_id = p_account
       AND m.sender_type = 'customer'
       AND m.created_at >= v_since
       AND (
         extract(hour FROM m.created_at AT TIME ZONE v_tz) >= 19
         OR extract(hour FROM m.created_at AT TIME ZONE v_tz) < 8
         OR extract(isodow FROM m.created_at AT TIME ZONE v_tz) = 7
       )
       AND NOT EXISTS (
         SELECT 1 FROM messages p
          WHERE p.conversation_id = m.conversation_id
            AND p.created_at < m.created_at
            AND p.created_at > m.created_at - interval '2 hours'
       )
       AND NOT EXISTS (
         SELECT 1 FROM messages r
          WHERE r.conversation_id = m.conversation_id
            AND r.sender_type <> 'customer'
            AND r.created_at > m.created_at
            AND r.created_at < m.created_at + interval '6 hours'
       );
    IF v_n >= 5 THEN
      kind := 'out_of_office'; amount := v_n; details := '{}'::jsonb;
      RETURN NEXT;
    END IF;
  END IF;

  -- New people who waited over an hour for anyone to answer.
  SELECT count(*) INTO v_n
    FROM conversations c
    CROSS JOIN LATERAL (
      SELECT min(m.created_at) AS first_in FROM messages m
       WHERE m.conversation_id = c.id AND m.sender_type = 'customer'
    ) i
    LEFT JOIN LATERAL (
      SELECT min(m.created_at) AS first_out FROM messages m
       WHERE m.conversation_id = c.id AND m.sender_type <> 'customer'
         AND m.created_at > i.first_in
    ) o ON true
   WHERE c.account_id = p_account
     AND c.created_at >= v_since
     AND i.first_in IS NOT NULL
     AND i.first_in <= now() - interval '1 hour'
     AND COALESCE(o.first_out, now()) > i.first_in + interval '1 hour';
  IF v_n >= 5 THEN
    kind := 'lead_first_contact'; amount := v_n; details := '{}'::jsonb;
    RETURN NEXT;
  END IF;

  -- Deals standing still in a stage for two weeks.
  IF NOT EXISTS (
    SELECT 1 FROM automations
     WHERE account_id = p_account AND is_active AND trigger_type = 'deal_stuck'
  ) THEN
    v_n := NULL;
    SELECT d.stage_id, st.name, count(*)::int INTO v_id, v_name, v_n
      FROM deals d
      JOIN pipeline_stages st ON st.id = d.stage_id
     WHERE d.account_id = p_account
       AND d.status = 'open'
       AND d.stage_changed_at <= now() - interval '14 days'
     GROUP BY d.stage_id, st.name
     ORDER BY count(*) DESC
     LIMIT 1;
    IF v_n >= 5 THEN
      kind := 'deal_stuck'; amount := v_n;
      details := jsonb_build_object('stage_id', v_id, 'stage_name', v_name);
      RETURN NEXT;
    END IF;
  END IF;

  -- Missed appointments nobody rebooked.
  IF NOT EXISTS (
    SELECT 1 FROM automations
     WHERE account_id = p_account AND is_active AND trigger_type = 'appointment_no_show'
  ) THEN
    SELECT count(*) INTO v_n
      FROM calendar_events e
     WHERE e.account_id = p_account
       AND e.kind = 'appointment'
       AND e.status = 'no_show'
       AND e.contact_id IS NOT NULL
       AND e.starts_at >= v_since
       AND NOT EXISTS (
         SELECT 1 FROM calendar_events n
          WHERE n.account_id = p_account AND n.contact_id = e.contact_id
            AND n.starts_at > e.starts_at AND n.status <> 'cancelled'
       );
    IF v_n >= 3 THEN
      kind := 'no_show'; amount := v_n; details := '{}'::jsonb;
      RETURN NEXT;
    END IF;
  END IF;

  -- Sales closed and then silence.
  IF NOT EXISTS (
    SELECT 1 FROM automations
     WHERE account_id = p_account AND is_active
       AND trigger_type IN ('deal_won', 'date_reached')
  ) THEN
    SELECT count(*) INTO v_n
      FROM deals d
     WHERE d.account_id = p_account
       AND d.status = 'won'
       AND d.closed_at BETWEEN v_since AND now() - interval '3 days'
       AND NOT EXISTS (
         SELECT 1 FROM messages m
           JOIN conversations c ON c.id = m.conversation_id
          WHERE c.account_id = p_account AND c.contact_id = d.contact_id
            AND m.sender_type <> 'customer'
            AND m.created_at > d.closed_at
       );
    IF v_n >= 3 THEN
      kind := 'post_sale'; amount := v_n; details := '{}'::jsonb;
      RETURN NEXT;
    END IF;
  END IF;
END;
$$;

ALTER FUNCTION public.automation_detect_suggestions(UUID) OWNER TO postgres;
REVOKE EXECUTE ON FUNCTION public.automation_detect_suggestions(UUID) FROM PUBLIC, anon, authenticated;


-- ------------------------------------------------------------
-- 9. What an automation achieved
--
-- Over the last p_days: runs started, messages it sent, runs after
-- which the customer wrote within 7 days, runs stopped because the
-- customer replied, runs that failed. Runs as the caller: RLS limits
-- it to the caller's CRM.
-- ------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.automation_results(
  p_automation UUID,
  p_days INTEGER DEFAULT 30
)
RETURNS TABLE (
  started      INTEGER,
  messages     INTEGER,
  replied      INTEGER,
  stopped      INTEGER,
  failed       INTEGER
)
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = public
AS $$
  WITH runs AS (
    SELECT l.id, l.contact_id, l.created_at, l.status, l.error_message, l.steps_executed
      FROM automation_logs l
     WHERE l.automation_id = p_automation
       AND l.created_at >= now() - make_interval(days => GREATEST(1, LEAST(p_days, 365)))
  )
  SELECT
    (SELECT count(*) FROM runs)::int,
    (SELECT count(*)
       FROM runs r, jsonb_array_elements(
         CASE WHEN jsonb_typeof(r.steps_executed) = 'array' THEN r.steps_executed ELSE '[]'::jsonb END
       ) s
      WHERE s ->> 'status' = 'success'
        AND s ->> 'step_type' IN ('send_message', 'send_buttons', 'send_list', 'send_template')
        AND COALESCE(s ->> 'detail', '') NOT LIKE 'pulado%')::int,
    (SELECT count(*) FROM runs r
      WHERE r.contact_id IS NOT NULL
        AND EXISTS (
          SELECT 1 FROM messages m
            JOIN conversations c ON c.id = m.conversation_id
           WHERE c.contact_id = r.contact_id
             AND m.sender_type = 'customer'
             AND m.created_at > r.created_at
             AND m.created_at <= r.created_at + interval '7 days'
        ))::int,
    (SELECT count(*) FROM runs r WHERE r.error_message LIKE 'Parada: o cliente respondeu%')::int,
    (SELECT count(*) FROM runs r WHERE r.status = 'failed')::int
$$;

GRANT EXECUTE ON FUNCTION public.automation_results(UUID, INTEGER) TO authenticated, service_role;


-- ------------------------------------------------------------
-- 10. Notification type 'automacao' (a step "avisar alguém", a
--     suggestion). Same rebuild as 080: keep every type already there.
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

  v_types := v_types || ARRAY['conversation_assigned', 'automacao'];

  EXECUTE format(
    'ALTER TABLE public.notifications ADD CONSTRAINT notifications_type_check CHECK (type IN (%s))',
    (SELECT string_agg(quote_literal(t), ', ' ORDER BY t)
     FROM (SELECT DISTINCT unnest(v_types) AS t) AS distinct_types)
  );
END $$;
