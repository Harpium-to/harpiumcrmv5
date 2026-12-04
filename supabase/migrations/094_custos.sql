-- ============================================================
-- 094 — Custos (lote B de docs/plano-crm-dia-a-dia.md).
--
-- What the CRM needs to say how much the AI and the official WhatsApp
-- cost, every day, without anyone opening a provider's invoice:
--
--   1. ai_usage_log gains where each call came from (source, agent),
--      the cache tokens and the value in dollars at the day's price.
--      Old rows get a source from their mode; their value stays empty
--      ("sem preço"): a price set today does not rewrite the past.
--   2. ai_model_prices — dollars per million tokens per model, edited
--      by the agency. Seeded with the public prices of the models the
--      CRM offers.
--   3. fx_rates — the dollar in reais, one row a day (Banco Central's
--      PTAX), written by the cron.
--   4. whatsapp_send_origins — who sent each message to Meta (disparo,
--      automação, agenda, agente, manual, API), kept for a week so the
--      delivery notice can say where a charge came from.
--   5. whatsapp_message_billing — the pricing part of Meta's delivery
--      notice, which the CRM used to throw away: charged or free, the
--      category, and the origin.
--   6. whatsapp_cost_daily — Meta's cost report (pricing_analytics),
--      volume and cost per day, category, country and pricing type,
--      in the WhatsApp account's currency. When Meta sends no cost
--      (accounts on a partner's credit line) the cron writes an
--      estimate from whatsapp_category_prices.
--   7. whatsapp_category_prices — price per message per category and
--      country, edited by the agency (the fallback above, and the
--      estimate before a broadcast when there is no history yet).
--   8. account_cost_settings — the month's budget (warned at 80% and
--      100%), a fixed monthly cost for UAZAPI, and the cron's stamps.
--   9. message_templates.previous_category / category_changed_at —
--      Meta moving a template to another category, which changes its
--      price.
--  10. Read functions for the Custos screen (all SECURITY INVOKER: the
--      same RLS as the tables, owner and admin only) and one for the
--      agency's page (service role only).
--  11. Notification type 'custos'.
--
-- Safe to apply before the code: the old code writes none of the new
-- columns and reads none of the new tables. Idempotent — safe to
-- re-run.
-- ============================================================


-- ------------------------------------------------------------
-- 1. ai_usage_log: source, agent, cache tokens, value
-- ------------------------------------------------------------

ALTER TABLE public.ai_usage_log
  ADD COLUMN IF NOT EXISTS source             TEXT,
  ADD COLUMN IF NOT EXISTS agent_id           UUID REFERENCES public.agents(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS cache_read_tokens  INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS cache_write_tokens INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS cost_usd           NUMERIC(14, 8);

-- Old rows: the closest source their mode allows. 'auto_reply' was
-- also written by the agents; nothing tells those apart any more.
UPDATE public.ai_usage_log
SET source = CASE mode
  WHEN 'auto_reply' THEN 'auto_reply'
  WHEN 'assistant'  THEN 'harpi'
  WHEN 'context'    THEN 'context'
  ELSE 'draft'
END
WHERE source IS NULL;

ALTER TABLE public.ai_usage_log DROP CONSTRAINT IF EXISTS ai_usage_log_source_check;
ALTER TABLE public.ai_usage_log ADD CONSTRAINT ai_usage_log_source_check CHECK (
  source IS NULL OR source IN (
    'auto_reply',      -- resposta automática
    'agent',           -- um agente (agent_id diz qual)
    'harpi',           -- a Harpi e as rotinas dela
    'draft',           -- rascunho na conversa
    'context',         -- contexto do contato
    'deal_suggestion', -- sugestão de negócio
    'reports',         -- analista dos relatórios
    'radar',           -- resumo do Radar
    'automation',      -- criar automação por texto
    'knowledge',       -- base de conhecimento (embeddings)
    'playground',      -- teste de agente
    'factory'          -- fábrica de agentes
  )
);

ALTER TABLE public.ai_usage_log DROP CONSTRAINT IF EXISTS ai_usage_log_cache_check;
ALTER TABLE public.ai_usage_log ADD CONSTRAINT ai_usage_log_cache_check CHECK (
  cache_read_tokens >= 0 AND cache_write_tokens >= 0 AND (cost_usd IS NULL OR cost_usd >= 0)
);

CREATE INDEX IF NOT EXISTS idx_ai_usage_log_account_agent
  ON public.ai_usage_log (account_id, agent_id, created_at DESC)
  WHERE agent_id IS NOT NULL;


-- ------------------------------------------------------------
-- 2. ai_model_prices
-- ------------------------------------------------------------

CREATE TABLE IF NOT EXISTS public.ai_model_prices (
  provider            TEXT NOT NULL CHECK (provider IN ('openai', 'anthropic')),
  model               TEXT NOT NULL CHECK (char_length(model) BETWEEN 1 AND 120),
  -- Dollars per million tokens.
  input_usd           NUMERIC(12, 6) NOT NULL CHECK (input_usd >= 0),
  output_usd          NUMERIC(12, 6) NOT NULL CHECK (output_usd >= 0),
  cache_read_usd      NUMERIC(12, 6) CHECK (cache_read_usd IS NULL OR cache_read_usd >= 0),
  cache_write_usd     NUMERIC(12, 6) CHECK (cache_write_usd IS NULL OR cache_write_usd >= 0),
  -- A higher price above a prompt size (Claude Haiku 5.5 over 100K).
  long_context_tokens INTEGER CHECK (long_context_tokens IS NULL OR long_context_tokens > 0),
  long_input_usd      NUMERIC(12, 6) CHECK (long_input_usd IS NULL OR long_input_usd >= 0),
  long_output_usd     NUMERIC(12, 6) CHECK (long_output_usd IS NULL OR long_output_usd >= 0),
  updated_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_by          UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  PRIMARY KEY (provider, model)
);

ALTER TABLE public.ai_model_prices ENABLE ROW LEVEL SECURITY;

-- Public prices: anyone signed in may read them (the Custos screen
-- shows which models have none). Written by the agency's page with the
-- service role only.
DROP POLICY IF EXISTS ai_model_prices_read ON public.ai_model_prices;
CREATE POLICY ai_model_prices_read ON public.ai_model_prices
  FOR SELECT TO authenticated USING (true);

-- The public prices on 3 Dec 2026 (the agency corrects them on its page).
INSERT INTO public.ai_model_prices
  (provider, model, input_usd, output_usd, cache_read_usd, cache_write_usd,
   long_context_tokens, long_input_usd, long_output_usd)
VALUES
  ('anthropic', 'claude-haiku-5-5',      0.10,  0.50, 0.01,  0.125, 100000, 0.50, 2.50),
  ('anthropic', 'claude-sonnet-5-5',     2.00, 10.00, 0.10,  2.50,  NULL,   NULL, NULL),
  ('anthropic', 'claude-opus-5-5',       4.00, 20.00, 0.20,  5.00,  NULL,   NULL, NULL),
  ('anthropic', 'claude-opus-5',         5.00, 25.00, 0.50,  6.25,  NULL,   NULL, NULL),
  ('anthropic', 'claude-haiku-4-5',      1.00,  5.00, 0.10,  1.25,  NULL,   NULL, NULL),
  ('anthropic', 'claude-sonnet-4-6',     3.00, 15.00, 0.30,  3.75,  NULL,   NULL, NULL),
  ('openai',    'gpt-5.4-mini',          0.75,  4.50, 0.075, NULL,  NULL,   NULL, NULL),
  ('openai',    'gpt-5.4',               2.50, 15.00, 0.25,  NULL,  NULL,   NULL, NULL),
  ('openai',    'text-embedding-3-small', 0.02, 0.00, NULL,  NULL,  NULL,   NULL, NULL)
ON CONFLICT (provider, model) DO NOTHING;


-- ------------------------------------------------------------
-- 3. fx_rates
-- ------------------------------------------------------------

CREATE TABLE IF NOT EXISTS public.fx_rates (
  day        DATE PRIMARY KEY,
  usd_brl    NUMERIC(10, 4) NOT NULL CHECK (usd_brl > 0),
  source     TEXT NOT NULL DEFAULT 'bcb_ptax' CHECK (char_length(source) <= 40),
  fetched_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE public.fx_rates ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS fx_rates_read ON public.fx_rates;
CREATE POLICY fx_rates_read ON public.fx_rates
  FOR SELECT TO authenticated USING (true);


-- ------------------------------------------------------------
-- 4. whatsapp_send_origins
-- ------------------------------------------------------------

CREATE TABLE IF NOT EXISTS public.whatsapp_send_origins (
  account_id    UUID NOT NULL REFERENCES public.accounts(id) ON DELETE CASCADE,
  wa_message_id TEXT NOT NULL CHECK (char_length(wa_message_id) BETWEEN 1 AND 200),
  origin        TEXT NOT NULL CHECK (origin IN ('disparo', 'automacao', 'agenda', 'agente', 'manual', 'api', 'outro')),
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (account_id, wa_message_id)
);

CREATE INDEX IF NOT EXISTS idx_whatsapp_send_origins_created
  ON public.whatsapp_send_origins (created_at);

-- Service role only (written after each send, read by the webhook).
ALTER TABLE public.whatsapp_send_origins ENABLE ROW LEVEL SECURITY;


-- ------------------------------------------------------------
-- 5. whatsapp_message_billing
-- ------------------------------------------------------------

CREATE TABLE IF NOT EXISTS public.whatsapp_message_billing (
  account_id    UUID NOT NULL REFERENCES public.accounts(id) ON DELETE CASCADE,
  wa_message_id TEXT NOT NULL CHECK (char_length(wa_message_id) BETWEEN 1 AND 200),
  -- Meta's pricing.category, lower case: marketing, utility,
  -- authentication, service, marketing_lite…
  category      TEXT NOT NULL CHECK (char_length(category) BETWEEN 1 AND 60),
  -- Meta's pricing.type, lower case: regular, free_customer_service,
  -- free_entry_point…
  pricing_type  TEXT CHECK (pricing_type IS NULL OR char_length(pricing_type) <= 60),
  billable      BOOLEAN NOT NULL,
  origin        TEXT NOT NULL CHECK (origin IN ('disparo', 'automacao', 'agenda', 'agente', 'manual', 'api', 'outro')),
  broadcast_id  UUID REFERENCES public.broadcasts(id) ON DELETE SET NULL,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (account_id, wa_message_id)
);

CREATE INDEX IF NOT EXISTS idx_whatsapp_message_billing_account_created
  ON public.whatsapp_message_billing (account_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_whatsapp_message_billing_broadcast
  ON public.whatsapp_message_billing (broadcast_id)
  WHERE broadcast_id IS NOT NULL;

ALTER TABLE public.whatsapp_message_billing ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS whatsapp_message_billing_select ON public.whatsapp_message_billing;
CREATE POLICY whatsapp_message_billing_select ON public.whatsapp_message_billing
  FOR SELECT USING (is_account_member(account_id, 'admin'));


-- ------------------------------------------------------------
-- 6. whatsapp_cost_daily
-- ------------------------------------------------------------

CREATE TABLE IF NOT EXISTS public.whatsapp_cost_daily (
  account_id   UUID NOT NULL REFERENCES public.accounts(id) ON DELETE CASCADE,
  -- Meta's day (it counts in Pacific time).
  day          DATE NOT NULL,
  category     TEXT NOT NULL CHECK (char_length(category) BETWEEN 1 AND 60),
  country      TEXT NOT NULL DEFAULT '' CHECK (char_length(country) <= 8),
  pricing_type TEXT NOT NULL DEFAULT '' CHECK (char_length(pricing_type) <= 60),
  volume       INTEGER NOT NULL DEFAULT 0 CHECK (volume >= 0),
  -- In `currency`. NULL: Meta sent no cost and there was no price to
  -- estimate with.
  cost         NUMERIC(14, 6) CHECK (cost IS NULL OR cost >= 0),
  currency     TEXT CHECK (currency IS NULL OR currency ~ '^[A-Z]{3}$'),
  source       TEXT NOT NULL CHECK (source IN ('meta', 'estimativa')),
  updated_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (account_id, day, category, country, pricing_type)
);

ALTER TABLE public.whatsapp_cost_daily ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS whatsapp_cost_daily_select ON public.whatsapp_cost_daily;
CREATE POLICY whatsapp_cost_daily_select ON public.whatsapp_cost_daily
  FOR SELECT USING (is_account_member(account_id, 'admin'));


-- ------------------------------------------------------------
-- 7. whatsapp_category_prices
-- ------------------------------------------------------------

CREATE TABLE IF NOT EXISTS public.whatsapp_category_prices (
  country    TEXT NOT NULL DEFAULT 'BR' CHECK (country ~ '^[A-Z]{2}$'),
  category   TEXT NOT NULL CHECK (category IN ('marketing', 'utility', 'authentication', 'service')),
  price      NUMERIC(12, 6) NOT NULL CHECK (price >= 0),
  currency   TEXT NOT NULL DEFAULT 'USD' CHECK (currency IN ('USD', 'BRL')),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  PRIMARY KEY (country, category)
);

ALTER TABLE public.whatsapp_category_prices ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS whatsapp_category_prices_read ON public.whatsapp_category_prices;
CREATE POLICY whatsapp_category_prices_read ON public.whatsapp_category_prices
  FOR SELECT TO authenticated USING (true);


-- ------------------------------------------------------------
-- 8. account_cost_settings
-- ------------------------------------------------------------

CREATE TABLE IF NOT EXISTS public.account_cost_settings (
  account_id         UUID PRIMARY KEY REFERENCES public.accounts(id) ON DELETE CASCADE,
  budget_brl         NUMERIC(12, 2) CHECK (budget_brl IS NULL OR budget_brl > 0),
  uazapi_monthly_brl NUMERIC(12, 2) CHECK (uazapi_monthly_brl IS NULL OR uazapi_monthly_brl >= 0),
  -- The month the two warnings below refer to (its first day).
  alert_month        DATE,
  alerted_80         BOOLEAN NOT NULL DEFAULT false,
  alerted_100        BOOLEAN NOT NULL DEFAULT false,
  budget_checked_at  TIMESTAMPTZ,
  -- Meta's cost report: last fetch, its error, the account's currency.
  wa_fetched_at      TIMESTAMPTZ,
  wa_fetch_error     TEXT CHECK (wa_fetch_error IS NULL OR char_length(wa_fetch_error) <= 500),
  wa_currency        TEXT CHECK (wa_currency IS NULL OR wa_currency ~ '^[A-Z]{3}$'),
  updated_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_by         UUID REFERENCES auth.users(id) ON DELETE SET NULL
);

ALTER TABLE public.account_cost_settings ENABLE ROW LEVEL SECURITY;

-- Read by owner and admin; written by the Custos route and the cron
-- with the service role.
DROP POLICY IF EXISTS account_cost_settings_select ON public.account_cost_settings;
CREATE POLICY account_cost_settings_select ON public.account_cost_settings
  FOR SELECT USING (is_account_member(account_id, 'admin'));


-- ------------------------------------------------------------
-- 9. message_templates: Meta moved it to another category
-- ------------------------------------------------------------

ALTER TABLE public.message_templates
  ADD COLUMN IF NOT EXISTS previous_category   TEXT,
  ADD COLUMN IF NOT EXISTS category_changed_at TIMESTAMPTZ;


-- ------------------------------------------------------------
-- 10. Read functions
-- ------------------------------------------------------------

-- The AI spend of one CRM, per day (in p_tz), source, agent and model.
CREATE OR REPLACE FUNCTION public.ai_cost_rows(
  p_account UUID,
  p_from    TIMESTAMPTZ,
  p_to      TIMESTAMPTZ,
  p_tz      TEXT DEFAULT 'America/Sao_Paulo'
)
RETURNS TABLE (
  day                DATE,
  source             TEXT,
  agent_id           UUID,
  provider           TEXT,
  model              TEXT,
  calls              INTEGER,
  prompt_tokens      BIGINT,
  completion_tokens  BIGINT,
  cache_read_tokens  BIGINT,
  cache_write_tokens BIGINT,
  cost_usd           NUMERIC,
  unpriced_calls     INTEGER
)
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = public
AS $$
  SELECT
    (l.created_at AT TIME ZONE COALESCE(NULLIF(p_tz, ''), 'America/Sao_Paulo'))::date,
    COALESCE(l.source, 'draft'),
    l.agent_id,
    l.provider,
    l.model,
    count(*)::int,
    COALESCE(sum(l.prompt_tokens), 0)::bigint,
    COALESCE(sum(l.completion_tokens), 0)::bigint,
    COALESCE(sum(l.cache_read_tokens), 0)::bigint,
    COALESCE(sum(l.cache_write_tokens), 0)::bigint,
    COALESCE(sum(l.cost_usd), 0),
    (count(*) FILTER (WHERE l.cost_usd IS NULL))::int
  FROM ai_usage_log l
  WHERE l.account_id = p_account
    AND l.created_at >= p_from
    AND l.created_at <  p_to
  GROUP BY 1, 2, 3, 4, 5
$$;

GRANT EXECUTE ON FUNCTION public.ai_cost_rows(UUID, TIMESTAMPTZ, TIMESTAMPTZ, TEXT) TO authenticated, service_role;

-- Conversations the AI answered (auto-reply and agents), for "custo
-- por conversa atendida pela IA".
CREATE OR REPLACE FUNCTION public.ai_conversations_served(
  p_account UUID,
  p_from    TIMESTAMPTZ,
  p_to      TIMESTAMPTZ
)
RETURNS INTEGER
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = public
AS $$
  SELECT count(DISTINCT l.conversation_id)::int
  FROM ai_usage_log l
  WHERE l.account_id = p_account
    AND l.created_at >= p_from
    AND l.created_at <  p_to
    AND l.conversation_id IS NOT NULL
    AND COALESCE(l.source, l.mode) IN ('auto_reply', 'agent')
$$;

GRANT EXECUTE ON FUNCTION public.ai_conversations_served(UUID, TIMESTAMPTZ, TIMESTAMPTZ) TO authenticated, service_role;

-- Meta's delivery notices of one CRM, per origin and category.
CREATE OR REPLACE FUNCTION public.whatsapp_billing_rows(
  p_account UUID,
  p_from    TIMESTAMPTZ,
  p_to      TIMESTAMPTZ
)
RETURNS TABLE (origin TEXT, category TEXT, billable INTEGER, free INTEGER)
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = public
AS $$
  SELECT
    b.origin,
    b.category,
    (count(*) FILTER (WHERE b.billable))::int,
    (count(*) FILTER (WHERE NOT b.billable))::int
  FROM whatsapp_message_billing b
  WHERE b.account_id = p_account
    AND b.created_at >= p_from
    AND b.created_at <  p_to
  GROUP BY 1, 2
$$;

GRANT EXECUTE ON FUNCTION public.whatsapp_billing_rows(UUID, TIMESTAMPTZ, TIMESTAMPTZ) TO authenticated, service_role;

-- Charged messages per broadcast, for "os disparos mais caros".
CREATE OR REPLACE FUNCTION public.whatsapp_broadcast_billing(
  p_account UUID,
  p_from    TIMESTAMPTZ,
  p_to      TIMESTAMPTZ,
  p_limit   INTEGER DEFAULT 10
)
RETURNS TABLE (broadcast_id UUID, name TEXT, created_at TIMESTAMPTZ, category TEXT, billable INTEGER)
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = public
AS $$
  SELECT b.broadcast_id, br.name, br.created_at, b.category, count(*)::int
  FROM whatsapp_message_billing b
  JOIN broadcasts br ON br.id = b.broadcast_id
  WHERE b.account_id = p_account
    AND b.created_at >= p_from
    AND b.created_at <  p_to
    AND b.billable
  GROUP BY 1, 2, 3, 4
  ORDER BY 5 DESC
  LIMIT LEAST(GREATEST(COALESCE(p_limit, 10), 1), 50)
$$;

GRANT EXECUTE ON FUNCTION public.whatsapp_broadcast_billing(UUID, TIMESTAMPTZ, TIMESTAMPTZ, INTEGER) TO authenticated, service_role;

-- Messages the CRM sent (any channel), for the UAZAPI volume.
CREATE OR REPLACE FUNCTION public.outbound_message_count(
  p_account UUID,
  p_from    TIMESTAMPTZ,
  p_to      TIMESTAMPTZ
)
RETURNS INTEGER
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = public
AS $$
  SELECT count(*)::int
  FROM messages m
  JOIN conversations c ON c.id = m.conversation_id
  WHERE c.account_id = p_account
    AND m.sender_type <> 'customer'
    AND m.created_at >= p_from
    AND m.created_at <  p_to
$$;

GRANT EXECUTE ON FUNCTION public.outbound_message_count(UUID, TIMESTAMPTZ, TIMESTAMPTZ) TO authenticated, service_role;

-- The agency's page: every CRM's month side by side. Service role only.
CREATE OR REPLACE FUNCTION public.agencia_cost_totals(
  p_from TIMESTAMPTZ,
  p_to   TIMESTAMPTZ
)
RETURNS TABLE (
  account_id         UUID,
  ai_usd             NUMERIC,
  ai_calls           INTEGER,
  ai_unpriced_calls  INTEGER,
  wa_brl             NUMERIC,
  wa_usd             NUMERIC,
  wa_volume          INTEGER,
  wa_estimated       BOOLEAN,
  uazapi_monthly_brl NUMERIC,
  budget_brl         NUMERIC
)
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = public
AS $$
  WITH ai AS (
    SELECT l.account_id,
           COALESCE(sum(l.cost_usd), 0) AS usd,
           count(*)::int AS calls,
           (count(*) FILTER (WHERE l.cost_usd IS NULL))::int AS unpriced
    FROM ai_usage_log l
    WHERE l.created_at >= p_from AND l.created_at < p_to
    GROUP BY 1
  ),
  wa AS (
    SELECT d.account_id,
           COALESCE(sum(d.cost) FILTER (WHERE d.currency = 'BRL'), 0) AS brl,
           COALESCE(sum(d.cost) FILTER (WHERE d.currency = 'USD'), 0) AS usd,
           COALESCE(sum(d.volume), 0)::int AS volume,
           bool_or(d.source = 'estimativa') AS estimated
    FROM whatsapp_cost_daily d
    -- Meta's days carry their date; the bounds are the CRM's (Brazil).
    WHERE d.day >= (p_from AT TIME ZONE 'America/Sao_Paulo')::date
      AND d.day <  (p_to   AT TIME ZONE 'America/Sao_Paulo')::date
    GROUP BY 1
  )
  SELECT a.id,
         COALESCE(ai.usd, 0),
         COALESCE(ai.calls, 0),
         COALESCE(ai.unpriced, 0),
         COALESCE(wa.brl, 0),
         COALESCE(wa.usd, 0),
         COALESCE(wa.volume, 0),
         COALESCE(wa.estimated, false),
         s.uazapi_monthly_brl,
         s.budget_brl
  FROM accounts a
  LEFT JOIN ai ON ai.account_id = a.id
  LEFT JOIN wa ON wa.account_id = a.id
  LEFT JOIN account_cost_settings s ON s.account_id = a.id
$$;

REVOKE EXECUTE ON FUNCTION public.agencia_cost_totals(TIMESTAMPTZ, TIMESTAMPTZ) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.agencia_cost_totals(TIMESTAMPTZ, TIMESTAMPTZ) TO service_role;


-- ------------------------------------------------------------
-- 11. Notification type 'custos' (budget at 80% / 100%, a template
--     Meta moved to a pricier category). Same rebuild as 093: keep
--     every type already there.
-- ------------------------------------------------------------

DO $$
DECLARE
  v_name  TEXT;
  v_def   TEXT;
  v_types TEXT[] := ARRAY[]::TEXT[];
BEGIN
  FOR v_name, v_def IN
    SELECT conname, pg_get_constraintdef(oid)
    FROM pg_constraint
    WHERE conrelid = 'public.notifications'::regclass
      AND contype = 'c'
      AND pg_get_constraintdef(oid) ILIKE '%conversation_assigned%'
  LOOP
    v_types := v_types || ARRAY(
      SELECT m[1] FROM regexp_matches(v_def, '''([a-z_]+)''', 'g') AS m
    );
    EXECUTE format('ALTER TABLE public.notifications DROP CONSTRAINT %I', v_name);
  END LOOP;

  v_types := v_types || ARRAY['conversation_assigned', 'custos'];

  EXECUTE format(
    'ALTER TABLE public.notifications ADD CONSTRAINT notifications_type_check CHECK (type IN (%s))',
    (SELECT string_agg(quote_literal(t), ', ' ORDER BY t)
     FROM (SELECT DISTINCT unnest(v_types) AS t) AS distinct_types)
  );
END $$;
