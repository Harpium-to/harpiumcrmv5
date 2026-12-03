-- ============================================================
-- 086_primeiros_passos_agencia.sql — the agency follows the first steps
--
-- docs/plano-primeiros-passos.md, Fase 5.
--
--   account_setup_signals_for()  — the signals of 083, without asking
--                                  who is calling. Only the server (and
--                                  083's own function, which still asks
--                                  for a membership) may run it.
--   setup_help_requests          — "Pedir ajuda da agência" on a step.
--                                  One open request per CRM and step;
--                                  the agency marks it resolved.
--   account_setup_request_help() — the CRM's owner or an administrator
--                                  asks for help with one step.
--   agencia_setup_progress()     — every live CRM's progress for the
--                                  agency's panel: the same yes/no and
--                                  counts the list reads, plus the open
--                                  requests. Numbers only, so it fits
--                                  the "Métricas" consent level.
--
-- Idempotent — safe to run multiple times.
-- ============================================================

-- ------------------------------------------------------------
-- 1. The signals, for the server. 083's account_setup_signals keeps
--    its name and its check, and now reads through this one.
-- ------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.account_setup_signals_for(p_account_id UUID)
RETURNS JSONB
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_pipelines INT;
  v_single    JSONB := NULL;
BEGIN
  SELECT count(*)::int INTO v_pipelines FROM pipelines WHERE account_id = p_account_id;

  -- With exactly one funnel the app compares it with the default it
  -- seeds (src/lib/deals/default-pipeline.ts), to tell "still the
  -- default" from "someone set it up". The default lives in the app,
  -- so the comparison does too.
  IF v_pipelines = 1 THEN
    SELECT jsonb_build_object(
      'name', p.name,
      'stages', COALESCE((
        SELECT jsonb_agg(s.name ORDER BY s.position, s.created_at)
        FROM pipeline_stages s
        WHERE s.pipeline_id = p.id
      ), '[]'::jsonb)
    )
    INTO v_single
    FROM pipelines p
    WHERE p.account_id = p_account_id;
  END IF;

  RETURN jsonb_build_object(
    -- WhatsApp by any of the three ways in: the official API, UAZAPI
    -- or Evolution. Same tests the agency's health score uses (052).
    'whatsapp_connected',
      EXISTS (SELECT 1 FROM whatsapp_config WHERE account_id = p_account_id AND status = 'connected')
      OR EXISTS (SELECT 1 FROM uazapi_config WHERE account_id = p_account_id AND enabled)
      OR EXISTS (SELECT 1 FROM evolution_config WHERE account_id = p_account_id AND enabled),
    'instagram_connected',
      EXISTS (SELECT 1 FROM instagram_config WHERE account_id = p_account_id AND enabled),
    'pipelines', v_pipelines,
    'single_pipeline', v_single,
    -- A deal past its funnel's first stage: someone (or something the
    -- CRM set up) is working the funnel as it is.
    'deals_moved', EXISTS (
      SELECT 1
      FROM deals d
      JOIN pipeline_stages s ON s.id = d.stage_id
      WHERE d.account_id = p_account_id
        AND s.position > (
          SELECT min(f.position) FROM pipeline_stages f WHERE f.pipeline_id = s.pipeline_id
        )
    ),
    'members', (SELECT count(*)::int FROM account_members WHERE account_id = p_account_id),
    -- The owner's own invitation (050) is not "inviting the team".
    'pending_invites', (
      SELECT count(*)::int
      FROM account_invitations
      WHERE account_id = p_account_id
        AND accepted_at IS NULL
        AND expires_at > NOW()
        AND role <> 'owner'
    ),
    'customer_message', EXISTS (
      SELECT 1
      FROM conversations c
      JOIN messages m ON m.conversation_id = c.id
      WHERE c.account_id = p_account_id AND m.sender_type = 'customer'
    ),
    'active_automations',
      (SELECT count(*)::int FROM automations WHERE account_id = p_account_id AND is_active),
    'has_leads', EXISTS (SELECT 1 FROM leads WHERE account_id = p_account_id),
    'lead_source_on',
      EXISTS (
        SELECT 1 FROM lead_ingest_tokens
        WHERE account_id = p_account_id AND revoked_at IS NULL AND last_used_at IS NOT NULL
      )
      OR EXISTS (SELECT 1 FROM meta_lead_pages WHERE account_id = p_account_id AND subscribed),
    'calendar_ready', EXISTS (
      SELECT 1
      FROM calendars c
      WHERE c.account_id = p_account_id
        AND c.is_active
        AND EXISTS (SELECT 1 FROM calendar_hours h WHERE h.calendar_id = c.id)
    ),
    -- Same rule as the dispatcher (src/lib/ai/autoreply-status.ts):
    -- a key and the master switch, then either the single assistant's
    -- own switch or an active agent that speaks on WhatsApp.
    'ai_ready', EXISTS (
      SELECT 1
      FROM ai_configs a
      WHERE a.account_id = p_account_id
        AND a.is_active
        AND COALESCE(a.api_key, '') <> ''
        AND (
          a.auto_reply_enabled
          OR EXISTS (
            SELECT 1 FROM agents g
            WHERE g.account_id = p_account_id AND g.is_active AND 'whatsapp' = ANY (g.channels)
          )
        )
    ),
    'quick_replies', (SELECT count(*)::int FROM quick_replies WHERE account_id = p_account_id),
    'teams', (SELECT count(*)::int FROM teams WHERE account_id = p_account_id)
  );
END;
$$;

ALTER FUNCTION public.account_setup_signals_for(UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.account_setup_signals_for(UUID) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.account_setup_signals_for(UUID) TO service_role;

-- The members' function: the same answer, still only for who is in.
CREATE OR REPLACE FUNCTION public.account_setup_signals(p_account_id UUID)
RETURNS JSONB
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF p_account_id IS NULL OR NOT is_account_member(p_account_id) THEN
    RAISE EXCEPTION 'Sem acesso a este CRM' USING ERRCODE = '42501';
  END IF;
  RETURN account_setup_signals_for(p_account_id);
END;
$$;

ALTER FUNCTION public.account_setup_signals(UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.account_setup_signals(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.account_setup_signals(UUID) TO authenticated, service_role;

-- ------------------------------------------------------------
-- 2. "Pedir ajuda da agência".
-- ------------------------------------------------------------
CREATE TABLE IF NOT EXISTS setup_help_requests (
  id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id   UUID NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  -- A step of the list (src/lib/setup/steps.ts, SETUP_STEP_IDS).
  step         TEXT NOT NULL CHECK (step ~ '^[a-z_]{2,30}$'),
  requested_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  resolved_at  TIMESTAMPTZ,
  resolved_by  UUID REFERENCES auth.users(id) ON DELETE SET NULL
);

-- Asking twice for the same step is the same request.
CREATE UNIQUE INDEX IF NOT EXISTS setup_help_requests_open
  ON setup_help_requests (account_id, step)
  WHERE resolved_at IS NULL;

ALTER TABLE setup_help_requests ENABLE ROW LEVEL SECURITY;

-- The CRM's people see their own requests (the step says "Pedido
-- enviado"); the agency reads them with the server's key. Writing is
-- only through the function below, and the agency's server route.
DROP POLICY IF EXISTS setup_help_requests_select ON setup_help_requests;
CREATE POLICY setup_help_requests_select ON setup_help_requests FOR SELECT
  USING (is_account_member(account_id));
REVOKE INSERT, UPDATE, DELETE ON setup_help_requests FROM anon, authenticated;

CREATE OR REPLACE FUNCTION public.account_setup_request_help(
  p_account_id UUID,
  p_step       TEXT
) RETURNS TIMESTAMPTZ
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_status TEXT;
  v_at     TIMESTAMPTZ;
BEGIN
  IF auth.uid() IS NULL OR NOT is_account_member(p_account_id, 'admin') THEN
    RAISE EXCEPTION 'Só o dono ou um administrador pede ajuda à agência' USING ERRCODE = '42501';
  END IF;
  -- The agency inside the CRM (support mode) is who would answer.
  IF NOT EXISTS (
    SELECT 1 FROM account_members WHERE account_id = p_account_id AND user_id = auth.uid()
  ) THEN
    RAISE EXCEPTION 'Quem pede ajuda é a equipe do CRM' USING ERRCODE = '42501';
  END IF;
  IF p_step IS NULL OR p_step !~ '^[a-z_]{2,30}$' THEN
    RAISE EXCEPTION 'Passo inválido' USING ERRCODE = '22023';
  END IF;

  SELECT status INTO v_status FROM accounts WHERE id = p_account_id;
  IF v_status IS NULL OR v_status = 'archived' THEN
    RAISE EXCEPTION 'CRM não encontrado' USING ERRCODE = '22023';
  END IF;
  IF v_status = 'suspended' THEN
    RAISE EXCEPTION 'Este CRM está suspenso' USING ERRCODE = '42501';
  END IF;

  INSERT INTO setup_help_requests (account_id, step, requested_by)
  VALUES (p_account_id, p_step, auth.uid())
  ON CONFLICT (account_id, step) WHERE resolved_at IS NULL DO NOTHING;

  SELECT created_at INTO v_at
  FROM setup_help_requests
  WHERE account_id = p_account_id AND step = p_step AND resolved_at IS NULL;
  RETURN v_at;
END;
$$;

ALTER FUNCTION public.account_setup_request_help(UUID, TEXT) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.account_setup_request_help(UUID, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.account_setup_request_help(UUID, TEXT) TO authenticated;

-- ------------------------------------------------------------
-- 3. The agency's view: one row per live CRM.
--    `setup` carries only what the list's rules read (src/lib/setup/
--    steps.ts, parseSetupState); the answers are the company's (team
--    size, where leads come from), never a person's.
-- ------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.agencia_setup_progress()
RETURNS TABLE (account_id UUID, signals JSONB, setup JSONB, help JSONB)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT
    a.id,
    account_setup_signals_for(a.id),
    CASE WHEN s.account_id IS NULL THEN NULL ELSE jsonb_build_object(
      'skipped', s.skipped,
      'confirmed', s.confirmed,
      'hidden_at', s.hidden_at,
      'essentials_done_at', s.essentials_done_at,
      'welcome_answers', s.welcome_answers,
      'welcome_done_at', s.welcome_done_at,
      'welcome_later_at', s.welcome_later_at,
      'welcome_exempt', s.welcome_exempt
    ) END,
    COALESCE((
      SELECT jsonb_agg(
        jsonb_build_object(
          'id', h.id,
          'step', h.step,
          'requested_by', h.requested_by,
          'created_at', h.created_at
        ) ORDER BY h.created_at
      )
      FROM setup_help_requests h
      WHERE h.account_id = a.id AND h.resolved_at IS NULL
    ), '[]'::jsonb)
  FROM accounts a
  LEFT JOIN account_setup s ON s.account_id = a.id
  WHERE a.status IN ('onboarding', 'active');
$$;

ALTER FUNCTION public.agencia_setup_progress() OWNER TO postgres;
REVOKE ALL ON FUNCTION public.agencia_setup_progress() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.agencia_setup_progress() TO service_role;
