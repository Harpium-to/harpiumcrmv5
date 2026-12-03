-- ============================================================
-- 087 — Fotos dos contatos (WhatsApp pela UAZAPI)
--
-- contacts.avatar_url exists since 001, and the Inbox already shows it,
-- but nothing filled it: every contact was a letter. The CRM now asks
-- UAZAPI for the person's WhatsApp profile picture and keeps a copy in
-- the chat-media bucket (023), under the account's folder — UAZAPI's
-- link is temporary. The official API (Meta) never hands out the
-- customer's picture, so those contacts keep their letter.
--
-- avatar_checked_at says when the CRM last asked, so it asks at most
-- once a week per contact (an hour, after a failure), whoever triggers
-- it: a message arriving, or the Inbox showing the conversation. The
-- code claims a contact by moving this date before asking, so two
-- deliveries at once never ask twice.
--
-- Members can already update their CRM's contacts (RLS), so nothing
-- new is granted. Idempotent — safe to re-run.
-- ============================================================

ALTER TABLE public.contacts
  ADD COLUMN IF NOT EXISTS avatar_checked_at TIMESTAMPTZ;

COMMENT ON COLUMN public.contacts.avatar_checked_at IS
  'When the CRM last asked WhatsApp (UAZAPI) for this contact''s profile picture (087). NULL = never.';
