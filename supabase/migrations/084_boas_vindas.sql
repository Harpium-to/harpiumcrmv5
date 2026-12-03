-- ============================================================
-- 084_boas_vindas.sql — the welcome questions and the pre-configuration
--
-- docs/plano-primeiros-passos.md, Fase 2.
--
--   account_setup gains     — the answers to the welcome questions, when
--                             they were answered or left for later, and
--                             the company's opening hours and timezone
--                             (until now only each agenda had hours, and
--                             "Fora do horário" was fixed at 18h–9h).
--   welcome_exempt          — CRMs that already existed when this ran do
--                             not get the welcome: they keep only the
--                             first-steps card (083). Set once, when the
--                             column is created.
--   account_setup_preset()  — the segment template a CRM would start
--                             from, for its own admins to preview.
--   account_setup_finish_welcome()
--                           — the owner (or an admin) saves the answers
--                             and applies the pre-configuration to their
--                             own CRM, in one transaction. Until now only
--                             the agency could apply a template (053).
--
-- The pre-configuration goes through the same engine as the agency's
-- templates (apply_crm_template_content / _calendars), so it is
-- additive: anything with the same name already in the CRM is left
-- alone, and automations are born OFF. It never creates setores: a
-- setor changes who receives a conversation, and that is a step the
-- client takes on purpose.
--
-- The segment (accounts.niche) is an agency-administered column (050);
-- the welcome lets the client correct it, through the function, because
-- it is the segment that picks the pre-configuration.
--
-- Idempotent — safe to run multiple times.
-- ============================================================

-- ------------------------------------------------------------
-- 1. Opening hours: one window, on the chosen weekdays.
--    { "days": [1,2,3,4,5], "opens": "08:00", "closes": "18:00" }
--    ISO weekdays (1 = Monday … 7 = Sunday). "closes" before "opens"
--    means the window crosses midnight (a bar: 18:00–02:00).
-- ------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.account_setup_valid_hours(p_hours JSONB)
RETURNS BOOLEAN
LANGUAGE plpgsql
IMMUTABLE
SET search_path = public
AS $$
DECLARE
  v_day JSONB;
BEGIN
  IF p_hours IS NULL THEN
    RETURN TRUE;
  END IF;
  IF jsonb_typeof(p_hours) <> 'object' OR jsonb_typeof(p_hours -> 'days') IS DISTINCT FROM 'array' THEN
    RETURN FALSE;
  END IF;
  IF jsonb_array_length(p_hours -> 'days') NOT BETWEEN 1 AND 7 THEN
    RETURN FALSE;
  END IF;
  FOR v_day IN SELECT * FROM jsonb_array_elements(p_hours -> 'days') LOOP
    IF v_day::TEXT !~ '^[1-7]$' THEN
      RETURN FALSE;
    END IF;
  END LOOP;
  IF COALESCE(p_hours ->> 'opens', '') !~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'
     OR COALESCE(p_hours ->> 'closes', '') !~ '^([01][0-9]|2[0-3]):[0-5][0-9]$' THEN
    RETURN FALSE;
  END IF;
  RETURN (p_hours ->> 'opens') <> (p_hours ->> 'closes');
END;
$$;

-- ------------------------------------------------------------
-- 2. The welcome, on the list's own row.
-- ------------------------------------------------------------
ALTER TABLE account_setup
  -- { "team": "solo" | "team", "team_size": n,
  --   "origins": [...], "wants": [...] } — the app owns the shape.
  ADD COLUMN IF NOT EXISTS welcome_answers JSONB NOT NULL DEFAULT '{}'::jsonb
    CHECK (jsonb_typeof(welcome_answers) = 'object' AND pg_column_size(welcome_answers) <= 4096),
  -- First time the questions were finished ("Começar").
  ADD COLUMN IF NOT EXISTS welcome_done_at TIMESTAMPTZ,
  -- "Configurar depois": the questions stop opening by themselves and
  -- become a step of the list.
  ADD COLUMN IF NOT EXISTS welcome_later_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS timezone TEXT
    CHECK (timezone IS NULL OR (length(timezone) <= 64 AND timezone ~ '^[A-Za-z]+(/[A-Za-z0-9_+-]+)*$')),
  ADD COLUMN IF NOT EXISTS business_hours JSONB
    CHECK (account_setup_valid_hours(business_hours));

-- CRMs that exist today never saw a welcome and should not start now:
-- marked once, the moment the column is created. Running this file
-- again later must not exempt the CRMs created in between.
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'account_setup' AND column_name = 'welcome_exempt'
  ) THEN
    ALTER TABLE account_setup ADD COLUMN welcome_exempt BOOLEAN NOT NULL DEFAULT FALSE;
    INSERT INTO account_setup (account_id, welcome_exempt)
    SELECT id, TRUE FROM accounts
    ON CONFLICT (account_id) DO UPDATE SET welcome_exempt = TRUE;
  END IF;
END;
$$;

-- ------------------------------------------------------------
-- 3. The template a CRM would start from.
--    The built-in template of the segment (the agency edits it in
--    /agencia/modelos), else the newest one the agency made for it,
--    else "Serviços" — the segments without a template of their own
--    start from there (plan, decision 3).
-- ------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.account_setup_preset(
  p_account_id UUID,
  p_niche      TEXT DEFAULT NULL
) RETURNS JSONB
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_niche    TEXT;
  v_tpl      crm_templates%ROWTYPE;
  v_fallback BOOLEAN := FALSE;
BEGIN
  IF NOT is_account_member(p_account_id, 'admin') THEN
    RAISE EXCEPTION 'Sem acesso a este CRM' USING ERRCODE = '42501';
  END IF;

  v_niche := COALESCE(
    NULLIF(btrim(p_niche), ''),
    (SELECT niche FROM accounts WHERE id = p_account_id)
  );

  SELECT * INTO v_tpl FROM crm_templates
  WHERE active AND niche = v_niche
  ORDER BY built_in DESC, updated_at DESC
  LIMIT 1;

  IF NOT FOUND THEN
    v_fallback := TRUE;
    SELECT * INTO v_tpl FROM crm_templates
    WHERE active AND (slug = 'servicos' OR niche = 'services')
    ORDER BY (slug = 'servicos') DESC, built_in DESC, updated_at DESC
    LIMIT 1;
  END IF;

  RETURN jsonb_build_object(
    'template_id', v_tpl.id,
    'template_name', v_tpl.name,
    'niche', v_niche,
    'fallback', v_fallback,
    'content', COALESCE(v_tpl.content, '{}'::jsonb),
    -- Someone already applied a template here (the agency during the
    -- implantation, or an earlier welcome): show what is there instead
    -- of building again.
    'applied_before', (
      SELECT count(*) FROM crm_template_applications WHERE account_id = p_account_id
    )
  );
END;
$$;

ALTER FUNCTION public.account_setup_preset(UUID, TEXT) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.account_setup_preset(UUID, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.account_setup_preset(UUID, TEXT) TO authenticated, service_role;

-- ------------------------------------------------------------
-- 4. Finish the welcome: save the answers, apply the pre-configuration.
--
--    p_company  { "name"?, "niche"?, "currency"? } — only what is sent
--               changes.
--    p_hours    opening hours, or NULL to keep what the CRM has.
--    p_content  template content (053 format) already narrowed by the
--               app to what the answers asked for; "teams" is ignored.
--
--    Returns what was created and what was already there:
--    { pipelines, stages, tags, custom_fields, quick_replies,
--      automations, calendars, skipped }.
-- ------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.account_setup_finish_welcome(
  p_account_id  UUID,
  p_company     JSONB,
  p_hours       JSONB,
  p_timezone    TEXT,
  p_answers     JSONB,
  p_content     JSONB,
  p_template_id UUID DEFAULT NULL
) RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_status    TEXT;
  v_name      TEXT := btrim(COALESCE(p_company ->> 'name', ''));
  v_niche     TEXT := NULLIF(btrim(COALESCE(p_company ->> 'niche', '')), '');
  v_currency  TEXT := NULLIF(btrim(COALESCE(p_company ->> 'currency', '')), '');
  v_timezone  TEXT := NULLIF(btrim(COALESCE(p_timezone, '')), '');
  v_answers   JSONB := COALESCE(p_answers, '{}'::jsonb);
  v_content   JSONB := COALESCE(p_content, '{}'::jsonb);
  v_before    UUID[];
  v_summary   JSONB;
  v_calendars JSONB;
  v_tpl_name  TEXT;
  v_made      INT;
BEGIN
  IF auth.uid() IS NULL OR NOT is_account_member(p_account_id, 'admin') THEN
    RAISE EXCEPTION 'Só o dono ou um administrador configura o CRM' USING ERRCODE = '42501';
  END IF;

  -- A JSON null (how an API client says "skipped") is no hours at all.
  IF jsonb_typeof(p_hours) = 'null' THEN
    p_hours := NULL;
  END IF;

  SELECT status INTO v_status FROM accounts WHERE id = p_account_id FOR UPDATE;
  IF v_status IS NULL OR v_status = 'archived' THEN
    RAISE EXCEPTION 'CRM não encontrado' USING ERRCODE = '22023';
  END IF;
  IF v_status = 'suspended' THEN
    RAISE EXCEPTION 'Este CRM está suspenso' USING ERRCODE = '42501';
  END IF;

  IF length(v_name) > 80 THEN
    RAISE EXCEPTION 'O nome da empresa pode ter no máximo 80 caracteres' USING ERRCODE = '22023';
  END IF;
  IF v_niche IS NOT NULL AND v_niche !~ '^[a-z_]{2,40}$' THEN
    RAISE EXCEPTION 'Segmento inválido' USING ERRCODE = '22023';
  END IF;
  IF v_currency IS NOT NULL AND v_currency !~ '^[A-Z]{3}$' THEN
    RAISE EXCEPTION 'Moeda inválida' USING ERRCODE = '22023';
  END IF;
  IF v_timezone IS NOT NULL
     AND (length(v_timezone) > 64 OR v_timezone !~ '^[A-Za-z]+(/[A-Za-z0-9_+-]+)*$') THEN
    RAISE EXCEPTION 'Fuso horário inválido' USING ERRCODE = '22023';
  END IF;
  IF NOT account_setup_valid_hours(p_hours) THEN
    RAISE EXCEPTION 'Horário de atendimento inválido' USING ERRCODE = '22023';
  END IF;
  IF jsonb_typeof(v_answers) <> 'object' OR pg_column_size(v_answers) > 4096 THEN
    RAISE EXCEPTION 'Respostas inválidas' USING ERRCODE = '22023';
  END IF;
  IF jsonb_typeof(v_content) <> 'object' OR pg_column_size(v_content) > 200000 THEN
    RAISE EXCEPTION 'Pré-configuração inválida' USING ERRCODE = '22023';
  END IF;

  UPDATE accounts SET
    name = CASE WHEN v_name <> '' THEN v_name ELSE name END,
    niche = COALESCE(v_niche, niche),
    default_currency = COALESCE(v_currency, default_currency)
  WHERE id = p_account_id;

  INSERT INTO account_setup (
    account_id, welcome_answers, business_hours, timezone, welcome_done_at, welcome_later_at
  ) VALUES (
    p_account_id, v_answers, p_hours, v_timezone, NOW(), NULL
  )
  ON CONFLICT (account_id) DO UPDATE SET
    welcome_answers = EXCLUDED.welcome_answers,
    -- Skipping a question keeps what the CRM already had.
    business_hours = COALESCE(EXCLUDED.business_hours, account_setup.business_hours),
    timezone = COALESCE(EXCLUDED.timezone, account_setup.timezone),
    -- The first time stays: answering again is a revision.
    welcome_done_at = COALESCE(account_setup.welcome_done_at, EXCLUDED.welcome_done_at),
    welcome_later_at = NULL;

  v_before := ARRAY(SELECT id FROM calendars WHERE account_id = p_account_id);

  v_summary := apply_crm_template_content(p_account_id, v_content);
  v_calendars := apply_crm_template_calendars(p_account_id, v_content);

  -- The agendas made just now follow the company's timezone.
  IF v_timezone IS NOT NULL THEN
    UPDATE calendars SET timezone = v_timezone
    WHERE account_id = p_account_id AND NOT (id = ANY (v_before));
  END IF;

  v_summary := v_summary || jsonb_build_object(
    'calendars', (v_calendars ->> 'calendars')::INT,
    'skipped', (v_summary ->> 'skipped')::INT + (v_calendars ->> 'skipped')::INT
  );

  v_made := (v_summary ->> 'pipelines')::INT + (v_summary ->> 'tags')::INT
          + (v_summary ->> 'custom_fields')::INT + (v_summary ->> 'quick_replies')::INT
          + (v_summary ->> 'automations')::INT + (v_summary ->> 'calendars')::INT;

  -- The same record the agency's applications leave, so both sides see
  -- what was put into the CRM and by whom.
  IF v_made > 0 THEN
    SELECT name INTO v_tpl_name FROM crm_templates WHERE id = p_template_id;
    INSERT INTO crm_template_applications (account_id, template_id, template_name, applied_by, summary)
    VALUES (
      p_account_id,
      CASE WHEN v_tpl_name IS NULL THEN NULL ELSE p_template_id END,
      'Boas-vindas' || COALESCE(' · ' || v_tpl_name, ''),
      auth.uid(),
      v_summary
    );
  END IF;

  RETURN v_summary;
END;
$$;

ALTER FUNCTION public.account_setup_finish_welcome(UUID, JSONB, JSONB, TEXT, JSONB, JSONB, UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.account_setup_finish_welcome(UUID, JSONB, JSONB, TEXT, JSONB, JSONB, UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.account_setup_finish_welcome(UUID, JSONB, JSONB, TEXT, JSONB, JSONB, UUID) TO authenticated;
