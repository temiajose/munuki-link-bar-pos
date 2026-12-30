-- Daily close / Z-report table for Munuki link Bar POS.
-- Creates public.daily_closes, enables RLS with the same "Allow all" policy
-- used across the other POS tables, and adds it to the realtime publication.

BEGIN;

CREATE TABLE IF NOT EXISTS public.daily_closes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_date date NOT NULL,
  opened_by text,
  closed_by text,
  sales_total_ssp numeric(14,2) NOT NULL DEFAULT 0,
  sales_total_usd numeric(14,2) NOT NULL DEFAULT 0,
  cash_ssp numeric(14,2) NOT NULL DEFAULT 0,
  cash_usd numeric(14,2) NOT NULL DEFAULT 0,
  transfer_ssp numeric(14,2) NOT NULL DEFAULT 0,
  transfer_usd numeric(14,2) NOT NULL DEFAULT 0,
  card_ssp numeric(14,2) NOT NULL DEFAULT 0,
  card_usd numeric(14,2) NOT NULL DEFAULT 0,
  credit_ssp numeric(14,2) NOT NULL DEFAULT 0,
  credit_usd numeric(14,2) NOT NULL DEFAULT 0,
  expenses_total_ssp numeric(14,2) NOT NULL DEFAULT 0,
  expenses_total_usd numeric(14,2) NOT NULL DEFAULT 0,
  purchases_total_ssp numeric(14,2) NOT NULL DEFAULT 0,
  purchases_total_usd numeric(14,2) NOT NULL DEFAULT 0,
  invoice_count integer NOT NULL DEFAULT 0,
  expected_cash_ssp numeric(14,2) NOT NULL DEFAULT 0,
  expected_cash_usd numeric(14,2) NOT NULL DEFAULT 0,
  counted_cash_ssp numeric(14,2) NOT NULL DEFAULT 0,
  counted_cash_usd numeric(14,2) NOT NULL DEFAULT 0,
  variance_ssp numeric(14,2) NOT NULL DEFAULT 0,
  variance_usd numeric(14,2) NOT NULL DEFAULT 0,
  notes text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.daily_closes ENABLE ROW LEVEL SECURITY;

DO $$
BEGIN
  BEGIN
    ALTER PUBLICATION supabase_realtime ADD TABLE public.daily_closes;
  EXCEPTION WHEN duplicate_object THEN
    RAISE NOTICE 'daily_closes already in publication';
  END;
END $$;

ALTER TABLE public.daily_closes REPLICA IDENTITY FULL;

DROP POLICY IF EXISTS "Allow all" ON public.daily_closes;
CREATE POLICY "Allow all" ON public.daily_closes FOR ALL USING (true);

COMMIT;