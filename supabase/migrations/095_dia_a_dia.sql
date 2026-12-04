-- ============================================================
-- 095_dia_a_dia.sql — lote C of docs/plano-crm-dia-a-dia.md
--
-- C1 — "Meu dia" e tarefas
--   1. contact_tasks.deal_id / conversation_id: a task can belong to a
--      deal or a conversation besides its contact, so it shows on the
--      deal card and in the conversation's panel. Both must be in the
--      task's own CRM (trigger), and both go NULL with what they point
--      to.
--   2. idx_contact_tasks_account_open: the Tarefas list (every open
--      task of the CRM, soonest first).
--   3. meu_dia_followups(): the person's conversations where the team
--      wrote last and the customer went quiet — "follow-ups sugeridos".
--      SECURITY INVOKER: it reads through the caller's RLS.
--
-- C5 — Funil
--   4. pipeline_stages.stale_after_days: how many days a deal may sit
--      in the stage before its card (and Meu dia) calls it stuck. NULL
--      is the app's default (7). The entry date is deals.stage_changed_at
--      (093).
--   5. deals.lost_reason: why it was lost, asked when it is marked
--      lost, and counted in a report.
--
-- Safe to apply before the code (nothing reads it yet) and idempotent.
-- ============================================================

-- ------------------------------------------------------------
-- 1. Tasks linked to a deal or a conversation
-- ------------------------------------------------------------
ALTER TABLE public.contact_tasks
  ADD COLUMN IF NOT EXISTS deal_id UUID REFERENCES public.deals(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS conversation_id UUID REFERENCES public.conversations(id) ON DELETE SET NULL;

COMMENT ON COLUMN public.contact_tasks.deal_id IS
  'The deal this task moves forward (095). Shown on the deal card.';
COMMENT ON COLUMN public.contact_tasks.conversation_id IS
  'The conversation it came from (095), e.g. "Lembrar amanhã".';

CREATE INDEX IF NOT EXISTS idx_contact_tasks_deal
  ON public.contact_tasks (deal_id)
  WHERE deal_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_contact_tasks_conversation
  ON public.contact_tasks (conversation_id)
  WHERE conversation_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_contact_tasks_account_open
  ON public.contact_tasks (account_id, due_at)
  WHERE done_at IS NULL;

-- A link to another CRM's deal or conversation is refused: RLS only
-- checks the task's own account_id.
CREATE OR REPLACE FUNCTION public.contact_tasks_check_links()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NEW.deal_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM deals d WHERE d.id = NEW.deal_id AND d.account_id = NEW.account_id
  ) THEN
    RAISE EXCEPTION 'contact_tasks: deal % is not in this CRM', NEW.deal_id
      USING ERRCODE = '23503';
  END IF;
  IF NEW.conversation_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM conversations c WHERE c.id = NEW.conversation_id AND c.account_id = NEW.account_id
  ) THEN
    RAISE EXCEPTION 'contact_tasks: conversation % is not in this CRM', NEW.conversation_id
      USING ERRCODE = '23503';
  END IF;
  RETURN NEW;
END;
$$;

ALTER FUNCTION public.contact_tasks_check_links() OWNER TO postgres;
REVOKE EXECUTE ON FUNCTION public.contact_tasks_check_links() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS contact_tasks_check_links ON public.contact_tasks;
CREATE TRIGGER contact_tasks_check_links
  BEFORE INSERT OR UPDATE OF deal_id, conversation_id, account_id ON public.contact_tasks
  FOR EACH ROW EXECUTE FUNCTION public.contact_tasks_check_links();

-- ------------------------------------------------------------
-- 3. Follow-ups sugeridos
--
-- Open conversations of the caller (assigned to them) where the last
-- message is the team's, older than p_min_hours and younger than 30
-- days, in a conversation the customer has written in. Left out: a
-- contact who opted out, and a conversation that already has an open
-- task (someone already plans to come back to it).
-- ------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.meu_dia_followups(
  p_account   UUID,
  p_min_hours INTEGER DEFAULT 48,
  p_limit     INTEGER DEFAULT 10
)
RETURNS TABLE (
  conversation_id UUID,
  contact_id      UUID,
  last_ours_at    TIMESTAMPTZ,
  last_text       TEXT
)
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = public
AS $$
  SELECT c.id, c.contact_id, lm.created_at, lm.content_text
    FROM conversations c
    CROSS JOIN LATERAL (
      SELECT m.sender_type, m.created_at, m.content_text
        FROM messages m
       WHERE m.conversation_id = c.id
       ORDER BY m.created_at DESC, m.id DESC
       LIMIT 1
    ) lm
   WHERE c.account_id = p_account
     AND c.assigned_agent_id = auth.uid()
     AND c.status IN ('open', 'pending')
     AND lm.sender_type <> 'customer'
     AND lm.created_at <= now() - make_interval(hours => GREATEST(COALESCE(p_min_hours, 48), 1))
     AND lm.created_at >= now() - interval '30 days'
     AND EXISTS (
       SELECT 1 FROM messages mc
        WHERE mc.conversation_id = c.id AND mc.sender_type = 'customer'
     )
     AND NOT EXISTS (
       SELECT 1 FROM contacts ct
        WHERE ct.id = c.contact_id AND ct.opted_out_at IS NOT NULL
     )
     AND NOT EXISTS (
       SELECT 1 FROM contact_tasks t
        WHERE t.conversation_id = c.id AND t.done_at IS NULL
     )
   ORDER BY lm.created_at
   LIMIT GREATEST(1, LEAST(COALESCE(p_limit, 10), 50));
$$;

REVOKE EXECUTE ON FUNCTION public.meu_dia_followups(UUID, INTEGER, INTEGER) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.meu_dia_followups(UUID, INTEGER, INTEGER) TO authenticated;

-- ------------------------------------------------------------
-- 4. How long a deal may sit in a stage
-- ------------------------------------------------------------
ALTER TABLE public.pipeline_stages
  ADD COLUMN IF NOT EXISTS stale_after_days INTEGER;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conrelid = 'public.pipeline_stages'::regclass
       AND conname = 'pipeline_stages_stale_after_days_check'
  ) THEN
    ALTER TABLE public.pipeline_stages
      ADD CONSTRAINT pipeline_stages_stale_after_days_check
      CHECK (stale_after_days IS NULL OR stale_after_days BETWEEN 1 AND 365);
  END IF;
END $$;

COMMENT ON COLUMN public.pipeline_stages.stale_after_days IS
  'Days a deal may stay in this stage before it reads as stuck (095). NULL: the app default.';

-- ------------------------------------------------------------
-- 5. Why a deal was lost
-- ------------------------------------------------------------
ALTER TABLE public.deals
  ADD COLUMN IF NOT EXISTS lost_reason TEXT;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conrelid = 'public.deals'::regclass
       AND conname = 'deals_lost_reason_check'
  ) THEN
    ALTER TABLE public.deals
      ADD CONSTRAINT deals_lost_reason_check
      CHECK (lost_reason IS NULL OR char_length(btrim(lost_reason)) BETWEEN 1 AND 200);
  END IF;
END $$;

COMMENT ON COLUMN public.deals.lost_reason IS
  'Why it was lost (095), asked when the deal is marked lost.';
