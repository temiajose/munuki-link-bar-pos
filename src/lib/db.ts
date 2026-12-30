import { Dexie, type Table } from 'dexie';
import type {
  Product, Supplier, Customer, Sale, SaleItem,
  Purchase, PurchaseItem, Expense, Staff, Payroll, Budget, AuditLog, DailyClose
} from '@/types/database';

export class PosDB extends Dexie {
  products!: Table<Product>;
  suppliers!: Table<Supplier>;
  customers!: Table<Customer>;
  sales!: Table<Sale>;
  saleItems!: Table<SaleItem>;
  purchases!: Table<Purchase>;
  purchaseItems!: Table<PurchaseItem>;
  expenses!: Table<Expense>;
  staff!: Table<Staff>;
  payroll!: Table<Payroll>;
  budgets!: Table<Budget>;
  auditLogs!: Table<AuditLog>;
  dailyCloses!: Table<DailyClose>;

  constructor() {
    super('Munuki link BarPosDB');
    this.version(1).stores({
      products: 'id, name, sku, barcode, category, supplier_id, expiry_date, is_active',
      suppliers: 'id, name, phone, is_active',
      customers: 'id, name, phone',
      sales: 'id, invoice_number, customer_id, user_id, status, created_at',
      saleItems: 'id, sale_id, product_id',
      purchases: 'id, invoice_number, supplier_id, user_id, status, created_at',
      purchaseItems: 'id, purchase_id, product_id',
      expenses: 'id, category, date, user_id',
      staff: 'id, role, is_active',
      payroll: 'id, staff_id, period_start, period_end, status',
    });
    this.version(2).stores({
      budgets: 'id, category, period, month',
    }).upgrade(async () => {});
    this.version(3).stores({
      auditLogs: 'id, staff_id, entity_type, action, created_at',
    }).upgrade(async () => {});
    this.version(4).stores({
      products: 'id, name, sku, product_code, barcode, category, supplier_id, expiry_date, is_active',
    }).upgrade(async () => {});
    this.version(5).stores({
      dailyCloses: 'id, business_date, created_at',
    }).upgrade(async () => {});
    // v6: branch isolation. Existing rows default to 'munuki'.
    this.version(6).stores({
      products: 'id, branch, name, sku, product_code, barcode, category, supplier_id, expiry_date, is_active, [branch+is_active]',
      suppliers: 'id, branch, name, phone, is_active, [branch+is_active]',
      customers: 'id, branch, name, phone',
      sales: 'id, branch, invoice_number, customer_id, user_id, status, created_at, [branch+created_at]',
      saleItems: 'id, branch, sale_id, product_id',
      purchases: 'id, branch, invoice_number, supplier_id, user_id, status, created_at, [branch+created_at]',
      purchaseItems: 'id, branch, purchase_id, product_id',
      expenses: 'id, branch, category, date, user_id, [branch+date]',
      staff: 'id, branch, role, is_active',
      payroll: 'id, branch, staff_id, period_start, period_end, status',
      budgets: 'id, branch, category, period, month',
      auditLogs: 'id, branch, staff_id, entity_type, action, created_at',
      dailyCloses: 'id, branch, business_date, created_at, [branch+business_date]',
    }).upgrade(async (tx) => {
      const tables = ['products','suppliers','customers','sales','saleItems','purchases','purchaseItems','expenses','staff','payroll','budgets','auditLogs','dailyCloses'];
      for (const t of tables) {
        await tx.table(t).toCollection().modify((row: any) => {
          if (!row.branch) row.branch = 'munuki';
        });
      }
    });
  }
}

export const db = new PosDB();
