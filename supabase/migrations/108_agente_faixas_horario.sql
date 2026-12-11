-- ============================================================
-- 108_agente_faixas_horario.sql — more than one working window per
-- agent.
--
--   agents.faixas_extras
--     Extra windows on top of work_days / work_start–work_end, as a
--     JSON array of {"dias": [1..7], "inicio": "HH:MM", "fim": "HH:MM"}.
--     The agent works in the main window OR any of these. A studio that
--     answers WhatsApp 06–11h and 16–20h is one agent with two windows
--     (and its "plantão" agent, "Só fora desse horário", covers the
--     rest: 11–16h, nights, weekends). Empty (the default) = as before.
--
-- Safe to apply before the code: nothing reads the column until the
-- code ships, and the code treats a database without it as no extra
-- windows. Idempotent — safe to re-run.
-- ============================================================

ALTER TABLE agents
  ADD COLUMN IF NOT EXISTS faixas_extras JSONB NOT NULL DEFAULT '[]'::jsonb;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'agents_faixas_extras_check'
  ) THEN
    ALTER TABLE agents
      ADD CONSTRAINT agents_faixas_extras_check
      CHECK (jsonb_typeof(faixas_extras) = 'array' AND jsonb_array_length(faixas_extras) <= 6);
  END IF;
END $$;

COMMENT ON COLUMN agents.faixas_extras IS
  'Extra working windows: [{"dias":[1..7],"inicio":"HH:MM","fim":"HH:MM"}], on top of work_days/work_start–work_end (108).';

-- ------------------------------------------------------------
--   messages.ai_agent_name
--     The AI agent that wrote an AI message (ai_generated = true), shown
--     on the inbox's AI badge ("IA · Atendimento"). A name, not an id:
--     it reads the same after the agent is renamed or deleted. NULL on
--     every message before this, and on anything not written by an
--     agent. The code writes the message without it on a database
--     that does not have it yet.
-- ------------------------------------------------------------

ALTER TABLE messages
  ADD COLUMN IF NOT EXISTS ai_agent_name TEXT;

COMMENT ON COLUMN messages.ai_agent_name IS
  'The AI agent that wrote this AI message, shown on the inbox badge (108).';
