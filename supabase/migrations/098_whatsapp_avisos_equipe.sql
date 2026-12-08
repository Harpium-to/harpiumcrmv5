-- ============================================================
-- 098_whatsapp_avisos_equipe.sql — the CRM's own WhatsApp sends
-- notices to the team.
--
-- See docs/plano-alerta-sem-resposta.md (Fase 3, §4.3, §5.3–§5.5).
-- The notice goes out from the same WhatsApp the CRM answers customers
-- with (UAZAPI: plain text; official API: the Utility template
-- aviso_cliente_sem_resposta). This migration holds what that needs:
--
--   1. member_alert_whatsapp — "WhatsApp para avisos", one per person
--      and CRM (a person can be in several CRMs, and the number is
--      tested from each CRM's own WhatsApp). Kept out of
--      account_members on purpose: every member can read the roster,
--      and a phone number is only for the person and the admins.
--      The plan said profiles; per CRM is what the sender needs.
--      verified_at is set by the server when a test went out. Leaving
--      the team deletes the number.
--
--   2. set_alert_whatsapp(user, phone) — the only way to write it:
--      yourself, or an admin for someone in the team. A new number
--      is "not tested" again.
--
--   3. team_alerts — every notice sent, for "why didn't it arrive?",
--      and team_alert_claim(), which takes a slot before a send under
--      a lock: at most one notice per number every N seconds and M per
--      hour per CRM, so the business number is never used for spam.
--
--   4. ensure_team_tag(account) — the "Equipe" tag, marked "IA nunca
--      responde" (097). The server puts it on the contact of every
--      alert number, so a manager's "ok, já vi" never gets an AI
--      reply, never starts an automation and never becomes a lead.
--
--   5. Custos: the send origin 'aviso' (094), so the official API's
--      notices show apart in Custos.
--
-- Needs 097 (tags.ai_never_reply). Nothing sends a notice until the
-- code of this phase ships. Idempotent — safe to re-run.
-- ============================================================


-- ------------------------------------------------------------
-- 1. "WhatsApp para avisos"
-- ------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.member_alert_whatsapp (
  account_id  UUID NOT NULL REFERENCES public.accounts(id) ON DELETE CASCADE,
  user_id     UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  -- Digits only, with the country code: 5511999991234.
  phone       TEXT NOT NULL CHECK (phone ~ '^[1-9][0-9]{9,14}$'),
  -- When a test notice went out to this number from this CRM.
  verified_at TIMESTAMPTZ,
  -- The number's contact, tagged "Equipe".
  contact_id  UUID REFERENCES public.contacts(id) ON DELETE SET NULL,
  updated_by  UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (account_id, user_id)
);

COMMENT ON TABLE public.member_alert_whatsapp IS
  'WhatsApp para avisos: where the CRM''s own WhatsApp sends this person''s notices. Written by set_alert_whatsapp(). 098.';

ALTER TABLE public.member_alert_whatsapp ENABLE ROW LEVEL SECURITY;

-- Your own number, and every number of your active CRM if you are an
-- admin. No write policy: writes go through set_alert_whatsapp() and
-- the server (service role).
DROP POLICY IF EXISTS member_alert_whatsapp_select ON public.member_alert_whatsapp;
CREATE POLICY member_alert_whatsapp_select ON public.member_alert_whatsapp FOR SELECT
  USING (user_id = auth.uid() OR is_account_member(account_id, 'admin'));


-- Someone who leaves the team takes their number along.
CREATE OR REPLACE FUNCTION public.member_alert_whatsapp_on_leave()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  DELETE FROM member_alert_whatsapp
   WHERE account_id = OLD.account_id
     AND user_id = OLD.user_id;
  RETURN OLD;
END;
$$;

ALTER FUNCTION public.member_alert_whatsapp_on_leave() OWNER TO postgres;
REVOKE ALL ON FUNCTION public.member_alert_whatsapp_on_leave() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS member_alert_whatsapp_on_leave ON public.account_members;
CREATE TRIGGER member_alert_whatsapp_on_leave
  AFTER DELETE ON public.account_members
  FOR EACH ROW EXECUTE FUNCTION public.member_alert_whatsapp_on_leave();


-- ------------------------------------------------------------
-- 2. set_alert_whatsapp
-- ------------------------------------------------------------
-- p_user_id NULL = yourself. p_phone NULL or empty = remove.
-- Returns {"phone", "verified_at"}, or NULL when removed.
CREATE OR REPLACE FUNCTION public.set_alert_whatsapp(
  p_user_id UUID,
  p_phone TEXT
) RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_me      UUID := auth.uid();
  v_account UUID;
  v_target  UUID;
  v_phone   TEXT;
  v_row     member_alert_whatsapp;
BEGIN
  IF v_me IS NULL THEN
    RAISE EXCEPTION 'Não autorizado' USING ERRCODE = '42501';
  END IF;

  SELECT account_id INTO v_account FROM profiles WHERE user_id = v_me;
  IF v_account IS NULL OR NOT is_account_member(v_account) THEN
    RAISE EXCEPTION 'Nenhum CRM aberto' USING ERRCODE = '22023';
  END IF;

  v_target := COALESCE(p_user_id, v_me);
  IF v_target <> v_me THEN
    IF NOT is_account_member(v_account, 'admin') THEN
      RAISE EXCEPTION 'Só admin muda o WhatsApp de avisos de outra pessoa'
        USING ERRCODE = '42501';
    END IF;
    IF NOT EXISTS (
      SELECT 1 FROM account_members
       WHERE account_id = v_account AND user_id = v_target
    ) THEN
      RAISE EXCEPTION 'Essa pessoa não é da equipe deste CRM' USING ERRCODE = '22023';
    END IF;
  END IF;

  v_phone := NULLIF(regexp_replace(COALESCE(p_phone, ''), '\D', '', 'g'), '');
  IF v_phone IS NULL THEN
    DELETE FROM member_alert_whatsapp
     WHERE account_id = v_account AND user_id = v_target;
    RETURN NULL;
  END IF;
  IF v_phone !~ '^[1-9][0-9]{9,14}$' THEN
    RAISE EXCEPTION 'Número inválido: use o código do país, o DDD e o número'
      USING ERRCODE = '22023';
  END IF;

  INSERT INTO member_alert_whatsapp AS m
         (account_id, user_id, phone, updated_by, updated_at)
  VALUES (v_account, v_target, v_phone, v_me, now())
  ON CONFLICT (account_id, user_id) DO UPDATE
     SET phone       = EXCLUDED.phone,
         -- Another number has not been tested yet.
         verified_at = CASE WHEN m.phone = EXCLUDED.phone THEN m.verified_at END,
         contact_id  = CASE WHEN m.phone = EXCLUDED.phone THEN m.contact_id END,
         updated_by  = EXCLUDED.updated_by,
         updated_at  = EXCLUDED.updated_at
  RETURNING * INTO v_row;

  RETURN jsonb_build_object('phone', v_row.phone, 'verified_at', v_row.verified_at);
END;
$$;

ALTER FUNCTION public.set_alert_whatsapp(UUID, TEXT) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.set_alert_whatsapp(UUID, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.set_alert_whatsapp(UUID, TEXT) TO authenticated, service_role;


-- ------------------------------------------------------------
-- 3. team_alerts + team_alert_claim
-- ------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.team_alerts (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id  UUID NOT NULL REFERENCES public.accounts(id) ON DELETE CASCADE,
  -- Who it went to; NULL for a number typed in a rule (Fase 4).
  user_id     UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  phone       TEXT NOT NULL CHECK (phone ~ '^[0-9]{8,15}$'),
  kind        TEXT NOT NULL CHECK (kind IN ('teste', 'sem_resposta', 'prazo_setor')),
  status      TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'sent', 'failed')),
  provider    TEXT CHECK (provider IS NULL OR provider IN ('meta', 'uazapi', 'evolution')),
  external_id TEXT CHECK (external_id IS NULL OR char_length(external_id) <= 200),
  error       TEXT CHECK (error IS NULL OR char_length(error) <= 500),
  created_by  UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  sent_at     TIMESTAMPTZ
);

COMMENT ON TABLE public.team_alerts IS
  'Notices the CRM''s WhatsApp sent to the team (098): history and send limits.';

CREATE INDEX IF NOT EXISTS idx_team_alerts_account_created
  ON public.team_alerts (account_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_team_alerts_account_phone
  ON public.team_alerts (account_id, phone, created_at DESC);

ALTER TABLE public.team_alerts ENABLE ROW LEVEL SECURITY;

-- Admins read the history of their CRM. Written by the server only.
DROP POLICY IF EXISTS team_alerts_select ON public.team_alerts;
CREATE POLICY team_alerts_select ON public.team_alerts FOR SELECT
  USING (is_account_member(account_id, 'admin'));

-- Takes a send slot, or says why not:
--   {"id": "<team_alerts.id>"}                         go ahead
--   {"refused": "intervalo", "retry_at": "<ts>"}       this number got one too recently
--   {"refused": "teto",      "retry_at": "<ts>"}       this CRM hit its hourly ceiling
-- A failed send frees its slot; a pending one (send in flight, or a
-- crash mid-send) keeps it, which errs on the side of fewer messages.
-- The lock makes two cron passes at once take turns.
CREATE OR REPLACE FUNCTION public.team_alert_claim(
  p_account UUID,
  p_user UUID,
  p_phone TEXT,
  p_kind TEXT,
  p_min_gap_seconds INTEGER,
  p_hourly_cap INTEGER,
  p_actor UUID DEFAULT NULL
) RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_last   TIMESTAMPTZ;
  v_count  INTEGER;
  v_oldest TIMESTAMPTZ;
  v_id     UUID;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('team_alerts:' || p_account::text, 0));

  IF COALESCE(p_min_gap_seconds, 0) > 0 THEN
    SELECT max(created_at) INTO v_last
      FROM team_alerts
     WHERE account_id = p_account
       AND phone = p_phone
       AND status <> 'failed';
    IF v_last IS NOT NULL
       AND v_last > now() - make_interval(secs => p_min_gap_seconds) THEN
      RETURN jsonb_build_object(
        'refused', 'intervalo',
        'retry_at', v_last + make_interval(secs => p_min_gap_seconds));
    END IF;
  END IF;

  IF COALESCE(p_hourly_cap, 0) > 0 THEN
    SELECT count(*), min(created_at) INTO v_count, v_oldest
      FROM team_alerts
     WHERE account_id = p_account
       AND status <> 'failed'
       AND created_at > now() - interval '1 hour';
    IF v_count >= p_hourly_cap THEN
      RETURN jsonb_build_object(
        'refused', 'teto',
        'retry_at', v_oldest + interval '1 hour');
    END IF;
  END IF;

  INSERT INTO team_alerts (account_id, user_id, phone, kind, created_by)
  VALUES (p_account, p_user, p_phone, p_kind, p_actor)
  RETURNING id INTO v_id;

  RETURN jsonb_build_object('id', v_id);
END;
$$;

ALTER FUNCTION public.team_alert_claim(UUID, UUID, TEXT, TEXT, INTEGER, INTEGER, UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.team_alert_claim(UUID, UUID, TEXT, TEXT, INTEGER, INTEGER, UUID)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.team_alert_claim(UUID, UUID, TEXT, TEXT, INTEGER, INTEGER, UUID)
  TO service_role;


-- ------------------------------------------------------------
-- 4. The "Equipe" tag
-- ------------------------------------------------------------
-- The CRM's tag named "Equipe" (any case), created if missing, always
-- marked "IA nunca responde". An "Equipe" tag the CRM already had is
-- reused and gets the mark: it is the team's tag either way.
CREATE OR REPLACE FUNCTION public.ensure_team_tag(p_account UUID)
RETURNS UUID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_id    UUID;
  v_owner UUID;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('team_tag:' || p_account::text, 0));

  SELECT id INTO v_id
    FROM tags
   WHERE account_id = p_account
     AND lower(btrim(name)) = 'equipe'
   ORDER BY created_at NULLS LAST, id
   LIMIT 1;

  IF v_id IS NULL THEN
    SELECT owner_user_id INTO v_owner FROM accounts WHERE id = p_account;
    IF v_owner IS NULL THEN
      RAISE EXCEPTION 'CRM não encontrado' USING ERRCODE = '22023';
    END IF;
    INSERT INTO tags (user_id, account_id, name, color, ai_never_reply)
    VALUES (v_owner, p_account, 'Equipe', '#64748b', true)
    RETURNING id INTO v_id;
  ELSE
    UPDATE tags SET ai_never_reply = true WHERE id = v_id AND NOT ai_never_reply;
  END IF;

  RETURN v_id;
END;
$$;

ALTER FUNCTION public.ensure_team_tag(UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.ensure_team_tag(UUID) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.ensure_team_tag(UUID) TO service_role;


-- ------------------------------------------------------------
-- 5. Custos: the send origin 'aviso'
-- ------------------------------------------------------------
DO $$
BEGIN
  IF to_regclass('public.whatsapp_send_origins') IS NOT NULL THEN
    ALTER TABLE public.whatsapp_send_origins
      DROP CONSTRAINT IF EXISTS whatsapp_send_origins_origin_check;
    ALTER TABLE public.whatsapp_send_origins
      ADD CONSTRAINT whatsapp_send_origins_origin_check
      CHECK (origin IN ('disparo', 'automacao', 'agenda', 'agente', 'manual', 'api', 'aviso', 'outro'));
  END IF;
  IF to_regclass('public.whatsapp_message_billing') IS NOT NULL THEN
    ALTER TABLE public.whatsapp_message_billing
      DROP CONSTRAINT IF EXISTS whatsapp_message_billing_origin_check;
    ALTER TABLE public.whatsapp_message_billing
      ADD CONSTRAINT whatsapp_message_billing_origin_check
      CHECK (origin IN ('disparo', 'automacao', 'agenda', 'agente', 'manual', 'api', 'aviso', 'outro'));
  END IF;
END;
$$;
