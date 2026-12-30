-- Cash tendering on sales.
--
-- Records what a customer handed over for a cash sale and the change given
-- back, so the till, the on-screen receipt and a later reprint all agree.
-- Both columns are nullable: card, transfer and credit sales have no tender.
--
-- Run this before deploying the POS build that writes these fields. The sync
-- engine sends the whole sale row on upsert, so a sale created on the new build
-- against a table without these columns would fail with a 42703 (unknown
-- column) error and stay stuck in the device's mutation queue.

ALTER TABLE public.sales
  ADD COLUMN IF NOT EXISTS amount_paid NUMERIC(12, 2),
  ADD COLUMN IF NOT EXISTS change_due NUMERIC(12, 2);
