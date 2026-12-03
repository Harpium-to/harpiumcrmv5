-- ============================================================
-- 088 — Contexto do contato para quem atende
--
-- Many CRMs use one WhatsApp number for sales and for customer
-- success. Whoever opens a conversation now sees, before answering,
-- whether the person already is a customer, is negotiating, wants to
-- be one, didn't close, or writes about something else — and, when
-- the CRM has its AI on, what they want now, their history and how to
-- treat them (docs/plano-contexto-atendimento.md).
--
-- 1. conversation_contexts: the AI's reading of one conversation, kept
--    so the AI isn't paid again every time someone opens it. Read
--    again by itself when the customer comes back after 6 hours, or
--    when the deals changed since (situacao_dados is the data
--    situation it was read with), and by the "Atualizar" button.
--    Members of the CRM read it; only the server (service role)
--    writes it.
--
-- 2. conversation_situations(ids): the situation of many conversations
--    at once, for the Inbox list — what the deals and leads say, and
--    the AI's reading when there is one. SECURITY INVOKER: the
--    caller's RLS decides what it sees.
--
-- 3. deals(contact_id, status) index, for the above.
--
-- 4. ai_usage_log.mode gains 'context' (keeping whatever is there):
--    the reading is spent on the CRM's own AI key and shows in its use.
--
-- Idempotent — safe to re-run.
-- ============================================================

-- ------------------------------------------------------------
-- 1. conversation_contexts
-- ------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.conversation_contexts (
  conversation_id    UUID PRIMARY KEY REFERENCES public.conversations(id) ON DELETE CASCADE,
  account_id         UUID NOT NULL REFERENCES public.accounts(id) ON DELETE CASCADE,
  -- What the AI says the person is.
  situacao           TEXT NOT NULL CHECK (situacao IN (
                       'cliente', 'negociacao', 'quer_ser_cliente',
                       'nao_fechou', 'outro_assunto', 'sem_historico')),
  -- What the deals and leads said when it read.
  situacao_dados     TEXT NOT NULL CHECK (situacao_dados IN (
                       'cliente', 'negociacao', 'quer_ser_cliente',
                       'nao_fechou', 'outro_assunto', 'sem_historico')),
  assunto            TEXT,
  historico          TEXT,
  como_tratar        TEXT,
  -- The newest message it read.
  ultima_mensagem_em TIMESTAMPTZ,
  gerado_em          TIMESTAMPTZ NOT NULL DEFAULT now(),
  -- Who opened the conversation or pressed "Atualizar".
  gerado_por         UUID REFERENCES auth.users(id) ON DELETE SET NULL
);

CREATE INDEX IF NOT EXISTS idx_conversation_contexts_account
  ON public.conversation_contexts (account_id);

ALTER TABLE public.conversation_contexts ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS conversation_contexts_select ON public.conversation_contexts;
CREATE POLICY conversation_contexts_select ON public.conversation_contexts
  FOR SELECT USING (public.is_account_member(account_id));

-- No write policy, and no write grant: only the server writes.
REVOKE INSERT, UPDATE, DELETE ON public.conversation_contexts FROM anon, authenticated;

COMMENT ON TABLE public.conversation_contexts IS
  'The AI''s reading of a conversation for whoever answers: situation, subject, history, how to treat (088).';

-- ------------------------------------------------------------
-- 2. conversation_situations
-- ------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.conversation_situations(p_ids UUID[])
RETURNS TABLE (
  conversation_id   UUID,
  ganho             BOOLEAN,
  aberto            BOOLEAN,
  perdido           BOOLEAN,
  lead              BOOLEAN,
  ia_situacao       TEXT,
  ia_situacao_dados TEXT
)
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = public
AS $$
  SELECT
    c.id,
    EXISTS (SELECT 1 FROM public.deals d
            WHERE d.contact_id = c.contact_id AND d.account_id = c.account_id AND d.status = 'won'),
    EXISTS (SELECT 1 FROM public.deals d
            WHERE d.contact_id = c.contact_id AND d.account_id = c.account_id AND d.status = 'open'),
    EXISTS (SELECT 1 FROM public.deals d
            WHERE d.contact_id = c.contact_id AND d.account_id = c.account_id AND d.status = 'lost'),
    EXISTS (SELECT 1 FROM public.leads l
            WHERE l.contact_id = c.contact_id AND l.account_id = c.account_id),
    x.situacao,
    x.situacao_dados
  FROM public.conversations c
  LEFT JOIN public.conversation_contexts x ON x.conversation_id = c.id
  WHERE c.id = ANY (p_ids[1:1000]);
$$;

REVOKE ALL ON FUNCTION public.conversation_situations(UUID[]) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.conversation_situations(UUID[]) TO authenticated;

-- ------------------------------------------------------------
-- 3. Deals of a contact
-- ------------------------------------------------------------
CREATE INDEX IF NOT EXISTS idx_deals_contact_status
  ON public.deals (contact_id, status);

-- ------------------------------------------------------------
-- 4. ai_usage_log.mode gains 'context' (keeping whatever is there)
-- ------------------------------------------------------------
DO $$
DECLARE
  v_name  TEXT;
  v_def   TEXT;
  v_modes TEXT[] := ARRAY[]::TEXT[];
BEGIN
  FOR v_name, v_def IN
    SELECT conname, pg_get_constraintdef(oid)
    FROM pg_constraint
    WHERE conrelid = 'public.ai_usage_log'::regclass
      AND contype = 'c'
      AND pg_get_constraintdef(oid) ILIKE '%auto_reply%'
  LOOP
    v_modes := v_modes || ARRAY(
      SELECT m[1] FROM regexp_matches(v_def, '''([a-z_]+)''', 'g') AS m
    );
    EXECUTE format('ALTER TABLE public.ai_usage_log DROP CONSTRAINT %I', v_name);
  END LOOP;

  v_modes := v_modes || ARRAY['auto_reply', 'draft', 'assistant', 'context'];

  EXECUTE format(
    'ALTER TABLE public.ai_usage_log ADD CONSTRAINT ai_usage_log_mode_check CHECK (mode IN (%s))',
    (SELECT string_agg(quote_literal(t), ', ' ORDER BY t)
     FROM (SELECT DISTINCT unnest(v_modes) AS t) AS distinct_modes)
  );
END $$;
