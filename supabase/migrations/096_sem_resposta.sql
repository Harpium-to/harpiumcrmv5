-- ============================================================
-- 096_sem_resposta.sql — since when the customer has been waiting
-- for an answer.
--
-- See docs/plano-alerta-sem-resposta.md (Fase 1). 058 only knows the
-- conversations the AI handed to the team; a customer who wrote
-- straight to the CRM and got no answer was invisible. This column is
-- the one fact the inbox ("Sem resposta"), the WhatsApp alerts (a
-- later phase) and the setor deadline need:
--
--   conversations.awaiting_reply_since
--     The first customer message that nobody has answered yet. NULL
--     when the last word is ours (or there is none).
--
-- What answers the customer:
--   - a person (sender_type 'agent': the inbox, a template, the API,
--     the extension, the business replying from the WhatsApp app);
--   - the AI (sender_type 'bot' with ai_generated).
-- What does NOT: the automations and the flows ('bot' without AI).
-- A "recebemos sua mensagem" must not hide that nobody answered.
--
-- Kept by the database, in the same mould as 058, so every way a
-- message is stored keeps it right:
--   - a live message updates it in one cheap UPDATE;
--   - a message stored with an older time (history import, a late
--     webhook) recomputes it from the thread, so the order rows arrive
--     in does not matter;
--   - closing the conversation clears it.
--
-- Safe to apply before or after the code: the code treats a missing
-- column as "nobody waiting". Idempotent — safe to re-run.
-- ============================================================

ALTER TABLE conversations
  ADD COLUMN IF NOT EXISTS awaiting_reply_since TIMESTAMPTZ;

COMMENT ON COLUMN conversations.awaiting_reply_since IS
  'First customer message nobody (a person or the AI) has answered yet. NULL when the last word is ours. 096.';

CREATE INDEX IF NOT EXISTS idx_conversations_awaiting_reply
  ON conversations (account_id, awaiting_reply_since)
  WHERE awaiting_reply_since IS NOT NULL;


-- ------------------------------------------------------------
-- What counts as an answer, in one place.
-- ------------------------------------------------------------
CREATE OR REPLACE FUNCTION message_answers_customer(p_sender_type TEXT, p_ai_generated BOOLEAN)
RETURNS BOOLEAN
LANGUAGE sql
IMMUTABLE
AS $$
  SELECT p_sender_type = 'agent'
      OR (p_sender_type = 'bot' AND COALESCE(p_ai_generated, false));
$$;


-- ------------------------------------------------------------
-- The value, recomputed from the thread: the first customer message
-- after the last answer. Used for out-of-order rows and the backfill.
-- ------------------------------------------------------------
CREATE OR REPLACE FUNCTION conversation_awaiting_reply_since(p_conversation UUID)
RETURNS TIMESTAMPTZ
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT min(m.created_at)
    FROM messages m
   WHERE m.conversation_id = p_conversation
     AND m.sender_type = 'customer'
     AND m.created_at > COALESCE(
           (SELECT max(a.created_at)
              FROM messages a
             WHERE a.conversation_id = p_conversation
               AND message_answers_customer(a.sender_type, a.ai_generated)),
           '-infinity'::timestamptz);
$$;

REVOKE ALL ON FUNCTION conversation_awaiting_reply_since(UUID) FROM PUBLIC, anon, authenticated;


-- ------------------------------------------------------------
-- Every stored message.
--
-- SECURITY DEFINER for the same reason as 058: the webhook and the
-- public API insert messages with roles that may not update
-- conversations. It only ever touches this one column of the
-- message's own conversation.
-- ------------------------------------------------------------
CREATE OR REPLACE FUNCTION messages_track_awaiting_reply()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_at TIMESTAMPTZ := COALESCE(NEW.created_at, now());
BEGIN
  IF NEW.sender_type <> 'customer'
     AND NOT message_answers_customer(NEW.sender_type, NEW.ai_generated) THEN
    RETURN NEW; -- an automation or a flow: changes nothing
  END IF;

  IF v_at >= now() - interval '2 minutes' THEN
    -- A live message: nothing can be newer than it.
    IF NEW.sender_type = 'customer' THEN
      UPDATE conversations
         SET awaiting_reply_since = v_at
       WHERE id = NEW.conversation_id
         AND awaiting_reply_since IS NULL;
    ELSE
      UPDATE conversations
         SET awaiting_reply_since = NULL
       WHERE id = NEW.conversation_id
         AND awaiting_reply_since IS NOT NULL
         AND awaiting_reply_since <= v_at;
    END IF;
  ELSE
    -- Stored with an older time: the thread decides. A closed
    -- conversation stays clear (closing is what clears it).
    UPDATE conversations c
       SET awaiting_reply_since = conversation_awaiting_reply_since(c.id)
     WHERE c.id = NEW.conversation_id
       AND c.status <> 'closed'
       AND c.awaiting_reply_since IS DISTINCT FROM conversation_awaiting_reply_since(c.id);
  END IF;

  RETURN NEW;
EXCEPTION WHEN OTHERS THEN
  -- Never let this block the message itself.
  RAISE WARNING 'Failed to track awaiting_reply_since for conversation %: %', NEW.conversation_id, SQLERRM;
  RETURN NEW;
END;
$$;

ALTER FUNCTION messages_track_awaiting_reply() OWNER TO postgres;

DROP TRIGGER IF EXISTS track_awaiting_reply ON messages;
CREATE TRIGGER track_awaiting_reply
  AFTER INSERT ON messages
  FOR EACH ROW EXECUTE FUNCTION messages_track_awaiting_reply();


-- ------------------------------------------------------------
-- Closing the conversation ends the wait.
--
-- Only the move INTO closed: a customer writing to a closed
-- conversation sets the wait first and the inbound path reopens it
-- right after, and that must not wipe it.
-- ------------------------------------------------------------
CREATE OR REPLACE FUNCTION conversations_clear_awaiting_reply()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  IF NEW.status = 'closed' AND OLD.status IS DISTINCT FROM 'closed' THEN
    NEW.awaiting_reply_since := NULL;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS clear_awaiting_reply ON conversations;
CREATE TRIGGER clear_awaiting_reply
  BEFORE UPDATE OF status ON conversations
  FOR EACH ROW EXECUTE FUNCTION conversations_clear_awaiting_reply();


-- ------------------------------------------------------------
-- Backfill: open conversations with any message in the last 30 days.
-- Older open threads stay clear: months-old history (an imported
-- phone, say) would bury the inbox's "Sem resposta" in the past. They
-- come back the moment the customer writes again.
-- ------------------------------------------------------------
UPDATE conversations c
   SET awaiting_reply_since = w.since
  FROM (
    SELECT id, conversation_awaiting_reply_since(id) AS since
      FROM conversations
     WHERE status <> 'closed'
       AND awaiting_reply_since IS NULL
       AND last_message_at >= now() - interval '30 days'
  ) w
 WHERE c.id = w.id
   AND w.since IS NOT NULL;
