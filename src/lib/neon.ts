import { neon } from '@neondatabase/serverless';

let _sql: ReturnType<typeof neon> | null = null;

export function getSql() {
  if (_sql) return _sql;
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error('DATABASE_URL is not set');
  _sql = neon(url);
  return _sql;
}

let initPromise: Promise<void> | null = null;

const INIT_STATEMENTS: string[] = [
  `CREATE EXTENSION IF NOT EXISTS pgcrypto`,
  `DO $$ BEGIN CREATE TYPE user_role AS ENUM ('owner', 'manager', 'attendant'); EXCEPTION WHEN duplicate_object THEN NULL; END $$`,
  `DO $$ BEGIN CREATE TYPE payment_method AS ENUM ('cash', 'card', 'transfer', 'credit'); EXCEPTION WHEN duplicate_object THEN NULL; END $$`,
  `DO $$ BEGIN CREATE TYPE order_status AS ENUM ('ordered', 'received', 'cancelled'); EXCEPTION WHEN duplicate_object THEN NULL; END $$`,
  `DO $$ BEGIN CREATE TYPE sale_status AS ENUM ('completed', 'returned', 'cancelled'); EXCEPTION WHEN duplicate_object THEN NULL; END $$`,
  `DO $$ BEGIN CREATE TYPE payroll_status AS ENUM ('pending', 'paid'); EXCEPTION WHEN duplicate_object THEN NULL; END $$`,
  `CREATE TABLE IF NOT EXISTS suppliers (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    name TEXT NOT NULL, contact_person TEXT NOT NULL DEFAULT '', phone TEXT NOT NULL DEFAULT '',
    email TEXT, address TEXT NOT NULL DEFAULT '', city TEXT NOT NULL DEFAULT '',
    notes TEXT, is_active BOOLEAN NOT NULL DEFAULT true,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(), branch TEXT NOT NULL DEFAULT 'munuki')`,
  `CREATE TABLE IF NOT EXISTS products (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(), name TEXT NOT NULL, generic_name TEXT NOT NULL DEFAULT '',
    category TEXT NOT NULL DEFAULT 'other', supplier_id UUID REFERENCES suppliers(id) ON DELETE SET NULL,
    sku TEXT NOT NULL DEFAULT '', product_code TEXT NOT NULL DEFAULT '', barcode TEXT,
    unit_price NUMERIC(12,2) NOT NULL DEFAULT 0, cost_price NUMERIC(12,2) NOT NULL DEFAULT 0,
    currency TEXT NOT NULL DEFAULT 'SSP', quantity_in_stock INTEGER NOT NULL DEFAULT 0,
    reorder_level INTEGER NOT NULL DEFAULT 10, alert_days INTEGER NOT NULL DEFAULT 30,
    expiry_date DATE NOT NULL DEFAULT '2099-12-31', batch_number TEXT NOT NULL DEFAULT '',
    manufacturer TEXT NOT NULL DEFAULT '', description TEXT, image_url TEXT,
    images TEXT[] NOT NULL DEFAULT '{}', variants JSONB NOT NULL DEFAULT '[]'::jsonb,
    is_active BOOLEAN NOT NULL DEFAULT true, created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(), branch TEXT NOT NULL DEFAULT 'munuki')`,
  `CREATE TABLE IF NOT EXISTS customers (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(), name TEXT NOT NULL, phone TEXT NOT NULL DEFAULT '',
    email TEXT, address TEXT, date_of_birth DATE, created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    branch TEXT NOT NULL DEFAULT 'munuki')`,
  `CREATE TABLE IF NOT EXISTS sales (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(), invoice_number TEXT NOT NULL DEFAULT '',
    customer_id UUID REFERENCES customers(id) ON DELETE SET NULL, user_id TEXT NOT NULL DEFAULT '',
    subtotal NUMERIC(12,2) NOT NULL DEFAULT 0, discount NUMERIC(12,2) NOT NULL DEFAULT 0,
    tax NUMERIC(12,2) NOT NULL DEFAULT 0, total NUMERIC(12,2) NOT NULL DEFAULT 0,
    currency TEXT NOT NULL DEFAULT 'SSP', payment_method TEXT NOT NULL DEFAULT 'cash',
    status TEXT NOT NULL DEFAULT 'completed', notes TEXT, amount_paid NUMERIC(12,2),
    change_due NUMERIC(12,2), cash_tendered_ssp NUMERIC(12,2), cash_tendered_usd NUMERIC(12,2),
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(), branch TEXT NOT NULL DEFAULT 'munuki',
    table_name TEXT)`,
  `ALTER TABLE sales ADD COLUMN IF NOT EXISTS table_name TEXT`,
  `CREATE TABLE IF NOT EXISTS sale_items (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(), sale_id UUID NOT NULL REFERENCES sales(id) ON DELETE CASCADE,
    product_id UUID NOT NULL, variant_id TEXT, quantity INTEGER NOT NULL DEFAULT 1,
    unit_price NUMERIC(12,2) NOT NULL DEFAULT 0, discount NUMERIC(12,2) NOT NULL DEFAULT 0,
    total NUMERIC(12,2) NOT NULL DEFAULT 0, created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    branch TEXT NOT NULL DEFAULT 'munuki')`,
  `CREATE TABLE IF NOT EXISTS purchases (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(), invoice_number TEXT NOT NULL DEFAULT '',
    supplier_id UUID REFERENCES suppliers(id) ON DELETE SET NULL, user_id TEXT NOT NULL DEFAULT '',
    subtotal NUMERIC(12,2) NOT NULL DEFAULT 0, tax NUMERIC(12,2) NOT NULL DEFAULT 0,
    total NUMERIC(12,2) NOT NULL DEFAULT 0, currency TEXT NOT NULL DEFAULT 'SSP',
    status TEXT NOT NULL DEFAULT 'ordered', notes TEXT, created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    branch TEXT NOT NULL DEFAULT 'munuki')`,
  `CREATE TABLE IF NOT EXISTS purchase_items (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(), purchase_id UUID NOT NULL REFERENCES purchases(id) ON DELETE CASCADE,
    product_id UUID NOT NULL, quantity INTEGER NOT NULL DEFAULT 1,
    unit_cost NUMERIC(12,2) NOT NULL DEFAULT 0, total NUMERIC(12,2) NOT NULL DEFAULT 0,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(), branch TEXT NOT NULL DEFAULT 'munuki')`,
  `CREATE TABLE IF NOT EXISTS expenses (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(), category TEXT NOT NULL DEFAULT '',
    description TEXT NOT NULL DEFAULT '', amount NUMERIC(12,2) NOT NULL DEFAULT 0,
    currency TEXT NOT NULL DEFAULT 'SSP', payment_method TEXT NOT NULL DEFAULT 'cash',
    date DATE NOT NULL DEFAULT CURRENT_DATE, user_id TEXT NOT NULL DEFAULT '',
    reference TEXT, notes TEXT, created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    branch TEXT NOT NULL DEFAULT 'munuki')`,
  `CREATE TABLE IF NOT EXISTS budgets (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(), category TEXT NOT NULL DEFAULT '',
    amount NUMERIC(12,2) NOT NULL DEFAULT 0, spent NUMERIC(12,2) NOT NULL DEFAULT 0,
    currency TEXT NOT NULL DEFAULT 'SSP', period TEXT NOT NULL DEFAULT 'monthly',
    month TEXT NOT NULL DEFAULT '', notes TEXT, created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    branch TEXT NOT NULL DEFAULT 'munuki')`,
  `CREATE TABLE IF NOT EXISTS staff (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(), first_name TEXT NOT NULL DEFAULT '',
    last_name TEXT NOT NULL DEFAULT '', role TEXT NOT NULL DEFAULT 'attendant',
    phone TEXT NOT NULL DEFAULT '', email TEXT, hire_date DATE,
    salary NUMERIC(12,2) NOT NULL DEFAULT 0, is_active BOOLEAN NOT NULL DEFAULT true,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(), branch TEXT NOT NULL DEFAULT 'munuki')`,
  `CREATE TABLE IF NOT EXISTS staff_pins (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(), staff_id UUID NOT NULL,
    pin TEXT NOT NULL DEFAULT '', first_name TEXT NOT NULL DEFAULT '', last_name TEXT NOT NULL DEFAULT '',
    role TEXT NOT NULL DEFAULT 'attendant', is_active BOOLEAN NOT NULL DEFAULT true,
    username TEXT, password TEXT, branch TEXT NOT NULL DEFAULT 'munuki',
    created_at TIMESTAMPTZ NOT NULL DEFAULT now())`,
  `CREATE TABLE IF NOT EXISTS payroll (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(), staff_id UUID NOT NULL,
    period_start DATE, period_end DATE, base_salary NUMERIC(12,2) NOT NULL DEFAULT 0,
    allowances NUMERIC(12,2) NOT NULL DEFAULT 0, deductions NUMERIC(12,2) NOT NULL DEFAULT 0,
    net_pay NUMERIC(12,2) NOT NULL DEFAULT 0, status TEXT NOT NULL DEFAULT 'pending',
    paid_at TIMESTAMPTZ, notes TEXT, created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    branch TEXT NOT NULL DEFAULT 'munuki')`,
  `CREATE TABLE IF NOT EXISTS settings (
    key TEXT PRIMARY KEY, value JSONB NOT NULL DEFAULT '{}'::jsonb,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now())`,
  `CREATE TABLE IF NOT EXISTS audit_logs (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(), staff_id TEXT, staff_name TEXT,
    action TEXT NOT NULL DEFAULT '', entity_type TEXT NOT NULL DEFAULT '',
    entity_id TEXT, entity_name TEXT, details TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(), branch TEXT NOT NULL DEFAULT 'munuki')`,
  `CREATE TABLE IF NOT EXISTS daily_closes (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(), business_date DATE NOT NULL,
    closed_by TEXT, closed_by_name TEXT,
    sales_total_ssp NUMERIC(12,2) NOT NULL DEFAULT 0, sales_total_usd NUMERIC(12,2) NOT NULL DEFAULT 0,
    cash_ssp NUMERIC(12,2) NOT NULL DEFAULT 0, cash_usd NUMERIC(12,2) NOT NULL DEFAULT 0,
    transfer_ssp NUMERIC(12,2) NOT NULL DEFAULT 0, transfer_usd NUMERIC(12,2) NOT NULL DEFAULT 0,
    card_ssp NUMERIC(12,2) NOT NULL DEFAULT 0, card_usd NUMERIC(12,2) NOT NULL DEFAULT 0,
    credit_ssp NUMERIC(12,2) NOT NULL DEFAULT 0, credit_usd NUMERIC(12,2) NOT NULL DEFAULT 0,
    expenses_total_ssp NUMERIC(12,2) NOT NULL DEFAULT 0, expenses_total_usd NUMERIC(12,2) NOT NULL DEFAULT 0,
    purchases_total_ssp NUMERIC(12,2) NOT NULL DEFAULT 0, purchases_total_usd NUMERIC(12,2) NOT NULL DEFAULT 0,
    invoice_count INTEGER NOT NULL DEFAULT 0,
    opening_float_ssp NUMERIC(12,2) NOT NULL DEFAULT 0, opening_float_usd NUMERIC(12,2) NOT NULL DEFAULT 0,
    expected_cash_ssp NUMERIC(12,2) NOT NULL DEFAULT 0, expected_cash_usd NUMERIC(12,2) NOT NULL DEFAULT 0,
    counted_cash_ssp NUMERIC(12,2) NOT NULL DEFAULT 0, counted_cash_usd NUMERIC(12,2) NOT NULL DEFAULT 0,
    variance_ssp NUMERIC(12,2) NOT NULL DEFAULT 0, variance_usd NUMERIC(12,2) NOT NULL DEFAULT 0,
    variance_note TEXT, created_at TIMESTAMPTZ NOT NULL DEFAULT now(), branch TEXT NOT NULL DEFAULT 'munuki')`,
  `CREATE INDEX IF NOT EXISTS idx_products_branch ON products(branch)`,
  `CREATE INDEX IF NOT EXISTS idx_sales_branch_created ON sales(branch, created_at DESC)`,
  `CREATE INDEX IF NOT EXISTS idx_expenses_branch_date ON expenses(branch, date DESC)`,
  `CREATE INDEX IF NOT EXISTS idx_daily_closes_branch_date ON daily_closes(branch, business_date)`,
  `CREATE UNIQUE INDEX IF NOT EXISTS idx_daily_closes_branch_date_unique ON daily_closes(branch, business_date)`,
];

export async function ensureSchema() {
  if (initPromise) return initPromise;
  initPromise = (async () => {
    const sql = getSql();
    for (const stmt of INIT_STATEMENTS) {
      await sql.query(stmt);
    }
  })().catch((e) => {
    initPromise = null;
    throw e;
  });
  return initPromise;
}
