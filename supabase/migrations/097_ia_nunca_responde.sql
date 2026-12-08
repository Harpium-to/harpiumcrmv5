-- ============================================================
-- 097_ia_nunca_responde.sql — tags that keep the AI (and everything
-- automatic) away from a contact.
--
-- See docs/plano-alerta-sem-resposta.md (Fase 2, §4.7 and §5.7). A
-- supplier, an employee or the manager who gets the CRM's alerts
-- writes to the business number like a customer does; without this
-- the AI answers them, the automations greet them and the funnel opens
-- a card for them.
--
--   tags.ai_never_reply
--     A contact with any tag marked this way:
--       - gets no AI reply (no agent, no round, no follow-up of the AI),
--       - starts no automation and no chatbot flow,
--       - gets no card in the funnel on its first message,
--       - stays out of the "sem resposta" alerts.
--     The conversation still shows in the inbox; people answer it as
--     usual. A sequence or flow a person starts by hand still runs.
--
--   contact_ai_blocked(contact_id)
--     The same question for SQL (the alert finders of later phases).
--     Invoker rights: under RLS a member only learns it for contacts
--     of their own CRM.
--
-- Changing the flag is an admin's, like any other edit of a tag
-- (tags_update, 017). Safe to apply before the code: nothing reads the
-- column until the code ships, and the code treats a missing column as
-- "no tag blocks". Idempotent — safe to re-run.
-- ============================================================

ALTER TABLE tags
  ADD COLUMN IF NOT EXISTS ai_never_reply BOOLEAN NOT NULL DEFAULT false;

COMMENT ON COLUMN tags.ai_never_reply IS
  'IA nunca responde: contacts with this tag get no AI reply, no automation, no flow, no funnel card. 097.';

CREATE INDEX IF NOT EXISTS idx_tags_ai_never_reply
  ON tags (account_id)
  WHERE ai_never_reply;

CREATE OR REPLACE FUNCTION contact_ai_blocked(p_contact UUID)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1
      FROM contact_tags ct
      JOIN tags t ON t.id = ct.tag_id
      JOIN contacts c ON c.id = ct.contact_id AND c.account_id = t.account_id
     WHERE ct.contact_id = p_contact
       AND t.ai_never_reply
  );
$$;
