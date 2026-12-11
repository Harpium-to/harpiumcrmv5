-- ============================================================
-- 107_agente_horario_conversas.sql — the agent's working hours also
-- decide when it answers customers.
--
--   agents.horario_conversas
--     'sempre' (default) — answers at any hour, as before: the working
--       days and hours only pace its background tasks.
--     'no_horario' — answers only inside its working days and hours.
--     'fora_do_horario' — answers only OUTSIDE them: the "plantão" bot
--       that covers nights and weekends with the basics, then steps
--       aside when the business-hours agent is back.
--
-- Safe to apply before the code: nothing reads the column until the
-- code ships, and the code treats a database without it as 'sempre'.
-- Idempotent — safe to re-run.
-- ============================================================

ALTER TABLE agents
  ADD COLUMN IF NOT EXISTS horario_conversas TEXT NOT NULL DEFAULT 'sempre';

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'agents_horario_conversas_check'
  ) THEN
    ALTER TABLE agents
      ADD CONSTRAINT agents_horario_conversas_check
      CHECK (horario_conversas IN ('sempre', 'no_horario', 'fora_do_horario'));
  END IF;
END $$;

COMMENT ON COLUMN agents.horario_conversas IS
  'When the agent answers customers: sempre | no_horario (inside work_days/work_start–work_end) | fora_do_horario (outside them).';
