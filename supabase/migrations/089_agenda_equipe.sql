-- ============================================================
-- 089 — Agenda da equipe: remarcar avisando, repetir, grade
--
-- docs/plano-agenda-equipe.md, Fases 3 a 5.
--
-- 1. calendars.reschedule_mode ('off' | 'ask' | 'auto') and the
--    reschedule message (text, template). What happens when an
--    appointment is moved: nothing, the person who moved it is asked
--    (with the message ready to edit), or the customer is told on its
--    own. Agendas that confirmed bookings start on 'auto', so a moved
--    appointment still reaches the customer as it did before (then as
--    a confirmation, now as "foi remarcado"); the others start on
--    'ask', and so does every new agenda.
--
-- 2. calendars.start_step_minutes: free times start every N minutes
--    (a 50-minute session offered at 08:00, 09:00, 10:00 instead of
--    08:00, 08:50, 09:40). NULL keeps the old rule: every slot_minutes.
--
-- 3. calendar_events.previous_starts_at / reschedule_notice_at /
--    reschedule_notice_error: where a moved appointment was, and
--    whether the customer was told. calendar_events_guard now tells
--    a move from a fresh booking: an appointment the customer already
--    heard about is not confirmed again when moved — the reschedule
--    notice is what goes.
--
-- 4. calendar_series + calendar_events.series_id: repeating
--    appointments. Each occurrence is a calendar_events row of its
--    own, so the no-overlap rule, the messages, Google Agenda, the
--    public link and the AI agents all work on it unchanged. A series
--    keeps its next 12 weeks created (calendar_series_extend, from the
--    scheduler). Only the first occurrence is confirmed.
--
-- 5. claim_calendar_notifications gains the 'reschedule' notice
--    (agendas on 'auto'); claim_calendar_reschedule claims one for the
--    person who chose to tell the customer ('ask').
--
-- Idempotent — safe to re-run.
-- ============================================================


-- ============================================================
-- 1–2. CALENDARS
-- ============================================================
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'calendars' AND column_name = 'reschedule_mode'
  ) THEN
    ALTER TABLE public.calendars
      ADD COLUMN reschedule_mode TEXT NOT NULL DEFAULT 'ask'
        CHECK (reschedule_mode IN ('off', 'ask', 'auto'));
    -- Only the first time: what confirmed bookings kept telling the
    -- customer about moves. Re-running must not undo a later choice.
    UPDATE public.calendars SET reschedule_mode = 'auto' WHERE confirm_enabled;
  END IF;
END $$;

ALTER TABLE calendars
  ADD COLUMN IF NOT EXISTS reschedule_text TEXT
    CHECK (reschedule_text IS NULL OR char_length(reschedule_text) <= 1000),
  ADD COLUMN IF NOT EXISTS reschedule_template TEXT,
  ADD COLUMN IF NOT EXISTS reschedule_template_language TEXT,
  ADD COLUMN IF NOT EXISTS start_step_minutes INT
    CHECK (start_step_minutes IS NULL OR start_step_minutes BETWEEN 5 AND 240);


-- ============================================================
-- 4. CALENDAR_SERIES — repeating appointments
-- ============================================================
CREATE TABLE IF NOT EXISTS calendar_series (
  id               UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  account_id       UUID NOT NULL,
  calendar_id      UUID NOT NULL,
  contact_id       UUID REFERENCES contacts(id) ON DELETE SET NULL,
  title            TEXT CHECK (title IS NULL OR char_length(title) <= 200),
  notes            TEXT CHECK (notes IS NULL OR char_length(notes) <= 2000),
  notify           BOOLEAN NOT NULL DEFAULT TRUE,
  -- The rule. 'weekly': on `weekdays` (ISO, 1 = Monday), every
  -- `interval_count` weeks counted from the week of start_date.
  -- 'monthly': on start_date's day of the month (a month without it
  -- is skipped), every `interval_count` months.
  freq             TEXT NOT NULL CHECK (freq IN ('weekly', 'monthly')),
  interval_count   INT  NOT NULL DEFAULT 1 CHECK (interval_count BETWEEN 1 AND 12),
  weekdays         SMALLINT[],
  start_date       DATE NOT NULL,
  -- Wall-clock time on the agenda's zone, kept with the series so a
  -- change of daylight saving does not shift it.
  start_time       TIME NOT NULL,
  duration_minutes INT  NOT NULL CHECK (duration_minutes BETWEEN 5 AND 1440),
  timezone         TEXT NOT NULL,
  -- Ends on this day (included), after this many times, or never.
  until_date       DATE,
  max_count        INT CHECK (max_count IS NULL OR max_count BETWEEN 1 AND 500),
  -- How far the occurrences were created, and how many days the rule
  -- gave so far (busy ones included: "10 vezes" means 10 dates).
  generated_until  DATE,
  generated_count  INT NOT NULL DEFAULT 0,
  -- Stopped ("cancelar este e os próximos"): nothing more is created.
  ended_at         TIMESTAMPTZ,
  created_by       UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CHECK (freq = 'monthly' OR (weekdays IS NOT NULL AND cardinality(weekdays) BETWEEN 1 AND 7)),
  CHECK (until_date IS NULL OR until_date >= start_date),
  FOREIGN KEY (calendar_id, account_id)
    REFERENCES calendars (id, account_id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_calendar_series_account ON calendar_series (account_id);
-- What the scheduler looks at: series still going.
CREATE INDEX IF NOT EXISTS idx_calendar_series_open
  ON calendar_series (generated_until)
  WHERE ended_at IS NULL;

ALTER TABLE calendar_series ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS calendar_series_select ON calendar_series;
DROP POLICY IF EXISTS calendar_series_insert ON calendar_series;
DROP POLICY IF EXISTS calendar_series_update ON calendar_series;
DROP POLICY IF EXISTS calendar_series_delete ON calendar_series;

-- The same as the appointments: the team reads, agents and above write.
CREATE POLICY calendar_series_select ON calendar_series FOR SELECT
  USING (is_account_member(account_id));
CREATE POLICY calendar_series_insert ON calendar_series FOR INSERT
  WITH CHECK (is_account_member(account_id, 'agent'));
CREATE POLICY calendar_series_update ON calendar_series FOR UPDATE
  USING (is_account_member(account_id, 'agent'))
  WITH CHECK (is_account_member(account_id, 'agent'));
CREATE POLICY calendar_series_delete ON calendar_series FOR DELETE
  USING (is_account_member(account_id, 'agent'));

DROP TRIGGER IF EXISTS calendar_series_touch ON calendar_series;
CREATE TRIGGER calendar_series_touch
  BEFORE UPDATE ON calendar_series
  FOR EACH ROW EXECUTE FUNCTION public.calendars_touch();


-- ============================================================
-- 3–4. CALENDAR_EVENTS
-- ============================================================
ALTER TABLE calendar_events
  ADD COLUMN IF NOT EXISTS previous_starts_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS reschedule_notice_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS reschedule_notice_error TEXT,
  ADD COLUMN IF NOT EXISTS series_id UUID REFERENCES calendar_series(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS idx_calendar_events_series
  ON calendar_events (series_id, starts_at)
  WHERE series_id IS NOT NULL;


-- 067's guard, plus telling a move from a fresh booking.
--
-- Moved (another time or another agenda), brought back from
-- cancelled, or approved: the time is new, so the reminder goes again.
-- Then:
--   - a plain move of an appointment that is on: remember where it
--     was (where the customer last knew it to be). Its confirmation is
--     left as it was — the reschedule notice (089) is what tells the
--     customer, if the agenda tells at all;
--   - anything else: a confirmation again, as before 089. That is an
--     un-cancel, an approval, or a move while the booking's own
--     confirmation is still on its way (booked minutes ago on an
--     agenda that confirms): the customer then hears only the new time.
CREATE OR REPLACE FUNCTION public.calendar_events_guard()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  v_moved    BOOLEAN;
  v_back     BOOLEAN;
  v_approved BOOLEAN;
  v_pending  BOOLEAN;
BEGIN
  IF TG_OP = 'UPDATE' THEN
    NEW.updated_at := NOW();
    v_moved := NEW.starts_at IS DISTINCT FROM OLD.starts_at
            OR NEW.calendar_id IS DISTINCT FROM OLD.calendar_id;
    v_back := OLD.status = 'cancelled' AND NEW.status <> 'cancelled';
    v_approved := OLD.status = 'pending' AND NEW.status NOT IN ('pending', 'cancelled');
    IF v_moved OR v_back OR v_approved THEN
      -- Its confirmation not sent yet and still due (the claim's own
      -- rule, 067): nothing has been said, so the new time is simply
      -- what gets confirmed.
      v_pending := OLD.confirmation_at IS NULL
        AND OLD.previous_starts_at IS NULL
        AND OLD.time_set_at > NOW() - INTERVAL '30 minutes'
        AND (OLD.approved_at IS NOT NULL OR EXISTS (
          SELECT 1 FROM calendars c WHERE c.id = NEW.calendar_id AND c.confirm_enabled
        ));
      NEW.time_set_at    := NOW();
      NEW.reminder_at    := NULL;
      NEW.reminder_error := NULL;
      IF v_moved AND NOT v_back AND NOT v_approved AND NOT v_pending
         AND OLD.status IN ('scheduled', 'confirmed')
         AND NEW.status IN ('scheduled', 'confirmed')
      THEN
        -- "Before" is the time the customer knows: moved twice before
        -- they were told, it stays the first one; moved back to it, there
        -- is nothing to tell (an undo).
        IF OLD.previous_starts_at IS NOT NULL AND OLD.reschedule_notice_at IS NULL THEN
          NEW.previous_starts_at := CASE
            WHEN NEW.starts_at = OLD.previous_starts_at THEN NULL
            ELSE OLD.previous_starts_at
          END;
        ELSE
          NEW.previous_starts_at := OLD.starts_at;
        END IF;
        NEW.reschedule_notice_at    := NULL;
        NEW.reschedule_notice_error := NULL;
      ELSE
        NEW.confirmation_at         := NULL;
        NEW.confirmation_error      := NULL;
        NEW.previous_starts_at      := NULL;
        NEW.reschedule_notice_at    := NULL;
        NEW.reschedule_notice_error := NULL;
      END IF;
      -- Approved just now, or approved once and since moved.
      NEW.approved_at := CASE WHEN v_approved THEN NOW() ELSE NULL END;
    END IF;
  END IF;
  IF NEW.contact_id IS NOT NULL
     AND (TG_OP = 'INSERT' OR NEW.contact_id IS DISTINCT FROM OLD.contact_id)
     AND NOT EXISTS (
       SELECT 1 FROM contacts c
       WHERE c.id = NEW.contact_id AND c.account_id = NEW.account_id
     )
  THEN
    RAISE EXCEPTION 'Contato não pertence a este CRM' USING ERRCODE = '23503';
  END IF;
  -- An occurrence belongs to a series of its own CRM.
  IF NEW.series_id IS NOT NULL
     AND (TG_OP = 'INSERT' OR NEW.series_id IS DISTINCT FROM OLD.series_id)
     AND NOT EXISTS (
       SELECT 1 FROM calendar_series s
       WHERE s.id = NEW.series_id AND s.account_id = NEW.account_id
     )
  THEN
    RAISE EXCEPTION 'Repetição não pertence a este CRM' USING ERRCODE = '23503';
  END IF;
  RETURN NEW;
END;
$$;


-- ============================================================
-- 5. What to tell customers now — 067's claim, plus the reschedule
--    notice, and a series confirmed once
--
--   confirmation  as in 067, unless it was moved (the notice tells
--                 that); of a series, only its first occurrence
--                 (nothing earlier in it that is still on).
--   reschedule    the agenda tells on its own ('auto'), the
--                 appointment was moved in the last 30 minutes and is
--                 still ahead and on, and nobody told yet.
--   reminder      as in 067.
-- ============================================================
CREATE OR REPLACE FUNCTION public.claim_calendar_notifications(
  p_limit    INT  DEFAULT 50,
  p_event_id UUID DEFAULT NULL
)
RETURNS TABLE (
  event_id          UUID,
  notification      TEXT,
  account_id        UUID,
  contact_id        UUID,
  starts_at         TIMESTAMPTZ,
  calendar_name     TEXT,
  timezone          TEXT,
  message_text      TEXT,
  template_name     TEXT,
  template_language TEXT
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  RETURN QUERY
  WITH due AS (
    SELECT e.id
    FROM calendar_events e
    JOIN calendars c ON c.id = e.calendar_id
    WHERE (c.confirm_enabled OR e.approved_at IS NOT NULL)
      AND e.confirmation_at IS NULL
      AND e.kind = 'appointment'
      AND e.contact_id IS NOT NULL
      AND e.notify
      AND e.status IN ('scheduled', 'confirmed')
      AND e.starts_at > NOW()
      AND e.time_set_at > NOW() - INTERVAL '30 minutes'
      -- Moved: the reschedule notice tells it, not a second confirmation.
      AND e.previous_starts_at IS NULL
      AND (e.series_id IS NULL OR NOT EXISTS (
        SELECT 1 FROM calendar_events f
        WHERE f.series_id = e.series_id
          AND f.id <> e.id
          AND f.status <> 'cancelled'
          AND f.starts_at < e.starts_at
      ))
      AND (p_event_id IS NULL OR e.id = p_event_id)
    ORDER BY e.time_set_at
    LIMIT GREATEST(COALESCE(p_limit, 50), 1)
    FOR UPDATE OF e SKIP LOCKED
  ),
  claimed AS (
    UPDATE calendar_events e
    SET confirmation_at = NOW(), confirmation_error = NULL
    FROM due
    WHERE e.id = due.id
    RETURNING e.id, e.account_id, e.contact_id, e.calendar_id, e.starts_at
  )
  SELECT
    k.id, 'confirmation'::TEXT, k.account_id, k.contact_id, k.starts_at,
    c.name, c.timezone, c.confirm_text, c.confirm_template, c.confirm_template_language
  FROM claimed k
  JOIN calendars c ON c.id = k.calendar_id;

  RETURN QUERY
  WITH due AS (
    SELECT e.id
    FROM calendar_events e
    JOIN calendars c ON c.id = e.calendar_id
    WHERE c.reschedule_mode = 'auto'
      AND e.previous_starts_at IS NOT NULL
      AND e.reschedule_notice_at IS NULL
      AND e.kind = 'appointment'
      AND e.contact_id IS NOT NULL
      AND e.notify
      AND e.status IN ('scheduled', 'confirmed')
      AND e.starts_at > NOW()
      AND e.time_set_at > NOW() - INTERVAL '30 minutes'
      AND (p_event_id IS NULL OR e.id = p_event_id)
    ORDER BY e.time_set_at
    LIMIT GREATEST(COALESCE(p_limit, 50), 1)
    FOR UPDATE OF e SKIP LOCKED
  ),
  claimed AS (
    UPDATE calendar_events e
    SET reschedule_notice_at = NOW(), reschedule_notice_error = NULL
    FROM due
    WHERE e.id = due.id
    RETURNING e.id, e.account_id, e.contact_id, e.calendar_id, e.starts_at
  )
  SELECT
    k.id, 'reschedule'::TEXT, k.account_id, k.contact_id, k.starts_at,
    c.name, c.timezone, c.reschedule_text, c.reschedule_template, c.reschedule_template_language
  FROM claimed k
  JOIN calendars c ON c.id = k.calendar_id;

  RETURN QUERY
  WITH due AS (
    SELECT e.id
    FROM calendar_events e
    JOIN calendars c ON c.id = e.calendar_id
    WHERE c.reminder_enabled
      AND e.reminder_at IS NULL
      AND e.kind = 'appointment'
      AND e.contact_id IS NOT NULL
      AND e.notify
      AND e.status IN ('scheduled', 'confirmed')
      AND e.starts_at > NOW()
      AND e.starts_at - make_interval(hours => c.reminder_hours) <= NOW()
      AND e.time_set_at <= e.starts_at - make_interval(hours => c.reminder_hours)
      AND (p_event_id IS NULL OR e.id = p_event_id)
    ORDER BY e.starts_at
    LIMIT GREATEST(COALESCE(p_limit, 50), 1)
    FOR UPDATE OF e SKIP LOCKED
  ),
  claimed AS (
    UPDATE calendar_events e
    SET reminder_at = NOW(), reminder_error = NULL
    FROM due
    WHERE e.id = due.id
    RETURNING e.id, e.account_id, e.contact_id, e.calendar_id, e.starts_at
  )
  SELECT
    k.id, 'reminder'::TEXT, k.account_id, k.contact_id, k.starts_at,
    c.name, c.timezone, c.reminder_text, c.reminder_template, c.reminder_template_language
  FROM claimed k
  JOIN calendars c ON c.id = k.calendar_id;
END;
$$;

ALTER FUNCTION public.claim_calendar_notifications(INT, UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.claim_calendar_notifications(INT, UUID) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.claim_calendar_notifications(INT, UUID) TO service_role;


-- "Perguntar antes": the person who moved it chose to tell the
-- customer. Claimed whatever the agenda's mode, once; the server
-- route checks the event is of the caller's CRM before calling this.
CREATE OR REPLACE FUNCTION public.claim_calendar_reschedule(p_event_id UUID)
RETURNS TABLE (
  event_id          UUID,
  notification      TEXT,
  account_id        UUID,
  contact_id        UUID,
  starts_at         TIMESTAMPTZ,
  calendar_name     TEXT,
  timezone          TEXT,
  message_text      TEXT,
  template_name     TEXT,
  template_language TEXT
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  RETURN QUERY
  WITH claimed AS (
    UPDATE calendar_events e
    SET reschedule_notice_at = NOW(), reschedule_notice_error = NULL
    WHERE e.id = p_event_id
      AND e.previous_starts_at IS NOT NULL
      AND e.reschedule_notice_at IS NULL
      AND e.kind = 'appointment'
      AND e.contact_id IS NOT NULL
      AND e.notify
      AND e.status IN ('scheduled', 'confirmed')
      AND e.starts_at > NOW()
    RETURNING e.id, e.account_id, e.contact_id, e.calendar_id, e.starts_at
  )
  SELECT
    k.id, 'reschedule'::TEXT, k.account_id, k.contact_id, k.starts_at,
    c.name, c.timezone, c.reschedule_text, c.reschedule_template, c.reschedule_template_language
  FROM claimed k
  JOIN calendars c ON c.id = k.calendar_id;
END;
$$;

ALTER FUNCTION public.claim_calendar_reschedule(UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.claim_calendar_reschedule(UUID) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.claim_calendar_reschedule(UUID) TO service_role;


-- ============================================================
-- 4. Repeating: the days, creating, changing, keeping it going
-- ============================================================

-- The days a rule falls on within [p_from, p_to], in order. Pure.
-- The screen has the same rule in src/lib/agenda/recurrence.ts.
CREATE OR REPLACE FUNCTION public.calendar_series_dates(
  p_freq     TEXT,
  p_interval INT,
  p_weekdays SMALLINT[],
  p_start    DATE,
  p_from     DATE,
  p_to       DATE
)
RETURNS SETOF DATE
LANGUAGE sql
IMMUTABLE
SET search_path = public
AS $$
  SELECT d FROM (
    SELECT g::DATE AS d
    FROM generate_series(GREATEST(p_from, p_start)::TIMESTAMP, p_to::TIMESTAMP, INTERVAL '1 day') AS g
    WHERE p_freq = 'weekly'
      AND EXTRACT(ISODOW FROM g)::SMALLINT = ANY (p_weekdays)
      -- Weeks counted from the Monday of the first week.
      AND ((g::DATE - (p_start - (EXTRACT(ISODOW FROM p_start)::INT - 1))) / 7) % GREATEST(p_interval, 1) = 0
    UNION ALL
    SELECT (p_start + make_interval(months => n * GREATEST(p_interval, 1)))::DATE AS d
    FROM generate_series(0, 600) AS n
    WHERE p_freq = 'monthly'
      -- 31 January + 1 month is 28 February: that month has no 31st.
      AND EXTRACT(DAY FROM p_start + make_interval(months => n * GREATEST(p_interval, 1)))
          = EXTRACT(DAY FROM p_start)
      AND (p_start + make_interval(months => n * GREATEST(p_interval, 1)))::DATE
          BETWEEN GREATEST(p_from, p_start) AND p_to
  ) days
  ORDER BY d;
$$;

REVOKE ALL ON FUNCTION public.calendar_series_dates(TEXT, INT, SMALLINT[], DATE, DATE, DATE) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.calendar_series_dates(TEXT, INT, SMALLINT[], DATE, DATE, DATE) TO authenticated, service_role;


-- Create a repeating appointment, or (p_dry_run) only say which of its
-- days are free. Creates the days up to 12 weeks ahead (or to its end);
-- a day that is taken is skipped and reported, the rest are booked.
-- SECURITY INVOKER: the caller's own rights (agents and above) apply.
--
-- p_series: calendar_id, contact_id, title, notes, notify, status,
-- freq, interval_count, weekdays, start_date, start_time,
-- duration_minutes, until_date, max_count.
CREATE OR REPLACE FUNCTION public.calendar_series_create(
  p_series  JSONB,
  p_dry_run BOOLEAN DEFAULT FALSE
)
RETURNS TABLE (
  r_series UUID,
  r_day    DATE,
  r_starts TIMESTAMPTZ,
  r_busy   BOOLEAN,
  r_event  UUID
)
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public
AS $$
DECLARE
  v_calendar   calendars;
  v_freq       TEXT := p_series ->> 'freq';
  v_interval   INT := COALESCE(NULLIF(p_series ->> 'interval_count', '')::INT, 1);
  v_weekdays   SMALLINT[];
  v_start_date DATE := (p_series ->> 'start_date')::DATE;
  v_start_time TIME := (p_series ->> 'start_time')::TIME;
  v_duration   INT := (p_series ->> 'duration_minutes')::INT;
  v_until      DATE := NULLIF(p_series ->> 'until_date', '')::DATE;
  v_count      INT := NULLIF(p_series ->> 'max_count', '')::INT;
  v_contact    UUID := NULLIF(p_series ->> 'contact_id', '')::UUID;
  v_title      TEXT := NULLIF(btrim(COALESCE(p_series ->> 'title', '')), '');
  v_notes      TEXT := NULLIF(btrim(COALESCE(p_series ->> 'notes', '')), '');
  v_notify     BOOLEAN := COALESCE((p_series ->> 'notify')::BOOLEAN, TRUE);
  v_status     TEXT := COALESCE(NULLIF(p_series ->> 'status', ''), 'scheduled');
  v_horizon    DATE;
  v_series     UUID;
  v_day        DATE;
  v_starts     TIMESTAMPTZ;
  v_ends       TIMESTAMPTZ;
  v_busy       BOOLEAN;
  v_event      UUID;
  v_n          INT := 0;
BEGIN
  SELECT * INTO v_calendar FROM calendars WHERE id = NULLIF(p_series ->> 'calendar_id', '')::UUID;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Agenda não encontrada' USING ERRCODE = 'P0002';
  END IF;
  IF NOT is_account_member(v_calendar.account_id, 'agent') THEN
    RAISE EXCEPTION 'Sem permissão para marcar nesta agenda' USING ERRCODE = '42501';
  END IF;
  IF v_freq IS NULL OR v_freq NOT IN ('weekly', 'monthly') THEN
    RAISE EXCEPTION 'Repetição inválida' USING ERRCODE = '22023';
  END IF;
  IF v_start_date IS NULL OR v_start_time IS NULL THEN
    RAISE EXCEPTION 'Informe quando começa' USING ERRCODE = '22023';
  END IF;
  IF v_duration IS NULL OR v_duration NOT BETWEEN 5 AND 1440 THEN
    RAISE EXCEPTION 'Duração inválida' USING ERRCODE = '22023';
  END IF;
  IF v_interval NOT BETWEEN 1 AND 12 THEN
    RAISE EXCEPTION 'Intervalo inválido' USING ERRCODE = '22023';
  END IF;
  IF v_count IS NOT NULL AND v_count NOT BETWEEN 1 AND 500 THEN
    RAISE EXCEPTION 'Número de vezes inválido' USING ERRCODE = '22023';
  END IF;
  IF v_until IS NOT NULL AND v_until < v_start_date THEN
    RAISE EXCEPTION 'O fim é antes do começo' USING ERRCODE = '22023';
  END IF;
  IF v_status NOT IN ('scheduled', 'confirmed') THEN
    RAISE EXCEPTION 'Situação inválida' USING ERRCODE = '22023';
  END IF;
  IF v_contact IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM contacts c WHERE c.id = v_contact AND c.account_id = v_calendar.account_id
  ) THEN
    RAISE EXCEPTION 'Contato não pertence a este CRM' USING ERRCODE = '23503';
  END IF;

  IF v_freq = 'weekly' THEN
    SELECT array_agg(DISTINCT x::SMALLINT ORDER BY x::SMALLINT)
    INTO v_weekdays
    FROM jsonb_array_elements_text(COALESCE(p_series -> 'weekdays', '[]'::JSONB)) AS x
    WHERE x ~ '^[1-7]$';
    IF v_weekdays IS NULL THEN
      v_weekdays := ARRAY[EXTRACT(ISODOW FROM v_start_date)::SMALLINT];
    END IF;
  END IF;

  v_horizon := LEAST(
    COALESCE(v_until, 'infinity'::DATE),
    GREATEST(v_start_date, (NOW() AT TIME ZONE v_calendar.timezone)::DATE) + 84
  );

  IF NOT p_dry_run THEN
    INSERT INTO calendar_series (
      account_id, calendar_id, contact_id, title, notes, notify,
      freq, interval_count, weekdays, start_date, start_time, duration_minutes,
      timezone, until_date, max_count, created_by
    ) VALUES (
      v_calendar.account_id, v_calendar.id, v_contact, v_title, v_notes, v_notify,
      v_freq, v_interval, v_weekdays, v_start_date, v_start_time, v_duration,
      v_calendar.timezone, v_until, v_count, auth.uid()
    )
    RETURNING id INTO v_series;
  END IF;

  FOR v_day IN
    SELECT d FROM calendar_series_dates(v_freq, v_interval, v_weekdays, v_start_date, v_start_date, v_horizon) AS d
  LOOP
    EXIT WHEN v_count IS NOT NULL AND v_n >= v_count;
    -- A first batch of 12 weeks of every weekday is 84; no rule needs more.
    EXIT WHEN v_n >= 200;
    v_n := v_n + 1;
    v_starts := (v_day + v_start_time) AT TIME ZONE v_calendar.timezone;
    v_ends := v_starts + make_interval(mins => v_duration);
    v_busy := EXISTS (
      SELECT 1 FROM calendar_events e
      WHERE e.calendar_id = v_calendar.id
        AND e.status <> 'cancelled'
        AND e.starts_at < v_ends
        AND e.ends_at > v_starts
    );
    v_event := NULL;
    IF NOT p_dry_run AND NOT v_busy THEN
      BEGIN
        INSERT INTO calendar_events (
          account_id, calendar_id, kind, contact_id, title, notes,
          starts_at, ends_at, status, notify, created_by, series_id
        ) VALUES (
          v_calendar.account_id, v_calendar.id, 'appointment', v_contact, v_title, v_notes,
          v_starts, v_ends, v_status, v_notify, auth.uid(), v_series
        )
        RETURNING id INTO v_event;
      EXCEPTION WHEN exclusion_violation THEN
        v_busy := TRUE;
      END;
    END IF;
    r_series := v_series;
    r_day := v_day;
    r_starts := v_starts;
    r_busy := v_busy;
    r_event := v_event;
    RETURN NEXT;
  END LOOP;

  IF NOT p_dry_run THEN
    UPDATE calendar_series
    SET generated_until = v_horizon, generated_count = v_n
    WHERE id = v_series;
  END IF;
END;
$$;

REVOKE ALL ON FUNCTION public.calendar_series_create(JSONB, BOOLEAN) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.calendar_series_create(JSONB, BOOLEAN) TO authenticated, service_role;


-- Change "este e os próximos" (p_scope 'following') or "todos"
-- ('all': every occurrence still ahead) of a series, starting from
-- one of its occurrences. Only what is still on (scheduled,
-- confirmed, pending) changes; done, missed and cancelled are history.
--
--   update  p_patch may carry delta_minutes (moved by), duration_minutes,
--           calendar_id, title, notes, contact_id, notify. The rule is
--           changed with it, so what is created later follows.
--   cancel  cancelled, and the series stops.
--   delete  deleted, and the series stops.
--
-- A day the move would collide on is left as it was and reported.
-- Of the moved ones only the first is told about it (the customer
-- hears "foi remarcado" once, not twelve times): r_notice is that one,
-- for the screen to offer the notice on ('ask').
--
-- A function's signature cannot change under CREATE OR REPLACE; this
-- one is new in 089, so a re-run finds the same one.
CREATE OR REPLACE FUNCTION public.calendar_series_apply(
  p_event_id UUID,
  p_scope    TEXT,
  p_action   TEXT,
  p_patch    JSONB DEFAULT '{}'::JSONB
)
RETURNS TABLE (r_changed INT, r_busy DATE[], r_notice UUID)
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public
AS $$
DECLARE
  v_pivot    calendar_events;
  v_series   calendar_series;
  v_patch    JSONB := COALESCE(p_patch, '{}'::JSONB);
  v_delta    INT := COALESCE(NULLIF(v_patch ->> 'delta_minutes', '')::INT, 0);
  v_duration INT := NULLIF(v_patch ->> 'duration_minutes', '')::INT;
  v_calendar UUID := NULLIF(v_patch ->> 'calendar_id', '')::UUID;
  v_changed  INT := 0;
  v_busy     DATE[] := '{}';
  v_moved    UUID[] := '{}';
  v_old      TIMESTAMP;
  v_new      TIMESTAMP;
  v_shift    INT;
  r          calendar_events;
BEGIN
  IF p_scope NOT IN ('following', 'all') OR p_action NOT IN ('update', 'cancel', 'delete') THEN
    RAISE EXCEPTION 'Pedido inválido' USING ERRCODE = '22023';
  END IF;
  SELECT * INTO v_pivot FROM calendar_events WHERE id = p_event_id;
  IF NOT FOUND OR v_pivot.series_id IS NULL THEN
    RAISE EXCEPTION 'Este horário não faz parte de uma repetição' USING ERRCODE = 'P0002';
  END IF;
  IF NOT is_account_member(v_pivot.account_id, 'agent') THEN
    RAISE EXCEPTION 'Sem permissão para alterar esta agenda' USING ERRCODE = '42501';
  END IF;
  SELECT * INTO v_series FROM calendar_series WHERE id = v_pivot.series_id;
  IF v_duration IS NOT NULL AND v_duration NOT BETWEEN 5 AND 1440 THEN
    RAISE EXCEPTION 'Duração inválida' USING ERRCODE = '22023';
  END IF;

  FOR r IN
    SELECT e.* FROM calendar_events e
    WHERE e.series_id = v_series.id
      AND e.status IN ('scheduled', 'confirmed', 'pending')
      AND CASE WHEN p_scope = 'all' THEN e.ends_at > NOW() ELSE e.starts_at >= v_pivot.starts_at END
    ORDER BY e.starts_at
  LOOP
    BEGIN
      IF p_action = 'delete' THEN
        DELETE FROM calendar_events WHERE id = r.id;
      ELSIF p_action = 'cancel' THEN
        UPDATE calendar_events SET status = 'cancelled' WHERE id = r.id;
      ELSE
        UPDATE calendar_events SET
          starts_at   = r.starts_at + make_interval(mins => v_delta),
          ends_at     = CASE
                          WHEN v_duration IS NOT NULL
                            THEN r.starts_at + make_interval(mins => v_delta + v_duration)
                          ELSE r.ends_at + make_interval(mins => v_delta)
                        END,
          calendar_id = COALESCE(v_calendar, r.calendar_id),
          title       = CASE WHEN v_patch ? 'title'
                          THEN NULLIF(btrim(COALESCE(v_patch ->> 'title', '')), '') ELSE r.title END,
          notes       = CASE WHEN v_patch ? 'notes'
                          THEN NULLIF(btrim(COALESCE(v_patch ->> 'notes', '')), '') ELSE r.notes END,
          contact_id  = CASE WHEN v_patch ? 'contact_id'
                          THEN NULLIF(v_patch ->> 'contact_id', '')::UUID ELSE r.contact_id END,
          notify      = CASE WHEN v_patch ? 'notify'
                          THEN (v_patch ->> 'notify')::BOOLEAN ELSE r.notify END
        WHERE id = r.id;
        IF v_delta <> 0 OR (v_calendar IS NOT NULL AND v_calendar <> r.calendar_id) THEN
          v_moved := v_moved || r.id;
        END IF;
      END IF;
      v_changed := v_changed + 1;
    EXCEPTION WHEN exclusion_violation THEN
      v_busy := v_busy || ((r.starts_at + make_interval(mins => v_delta)) AT TIME ZONE v_series.timezone)::DATE;
    END;
  END LOOP;

  -- Told once: only the first moved one keeps "it was moved" (the
  -- notice goes on it); the rest moved with the series.
  IF cardinality(v_moved) > 1 THEN
    UPDATE calendar_events
    SET previous_starts_at = NULL
    WHERE id = ANY (v_moved[2:]);
  END IF;

  IF p_action IN ('cancel', 'delete') THEN
    UPDATE calendar_series SET ended_at = NOW() WHERE id = v_series.id;
  ELSE
    IF v_delta <> 0 THEN
      v_old := v_pivot.starts_at AT TIME ZONE v_series.timezone;
      v_new := (v_pivot.starts_at + make_interval(mins => v_delta)) AT TIME ZONE v_series.timezone;
      v_shift := v_new::DATE - v_old::DATE;
    ELSE
      v_shift := 0;
    END IF;
    UPDATE calendar_series SET
      start_time       = CASE WHEN v_delta <> 0 THEN v_new::TIME ELSE start_time END,
      start_date       = start_date + v_shift,
      weekdays         = CASE
                           WHEN weekdays IS NULL OR v_shift = 0 THEN weekdays
                           ELSE ARRAY(
                             SELECT DISTINCT ((((w - 1 + v_shift) % 7) + 7) % 7 + 1)::SMALLINT
                             FROM unnest(weekdays) AS w
                             ORDER BY 1
                           )
                         END,
      until_date       = CASE WHEN until_date IS NULL THEN NULL ELSE until_date + v_shift END,
      duration_minutes = COALESCE(v_duration, duration_minutes),
      calendar_id      = COALESCE(v_calendar, calendar_id),
      title            = CASE WHEN v_patch ? 'title'
                           THEN NULLIF(btrim(COALESCE(v_patch ->> 'title', '')), '') ELSE title END,
      notes            = CASE WHEN v_patch ? 'notes'
                           THEN NULLIF(btrim(COALESCE(v_patch ->> 'notes', '')), '') ELSE notes END,
      contact_id       = CASE WHEN v_patch ? 'contact_id'
                           THEN NULLIF(v_patch ->> 'contact_id', '')::UUID ELSE contact_id END,
      notify           = CASE WHEN v_patch ? 'notify'
                           THEN (v_patch ->> 'notify')::BOOLEAN ELSE notify END,
      -- Moved by whole days: what was already created moved along.
      generated_until  = CASE WHEN generated_until IS NULL THEN NULL ELSE generated_until + v_shift END
    WHERE id = v_series.id;
  END IF;

  r_changed := v_changed;
  r_busy := v_busy;
  r_notice := v_moved[1];
  RETURN NEXT;
END;
$$;

REVOKE ALL ON FUNCTION public.calendar_series_apply(UUID, TEXT, TEXT, JSONB) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.calendar_series_apply(UUID, TEXT, TEXT, JSONB) TO authenticated, service_role;


-- The scheduler: create the occurrences that came into each series'
-- 12-week window. A taken day is skipped (the series goes on).
-- Returns how many were created.
CREATE OR REPLACE FUNCTION public.calendar_series_extend()
RETURNS INT
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  s         calendar_series;
  v_active  BOOLEAN;
  v_horizon DATE;
  v_day     DATE;
  v_starts  TIMESTAMPTZ;
  v_n       INT;
  v_created INT := 0;
BEGIN
  FOR s IN
    SELECT * FROM calendar_series
    WHERE ended_at IS NULL
      AND (max_count IS NULL OR generated_count < max_count)
      AND (until_date IS NULL OR generated_until IS NULL OR generated_until < until_date)
      AND (generated_until IS NULL
           OR generated_until < GREATEST(start_date, (NOW() AT TIME ZONE timezone)::DATE) + 84)
    ORDER BY generated_until NULLS FIRST
    LIMIT 200
    FOR UPDATE SKIP LOCKED
  LOOP
    SELECT is_active INTO v_active FROM calendars WHERE id = s.calendar_id;
    -- An archived agenda takes no new bookings.
    CONTINUE WHEN NOT COALESCE(v_active, FALSE);
    -- The same window as when it was created: 12 weeks from its first
    -- day, or from today once that has passed.
    v_horizon := LEAST(
      COALESCE(s.until_date, 'infinity'::DATE),
      GREATEST(s.start_date, (NOW() AT TIME ZONE s.timezone)::DATE) + 84
    );
    v_n := s.generated_count;
    FOR v_day IN
      SELECT d FROM calendar_series_dates(
        s.freq, s.interval_count, s.weekdays, s.start_date,
        COALESCE(s.generated_until + 1, s.start_date), v_horizon
      ) AS d
    LOOP
      EXIT WHEN s.max_count IS NOT NULL AND v_n >= s.max_count;
      v_n := v_n + 1;
      v_starts := (v_day + s.start_time) AT TIME ZONE s.timezone;
      BEGIN
        INSERT INTO calendar_events (
          account_id, calendar_id, kind, contact_id, title, notes,
          starts_at, ends_at, status, notify, created_by, series_id
        ) VALUES (
          s.account_id, s.calendar_id, 'appointment', s.contact_id, s.title, s.notes,
          v_starts, v_starts + make_interval(mins => s.duration_minutes),
          'scheduled', s.notify, s.created_by, s.id
        );
        v_created := v_created + 1;
      EXCEPTION WHEN exclusion_violation THEN
        NULL; -- that day is taken; the series goes on
      END;
    END LOOP;
    UPDATE calendar_series
    SET generated_until = GREATEST(COALESCE(generated_until, v_horizon), v_horizon),
        generated_count = v_n
    WHERE id = s.id;
  END LOOP;
  RETURN v_created;
END;
$$;

ALTER FUNCTION public.calendar_series_extend() OWNER TO postgres;
REVOKE ALL ON FUNCTION public.calendar_series_extend() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.calendar_series_extend() TO service_role;
