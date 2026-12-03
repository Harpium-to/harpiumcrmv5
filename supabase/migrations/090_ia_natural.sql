-- ============================================================
-- 090 — IA com respostas mais naturais (docs/plano-ia-respostas-naturais.md)
--
-- 1. Limite de respostas opcional + trava anti-loop (Fase 2)
--    - ai_configs.auto_reply_max_per_conversation and
--      agents.max_replies_per_conversation accept NULL = "sem limite".
--      New agents start with no limit; the ones that exist keep theirs.
--    - claim_ai_reply(conversation, max): one atomic claim that checks
--      the cap (when there is one) and a fixed anti-loop rule: more than
--      8 replies within 3 minutes on one conversation is a robot on the
--      other side, not a person, so the AI stops and calls someone.
--      Returns 'ok' | 'cap' | 'loop' | 'missing'.
--
-- 2. Respostas mais humanas (Fases 3 e 4)
--    - split_replies / reply_delay_seconds / show_typing on ai_configs
--      and agents: long replies go as up to 4 messages, the reply waits
--      a few seconds (0–30) before going, and "digitando…" shows on the
--      customer's WhatsApp meanwhile. Existing setups keep sending as
--      before (off / 0 / off); the screens suggest them for new agents.
--    - ai_pending_replies: one row per AI reply on its way — 'writing'
--      while the model thinks, 'waiting' with the text until send_at,
--      then 'sending' / 'sent'. The inbox reads it in real time to show
--      "escrevendo…" and the text with Cancelar / Assumir; only the
--      server writes it. A newer customer message replaces a reply
--      still waiting (the new one answers everything); the scheduler
--      sends a waiting reply whose function was cut short.
--
-- 3. Quem o agente atende (Fase 5)
--    - agents.audience_mode: 'todos' | 'com_etiquetas' | 'sem_etiquetas',
--      with agents.audience_tag_ids. An agent set to "only Cliente"
--      never takes a contact without that tag, and the other way round.
--
-- 4. Etiqueta sugerida pelo Contexto (Fase 6)
--    - conversation_contexts.etiqueta_sugerida_id: the one tag of the
--      CRM that best fits the person, chosen by the AI among the tags
--      that exist (never a new one). The card offers it with "Aplicar";
--      nothing is tagged by itself.
--
-- Idempotent — safe to run more than once.
-- ============================================================

-- ------------------------------------------------------------
-- 1. Limite opcional + anti-loop
-- ------------------------------------------------------------

-- The existing CHECKs (BETWEEN 1 AND 20) already let NULL through.
ALTER TABLE public.ai_configs ALTER COLUMN auto_reply_max_per_conversation DROP NOT NULL;
ALTER TABLE public.agents ALTER COLUMN max_replies_per_conversation DROP NOT NULL;
ALTER TABLE public.agents ALTER COLUMN max_replies_per_conversation SET DEFAULT NULL;

ALTER TABLE public.conversations ADD COLUMN IF NOT EXISTS ai_burst_started_at TIMESTAMPTZ;
ALTER TABLE public.conversations ADD COLUMN IF NOT EXISTS ai_burst_count INTEGER NOT NULL DEFAULT 0;

COMMENT ON COLUMN public.conversations.ai_burst_started_at IS
  'Start of the current 3-minute window of AI replies (anti-loop, 090).';
COMMENT ON COLUMN public.conversations.ai_burst_count IS
  'AI replies sent since ai_burst_started_at (anti-loop, 090).';

CREATE OR REPLACE FUNCTION public.claim_ai_reply(
  p_conversation_id UUID,
  p_max_replies INTEGER
)
RETURNS TEXT
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_count INTEGER;
  v_start TIMESTAMPTZ;
  v_burst INTEGER;
BEGIN
  SELECT ai_reply_count, ai_burst_started_at, ai_burst_count
    INTO v_count, v_start, v_burst
    FROM conversations
   WHERE id = p_conversation_id
   FOR UPDATE;
  IF NOT FOUND THEN
    RETURN 'missing';
  END IF;

  IF p_max_replies IS NOT NULL AND v_count >= p_max_replies THEN
    RETURN 'cap';
  END IF;

  IF v_start IS NULL OR v_start < NOW() - INTERVAL '3 minutes' THEN
    v_start := NOW();
    v_burst := 0;
  END IF;
  IF v_burst >= 8 THEN
    RETURN 'loop';
  END IF;

  UPDATE conversations
     SET ai_reply_count = ai_reply_count + 1,
         ai_burst_started_at = v_start,
         ai_burst_count = v_burst + 1
   WHERE id = p_conversation_id;
  RETURN 'ok';
END;
$$;

REVOKE ALL ON FUNCTION public.claim_ai_reply(UUID, INTEGER) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.claim_ai_reply(UUID, INTEGER) TO service_role;

-- ------------------------------------------------------------
-- 2. Respostas mais humanas
-- ------------------------------------------------------------

ALTER TABLE public.ai_configs ADD COLUMN IF NOT EXISTS split_replies BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE public.ai_configs ADD COLUMN IF NOT EXISTS reply_delay_seconds SMALLINT NOT NULL DEFAULT 0;
ALTER TABLE public.agents ADD COLUMN IF NOT EXISTS split_replies BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE public.agents ADD COLUMN IF NOT EXISTS reply_delay_seconds SMALLINT NOT NULL DEFAULT 0;

ALTER TABLE public.ai_configs ADD COLUMN IF NOT EXISTS show_typing BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE public.agents ADD COLUMN IF NOT EXISTS show_typing BOOLEAN NOT NULL DEFAULT false;

ALTER TABLE public.ai_configs DROP CONSTRAINT IF EXISTS ai_configs_reply_delay_seconds_check;
ALTER TABLE public.ai_configs ADD CONSTRAINT ai_configs_reply_delay_seconds_check
  CHECK (reply_delay_seconds BETWEEN 0 AND 30);
ALTER TABLE public.agents DROP CONSTRAINT IF EXISTS agents_reply_delay_seconds_check;
ALTER TABLE public.agents ADD CONSTRAINT agents_reply_delay_seconds_check
  CHECK (reply_delay_seconds BETWEEN 0 AND 30);

CREATE TABLE IF NOT EXISTS public.ai_pending_replies (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id      UUID NOT NULL REFERENCES public.accounts(id) ON DELETE CASCADE,
  conversation_id UUID NOT NULL REFERENCES public.conversations(id) ON DELETE CASCADE,
  contact_id      UUID REFERENCES public.contacts(id) ON DELETE CASCADE,
  -- Who is writing: the agent (its name kept for the inbox line), or
  -- NULL for the CRM's single assistant.
  agent_id        UUID REFERENCES public.agents(id) ON DELETE SET NULL,
  agent_name      TEXT,
  -- The audit user the sent messages are stamped with.
  sender_user_id  UUID,
  -- The agent's run in the monitor, closed by whoever ends the reply
  -- (the AI itself, the cancel route or the scheduler).
  run_id          UUID REFERENCES public.agent_runs(id) ON DELETE SET NULL,
  status          TEXT NOT NULL DEFAULT 'writing' CHECK (status IN (
                    'writing', 'waiting', 'sending', 'sent',
                    'cancelled', 'replaced', 'dropped', 'failed')),
  parts           TEXT[] NOT NULL DEFAULT '{}',
  send_at         TIMESTAMPTZ,
  sent_at         TIMESTAMPTZ,
  cancelled_by    UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  -- 'pessoa' | 'assumir' | 'pessoa_respondeu' | 'nova_mensagem' | …
  cancel_reason   TEXT,
  error           TEXT,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_ai_pending_replies_conversation
  ON public.ai_pending_replies (conversation_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_ai_pending_replies_open
  ON public.ai_pending_replies (send_at)
  WHERE status IN ('writing', 'waiting', 'sending');

ALTER TABLE public.ai_pending_replies ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS ai_pending_replies_select ON public.ai_pending_replies;
CREATE POLICY ai_pending_replies_select ON public.ai_pending_replies
  FOR SELECT USING (public.is_account_member(account_id));

-- Only the server writes (the AI, and the cancel route after checking
-- the person belongs to the CRM).
REVOKE INSERT, UPDATE, DELETE ON public.ai_pending_replies FROM anon, authenticated;

DROP TRIGGER IF EXISTS ai_pending_replies_touch ON public.ai_pending_replies;
CREATE TRIGGER ai_pending_replies_touch
  BEFORE UPDATE ON public.ai_pending_replies
  FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();

COMMENT ON TABLE public.ai_pending_replies IS
  'AI replies on their way: writing, waiting (cancellable), sending, sent (090).';

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_publication WHERE pubname = 'supabase_realtime')
     AND NOT EXISTS (
       SELECT 1 FROM pg_publication_tables
        WHERE pubname = 'supabase_realtime'
          AND schemaname = 'public'
          AND tablename = 'ai_pending_replies'
     ) THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE public.ai_pending_replies;
  END IF;
END $$;

-- ------------------------------------------------------------
-- 3. Quem o agente atende
-- ------------------------------------------------------------

ALTER TABLE public.agents ADD COLUMN IF NOT EXISTS audience_mode TEXT NOT NULL DEFAULT 'todos';
ALTER TABLE public.agents ADD COLUMN IF NOT EXISTS audience_tag_ids UUID[] NOT NULL DEFAULT '{}';

ALTER TABLE public.agents DROP CONSTRAINT IF EXISTS agents_audience_mode_check;
ALTER TABLE public.agents ADD CONSTRAINT agents_audience_mode_check
  CHECK (audience_mode IN ('todos', 'com_etiquetas', 'sem_etiquetas'));

COMMENT ON COLUMN public.agents.audience_mode IS
  'Who the agent answers: todos, com_etiquetas (only contacts with one of audience_tag_ids), sem_etiquetas (everyone but them). 090.';

-- ------------------------------------------------------------
-- 4. Etiqueta sugerida pelo Contexto
-- ------------------------------------------------------------

ALTER TABLE public.conversation_contexts
  ADD COLUMN IF NOT EXISTS etiqueta_sugerida_id UUID REFERENCES public.tags(id) ON DELETE SET NULL;
