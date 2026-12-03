-- ============================================================
-- 083_primeiros_passos.sql — the first-steps list of a CRM
--
-- docs/plano-primeiros-passos.md, Fase 1.
--
--   account_setup             — what people decided about the list:
--                               steps left for later, steps confirmed
--                               by hand, the list hidden, and when the
--                               essentials were first all done. A CRM
--                               has no row until someone acts on it.
--   account_setup_signals()   — what the list needs to know about a
--                               CRM, in one call. The list ticks
--                               itself from this, so nobody marks a
--                               step "done" by hand and it never says
--                               something the CRM does not show.
--   accounts.default_currency — new CRMs are born in BRL. Until now
--                               every CRM started in USD (021) and
--                               stayed there until someone found
--                               Configurações › Negócios e moeda.
--                               Existing CRMs keep what they have.
--
-- RLS: members read the list's state; admin+ change it. The signals
-- function is SECURITY DEFINER because some of what it reads is not
-- readable by every member (channel and AI settings hold secrets); it
-- returns only counters and booleans, plus the name and stages of the
-- funnel when there is exactly one, which every member can read anyway.
--
-- Idempotent — safe to run multiple times.
-- ============================================================

-- ------------------------------------------------------------
-- 1. The list's state, one row per CRM.
-- ------------------------------------------------------------
CREATE TABLE IF NOT EXISTS account_setup (
  account_id         UUID PRIMARY KEY REFERENCES accounts(id) ON DELETE CASCADE,
  -- Step ids the CRM left for later ("Deixar para depois").
  skipped            TEXT[] NOT NULL DEFAULT '{}' CHECK (cardinality(skipped) <= 40),
  -- Step ids someone confirmed by hand. Only review steps accept it
  -- (the funnel: "já está bom assim"); the app decides which.
  confirmed          TEXT[] NOT NULL DEFAULT '{}' CHECK (cardinality(confirmed) <= 40),
  -- The card on the Painel and the chip in the top bar are hidden.
  -- The list itself stays in Ajuda › Primeiros passos.
  hidden_at          TIMESTAMPTZ,
  hidden_by          UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  -- First time every essential step was done. Once set, the card does
  -- not come back, even if a channel disconnects later: that is
  -- monitoring, not setup.
  essentials_done_at TIMESTAMPTZ,
  created_at         TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at         TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

DROP TRIGGER IF EXISTS set_updated_at ON account_setup;
CREATE TRIGGER set_updated_at BEFORE UPDATE ON account_setup
  FOR EACH ROW EXECUTE FUNCTION update_updated_at_column();

ALTER TABLE account_setup ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS account_setup_select ON account_setup;
CREATE POLICY account_setup_select ON account_setup FOR SELECT
  USING (is_account_member(account_id));
DROP POLICY IF EXISTS account_setup_insert ON account_setup;
CREATE POLICY account_setup_insert ON account_setup FOR INSERT
  WITH CHECK (is_account_member(account_id, 'admin'));
DROP POLICY IF EXISTS account_setup_update ON account_setup;
CREATE POLICY account_setup_update ON account_setup FOR UPDATE
  USING (is_account_member(account_id, 'admin'))
  WITH CHECK (is_account_member(account_id, 'admin'));
REVOKE DELETE ON account_setup FROM anon, authenticated;

-- ------------------------------------------------------------
-- 2. What the list reads, in one round trip.
-- ------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.account_setup_signals(p_account_id UUID)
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
  IF p_account_id IS NULL OR NOT is_account_member(p_account_id) THEN
    RAISE EXCEPTION 'Sem acesso a este CRM' USING ERRCODE = '42501';
  END IF;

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

REVOKE ALL ON FUNCTION public.account_setup_signals(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.account_setup_signals(UUID) TO authenticated, service_role;

-- ------------------------------------------------------------
-- 3. New CRMs are born in BRL.
-- ------------------------------------------------------------
ALTER TABLE accounts ALTER COLUMN default_currency SET DEFAULT 'BRL';
