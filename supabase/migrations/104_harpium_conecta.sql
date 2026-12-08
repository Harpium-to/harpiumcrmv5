-- ============================================================
-- 104_harpium_conecta.sql — sessions of Harpium Conecta, our own
-- WhatsApp server on Baileys (conecta/, docs/plano-agente-autonomo.md
-- Fase 6).
--
-- Conecta keeps numbers connected as WhatsApp Web devices and speaks
-- the same HTTP contract as UAZAPI, so the CRM talks to it unchanged
-- (uazapi_config.base_url / foto_leitores.base_url = Conecta's address).
-- Baileys recommends a database for the session in production; these
-- tables are it.
--
--   conecta_instancias   one per number: the token's SHA-256 (the
--                        token itself is shown once, to the CRM), the
--                        webhook, and the last known state
--   conecta_credenciais  the device's credentials (Baileys "creds")
--   conecta_chaves       its Signal keys, one row per (type, id)
--   conecta_mensagens    recent messages, for retries, reactions,
--                        replies and media downloads; kept 7 days
--
-- Credentials, keys and messages are encrypted by Conecta itself
-- (AES-256-GCM, CONECTA_CHAVE) before they reach these tables.
-- Service role only: RLS on, no policies, no grants to the API roles.
-- Safe to apply before Conecta exists: nothing else reads them.
-- Idempotent — safe to re-run.
-- ============================================================

CREATE TABLE IF NOT EXISTS public.conecta_instancias (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  nome TEXT NOT NULL,
  token_hash TEXT NOT NULL UNIQUE,
  webhook_url TEXT,
  webhook_eventos TEXT[] NOT NULL DEFAULT '{}',
  webhook_excluir TEXT[] NOT NULL DEFAULT '{}',
  status TEXT NOT NULL DEFAULT 'disconnected',
  telefone TEXT,
  nome_perfil TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.conecta_credenciais (
  instancia_id UUID PRIMARY KEY REFERENCES public.conecta_instancias(id) ON DELETE CASCADE,
  dados TEXT NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.conecta_chaves (
  instancia_id UUID NOT NULL REFERENCES public.conecta_instancias(id) ON DELETE CASCADE,
  tipo TEXT NOT NULL,
  chave TEXT NOT NULL,
  valor TEXT NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (instancia_id, tipo, chave)
);

CREATE TABLE IF NOT EXISTS public.conecta_mensagens (
  instancia_id UUID NOT NULL REFERENCES public.conecta_instancias(id) ON DELETE CASCADE,
  id TEXT NOT NULL,
  dados TEXT NOT NULL,
  pela_api BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (instancia_id, id)
);

CREATE INDEX IF NOT EXISTS conecta_mensagens_created_idx
  ON public.conecta_mensagens (created_at);

ALTER TABLE public.conecta_instancias ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.conecta_credenciais ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.conecta_chaves ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.conecta_mensagens ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.conecta_instancias FROM anon, authenticated;
REVOKE ALL ON public.conecta_credenciais FROM anon, authenticated;
REVOKE ALL ON public.conecta_chaves FROM anon, authenticated;
REVOKE ALL ON public.conecta_mensagens FROM anon, authenticated;
