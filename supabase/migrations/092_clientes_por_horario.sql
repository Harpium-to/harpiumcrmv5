-- ============================================================
-- 092 — Clientes por horário.
--
-- An agenda can take more than one person at the same time: a personal
-- trainer with 3 students, a class with a few places.
--
--   calendars.capacity (1 to 10, default 1): how many appointments may
--   run at the same time. 1 keeps the rule every agenda has today.
--
-- 067's fixed rule (calendar_events_no_overlap, an EXCLUDE that lets
-- nothing overlap) gives way to a trigger that counts:
--   - an appointment fits while the most appointments running at once
--     inside its time stays under the capacity. With 2 spots, someone at
--     10:00-10:30 and someone at 10:30-11:00 are never there together,
--     so a 10:00-11:00 still fits beside them;
--   - a block fills every spot: it only goes on an empty time, and no
--     appointment goes over it;
--   - the same contact twice at the same time on one agenda is refused
--     (almost always a mistake).
-- A refusal raises SQLSTATE 23P01 (exclusion_violation), the code the
-- EXCLUDE raised, so every caller that says "horário ocupado" (the
-- agenda, the public link, the AI agents, the Harpi, the repetitions of
-- 089) keeps working unchanged. DETAIL says which: 'full' (one spot,
-- or a block), 'no_spot' (every spot of a multi-spot agenda taken:
-- "lotado") or 'same_contact'.
--
-- Two bookings for the last spot at the same instant: each takes a
-- transaction advisory lock on its agenda before counting, so the
-- second waits for the first and then counts it.
--
-- Dropping the EXCLUDE makes the Supabase SQL editor warn about a
-- destructive operation. No row is deleted.
-- ============================================================

-- ------------------------------------------------------------
-- 1. How many at the same time
-- ------------------------------------------------------------

ALTER TABLE public.calendars ADD COLUMN IF NOT EXISTS capacity SMALLINT NOT NULL DEFAULT 1;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'calendars_capacity_check'
      AND conrelid = 'public.calendars'::regclass
  ) THEN
    ALTER TABLE public.calendars
      ADD CONSTRAINT calendars_capacity_check CHECK (capacity BETWEEN 1 AND 10);
  END IF;
END $$;

COMMENT ON COLUMN public.calendars.capacity IS
  'How many appointments may run at the same time on this agenda (1-10). A block takes every spot. 092.';

-- ------------------------------------------------------------
-- 2. Does it fit?
-- ------------------------------------------------------------

-- NULL when [p_starts_at, p_ends_at) fits on the agenda; otherwise why
-- not: 'full' (taken on a one-spot agenda, or a block there), 'no_spot'
-- (every spot of a multi-spot agenda taken) or 'same_contact'.
-- p_exclude_id leaves out the event being moved.
CREATE OR REPLACE FUNCTION public.calendar_slot_conflict(
  p_calendar_id UUID,
  p_starts_at   TIMESTAMPTZ,
  p_ends_at     TIMESTAMPTZ,
  p_kind        TEXT DEFAULT 'appointment',
  p_contact_id  UUID DEFAULT NULL,
  p_exclude_id  UUID DEFAULT NULL
)
RETURNS TEXT
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_account  UUID;
  v_capacity INT;
  v_peak     INT;
BEGIN
  SELECT account_id, capacity INTO v_account, v_capacity
  FROM calendars WHERE id = p_calendar_id;
  IF NOT FOUND THEN
    RETURN NULL; -- the foreign key answers for a missing agenda
  END IF;
  -- Someone signed in only learns about their own CRM's agendas. The
  -- server (service role, cron) has no user and sees them all.
  IF auth.uid() IS NOT NULL AND NOT public.is_account_member(v_account) THEN
    RAISE EXCEPTION 'Agenda não encontrada' USING ERRCODE = '42501';
  END IF;
  v_capacity := GREATEST(COALESCE(v_capacity, 1), 1);

  -- One spot, or a block: anything there at all is in the way (067).
  IF v_capacity = 1 OR p_kind = 'block' THEN
    IF EXISTS (
      SELECT 1 FROM calendar_events e
      WHERE e.calendar_id = p_calendar_id
        AND e.status <> 'cancelled'
        AND (p_exclude_id IS NULL OR e.id <> p_exclude_id)
        AND e.starts_at < p_ends_at
        AND e.ends_at > p_starts_at
    ) THEN
      RETURN 'full';
    END IF;
    RETURN NULL;
  END IF;

  -- A block there takes every spot.
  IF EXISTS (
    SELECT 1 FROM calendar_events e
    WHERE e.calendar_id = p_calendar_id
      AND e.status <> 'cancelled'
      AND e.kind = 'block'
      AND (p_exclude_id IS NULL OR e.id <> p_exclude_id)
      AND e.starts_at < p_ends_at
      AND e.ends_at > p_starts_at
  ) THEN
    RETURN 'full';
  END IF;

  -- The same person twice at once.
  IF p_contact_id IS NOT NULL AND EXISTS (
    SELECT 1 FROM calendar_events e
    WHERE e.calendar_id = p_calendar_id
      AND e.status <> 'cancelled'
      AND e.contact_id = p_contact_id
      AND (p_exclude_id IS NULL OR e.id <> p_exclude_id)
      AND e.starts_at < p_ends_at
      AND e.ends_at > p_starts_at
  ) THEN
    RETURN 'same_contact';
  END IF;

  -- The most appointments running at once inside the new one's time.
  -- The count only rises where one starts, so its start and the starts
  -- that fall inside it are enough to look at.
  SELECT COALESCE(MAX((
    SELECT count(*) FROM calendar_events e
    WHERE e.calendar_id = p_calendar_id
      AND e.status <> 'cancelled'
      AND (p_exclude_id IS NULL OR e.id <> p_exclude_id)
      AND e.starts_at <= pt.at
      AND e.ends_at > pt.at
  )), 0)
  INTO v_peak
  FROM (
    SELECT p_starts_at AS at
    UNION
    SELECT e.starts_at FROM calendar_events e
    WHERE e.calendar_id = p_calendar_id
      AND e.status <> 'cancelled'
      AND (p_exclude_id IS NULL OR e.id <> p_exclude_id)
      AND e.starts_at > p_starts_at
      AND e.starts_at < p_ends_at
  ) AS pt;

  IF v_peak >= v_capacity THEN
    RETURN 'no_spot';
  END IF;
  RETURN NULL;
END;
$$;

ALTER FUNCTION public.calendar_slot_conflict(UUID, TIMESTAMPTZ, TIMESTAMPTZ, TEXT, UUID, UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.calendar_slot_conflict(UUID, TIMESTAMPTZ, TIMESTAMPTZ, TEXT, UUID, UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.calendar_slot_conflict(UUID, TIMESTAMPTZ, TIMESTAMPTZ, TEXT, UUID, UUID) TO authenticated, service_role;

-- ------------------------------------------------------------
-- 3. The rule, on every booking and every move
-- ------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.calendar_events_check_room()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_conflict TEXT;
BEGIN
  IF NEW.status = 'cancelled' THEN
    RETURN NEW;
  END IF;
  -- A change that does not touch where or when (confirming, a note)
  -- is not checked again: lowering the spots later keeps what was booked.
  IF TG_OP = 'UPDATE'
     AND OLD.status <> 'cancelled'
     AND NEW.calendar_id = OLD.calendar_id
     AND NEW.starts_at = OLD.starts_at
     AND NEW.ends_at = OLD.ends_at
     AND NEW.kind = OLD.kind
     AND NEW.contact_id IS NOT DISTINCT FROM OLD.contact_id THEN
    RETURN NEW;
  END IF;

  -- One booking at a time per agenda, until this transaction ends.
  PERFORM pg_advisory_xact_lock(hashtextextended('calendar_events:' || NEW.calendar_id::TEXT, 0));

  v_conflict := public.calendar_slot_conflict(
    NEW.calendar_id, NEW.starts_at, NEW.ends_at, NEW.kind, NEW.contact_id,
    CASE WHEN TG_OP = 'UPDATE' THEN OLD.id END
  );
  IF v_conflict = 'same_contact' THEN
    RAISE EXCEPTION 'Esse cliente já está marcado nesse horário'
      USING ERRCODE = 'exclusion_violation', DETAIL = 'same_contact',
            CONSTRAINT = 'calendar_events_no_overlap';
  ELSIF v_conflict = 'no_spot' THEN
    RAISE EXCEPTION 'Esse horário já está lotado'
      USING ERRCODE = 'exclusion_violation', DETAIL = 'no_spot',
            CONSTRAINT = 'calendar_events_no_overlap';
  ELSIF v_conflict IS NOT NULL THEN
    RAISE EXCEPTION 'Esse horário já está ocupado'
      USING ERRCODE = 'exclusion_violation', DETAIL = 'full',
            CONSTRAINT = 'calendar_events_no_overlap';
  END IF;
  RETURN NEW;
END;
$$;

ALTER FUNCTION public.calendar_events_check_room() OWNER TO postgres;
REVOKE ALL ON FUNCTION public.calendar_events_check_room() FROM PUBLIC, anon, authenticated;

-- Named to run after the other BEFORE triggers, on the row as it will be.
DROP TRIGGER IF EXISTS zz_calendar_events_room ON public.calendar_events;
CREATE TRIGGER zz_calendar_events_room
  BEFORE INSERT OR UPDATE ON public.calendar_events
  FOR EACH ROW EXECUTE FUNCTION public.calendar_events_check_room();

-- What the counting reads, now that the EXCLUDE's index goes away.
CREATE INDEX IF NOT EXISTS idx_calendar_events_calendar_time
  ON public.calendar_events (calendar_id, starts_at, ends_at)
  WHERE status <> 'cancelled';

-- The fixed rule of 067 goes; the trigger above replaces it.
ALTER TABLE public.calendar_events DROP CONSTRAINT IF EXISTS calendar_events_no_overlap;

-- ------------------------------------------------------------
-- 4. Repeating appointments (089) count the same way
-- ------------------------------------------------------------
-- calendar_series_create checks each day before booking it; it now asks
-- calendar_slot_conflict. calendar_series_apply and _extend already
-- catch exclusion_violation, which the trigger raises.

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
    -- 092: the same count as the trigger (spots, blocks, the same contact).
    v_busy := public.calendar_slot_conflict(
      v_calendar.id, v_starts, v_ends, 'appointment', v_contact, NULL
    ) IS NOT NULL;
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
