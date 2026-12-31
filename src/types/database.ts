export interface ProductVariant {
  id: string;
  color: string;
  size: string | null;
  currency: 'SSP' | 'USD';
  unit_price: number;
  cost_price: number;
  quantity: number;
  image: string | null;
}

import type { BranchId } from '@/lib/branches';
export type { BranchId };

export interface Product {
  id: string;
  branch?: BranchId;
  name: string;
  generic_name: string;
  category: string;
  supplier_id: string | null;
  sku: string;
  product_code: string;
  barcode: string | null;
  unit_price: number;
  cost_price: number;
  currency: 'SSP' | 'USD';
  quantity_in_stock: number;
  reorder_level: number;
  expiry_date: string;
  alert_days: number;
  batch_number: string;
  manufacturer: string;
  description: string | null;
  image_url: string | null;
  images?: string[] | null;
  variants?: ProductVariant[] | null;
  is_active: boolean;
  created_at: string;
  updated_at: string;
}

export interface Supplier {
  id: string;
  branch?: BranchId;
  name: string;
  contact_person: string;
  phone: string;
  email: string | null;
  address: string;
  city: string;
  notes: string | null;
  is_active: boolean;
  created_at: string;
}

export interface Customer {
  id: string;
  branch?: BranchId;
  name: string;
  phone: string;
  email: string | null;
  address: string | null;
  date_of_birth: string | null;
  created_at: string;
}

export interface Sale {
  id: string;
  branch?: BranchId;
  invoice_number: string;
  customer_id: string | null;
  user_id: string;
  subtotal: number;
  discount: number;
  tax: number;
  total: number;
  currency: 'SSP' | 'USD';
  payment_method: 'cash' | 'card' | 'transfer' | 'credit';
  status: 'open' | 'completed' | 'returned' | 'cancelled';
  table_name?: string | null;
  staff_name?: string | null;
  customer_name?: string | null;
  notes: string | null;
  // Cash tendering. `amount_paid` is what the customer handed over and
  // `change_due` is what was handed back; both are null for non-cash sales.
  amount_paid?: number | null;
  change_due?: number | null;
  created_at: string;
}

export interface SaleItem {
  id: string;
  branch?: BranchId;
  sale_id: string;
  product_id: string;
  variant_id: string | null;
  /** The name at the time of sale. Missing only on lines saved before Jan 2027. */
  product_name?: string | null;
  variant_label?: string | null;
  quantity: number;
  unit_price: number;
  discount: number;
  total: number;
}

export interface CreditPayment {
  id: string;
  sale_id: string;
  amount: number;
  currency: 'SSP' | 'USD';
  payment_method: 'cash' | 'card' | 'transfer';
  staff_name: string | null;
  created_at: string;
}

export interface Purchase {
  /** Taken out of the drawer, so the daily close expects that much less cash. */
  paid_from_till?: boolean;
  id: string;
  branch?: BranchId;
  invoice_number: string;
  supplier_id: string;
  user_id: string;
  subtotal: number;
  tax: number;
  total: number;
  currency: 'SSP' | 'USD';
  status: 'ordered' | 'received' | 'cancelled';
  notes: string | null;
  created_at: string;
}

export interface PurchaseItem {
  id: string;
  branch?: BranchId;
  purchase_id: string;
  product_id: string;
  quantity: number;
  unit_cost: number;
  total: number;
}

export interface Expense {
  id: string;
  branch?: BranchId;
  category: string;
  description: string;
  amount: number;
  currency: 'SSP' | 'USD';
  date: string;
  user_id: string;
  receipt_url: string | null;
  created_at: string;
}

export interface Staff {
  id: string;
  branch?: BranchId | 'both';
  first_name: string;
  last_name: string;
  role: string;
  phone: string;
  email: string;
  hire_date: string;
  salary: number;
  is_active: boolean;
  created_at: string;
}

export interface Payroll {
  id: string;
  branch?: BranchId;
  staff_id: string;
  period_start: string;
  period_end: string;
  base_salary: number;
  allowances: number;
  deductions: number;
  net_pay: number;
  status: 'pending' | 'paid';
  paid_at: string | null;
  created_at: string;
}

export interface ExpenseCategory {
  id: string;
  name: string;
  description: string | null;
}

export interface Budget {
  id: string;
  branch?: BranchId;
  category: string;
  amount: number;
  spent: number;
  currency: 'SSP' | 'USD';
  period: string;
  month: string | null;
  created_at: string;
}

export interface AuditLog {
  id: string;
  branch?: BranchId | null;
  staff_id: string;
  staff_name: string;
  staff_role: string;
  action: string;
  entity_type: string;
  entity_id: string | null;
  entity_name: string;
  description: string;
  old_values: Record<string, unknown> | null;
  new_values: Record<string, unknown> | null;
  created_at: string;
}

export interface DailyClose {
  id: string;
  branch?: BranchId;
  business_date: string;
  opened_by: string | null;
  closed_by: string | null;
  sales_total_ssp: number;
  sales_total_usd: number;
  cash_ssp: number;
  cash_usd: number;
  transfer_ssp: number;
  transfer_usd: number;
  card_ssp: number;
  card_usd: number;
  credit_ssp: number;
  credit_usd: number;
  credit_repaid_ssp?: number;
  credit_repaid_usd?: number;
  expenses_total_ssp: number;
  expenses_total_usd: number;
  purchases_total_ssp: number;
  purchases_total_usd: number;
  invoice_count: number;
  /** Cash already in the drawer when the day started (change fund). */
  opening_float_ssp?: number;
  opening_float_usd?: number;
  expected_cash_ssp: number;
  expected_cash_usd: number;
  counted_cash_ssp: number;
  counted_cash_usd: number;
  variance_ssp: number;
  variance_usd: number;
  notes: string | null;
  created_at: string;
  updated_at?: string | null;
}

export interface AppSettingsRow {
  key: string;
  value: { [k: string]: unknown };
  updated_at: string;
}

export type PaymentMethod = 'cash' | 'card' | 'transfer' | 'credit';
export type UserRole = 'owner' | 'manager' | 'attendant';

export interface Database {
  public: {
    Tables: {
      suppliers: { Row: Supplier; Insert: Partial<Supplier>; Update: Partial<Supplier> };
      products: { Row: Product; Insert: Partial<Product>; Update: Partial<Product> };
      customers: { Row: Customer; Insert: Partial<Customer>; Update: Partial<Customer> };
      sales: { Row: Sale; Insert: Partial<Sale>; Update: Partial<Sale> };
      sale_items: { Row: SaleItem; Insert: Partial<SaleItem>; Update: Partial<SaleItem> };
      purchases: { Row: Purchase; Insert: Partial<Purchase>; Update: Partial<Purchase> };
      purchase_items: { Row: PurchaseItem; Insert: Partial<PurchaseItem>; Update: Partial<PurchaseItem> };
      expenses: { Row: Expense; Insert: Partial<Expense>; Update: Partial<Expense> };
      staff: { Row: Staff; Insert: Partial<Staff>; Update: Partial<Staff> };
      payroll: { Row: Payroll; Insert: Partial<Payroll>; Update: Partial<Payroll> };
      budgets: { Row: Budget; Insert: Partial<Budget>; Update: Partial<Budget> };
      audit_logs: { Row: AuditLog; Insert: Partial<AuditLog>; Update: Partial<AuditLog> };
      daily_closes: { Row: DailyClose; Insert: Partial<DailyClose>; Update: Partial<DailyClose> };
      settings: { Row: AppSettingsRow; Insert: Partial<AppSettingsRow>; Update: Partial<AppSettingsRow> };
    };
    Enums: {
      user_role: UserRole;
      payment_method: PaymentMethod;
      order_status: 'ordered' | 'received' | 'cancelled';
      sale_status: 'open' | 'completed' | 'returned' | 'cancelled';
  table_name?: string | null;
  staff_name?: string | null;
  customer_name?: string | null;
      payroll_status: 'pending' | 'paid';
    };
  };
}
