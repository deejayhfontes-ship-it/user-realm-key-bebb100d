-- ============================================================
-- Medidor de gasto REAL da API Gemini + saldo pré-pago.
--
-- O Google não expõe saldo por API (só na aba Billing do AI Studio), então:
--   api_usage   → cada chamada grava os tokens reais do usageMetadata × preço oficial
--   api_credits → o usuário registra cada recarga feita no AI Studio
-- Saldo restante = soma(api_credits) - soma(api_usage.cost) desde a 1ª recarga.
--
-- Antes isso vivia em localStorage: cada aparelho mostrava um número diferente
-- e limpar o navegador apagava o histórico.
-- ============================================================

CREATE TABLE IF NOT EXISTS public.api_usage (
  id            uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  created_at    timestamptz NOT NULL DEFAULT now(),
  user_id       uuid        DEFAULT auth.uid(),
  provider      text        NOT NULL DEFAULT 'gemini',
  model         text        NOT NULL,
  kind          text        NOT NULL CHECK (kind IN ('text', 'image')),
  input_tokens  integer     NOT NULL DEFAULT 0,
  output_tokens integer     NOT NULL DEFAULT 0,   -- tokens de texto na saída
  image_tokens  integer     NOT NULL DEFAULT 0,   -- tokens de IMAGEM na saída (preço diferente)
  images        integer     NOT NULL DEFAULT 0,
  cost_usd      numeric(12,6) NOT NULL DEFAULT 0
);

CREATE INDEX IF NOT EXISTS api_usage_created_at_idx ON public.api_usage (created_at DESC);

CREATE TABLE IF NOT EXISTS public.api_credits (
  id          uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  created_at  timestamptz NOT NULL DEFAULT now(),
  user_id     uuid        DEFAULT auth.uid(),
  provider    text        NOT NULL DEFAULT 'gemini',
  amount_usd  numeric(12,2) NOT NULL,
  note        text
);

ALTER TABLE public.api_usage   ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.api_credits ENABLE ROW LEVEL SECURITY;

-- Mesmo padrão das outras tabelas do painel: qualquer usuário autenticado
-- (a proteção real é o login do Supabase Auth). Sem DELETE/UPDATE pelo client —
-- histórico de gasto é append-only.
CREATE POLICY "authenticated read api_usage"
  ON public.api_usage FOR SELECT TO authenticated USING (true);
CREATE POLICY "authenticated insert api_usage"
  ON public.api_usage FOR INSERT TO authenticated WITH CHECK (true);

CREATE POLICY "authenticated read api_credits"
  ON public.api_credits FOR SELECT TO authenticated USING (true);
CREATE POLICY "authenticated insert api_credits"
  ON public.api_credits FOR INSERT TO authenticated WITH CHECK (true);
CREATE POLICY "authenticated delete api_credits"
  ON public.api_credits FOR DELETE TO authenticated USING (true);
