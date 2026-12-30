-- Enable Supabase Realtime for the POS sync tables.
-- Run this in the Supabase SQL Editor (or via psql with the service role).

BEGIN;

DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['suppliers','products','customers','sales','sale_items','purchases','purchase_items','expenses','staff','payroll','budgets','audit_logs','settings']
  LOOP
    BEGIN
      EXECUTE format('ALTER PUBLICATION supabase_realtime ADD TABLE public.%I', t);
    EXCEPTION WHEN duplicate_object THEN
      RAISE NOTICE 'Table % already in publication', t;
    END;
    -- Full replica identity so realtime UPDATE payloads carry every column.
    EXECUTE format('ALTER TABLE public.%I REPLICA IDENTITY FULL', t);
  END LOOP;
END $$;

COMMIT;