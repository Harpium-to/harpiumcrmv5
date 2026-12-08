-- ============================================================
-- 102_leitor_fotos.sql — contact photos for CRMs on the official API.
--
-- See docs/plano-agente-autonomo.md (Fases 2b e 2c).
--
-- The official API never hands out the customer's WhatsApp picture.
-- A second, WhatsApp Web-like connection can, so:
--
--   foto_leitores (escopo 'crm')
--     The "só fotos" reader on the CRM's own number (2b): the owner
--     links it in Settings › WhatsApp, or from the connect link, as a
--     linked device. It only ever asks for profile pictures: it never
--     sends a message and its webhook only takes connection events,
--     so no message arrives twice. One per CRM.
--
--   foto_leitores (escopo 'agencia')
--     The agency's lookup number (2c), the last resort for CRMs with
--     no connection of their own. Off (`ativo` false) until a super
--     admin connects a spare chip, runs the 30-contact test and turns
--     it on. `consultas_hoje` caps how many pictures it asks for per
--     day (foto_agencia_reservar), so the number is never pushed.
--
--   contatos_para_foto(account, limit)
--     The nightly catch-up (src/lib/fotos/noturno.ts): contacts who
--     wrote at least once, with no picture asked for in a week.
--
-- Tokens are stored encrypted by the app (src/lib/whatsapp/encryption).
-- Service role only: RLS on, no policies, no grants to the API roles.
-- Safe to apply before the code. Idempotent — safe to re-run.
-- ============================================================

CREATE TABLE IF NOT EXISTS public.foto_leitores (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  escopo TEXT NOT NULL CHECK (escopo IN ('crm', 'agencia')),
  account_id UUID REFERENCES public.accounts(id) ON DELETE CASCADE,
  base_url TEXT NOT NULL,
  instance_token TEXT,
  instance_name TEXT,
  webhook_token TEXT NOT NULL UNIQUE,
  status TEXT NOT NULL DEFAULT 'disconnected',
  paired_phone TEXT,
  ativo BOOLEAN NOT NULL DEFAULT FALSE,
  teste_em TIMESTAMPTZ,
  teste_resultado JSONB,
  consultas_dia DATE,
  consultas_hoje INTEGER NOT NULL DEFAULT 0,
  created_by UUID,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT foto_leitores_escopo_conta CHECK ((escopo = 'crm') = (account_id IS NOT NULL))
);

CREATE UNIQUE INDEX IF NOT EXISTS foto_leitores_crm_uk
  ON public.foto_leitores (account_id) WHERE escopo = 'crm';
CREATE UNIQUE INDEX IF NOT EXISTS foto_leitores_agencia_uk
  ON public.foto_leitores (escopo) WHERE escopo = 'agencia';

ALTER TABLE public.foto_leitores ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.foto_leitores FROM anon, authenticated;

-- One more picture from the agency number today? Takes one from the
-- daily allowance atomically; false when it is used up (or there is no
-- agency number). The day turns at midnight in São Paulo.
CREATE OR REPLACE FUNCTION public.foto_agencia_reservar(p_limite INTEGER)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  hoje DATE := (now() AT TIME ZONE 'America/Sao_Paulo')::date;
  ok BOOLEAN;
BEGIN
  UPDATE foto_leitores
     SET consultas_hoje = CASE WHEN consultas_dia = hoje THEN consultas_hoje + 1 ELSE 1 END,
         consultas_dia = hoje
   WHERE escopo = 'agencia'
     AND (consultas_dia IS DISTINCT FROM hoje OR consultas_hoje < p_limite)
  RETURNING TRUE INTO ok;
  RETURN COALESCE(ok, FALSE);
END
$$;

REVOKE ALL ON FUNCTION public.foto_agencia_reservar(INTEGER) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.foto_agencia_reservar(INTEGER) TO service_role;

-- Contacts of one CRM due for a picture: they wrote at least once, have
-- a number, no picture someone else put there, and were not asked
-- about in the last 7 days. Never-asked first.
CREATE OR REPLACE FUNCTION public.contatos_para_foto(p_account UUID, p_limite INTEGER)
RETURNS TABLE (id UUID)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT ct.id
    FROM contacts ct
   WHERE ct.account_id = p_account
     AND ct.phone IS NOT NULL
     AND (ct.avatar_checked_at IS NULL OR ct.avatar_checked_at < now() - interval '7 days')
     AND (ct.avatar_url IS NULL OR ct.avatar_url LIKE '%/storage/v1/object/public/chat-media/account-%/contatos/%')
     AND EXISTS (
       SELECT 1
         FROM conversations c
         JOIN messages m ON m.conversation_id = c.id
        WHERE c.contact_id = ct.id
          AND m.sender_type = 'customer'
     )
   ORDER BY ct.avatar_checked_at NULLS FIRST
   LIMIT LEAST(GREATEST(p_limite, 0), 50)
$$;

REVOKE ALL ON FUNCTION public.contatos_para_foto(UUID, INTEGER) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.contatos_para_foto(UUID, INTEGER) TO service_role;
