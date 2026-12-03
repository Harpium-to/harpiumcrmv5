-- ============================================================
-- 091 — Foto de cada agenda (o profissional).
--
-- docs/plano-foto-agenda.md.
--
-- calendars.avatar_url: the public URL of the agenda's picture, shown
-- at the top of its column in the team's day, in the agenda chips, in
-- the day list, when choosing an agenda to book in, and on the public
-- booking link. NULL: the agenda's initials on its colour.
--
-- The file lives in the existing `avatars` bucket (migration 008),
-- under the folder of the admin who uploaded it, like an AI agent's
-- picture (045). Only admins update calendars (067), so only they can
-- change it. No new bucket, table or policy.
--
-- Idempotent — safe to re-run.
-- ============================================================

ALTER TABLE public.calendars ADD COLUMN IF NOT EXISTS avatar_url TEXT;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'calendars_avatar_url_check'
      AND conrelid = 'public.calendars'::regclass
  ) THEN
    ALTER TABLE public.calendars
      ADD CONSTRAINT calendars_avatar_url_check
      CHECK (avatar_url IS NULL OR (char_length(avatar_url) <= 500 AND avatar_url ~ '^https?://'));
  END IF;
END
$$;

COMMENT ON COLUMN public.calendars.avatar_url IS
  'Public URL of the agenda''s picture (avatars bucket). NULL: initials on the agenda colour.';
