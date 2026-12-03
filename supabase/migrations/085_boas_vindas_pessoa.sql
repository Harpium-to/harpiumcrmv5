-- ============================================================
-- 085_boas_vindas_pessoa.sql — each person's own welcome
--
-- docs/plano-primeiros-passos.md, Fase 4.
--
-- 084 welcomes the company (the owner answers five questions and the
-- CRM is built). This one welcomes the person: whoever comes in as an
-- attendant or a viewer sees three short screens, once — their name
-- and photo, "Receber conversas", and where each thing is.
--
--   account_members gains  — when this person saw the welcome of this
--                            CRM, and whether they were already in it
--                            when the welcome was born.
--   welcome_exempt         — the people who are in a CRM today already
--                            know their way around: they are not
--                            stopped by a welcome on their next visit.
--                            Set once, when the column is created.
--                            Someone who joins afterwards gets the
--                            welcome, whatever the age of the CRM.
--   account_member_mark_welcomed()
--                          — the person writes down, on their own row,
--                            that they have seen it. account_members
--                            has no write policy (049): every change
--                            to it goes through a function.
--
-- It is per membership, not per user: someone who works in two CRMs
-- is welcomed in each (the role, and what they may do, can differ).
--
-- Idempotent — safe to run multiple times.
-- ============================================================

-- ------------------------------------------------------------
-- 1. The columns.
-- ------------------------------------------------------------
ALTER TABLE account_members
  -- First time the person finished the welcome, or closed it.
  ADD COLUMN IF NOT EXISTS welcomed_at TIMESTAMPTZ;

-- Everyone who is a member today is exempt, marked the moment the
-- column is created: it is born with TRUE as its default (which fills
-- the rows that exist, without touching them — no trigger fires, and
-- updated_at keeps saying when the membership last changed) and FALSE
-- from then on. Running this file again later must not exempt the
-- people who joined in between.
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'account_members' AND column_name = 'welcome_exempt'
  ) THEN
    ALTER TABLE account_members ADD COLUMN welcome_exempt BOOLEAN NOT NULL DEFAULT TRUE;
    ALTER TABLE account_members ALTER COLUMN welcome_exempt SET DEFAULT FALSE;
  END IF;
END;
$$;

-- ------------------------------------------------------------
-- 2. "I have seen it."
--    Only ever the caller's own row, in a CRM they belong to. Kept at
--    the first time: seeing the welcome again (from Ajuda) changes
--    nothing. Works in a suspended CRM too — it is the person's own
--    note, not the CRM's data.
-- ------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.account_member_mark_welcomed(p_account_id UUID)
RETURNS TIMESTAMPTZ
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_at TIMESTAMPTZ;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Não autorizado' USING ERRCODE = '42501';
  END IF;

  SELECT welcomed_at INTO v_at
  FROM account_members
  WHERE account_id = p_account_id AND user_id = auth.uid();
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Você não é membro deste CRM' USING ERRCODE = '42501';
  END IF;

  IF v_at IS NULL THEN
    UPDATE account_members
       SET welcomed_at = NOW()
     WHERE account_id = p_account_id AND user_id = auth.uid()
    RETURNING welcomed_at INTO v_at;
  END IF;
  RETURN v_at;
END;
$$;

ALTER FUNCTION public.account_member_mark_welcomed(UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.account_member_mark_welcomed(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.account_member_mark_welcomed(UUID) TO authenticated;
