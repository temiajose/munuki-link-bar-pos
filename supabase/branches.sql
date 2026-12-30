-- Branch isolation for Munuki link Bar POS (Munuki / Custom 1 / Custom 2)
-- Run this in Supabase SQL Editor after the existing schema/migrations.

ALTER TABLE products      ADD COLUMN IF NOT EXISTS branch TEXT NOT NULL DEFAULT 'munuki';
ALTER TABLE suppliers     ADD COLUMN IF NOT EXISTS branch TEXT NOT NULL DEFAULT 'munuki';
ALTER TABLE customers     ADD COLUMN IF NOT EXISTS branch TEXT NOT NULL DEFAULT 'munuki';
ALTER TABLE sales         ADD COLUMN IF NOT EXISTS branch TEXT NOT NULL DEFAULT 'munuki';
ALTER TABLE sale_items    ADD COLUMN IF NOT EXISTS branch TEXT NOT NULL DEFAULT 'munuki';
ALTER TABLE purchases     ADD COLUMN IF NOT EXISTS branch TEXT NOT NULL DEFAULT 'munuki';
ALTER TABLE purchase_items ADD COLUMN IF NOT EXISTS branch TEXT NOT NULL DEFAULT 'munuki';
ALTER TABLE expenses      ADD COLUMN IF NOT EXISTS branch TEXT NOT NULL DEFAULT 'munuki';
ALTER TABLE staff         ADD COLUMN IF NOT EXISTS branch TEXT NOT NULL DEFAULT 'munuki';
ALTER TABLE payroll       ADD COLUMN IF NOT EXISTS branch TEXT NOT NULL DEFAULT 'munuki';
ALTER TABLE budgets       ADD COLUMN IF NOT EXISTS branch TEXT NOT NULL DEFAULT 'munuki';
ALTER TABLE audit_logs    ADD COLUMN IF NOT EXISTS branch TEXT;
ALTER TABLE daily_closes  ADD COLUMN IF NOT EXISTS branch TEXT NOT NULL DEFAULT 'munuki';
ALTER TABLE staff_pins    ADD COLUMN IF NOT EXISTS branch TEXT NOT NULL DEFAULT 'munuki';

-- Helpful indexes for branch-scoped reads
CREATE INDEX IF NOT EXISTS idx_products_branch ON products(branch);
CREATE INDEX IF NOT EXISTS idx_sales_branch_created ON sales(branch, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_expenses_branch_date ON expenses(branch, date DESC);
CREATE INDEX IF NOT EXISTS idx_purchases_branch_created ON purchases(branch, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_staff_branch ON staff(branch);
CREATE INDEX IF NOT EXISTS idx_daily_closes_branch_date ON daily_closes(branch, business_date DESC);

-- Existing data is treated as Munuki (the original branch).
-- Staff that should access every branch can be set manually:
--   UPDATE staff SET branch = 'both' WHERE id = '<staff-id>';
--   UPDATE staff_pins SET branch = 'both' WHERE staff_id = '<staff-id>';
