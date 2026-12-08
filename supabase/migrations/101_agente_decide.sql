-- ============================================================
-- 101_agente_decide.sql — the agent decides what to do with a message,
-- and may search the web.
--
-- See docs/plano-agente-autonomo.md (Fases 1 e 4).
--
--   agents.quando_nada_a_responder
--     'quieto' (default) — when the customer only says "ok",
--     "obrigado" or 👍, the agent sends nothing;
--     'reagir' — it reacts 👍 to the customer's message instead.
--
--   agents.retomar_horas
--     "Retomar depois": when the customer says they will think it over,
--     the agent schedules a short follow-up this many hours later,
--     sent only if the customer has not written by then (a
--     scheduled_messages row with only_if_no_reply, 064). NULL = off,
--     the default. Under 24 h: the official API only takes a free text
--     inside the 24-hour window.
--
--   agents.sites_pesquisa
--     With the "Pesquisar na web" tool (tools contains 'web'): the
--     domains the agent may search and read. Empty = any site.
--
--   conversations.ia_intencao / ia_intencao_em
--     What the customer's last message was about, as the agent
--     classified it when it answered (pergunta, preco, agendamento…).
--     Shown as a dot in the conversation list.
--
-- Safe to apply before the code: nothing reads the columns until the
-- code ships, and the code works without them (no reaction, no
-- follow-up, no intent). Idempotent — safe to re-run.
-- ============================================================

ALTER TABLE agents
  ADD COLUMN IF NOT EXISTS quando_nada_a_responder TEXT NOT NULL DEFAULT 'quieto';

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'agents_quando_nada_a_responder_check'
  ) THEN
    ALTER TABLE agents
      ADD CONSTRAINT agents_quando_nada_a_responder_check
      CHECK (quando_nada_a_responder IN ('quieto', 'reagir'));
  END IF;
END $$;

ALTER TABLE agents
  ADD COLUMN IF NOT EXISTS retomar_horas INTEGER;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'agents_retomar_horas_check'
  ) THEN
    ALTER TABLE agents
      ADD CONSTRAINT agents_retomar_horas_check
      CHECK (retomar_horas IS NULL OR retomar_horas BETWEEN 1 AND 23);
  END IF;
END $$;

ALTER TABLE agents
  ADD COLUMN IF NOT EXISTS sites_pesquisa TEXT[] NOT NULL DEFAULT '{}';

COMMENT ON COLUMN agents.quando_nada_a_responder IS
  'quieto | reagir: what the agent does when the customer only acknowledges ("ok", 👍). 101.';
COMMENT ON COLUMN agents.retomar_horas IS
  'Retomar depois: hours until a follow-up sent only if the customer has not written. NULL = off. 101.';
COMMENT ON COLUMN agents.sites_pesquisa IS
  'Pesquisar na web: domains the agent may search and read; empty = any. 101.';

ALTER TABLE conversations
  ADD COLUMN IF NOT EXISTS ia_intencao TEXT,
  ADD COLUMN IF NOT EXISTS ia_intencao_em TIMESTAMPTZ;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'conversations_ia_intencao_check'
  ) THEN
    ALTER TABLE conversations
      ADD CONSTRAINT conversations_ia_intencao_check
      CHECK (ia_intencao IS NULL OR ia_intencao IN (
        'pergunta', 'preco', 'agendamento', 'compra', 'suporte',
        'reclamacao', 'confirmacao', 'agradecimento', 'despedida', 'outro'
      ));
  END IF;
END $$;

COMMENT ON COLUMN conversations.ia_intencao IS
  'What the customer''s last message was about, as the AI agent classified it. 101.';
