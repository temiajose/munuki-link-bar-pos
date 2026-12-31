import { supabase } from '@/lib/supabase';
import { db } from '@/lib/db';
import type { Product, Supplier, Customer, Sale, SaleItem, Purchase, PurchaseItem, Expense, Staff, Payroll, Budget, AuditLog, DailyClose } from '@/types/database';
import { generateId } from '@/lib/utils';
import { normalizeProduct, normalizeProductVariants, variantCost } from '@/lib/variants';
import { normalizeBranch, type BranchId } from '@/lib/branches';
import { v5 as uuidv5 } from 'uuid';

const DAILY_CLOSE_NAMESPACE = 'a0000000-0000-4000-8000-0000000000cc';
function dailyCloseId(branch: BranchId, businessDate: string): string {
  return uuidv5(`munuki-link-bar-pos:daily-close:${branch}:${businessDate}`, DAILY_CLOSE_NAMESPACE);
}
function now() { return new Date().toISOString(); }

const NUMERIC_FIELDS = new Set([
  'unit_price','cost_price','quantity_in_stock','reorder_level','alert_days',
  'subtotal','discount','tax','total','amount_paid','change_due','cash_tendered_ssp','cash_tendered_usd',
  'amount','spent','salary','base_salary','allowances','deductions','net_pay',
  'quantity','unit_cost',
  'sales_total_ssp','sales_total_usd','cash_ssp','cash_usd','transfer_ssp','transfer_usd','card_ssp','card_usd','credit_ssp','credit_usd',
  'expenses_total_ssp','expenses_total_usd','purchases_total_ssp','purchases_total_usd',
  'invoice_count','opening_float_ssp','opening_float_usd','expected_cash_ssp','expected_cash_usd','counted_cash_ssp','counted_cash_usd','variance_ssp','variance_usd',
  'exchange_rate',
]);

function coerceRow<T>(row: any): T {
  if (!row || typeof row !== 'object') return row;
  const out: any = { ...row };
  for (const k of Object.keys(out)) {
    if (NUMERIC_FIELDS.has(k) && out[k] !== null && out[k] !== undefined && out[k] !== '') {
      const n = Number(out[k]);
      if (!Number.isNaN(n)) out[k] = n;
    }
  }
  return out as T;
}

const TABLE_MAP: Record<string, string> = {
  products:'products', sales:'sales', sale_items:'saleItems', expenses:'expenses', customers:'customers', suppliers:'suppliers',
  purchases:'purchases', purchase_items:'purchaseItems', staff:'staff', payroll:'payroll', daily_closes:'dailyCloses', settings:'settingsCache'
};

function localTable(name: string): any {
  const key = TABLE_MAP[name] || name;
  return (db as any)[key];
}

async function cacheRows(table: string, rows: any[]) {
  try { const t = localTable(table); if (t?.bulkPut) await t.bulkPut(rows); } catch {}
}
async function cacheRow(table: string, row: any) { if (row?.id) await cacheRows(table, [row]); }
async function removeCached(table: string, id: string) { try { const t = localTable(table); if (t?.delete) await t.delete(id); } catch {} }

async function readCache<T>(table: string, branch?: BranchId | 'all'): Promise<T[]> {
  try {
    const t = localTable(table);
    if (!t?.toArray) return [];
    let rows = await t.toArray();
    if (branch && branch !== 'all') rows = rows.filter((r: any) => !r.branch || r.branch === normalizeBranch(branch));
    return rows.map(coerceRow) as T[];
  } catch { return []; }
}

async function enqueue(table: string, op: 'upsert'|'delete', payload: any) {
  try {
    await db.outbox.put({ id: generateId(), table, op, payload, created_at: new Date().toISOString() });
  } catch {}
}

export async function flushOutbox(): Promise<number> {
  let flushed = 0;
  try {
    const items = await db.outbox.orderBy('created_at').toArray();
    for (const item of items) {
      try {
        if (item.op === 'upsert') {
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          const { error } = await (supabase.from(item.table as any) as any).upsert(item.payload, { onConflict: 'id' });
          if (error) throw error;
        } else {
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          const { error } = await (supabase.from(item.table as any) as any).delete().eq('id', item.payload.id);
          if (error) throw error;
        }
        await db.outbox.delete(item.id);
        flushed++;
      } catch {
        break; // stop on first failure (likely offline)
      }
    }
  } catch {}
  return flushed;
}

async function all<T>(table: string, branch?: BranchId | 'all', orderCol?: string, asc = false): Promise<T[]> {
  try {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    let q: any = (supabase.from(table) as any).select('*');
    if (branch && branch !== 'all') q = q.eq('branch', normalizeBranch(branch));
    if (orderCol) q = q.order(orderCol, { ascending: asc });
    const { data, error } = await q;
    if (error) throw new Error(error.message || `Failed to load ${table}`);
    const rows = ((data || []) as any[]).map(coerceRow) as T[];
    await cacheRows(table, rows as any[]);
    void flushOutbox();
    return rows;
  } catch {
    const cached = await readCache<T>(table, branch);
    if (orderCol) cached.sort((a:any,b:any)=> String(a?.[orderCol]||'').localeCompare(String(b?.[orderCol]||'')) * (asc ? 1 : -1));
    return cached;
  }
}

async function one<T>(table: string, id: string): Promise<T | undefined> {
  try {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const { data } = await (supabase.from(table) as any).select('*').eq('id', id).maybeSingle();
    if (data) { const row = coerceRow<T>(data); await cacheRow(table, row); return row; }
    return undefined;
  } catch {
    try { const t = localTable(table); const row = t?.get ? await t.get(id) : undefined; return row ? coerceRow<T>(row) : undefined; } catch { return undefined; }
  }
}

function emitChange(table: string) {
  if (typeof window !== 'undefined') window.dispatchEvent(new CustomEvent('pos-data-changed', { detail: { tables: [table] } }));
}

function sanitizeRow(row: any) {
  const out: any = {};
  for (const [k, v] of Object.entries(row || {})) {
    if (v === undefined) continue;
    if (v === null) continue;
    out[k] = v;
  }
  return out;
}

async function ins<T>(table: string, row: T): Promise<T> {
  const clean = sanitizeRow(row);
  try {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const { data, error } = await (supabase.from(table) as any).upsert(clean, { onConflict: 'id' }).select('*').maybeSingle();
    if (error) throw new Error(error.message || `Failed to save ${table}`);
    const saved = ((data as T) || (clean as T));
    await cacheRow(table, saved);
    emitChange(table);
    void flushOutbox();
    return saved;
  } catch {
    await cacheRow(table, clean);
    await enqueue(table, 'upsert', clean);
    emitChange(table);
    return clean as T;
  }
}

async function upd(table: string, id: string, patch: Record<string, unknown>): Promise<void> {
  const clean = sanitizeRow(patch);
  try {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const { error } = await (supabase.from(table) as any).update(clean).eq('id', id);
    if (error) throw new Error(error.message || `Failed to update ${table}`);
    try { const t = localTable(table); if (t?.update) await t.update(id, clean); } catch {}
    emitChange(table);
    void flushOutbox();
  } catch {
    try { const t = localTable(table); if (t?.update) await t.update(id, clean); } catch {}
    await enqueue(table, 'upsert', { id, ...clean });
    emitChange(table);
  }
}

async function del(table: string, id: string): Promise<void> {
  try {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const { error } = await (supabase.from(table) as any).delete().eq('id', id);
    if (error) throw new Error(error.message || `Failed to delete ${table}`);
    await removeCached(table, id);
    emitChange(table);
    void flushOutbox();
  } catch {
    await removeCached(table, id);
    await enqueue(table, 'delete', { id });
    emitChange(table);
  }
}

export async function getAllProducts(branch?: BranchId | 'all'): Promise<Product[]> {
  return (await all<Product>('products', branch ?? 'munuki')).map(normalizeProduct);
}
export async function getProductById(id: string): Promise<Product | undefined> {
  const row = await one<Product>('products', id);
  return row ? normalizeProduct(row) : undefined;
}
function cleanProductRow<T extends Record<string, any>>(row: T): T {
  const out: any = { ...row };
  if (out.images == null) out.images = [];
  if (out.variants == null) out.variants = [];
  if (out.expiry_date == null || out.expiry_date === '') out.expiry_date = '2030-12-31';
  if (out.alert_days == null) out.alert_days = 0;
  if (out.generic_name == null) out.generic_name = '';
  if (out.batch_number == null) out.batch_number = '';
  if (out.manufacturer == null) out.manufacturer = '';
  if (out.sku == null) out.sku = '';
  if (out.product_code == null) out.product_code = '';
  if (out.description === undefined) out.description = null;
  return out;
}
export async function addProduct(data: Omit<Product, 'id' | 'created_at' | 'updated_at'>): Promise<Product> {
  const product: Product = cleanProductRow({ ...data, id: generateId(), created_at: now(), updated_at: now(), branch: normalizeBranch((data as any).branch || 'munuki') }) as Product;
  return normalizeProduct(await ins('products', product));
}
export async function updateProduct(id: string, data: Partial<Product>): Promise<void> {
  const patch: any = cleanProductRow({ ...data, updated_at: now() });
  await upd('products', id, patch);
}
export async function deleteProduct(id: string): Promise<void> { await del('products', id); }

export async function getAllSuppliers(branch?: BranchId | 'all'): Promise<Supplier[]> { return all<Supplier>('suppliers', branch ?? 'munuki'); }
export async function addSupplier(data: Omit<Supplier, 'id' | 'created_at'>): Promise<Supplier> {
  return ins('suppliers', { ...data, id: generateId(), created_at: now(), branch: normalizeBranch((data as any).branch || 'munuki') } as Supplier);
}
export async function updateSupplier(id: string, data: Partial<Supplier>): Promise<void> { await upd('suppliers', id, data as any); }
export async function deleteSupplier(id: string): Promise<void> { await del('suppliers', id); }

export async function getAllCustomers(branch?: BranchId | 'all'): Promise<Customer[]> { return all<Customer>('customers', branch ?? 'munuki'); }
export async function addCustomer(data: Omit<Customer, 'id' | 'created_at'>): Promise<Customer> {
  return ins('customers', { ...data, id: generateId(), created_at: now(), branch: normalizeBranch((data as any).branch || 'munuki') } as Customer);
}
export async function updateCustomer(id: string, data: Partial<Customer>): Promise<void> { await upd('customers', id, data as any); }
export async function deleteCustomer(id: string): Promise<void> { await del('customers', id); }

export async function getAllSales(branch?: BranchId | 'all'): Promise<Sale[]> {
  return (await all<Sale>('sales', branch ?? 'munuki', 'created_at', false)).sort((a,b)=> (b.created_at||'').localeCompare(a.created_at||''));
}
export async function getSaleItemsBySale(saleId: string): Promise<SaleItem[]> {
  try {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const { data, error } = await (supabase.from('sale_items') as any).select('*').eq('sale_id', saleId);
    if (error) throw new Error(error.message);
    const rows = ((data || []) as any[]).map(coerceRow) as SaleItem[];
    await cacheRows('sale_items', rows as any[]);
    return rows;
  } catch {
    try { const rows = await (db as any).saleItems.where('sale_id').equals(saleId).toArray(); return rows.map(coerceRow) as SaleItem[]; } catch { return []; }
  }
}
export async function getAllSaleItems(branch?: BranchId | 'all'): Promise<SaleItem[]> { return all<SaleItem>('sale_items', branch ?? 'munuki'); }
export async function addSaleItem(data: Omit<SaleItem, 'id'>): Promise<SaleItem> { return ins('sale_items', { ...data, id: generateId() } as SaleItem); }
export async function deleteSaleItemsBySale(saleId: string): Promise<void> {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const { error } = await (supabase.from('sale_items') as any).delete().eq('sale_id', saleId);
  if (error) throw new Error(error.message);
}

export async function addSale(sale: Omit<Sale, 'id' | 'created_at'>, items: Omit<SaleItem, 'id' | 'sale_id'>[]): Promise<Sale> {
  const saleId = generateId();
  const branch = normalizeBranch((sale as any).branch ?? 'munuki');
  const fullSale: Sale = { ...sale, id: saleId, created_at: now(), branch } as Sale;
  const fullItems: SaleItem[] = items.map((item) => ({ ...item, id: generateId(), sale_id: saleId, branch } as SaleItem));
  await ins('sales', fullSale);
  if (fullItems.length > 0) {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const { error } = await (supabase.from('sale_items') as any).upsert(fullItems, { onConflict: 'id' });
    if (error) throw new Error(error.message);
  }
  // decrement stock only for completed sales (open tabs reserve when closed? keep simple: decrement now)
  if ((sale as any).status !== 'open') {
    for (const item of fullItems) {
      const product = await getProductById(item.product_id);
      if (!product) continue;
      const nextStock = Math.max(0, Number(product.quantity_in_stock || 0) - Number(item.quantity || 0));
      const patch: any = { quantity_in_stock: nextStock, updated_at: now() };
      if (item.variant_id && Array.isArray(product.variants)) {
        patch.variants = product.variants.map((v: any) => v.id === item.variant_id ? { ...v, quantity: Math.max(0, Number(v.quantity || 0) - Number(item.quantity || 0)) } : v);
      }
      await upd('products', product.id, patch);
    }
  }
  return fullSale;
}

export async function getOpenTabs(branch?: BranchId | 'all'): Promise<Sale[]> {
  const rows = await all<Sale>('sales', branch ?? 'munuki', 'created_at', false);
  return rows.filter((s: any) => s.status === 'open' && s.table_name);
}

export async function addItemsToSale(saleId: string, items: Omit<SaleItem, 'id' | 'sale_id'>[], branch?: BranchId): Promise<SaleItem[]> {
  const b = normalizeBranch(branch || 'munuki');
  const fullItems: SaleItem[] = items.map((item) => ({ ...item, id: generateId(), sale_id: saleId, branch: b } as SaleItem));
  if (fullItems.length > 0) {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const { error } = await (supabase.from('sale_items') as any).upsert(fullItems, { onConflict: 'id' });
    if (error) throw new Error(error.message);
  }
  return fullItems;
}

export async function closeSale(saleId: string, patch: Partial<Sale>): Promise<void> {
  await upd('sales', saleId, { ...patch, status: 'completed' } as any);
}
export async function updateSale(id: string, data: Partial<Sale>): Promise<void> { await upd('sales', id, data as any); }
export async function deleteSale(id: string): Promise<void> {
  const items = await getSaleItemsBySale(id);
  for (const item of items) {
    const product = await getProductById(item.product_id);
    if (!product) continue;
    const patch: any = { quantity_in_stock: Number(product.quantity_in_stock || 0) + Number(item.quantity || 0), updated_at: now() };
    if (item.variant_id && Array.isArray(product.variants)) {
      patch.variants = product.variants.map((v: any) => v.id === item.variant_id ? { ...v, quantity: Number(v.quantity || 0) + Number(item.quantity || 0) } : v);
    }
    await upd('products', product.id, patch);
  }
  await deleteSaleItemsBySale(id);
  await del('sales', id);
}

export async function decrementStockForSaleItems(items: { product_id: string; variant_id?: string | null; quantity: number }[]) {
  for (const item of items) {
    const product = await getProductById(item.product_id);
    if (!product) continue;
    const patch: any = { quantity_in_stock: Math.max(0, Number(product.quantity_in_stock || 0) - Number(item.quantity || 0)), updated_at: now() };
    if (item.variant_id && Array.isArray(product.variants)) {
      patch.variants = product.variants.map((v: any) => v.id === item.variant_id ? { ...v, quantity: Math.max(0, Number(v.quantity || 0) - Number(item.quantity || 0)) } : v);
    }
    await upd('products', product.id, patch);
  }
}

export async function getAllPurchases(branch?: BranchId | 'all'): Promise<Purchase[]> {
  return (await all<Purchase>('purchases', branch ?? 'munuki', 'created_at', false)).sort((a,b)=> (b.created_at||'').localeCompare(a.created_at||''));
}
export async function addPurchase(purchase: Omit<Purchase, 'id' | 'created_at'>, items: Omit<PurchaseItem, 'id' | 'purchase_id'>[]): Promise<Purchase> {
  const id = generateId();
  const branch = normalizeBranch((purchase as any).branch ?? 'munuki');
  const full: Purchase = { ...purchase, id, created_at: now(), branch } as Purchase;
  await ins('purchases', full);
  const fullItems = items.map((item) => ({ ...item, id: generateId(), purchase_id: id, branch } as PurchaseItem));
  if (fullItems.length) {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const { error } = await (supabase.from('purchase_items') as any).upsert(fullItems, { onConflict: 'id' });
    if (error) throw new Error(error.message);
  }
  return full;
}
export async function updatePurchase(id: string, data: Partial<Purchase>): Promise<void> { await upd('purchases', id, data as any); }
export async function deletePurchase(id: string): Promise<void> {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  await (supabase.from('purchase_items') as any).delete().eq('purchase_id', id);
  await del('purchases', id);
}
export async function getPurchaseItemsByPurchase(purchaseId: string): Promise<PurchaseItem[]> {
  try {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const { data, error } = await (supabase.from('purchase_items') as any).select('*').eq('purchase_id', purchaseId);
    if (error) throw new Error(error.message);
    const rows = ((data || []) as any[]).map(coerceRow) as PurchaseItem[];
    await cacheRows('purchase_items', rows as any[]);
    return rows;
  } catch {
    try { const rows = await (db as any).purchaseItems.where('purchase_id').equals(purchaseId).toArray(); return rows.map(coerceRow) as PurchaseItem[]; } catch { return []; }
  }
}
export async function addPurchaseItem(data: Omit<PurchaseItem, 'id'>): Promise<PurchaseItem> { return ins('purchase_items', { ...data, id: generateId() } as PurchaseItem); }
export async function deletePurchaseItemsByPurchase(purchaseId: string): Promise<void> {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  await (supabase.from('purchase_items') as any).delete().eq('purchase_id', purchaseId);
}

export async function getAllExpenses(branch?: BranchId | 'all'): Promise<Expense[]> {
  return (await all<Expense>('expenses', branch ?? 'munuki', 'date', false)).sort((a,b)=> (b.date||'').localeCompare(a.date||''));
}
export async function addExpense(data: Omit<Expense, 'id' | 'created_at'>): Promise<Expense> {
  return ins('expenses', { ...data, id: generateId(), created_at: now(), branch: normalizeBranch((data as any).branch || 'munuki') } as Expense);
}
export async function updateExpense(id: string, data: Partial<Expense>): Promise<void> { await upd('expenses', id, data as any); }
export async function deleteExpense(id: string): Promise<void> { await del('expenses', id); }

export async function getAllStaff(branch?: BranchId | 'all'): Promise<Staff[]> { return all<Staff>('staff', branch ?? 'munuki'); }
export async function addStaff(data: Omit<Staff, 'id' | 'created_at'>): Promise<Staff> {
  return ins('staff', { ...data, id: generateId(), created_at: now(), branch: normalizeBranch((data as any).branch || 'munuki') } as Staff);
}
export async function updateStaff(id: string, data: Partial<Staff>): Promise<void> { await upd('staff', id, data as any); }
export async function deleteStaff(id: string): Promise<void> { await del('staff', id); }

export async function getAllPayroll(branch?: BranchId | 'all'): Promise<Payroll[]> { return all<Payroll>('payroll', branch ?? 'munuki'); }
export async function addPayroll(data: Omit<Payroll, 'id' | 'created_at'>): Promise<Payroll> { return ins('payroll', { ...data, id: generateId(), created_at: now(), branch: normalizeBranch((data as any).branch || 'munuki') } as Payroll); }
export async function updatePayroll(id: string, data: Partial<Payroll>): Promise<void> { await upd('payroll', id, data as any); }

export async function getAllBudgets(branch?: BranchId | 'all'): Promise<Budget[]> { return all<Budget>('budgets', branch ?? 'munuki'); }
export async function addBudget(data: Omit<Budget, 'id' | 'created_at'>): Promise<Budget> { return ins('budgets', { ...data, id: generateId(), created_at: now(), branch: normalizeBranch((data as any).branch || 'munuki') } as Budget); }
export async function updateBudget(id: string, data: Partial<Budget>): Promise<void> { await upd('budgets', id, data as any); }
export async function deleteBudget(id: string): Promise<void> { await del('budgets', id); }

export async function getAllAuditLogs(branch?: BranchId | 'all'): Promise<AuditLog[]> {
  return (await all<AuditLog>('audit_logs', branch ?? 'munuki', 'created_at', false)).slice(0, 1000);
}

export async function getAllDailyCloses(branch?: BranchId | 'all'): Promise<DailyClose[]> {
  return (await all<DailyClose>('daily_closes', branch ?? 'munuki', 'business_date', false)).sort((a,b)=> String(b.business_date).localeCompare(String(a.business_date)));
}
export async function getDailyCloses(branch?: BranchId | 'all'): Promise<DailyClose[]> { return getAllDailyCloses(branch); }
export async function getDailyCloseByDate(businessDate: string, branch?: BranchId): Promise<DailyClose | null> {
  const b = normalizeBranch(branch || 'munuki');
  try {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const { data } = await (supabase.from('daily_closes') as any).select('*').eq('branch', b).eq('business_date', businessDate).maybeSingle();
    if (data) { const row = coerceRow<DailyClose>(data); await cacheRow('daily_closes', row); return row; }
    return null;
  } catch {
    try { const rows = await (db as any).dailyCloses.where('business_date').equals(businessDate).toArray(); const row = rows.find((r:any)=>r.branch===b); return row ? coerceRow<DailyClose>(row) : null; } catch { return null; }
  }
}
export async function addDailyClose(data: any): Promise<DailyClose> {
  const branch = normalizeBranch((data as any).branch || 'munuki');
  const businessDate = String((data as any).business_date);
  const existing = await getDailyCloseByDate(businessDate, branch);
  const row: DailyClose = { ...data, id: existing?.id || dailyCloseId(branch, businessDate), created_at: existing?.created_at || now(), branch } as DailyClose;
  if (existing) {
    await upd('daily_closes', existing.id, row as any);
    return coerceRow<DailyClose>({ ...existing, ...row });
  }
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const { data: saved, error } = await (supabase.from('daily_closes') as any).upsert(row, { onConflict: 'id' }).select('*').maybeSingle();
  if (error) throw new Error(error.message);
  return coerceRow<DailyClose>((saved as any) || row);
}
export async function updateDailyClose(id: string, data: Partial<DailyClose>): Promise<void> { await upd('daily_closes', id, data as any); }
export async function deleteDailyClose(id: string): Promise<void> { await del('daily_closes', id); }

export async function getTodaySalesTotal(branch?: BranchId | 'all'): Promise<{ ssp: number; usd: number }> {
  const sales = await getAllSales(branch);
  const today = new Date().toISOString().slice(0,10);
  let ssp = 0, usd = 0;
  for (const s of sales) {
    if ((s.created_at || '').slice(0,10) !== today) continue;
    if (s.currency === 'USD') usd += Number(s.total || 0); else ssp += Number(s.total || 0);
  }
  return { ssp, usd };
}
export async function getTodayExpensesTotal(branch?: BranchId | 'all'): Promise<{ ssp: number; usd: number }> {
  const rows = await getAllExpenses(branch);
  const today = new Date().toISOString().slice(0,10);
  let ssp = 0, usd = 0;
  for (const e of rows) {
    if ((e.date || '').slice(0,10) !== today) continue;
    if (e.currency === 'USD') usd += Number(e.amount || 0); else ssp += Number(e.amount || 0);
  }
  return { ssp, usd };
}
export async function getTotalStockValue(branch?: BranchId | 'all'): Promise<{ ssp: number; usd: number }> {
  const products = await getAllProducts(branch);
  let ssp = 0, usd = 0;
  for (const p of products) {
    const v = Number(p.cost_price || 0) * Number(p.quantity_in_stock || 0);
    if ((p as any).currency === 'USD') usd += v; else ssp += v;
  }
  return { ssp, usd };
}
export async function getLowStockProducts(branch?: BranchId | 'all'): Promise<Product[]> {
  const products = await getAllProducts(branch);
  return products.filter(p => (p.is_active ?? true) && Number(p.quantity_in_stock || 0) <= Number(p.reorder_level || 0));
}
export async function getExpiringProducts(_days = 30, branch?: BranchId | 'all'): Promise<Product[]> {
  return getLowStockProducts(branch);
}
export async function getTopSellingProducts(branch?: BranchId | 'all', limit = 5): Promise<{ name: string; sold: number; revenue: number }[]> {
  const items = await getAllSaleItems(branch);
  const products = await getAllProducts(branch);
  const nameById = new Map(products.map(p => [p.id, p.name]));
  const map = new Map<string, { name: string; quantity: number; revenue: number }>();
  for (const it of items) {
    const key = it.product_id;
    const cur = map.get(key) || { name: nameById.get(key) || 'Item', quantity: 0, revenue: 0 };
    cur.quantity += Number(it.quantity || 0);
    cur.revenue += Number(it.total || 0);
    map.set(key, cur);
  }
  return [...map.values()].sort((a,b)=> b.quantity - a.quantity).slice(0, limit).map(x => ({ name: x.name, sold: x.quantity, revenue: x.revenue }));
}
