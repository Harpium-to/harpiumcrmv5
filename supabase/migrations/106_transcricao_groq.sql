-- 106: free audio-to-text with Groq (Whisper), for a CRM without an
-- OpenAI key. The CRM's own Groq key, encrypted like the other keys
-- (lib/whatsapp/encryption). Without it the platform's GROQ_API_KEY is
-- used, when set. Nullable, no default: nothing changes for anyone
-- until a key is saved.

ALTER TABLE public.ai_configs ADD COLUMN IF NOT EXISTS transcription_api_key TEXT;

COMMENT ON COLUMN public.ai_configs.transcription_api_key IS
  'Groq API key (encrypted) used to transcribe audio when the CRM has no OpenAI key.';
