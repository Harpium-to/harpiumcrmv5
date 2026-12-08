-- ============================================================
-- 103_conectores_sistema.sql — the agent looks things up in the
-- client's own system through a cloud browser (docs/plano-agente-
-- autonomo.md, Fase 5).
--
-- For a system with no API (a clinic's schedule, an ERP, a portal) the
-- agency records the path once — log in, search, read — and it becomes
-- a READ-ONLY lookup the agent can call by name with a few fields. The
-- agent never browses freely: it fills the declared fields, the
-- recorded steps run, and the answer comes back organised.
--
--   conectores_sistema   one per system lookup: the domain it may open
--                        (and nothing else), the fields, the steps, the
--                        login (encrypted by the app), and the owner's
--                        written authorisation (LGPD: patient data is
--                        sensitive). Offered to agents only while
--                        `ativo` and authorised.
--   conectores_acessos   every run: who asked, with what, how it went —
--                        visible to the CRM's admins.
--   conectores_pedidos   a lookup the agent asked for mid-conversation:
--                        it says "Só um instante, vou verificar", the
--                        lookup runs (pendente → rodando → feito/erro),
--                        and the answer follows (respondido_em).
--
-- Service role only (RLS on, no policies, no grants to the API roles):
-- the app's routes check who may see what, and never return the
-- encrypted login.
-- Safe to apply before the code. Idempotent — safe to re-run.
-- ============================================================

CREATE TABLE IF NOT EXISTS public.conectores_sistema (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id UUID NOT NULL REFERENCES public.accounts(id) ON DELETE CASCADE,
  slug TEXT NOT NULL,
  nome TEXT NOT NULL,
  descricao TEXT NOT NULL DEFAULT '',
  dominio TEXT NOT NULL,
  campos JSONB NOT NULL DEFAULT '[]'::jsonb,
  passos JSONB NOT NULL DEFAULT '[]'::jsonb,
  credenciais TEXT,
  contexto_id TEXT,
  ativo BOOLEAN NOT NULL DEFAULT FALSE,
  consentimento_em TIMESTAMPTZ,
  consentimento_por UUID,
  consentimento_nome TEXT,
  created_by UUID,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT conectores_sistema_slug_uk UNIQUE (account_id, slug),
  CONSTRAINT conectores_sistema_slug_ck CHECK (slug ~ '^[a-z0-9_]{2,40}$')
);

CREATE TABLE IF NOT EXISTS public.conectores_acessos (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id UUID NOT NULL REFERENCES public.accounts(id) ON DELETE CASCADE,
  conector_id UUID REFERENCES public.conectores_sistema(id) ON DELETE SET NULL,
  conector_nome TEXT NOT NULL,
  origem TEXT NOT NULL DEFAULT 'agente' CHECK (origem IN ('agente', 'teste')),
  conversation_id UUID,
  agent_id UUID,
  user_id UUID,
  entrada JSONB NOT NULL DEFAULT '{}'::jsonb,
  ok BOOLEAN NOT NULL,
  erro TEXT,
  duracao_ms INTEGER,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS conectores_acessos_account_idx
  ON public.conectores_acessos (account_id, created_at DESC);

CREATE TABLE IF NOT EXISTS public.conectores_pedidos (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id UUID NOT NULL REFERENCES public.accounts(id) ON DELETE CASCADE,
  conector_id UUID NOT NULL REFERENCES public.conectores_sistema(id) ON DELETE CASCADE,
  conversation_id UUID NOT NULL,
  contact_id UUID NOT NULL,
  agent_id UUID,
  sender_user_id UUID NOT NULL,
  entrada JSONB NOT NULL DEFAULT '{}'::jsonb,
  status TEXT NOT NULL DEFAULT 'pendente' CHECK (status IN ('pendente', 'rodando', 'feito', 'erro')),
  resultado JSONB,
  erro TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  finished_at TIMESTAMPTZ,
  -- Set once by whoever hands the result back to the agent, so the
  -- customer gets one answer even if the call is retried.
  respondido_em TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS conectores_pedidos_status_idx
  ON public.conectores_pedidos (status, created_at);

ALTER TABLE public.conectores_sistema ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.conectores_acessos ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.conectores_pedidos ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.conectores_sistema FROM anon, authenticated;
REVOKE ALL ON public.conectores_acessos FROM anon, authenticated;
REVOKE ALL ON public.conectores_pedidos FROM anon, authenticated;
