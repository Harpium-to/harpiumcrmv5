-- ============================================================
-- 105 — A follow-up the AI scheduled says which agent scheduled it
--
-- An agent may decide to "retomar depois": a scheduled message
-- (064) that goes in N hours if the customer has not written. Until
-- now the row did not say an agent wrote it, so it went out even when
-- the AI had been switched off meanwhile — the CRM looked off and
-- still texted customers.
--
-- With da_ia + agent_id the scheduler checks, at send time, that the
-- CRM's AI and that agent are still on; otherwise the message is
-- skipped. An agent deleted meanwhile leaves da_ia set and agent_id
-- empty: that one is skipped too.
--
-- Safe to apply before or after the code: before, the code schedules
-- without the columns and sends as before; after, it fills and checks
-- them. Idempotent — safe to run multiple times.
-- ============================================================

ALTER TABLE scheduled_messages
  ADD COLUMN IF NOT EXISTS da_ia BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS agent_id UUID REFERENCES agents(id) ON DELETE SET NULL;
