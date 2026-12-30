-- Munuki link Bar POS — timestamp for the line-item tables
-- Run in the Supabase SQL editor for the POS project (kwqtivdjafmfmfvvfmdi).
--
-- The sync poll reads every table on a 30 second interval and only asks for
-- rows newer than a per-table watermark. sale_items and purchase_items are the
-- only two tables with no timestamp column, so they could not take part and
-- were still downloaded in full on every tick from every device — 69KB a poll
-- for sale_items alone, about 200MB a day per till, which is what kept the
-- project over its cached-egress quota after the incremental sync shipped.
--
-- The application tolerates this migration not having been run yet (it falls
-- back to a full read when the column is missing), so there is no ordering
-- requirement between deploying the code and running this.

-- SALE ITEMS
ALTER TABLE sale_items ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ;

-- Backfill from the sale the line belongs to, so rows keep their true order;
-- lines whose sale cannot be found fall back to the migration time.
UPDATE sale_items si
SET created_at = s.created_at
FROM sales s
WHERE si.sale_id = s.id
  AND si.created_at IS NULL;

UPDATE sale_items SET created_at = now() WHERE created_at IS NULL;

ALTER TABLE sale_items ALTER COLUMN created_at SET NOT NULL;
ALTER TABLE sale_items ALTER COLUMN created_at SET DEFAULT now();

CREATE INDEX IF NOT EXISTS idx_sale_items_created_at ON sale_items(created_at);

-- PURCHASE ITEMS
ALTER TABLE purchase_items ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ;

UPDATE purchase_items pi
SET created_at = p.created_at
FROM purchases p
WHERE pi.purchase_id = p.id
  AND pi.created_at IS NULL;

UPDATE purchase_items SET created_at = now() WHERE created_at IS NULL;

ALTER TABLE purchase_items ALTER COLUMN created_at SET NOT NULL;
ALTER TABLE purchase_items ALTER COLUMN created_at SET DEFAULT now();

CREATE INDEX IF NOT EXISTS idx_purchase_items_created_at ON purchase_items(created_at);
