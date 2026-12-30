-- Daily close fixes for Munuki link Bar POS.
-- 1. Records the opening change fund so the expected drawer amount is real.
-- 2. Keeps one close per branch and business day.
--
-- Run this in the Supabase SQL editor after branches.sql and daily-closes.sql.

BEGIN;

ALTER TABLE public.daily_closes
  ADD COLUMN IF NOT EXISTS opening_float_ssp numeric(14,2) NOT NULL DEFAULT 0;
ALTER TABLE public.daily_closes
  ADD COLUMN IF NOT EXISTS opening_float_usd numeric(14,2) NOT NULL DEFAULT 0;

-- Older installs could save the same branch/day more than once (the app had no
-- guard and "All Branches" silently fell back to the active branch). Keep the
-- newest row per branch/day before adding the uniqueness guarantee.
DELETE FROM public.daily_closes a
USING public.daily_closes b
WHERE a.branch = b.branch
  AND a.business_date = b.business_date
  AND (a.created_at, a.id) < (b.created_at, b.id);

CREATE UNIQUE INDEX IF NOT EXISTS uniq_daily_closes_branch_date
  ON public.daily_closes (branch, business_date);

COMMIT;
