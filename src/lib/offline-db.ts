import type { Table } from 'dexie';
import { db } from '@/lib/db';
import { pushRow, pushRows, updateRow, removeRow, removeRowsBy } from '@/lib/server-write';
import type { Product, Supplier, Customer, Sale, SaleItem, Purchase, PurchaseItem, Expense, Staff, Payroll, Budget, AuditLog, DailyClose } from '@/types/database';
import { generateId } from '@/lib/utils';
import { logCreate, logUpdate, logDelete, logSale, logPurchase } from '@/lib/audit';
import { normalizeProduct, normalizeProductVariants, variantCost } from '@/lib/variants';
import { dateKey } from '@/lib/report-range';
import { getActiveBranch } from '@/lib/auth';
import { normalizeBranch, type BranchId } from '@/lib/branches';
import { v5 as uuidv5 } from 'uuid';

// Same branch + day always yields the same close id, so two tills that close
// the same shop converge on one row instead of inserting duplicate Z-reports.
const DAILY_CLOSE_NAMESPACE = 'a0000000-0000-4000-8000-0000000000cc';
function dailyCloseId(branch: BranchId, businessDate: string): string {
  return uuidv5(`munuki-link-bar-pos:daily-close:${branch}:${businessDate}`, DAILY_CLOSE_NAMESPACE);
}

function now() { return new Date().toISOString(); }

function withBranch<T extends { branch?: BranchId }>(data: T, branch?: BranchId): T & { branch: BranchId } {
  return { ...data, branch: normalizeBranch(branch ?? (data.branch as BranchId | undefined) ?? getActiveBranch()) };
}

/**
 * Reads one branch through its IndexedDB index instead of scanning the whole
 * store and filtering in memory. `'all'` still reads everything (admin views).
 */
async function readBranch<T>(store: Table<T, string>, branch?: BranchId | 'all'): Promise<T[]> {
  if (!branch || branch === 'all') return store.toArray();
  return (await store.where('branch').equals(normalizeBranch(branch)).toArray()) as T[];
}

/**
 * Online-first writes: the server is written first, the local cache second.
 * A change the server refused therefore never appears saved on this device.
 * When the row is not in the cache yet only the changed columns are sent.
 */
async function pushUpsert(
  table: string,
  id: string,
  _before: Record<string, unknown> | undefined,
  changes: Record<string, unknown>,
): Promise<void> {
  // Patch only the changed fields so a stale local cache cannot overwrite
  // newer server-side values from another device.
  await updateRow(table, id, changes);
}

// ─── Products ───────────────────────────────────────────
export async function getAllProducts(branch?: BranchId | 'all'): Promise<Product[]> {
  return (await readBranch(db.products, branch ?? getActiveBranch())).map(normalizeProduct);
}

export async function getProductById(id: string): Promise<Product | undefined> {
  const row = await db.products.get(id);
  return row ? normalizeProduct(row) : undefined;
}

export async function addProduct(data: Omit<Product, 'id' | 'created_at' | 'updated_at'>): Promise<Product> {
  const product: Product = withBranch({
    ...data,
    variants: data.variants ? normalizeProductVariants({ ...data, id: '', created_at: '', updated_at: '' } as Product) : data.variants,
    id: generateId(),
    created_at: now(),
    updated_at: now(),
  } as Product);
  await pushRow('products', product as unknown as Record<string, unknown>);
  await db.products.put(product);
  await logCreate('product', product.id, product.name, product as unknown as Record<string, unknown>);
  return product;
}

export async function updateProduct(id: string, data: Partial<Product>): Promise<void> {
  const existing = await db.products.get(id);
  const merged = existing ? { ...existing, ...data } : data;
  const updates: Partial<Product> = { ...data, updated_at: now() };
  if (Array.isArray(data.variants)) {
    updates.variants = normalizeProductVariants({
      ...merged,
      variants: data.variants,
    } as Product);
  }
  const before = existing;
  await pushUpsert('products', id, before as unknown as Record<string, unknown> | undefined, updates as Record<string, unknown>);
  await db.products.update(id, updates);
  if (before) {
    await logUpdate('product', id, before.name, before as unknown as Record<string, unknown>, updates as unknown as Record<string, unknown>);
  }
}

export async function deleteProduct(id: string): Promise<void> {
  const before = await db.products.get(id);
  await removeRow('products', id);
  await db.products.delete(id);
  if (before) {
    await logDelete('product', id, before.name, before as unknown as Record<string, unknown>);
  }
}

// ─── Suppliers ──────────────────────────────────────────
export async function getAllSuppliers(branch?: BranchId | 'all'): Promise<Supplier[]> {
  return readBranch(db.suppliers, branch ?? getActiveBranch());
}

export async function addSupplier(data: Omit<Supplier, 'id' | 'created_at'>): Promise<Supplier> {
  const supplier: Supplier = withBranch({ ...data, id: generateId(), created_at: now() } as Supplier);
  await pushRow('suppliers', supplier as unknown as Record<string, unknown>);
  await db.suppliers.put(supplier);
  await logCreate('supplier', supplier.id, supplier.name, supplier as unknown as Record<string, unknown>);
  return supplier;
}

export async function updateSupplier(id: string, data: Partial<Supplier>): Promise<void> {
  const before = await db.suppliers.get(id);
  await pushUpsert('suppliers', id, before as unknown as Record<string, unknown> | undefined, data as Record<string, unknown>);
  await db.suppliers.update(id, data);
  if (before) {
    await logUpdate('supplier', id, before.name, before as unknown as Record<string, unknown>, data as unknown as Record<string, unknown>);
  }
}

export async function deleteSupplier(id: string): Promise<void> {
  const before = await db.suppliers.get(id);
  await removeRow('suppliers', id);
  await db.suppliers.delete(id);
  if (before) {
    await logDelete('supplier', id, before.name, before as unknown as Record<string, unknown>);
  }
}

// ─── Customers ──────────────────────────────────────────
export async function getAllCustomers(branch?: BranchId | 'all'): Promise<Customer[]> {
  return readBranch(db.customers, branch ?? getActiveBranch());
}

export async function addCustomer(data: Omit<Customer, 'id' | 'created_at'>): Promise<Customer> {
  const customer: Customer = withBranch({ ...data, id: generateId(), created_at: now() } as Customer);
  await pushRow('customers', customer as unknown as Record<string, unknown>);
  await db.customers.put(customer);
  await logCreate('customer', customer.id, customer.name, customer as unknown as Record<string, unknown>);
  return customer;
}

export async function updateCustomer(id: string, data: Partial<Customer>): Promise<void> {
  const before = await db.customers.get(id);
  await pushUpsert('customers', id, before as unknown as Record<string, unknown> | undefined, data as Record<string, unknown>);
  await db.customers.update(id, data);
  if (before) {
    await logUpdate('customer', id, before.name, before as unknown as Record<string, unknown>, data as unknown as Record<string, unknown>);
  }
}

export async function deleteCustomer(id: string): Promise<void> {
  const before = await db.customers.get(id);
  await removeRow('customers', id);
  await db.customers.delete(id);
  if (before) {
    await logDelete('customer', id, before.name, before as unknown as Record<string, unknown>);
  }
}

// ─── Sales ──────────────────────────────────────────────
export async function getAllSales(branch?: BranchId | 'all'): Promise<Sale[]> {
  const rows = await readBranch(db.sales, branch ?? getActiveBranch());
  return rows.sort((a, b) => (b.created_at || '').localeCompare(a.created_at || ''));
}

export async function addSale(sale: Omit<Sale, 'id' | 'created_at'>, items: Omit<SaleItem, 'id' | 'sale_id'>[]): Promise<Sale> {
  const saleId = generateId();
  const branch = normalizeBranch((sale as any).branch ?? getActiveBranch());
  const fullSale: Sale = withBranch({ ...sale, id: saleId, created_at: now() } as Sale, branch);
  const fullItems: SaleItem[] = items.map((item) => withBranch({ ...item, id: generateId(), sale_id: saleId } as SaleItem, branch));
  // The server is the record: a sale only counts once it and its lines are
  // stored there. A sale without lines would corrupt every report, so it is
  // removed again if the line items are refused.
  await pushRow('sales', fullSale as unknown as Record<string, unknown>);
  try {
    await pushRows('sale_items', fullItems as unknown as Record<string, unknown>[]);
  } catch (error) {
    await removeRow('sales', saleId).catch(() => {});
    throw error;
  }
  // Use put/bulkPut so a realtime echo that arrived while we awaited the server
  // cannot turn a confirmed sale into a local ConstraintError (which used to
  // surface as "Failed to process sale" even though the sale was already saved).
  await db.sales.put(fullSale);
  await db.saleItems.bulkPut(fullItems);
  await logSale(fullSale.id, fullSale.invoice_number, fullSale.total, fullSale.currency, fullItems.length);
  return fullSale;
}

export async function updateSale(id: string, data: Partial<Sale>): Promise<void> {
  const before = await db.sales.get(id);
  await pushUpsert('sales', id, before as unknown as Record<string, unknown> | undefined, data as Record<string, unknown>);
  await db.sales.update(id, data);
}

export async function deleteSale(id: string): Promise<void> {
  const items = await db.saleItems.where('sale_id').equals(id).toArray();
  await restoreStockFromSaleItems(items);
  // sale_items references sales(id) ON DELETE CASCADE, so one remote delete
  // removes the invoice and its lines together.
  await removeRow('sales', id);
  await db.saleItems.where('sale_id').equals(id).delete();
  await db.sales.delete(id);
}

async function restoreStockFromSaleItems(items: SaleItem[]): Promise<void> {
  const byProduct = new Map<string, { product?: Product; variantIncrements: Map<string, number>; totalIncrement: number }>();
  for (const item of items) {
    const product = await db.products.get(item.product_id);
    if (!product) continue;
    let entry = byProduct.get(item.product_id);
    if (!entry) {
      entry = { product, variantIncrements: new Map(), totalIncrement: 0 };
      byProduct.set(item.product_id, entry);
    }
    if (item.variant_id) {
      entry.variantIncrements.set(item.variant_id, (entry.variantIncrements.get(item.variant_id) ?? 0) + item.quantity);
    } else {
      entry.totalIncrement += item.quantity;
    }
  }
  for (const { product, variantIncrements, totalIncrement } of byProduct.values()) {
    if (!product) continue;
    const variants = product.variants ?? [];
    if (variants.length > 0 && variantIncrements.size > 0) {
      const newVariants = variants.map(v =>
        variantIncrements.has(v.id) ? { ...v, quantity: (Number(v.quantity) || 0) + (variantIncrements.get(v.id) ?? 0) } : v
      );
      const newTotal = newVariants.reduce((s, v) => s + (Number(v.quantity) || 0), 0);
      await updateProduct(product.id, { variants: newVariants, quantity_in_stock: newTotal });
    } else if (totalIncrement > 0) {
      await updateProduct(product.id, { quantity_in_stock: (Number(product.quantity_in_stock) || 0) + totalIncrement });
    }
  }
}

/**
 * Takes sold quantities out of stock, once per product.
 *
 * The POS used to call `updateProduct` per cart line with the product object
 * it snapshotted when the item was added. If the catalogue changed in between
 * (a price edit, a sync from another till), that write put the stale variants
 * back and the price visibly reverted. Reading the row fresh here, and writing
 * once per product, keeps the latest catalogue data intact.
 */
export async function decrementStockForSaleItems(
  items: { product_id: string; variant_id: string | null; quantity: number }[],
): Promise<void> {
  const byProduct = new Map<string, { variantQty: Map<string, number>; plainQty: number }>();
  for (const item of items) {
    const entry = byProduct.get(item.product_id) ?? { variantQty: new Map<string, number>(), plainQty: 0 };
    if (item.variant_id) {
      entry.variantQty.set(item.variant_id, (entry.variantQty.get(item.variant_id) ?? 0) + item.quantity);
    } else {
      entry.plainQty += item.quantity;
    }
    byProduct.set(item.product_id, entry);
  }

  for (const [productId, entry] of byProduct) {
    const product = await db.products.get(productId);
    if (!product) continue;
    const variants = product.variants ?? [];
    if (variants.length > 0) {
      const nextVariants = variants.map((v) =>
        entry.variantQty.has(v.id)
          ? { ...v, quantity: Math.max(0, (Number(v.quantity) || 0) - (entry.variantQty.get(v.id) ?? 0)) }
          : v,
      );
      const total = nextVariants.reduce((sum, v) => sum + (Number(v.quantity) || 0), 0);
      await updateProduct(productId, { variants: nextVariants, quantity_in_stock: total });
    } else {
      await updateProduct(productId, {
        quantity_in_stock: Math.max(0, (Number(product.quantity_in_stock) || 0) - entry.plainQty),
      });
    }
  }
}

// ─── Purchases ──────────────────────────────────────────
export async function getAllPurchases(branch?: BranchId | 'all'): Promise<Purchase[]> {
  const rows = await readBranch(db.purchases, branch ?? getActiveBranch());
  return rows.sort((a, b) => (b.created_at || '').localeCompare(a.created_at || ''));
}

async function applyPurchaseStock(items: PurchaseItem[], direction: 1 | -1): Promise<void> {
  const byProduct = new Map<string, number>();
  for (const item of items) {
    byProduct.set(item.product_id, (byProduct.get(item.product_id) ?? 0) + item.quantity * direction);
  }
  for (const [productId, delta] of byProduct) {
    const product = await db.products.get(productId);
    if (!product) continue;
    const next = Math.max(0, (Number(product.quantity_in_stock) || 0) + delta);
    await updateProduct(productId, { quantity_in_stock: next });
  }
}

export async function addPurchase(purchase: Omit<Purchase, 'id' | 'created_at'>, items: Omit<PurchaseItem, 'id' | 'purchase_id'>[]): Promise<Purchase> {
  const purchaseId = generateId();
  const branch = normalizeBranch((purchase as any).branch ?? getActiveBranch());
  const fullPurchase: Purchase = withBranch({ ...purchase, id: purchaseId, created_at: now() } as Purchase, branch);
  const fullItems: PurchaseItem[] = items.map((item) => withBranch({ ...item, id: generateId(), purchase_id: purchaseId } as PurchaseItem, branch));
  await pushRow('purchases', fullPurchase as unknown as Record<string, unknown>);
  try {
    await pushRows('purchase_items', fullItems as unknown as Record<string, unknown>[]);
  } catch (error) {
    await removeRow('purchases', purchaseId).catch(() => {});
    throw error;
  }
  await db.purchases.put(fullPurchase);
  await db.purchaseItems.bulkPut(fullItems);
  if (fullPurchase.status === 'received') {
    await applyPurchaseStock(fullItems, 1);
  }
  await logPurchase(fullPurchase.id, fullPurchase.invoice_number, fullPurchase.total, fullPurchase.currency);
  return fullPurchase;
}

export async function updatePurchase(id: string, data: Partial<Purchase>): Promise<void> {
  const before = await db.purchases.get(id);
  if (before && data.status && data.status !== before.status) {
    const items = await db.purchaseItems.where('purchase_id').equals(id).toArray();
    if (items.length > 0) {
      if (before.status !== 'received' && data.status === 'received') {
        await applyPurchaseStock(items, 1);
      } else if (before.status === 'received' && data.status !== 'received') {
        await applyPurchaseStock(items, -1);
      }
    }
  }
  await pushUpsert('purchases', id, before as unknown as Record<string, unknown> | undefined, data as Record<string, unknown>);
  await db.purchases.update(id, data);
}

export async function deletePurchase(id: string): Promise<void> {
  const before = await db.purchases.get(id);
  const items = await db.purchaseItems.where('purchase_id').equals(id).toArray();
  if (before?.status === 'received' && items.length > 0) {
    await applyPurchaseStock(items, -1);
  }
  await removeRow('purchases', id);
  await db.purchaseItems.where('purchase_id').equals(id).delete();
  await db.purchases.delete(id);
}

// ─── Expenses ───────────────────────────────────────────
export async function getAllExpenses(branch?: BranchId | 'all'): Promise<Expense[]> {
  const rows = await readBranch(db.expenses, branch ?? getActiveBranch());
  return rows.sort((a, b) => (b.date || '').localeCompare(a.date || ''));
}

export async function addExpense(data: Omit<Expense, 'id' | 'created_at'>): Promise<Expense> {
  const expense: Expense = withBranch({ ...data, id: generateId(), created_at: now() } as Expense);
  await pushRow('expenses', expense as unknown as Record<string, unknown>);
  await db.expenses.put(expense);
  await logCreate('expense', expense.id, expense.description || expense.category, expense as unknown as Record<string, unknown>);
  return expense;
}

export async function updateExpense(id: string, data: Partial<Expense>): Promise<void> {
  const before = await db.expenses.get(id);
  await pushUpsert('expenses', id, before as unknown as Record<string, unknown> | undefined, data as Record<string, unknown>);
  await db.expenses.update(id, data);
  if (before) {
    await logUpdate('expense', id, before.description || before.category, before as unknown as Record<string, unknown>, data as unknown as Record<string, unknown>);
  }
}

export async function deleteExpense(id: string): Promise<void> {
  const before = await db.expenses.get(id);
  await removeRow('expenses', id);
  await db.expenses.delete(id);
  if (before) {
    await logDelete('expense', id, before.description || before.category, before as unknown as Record<string, unknown>);
  }
}

// ─── Staff ──────────────────────────────────────────────
export async function getAllStaff(branch?: BranchId | 'all'): Promise<Staff[]> {
  if (!branch || branch === 'all') return db.staff.toArray();
  const b = normalizeBranch(branch);
  const [assigned, shared] = await Promise.all([
    db.staff.where('branch').equals(b).toArray(),
    db.staff.where('branch').equals('both').toArray(),
  ]);
  return [...assigned, ...shared];
}

export async function addStaff(data: Omit<Staff, 'id' | 'created_at'>): Promise<Staff> {
  const staff: Staff = { ...data, id: generateId(), created_at: now(), branch: (data as any).branch ?? getActiveBranch() } as Staff;
  await pushRow('staff', staff as unknown as Record<string, unknown>);
  await db.staff.put(staff);
  await logCreate('staff member', staff.id, `${staff.first_name} ${staff.last_name}`, staff as unknown as Record<string, unknown>);
  return staff;
}

export async function updateStaff(id: string, data: Partial<Staff>): Promise<void> {
  const before = await db.staff.get(id);
  await pushUpsert('staff', id, before as unknown as Record<string, unknown> | undefined, data as Record<string, unknown>);
  await db.staff.update(id, data);
  if (before) {
    await logUpdate('staff member', id, `${before.first_name} ${before.last_name}`, before as unknown as Record<string, unknown>, data as unknown as Record<string, unknown>);
  }
}

export async function deleteStaff(id: string): Promise<void> {
  const before = await db.staff.get(id);
  await removeRow('staff', id);
  await db.staff.delete(id);
  if (before) {
    await logDelete('staff member', id, `${before.first_name} ${before.last_name}`, before as unknown as Record<string, unknown>);
  }
}

// ─── Payroll ────────────────────────────────────────────
export async function getAllPayroll(branch?: BranchId | 'all'): Promise<Payroll[]> {
  return readBranch(db.payroll, branch ?? getActiveBranch());
}

export async function addPayroll(data: Omit<Payroll, 'id' | 'created_at'>): Promise<Payroll> {
  const payroll: Payroll = withBranch({ ...data, id: generateId(), created_at: now() } as Payroll);
  await pushRow('payroll', payroll as unknown as Record<string, unknown>);
  await db.payroll.put(payroll);
  const staff = await db.staff.get(data.staff_id);
  await logCreate('payroll', payroll.id, `Payroll for ${staff ? staff.first_name + ' ' + staff.last_name : data.staff_id}`, payroll as unknown as Record<string, unknown>);
  return payroll;
}

export async function updatePayroll(id: string, data: Partial<Payroll>): Promise<void> {
  const before = await db.payroll.get(id);
  await pushUpsert('payroll', id, before as unknown as Record<string, unknown> | undefined, data as Record<string, unknown>);
  await db.payroll.update(id, data);
  if (before) {
    const staff = await db.staff.get(before.staff_id);
    await logUpdate('payroll', id, `Payroll for ${staff ? staff.first_name + ' ' + staff.last_name : before.staff_id}`, before as unknown as Record<string, unknown>, data as unknown as Record<string, unknown>);
  }
}

// ─── Sale Items ─────────────────────────────────────────
export async function getSaleItemsBySale(saleId: string): Promise<SaleItem[]> {
  return db.saleItems.where('sale_id').equals(saleId).toArray();
}

/**
 * Every sale line on this device. Reports scope a date range over these rather
 * than calling the all-time helpers, so "top seller this month" cannot quietly
 * return the top seller since the shop opened.
 */
export async function getAllSaleItems(branch?: BranchId | 'all'): Promise<SaleItem[]> {
  return readBranch(db.saleItems, branch ?? getActiveBranch());
}

export async function addSaleItem(data: Omit<SaleItem, 'id'>): Promise<SaleItem> {
  const item: SaleItem = { ...data, id: generateId() };
  await pushRow('sale_items', item as unknown as Record<string, unknown>);
  await db.saleItems.put(item);
  return item;
}

export async function deleteSaleItemsBySale(saleId: string): Promise<void> {
  await removeRowsBy('sale_items', 'sale_id', saleId);
  await db.saleItems.where('sale_id').equals(saleId).delete();
}

// ─── Purchase Items ─────────────────────────────────────
export async function getPurchaseItemsByPurchase(purchaseId: string): Promise<PurchaseItem[]> {
  return db.purchaseItems.where('purchase_id').equals(purchaseId).toArray();
}

export async function addPurchaseItem(data: Omit<PurchaseItem, 'id'>): Promise<PurchaseItem> {
  const item: PurchaseItem = { ...data, id: generateId() };
  await pushRow('purchase_items', item as unknown as Record<string, unknown>);
  await db.purchaseItems.put(item);
  return item;
}

export async function deletePurchaseItemsByPurchase(purchaseId: string): Promise<void> {
  await removeRowsBy('purchase_items', 'purchase_id', purchaseId);
  await db.purchaseItems.where('purchase_id').equals(purchaseId).delete();
}

// ─── Budgets ────────────────────────────────────────────
export async function getAllBudgets(branch?: BranchId | 'all'): Promise<Budget[]> {
  return readBranch(db.budgets, branch ?? getActiveBranch());
}

export async function addBudget(data: Omit<Budget, 'id' | 'created_at' | 'spent'>): Promise<Budget> {
  const budget: Budget = withBranch({ ...data, id: generateId(), spent: 0, created_at: now() } as Budget);
  await pushRow('budgets', budget as unknown as Record<string, unknown>);
  await db.budgets.put(budget);
  return budget;
}

export async function updateBudget(id: string, data: Partial<Budget>): Promise<void> {
  const before = await db.budgets.get(id);
  await pushUpsert('budgets', id, before as unknown as Record<string, unknown> | undefined, data as Record<string, unknown>);
  await db.budgets.update(id, data);
}

export async function deleteBudget(id: string): Promise<void> {
  await removeRow('budgets', id);
  await db.budgets.delete(id);
}

// ─── Audit Logs ─────────────────────────────────────────
export async function getAllAuditLogs(branch?: BranchId | 'all'): Promise<AuditLog[]> {
  const logs = await readBranch(db.auditLogs, branch ?? getActiveBranch());
  logs.sort((a, b) => (b.created_at || '').localeCompare(a.created_at || ''));
  return logs.slice(0, 1000);
}

// ─── Daily Close / Z-Report ─────────────────────────────
async function writeDailyCloseToServer(_operation: 'create' | 'update', close: DailyClose): Promise<void> {
  await pushRow('daily_closes', close as unknown as Record<string, unknown>);
}

export async function getDailyCloses(branch?: BranchId | 'all'): Promise<DailyClose[]> {
  const rows = await readBranch(db.dailyCloses, branch ?? getActiveBranch());
  return rows.sort((a, b) => (b.business_date || '').localeCompare(a.business_date || ''));
}

export async function getDailyCloseByDate(date: string, branch?: BranchId): Promise<DailyClose | null> {
  const b = normalizeBranch(branch ?? getActiveBranch());
  const closes = await db.dailyCloses.where('[branch+business_date]').equals([b, date]).toArray();
  closes.sort((a, b2) => b2.created_at.localeCompare(a.created_at));
  return closes[0] || null;
}

/**
 * Saves the close for a branch/day. A day can only have one close, so an
 * existing row is updated instead of stacking a second Z-report on top of the
 * first (which used to leave the screen showing the newest and the history
 * showing several).
 */
export async function addDailyClose(data: Omit<DailyClose, 'id' | 'created_at' | 'updated_at' | 'closed_by'> & { closed_by?: string | null }): Promise<DailyClose> {
  const branch = normalizeBranch(data.branch ?? getActiveBranch());
  const existing = await getDailyCloseByDate(data.business_date, branch);
  if (existing) {
    const updated = await updateDailyClose(existing.id, {
      ...data,
      branch,
      closed_by: data.closed_by ?? null,
    });
    if (updated) return updated;
  }
  const close: DailyClose = withBranch({
    ...data,
    closed_by: data.closed_by ?? null,
    id: dailyCloseId(branch, data.business_date),
    created_at: now(),
    updated_at: now(),
  } as DailyClose, branch);
  await writeDailyCloseToServer('create', close);
  await db.dailyCloses.put(close);
  await logCreate('daily_close', close.id, close.business_date, close as unknown as Record<string, unknown>);
  return close;
}

export async function deleteDailyClose(id: string): Promise<void> {
  const before = await db.dailyCloses.get(id);
  await removeRow('daily_closes', id);
  await db.dailyCloses.delete(id);
  if (before) {
    await logDelete('daily_close', id, before.business_date, before as unknown as Record<string, unknown>);
  }
}

export async function updateDailyClose(id: string, data: Partial<DailyClose>): Promise<DailyClose | null> {
  const before = await db.dailyCloses.get(id);
  if (!before) return null;
  const updates: Partial<DailyClose> = { ...data, updated_at: now() };
  const merged = { ...before, ...updates } as DailyClose;
  await writeDailyCloseToServer('update', merged);
  await db.dailyCloses.update(id, updates);
  await logUpdate('daily_close', id, merged.business_date, before as unknown as Record<string, unknown>, updates as unknown as Record<string, unknown>);
  return merged;
}

// ─── Query helpers ──────────────────────────────────────
export async function getProductsByCategory(branch?: BranchId | 'all'): Promise<Record<string, number>> {
  const products = await getAllProducts(branch ?? getActiveBranch());
  const map: Record<string, number> = {};
  for (const p of products) { map[p.category] = (map[p.category] || 0) + p.quantity_in_stock; }
  return map;
}

export async function getTopSellingProducts(branch?: BranchId | 'all'): Promise<{ name: string; sold: number; revenue: number }[]> {
  const b = branch ?? getActiveBranch();
  const items = await getAllSaleItems(b);
  const products = await getAllProducts(b);
  const productMap = new Map(products.map(p => [p.id, p]));
  const tally: Record<string, { sold: number; revenue: number; name: string }> = {};
  for (const item of items) {
    const prod = productMap.get(item.product_id);
    const name = prod?.name || 'Unknown';
    if (!tally[item.product_id]) tally[item.product_id] = { sold: 0, revenue: 0, name };
    tally[item.product_id].sold += item.quantity;
    tally[item.product_id].revenue += item.total;
  }
  return Object.values(tally).sort((a, b) => b.revenue - a.revenue);
}

export async function getProfitBreakdown(branch?: BranchId | 'all'): Promise<{
  productId: string;
  name: string;
  category: string;
  sold: number;
  revenue: number;
  cost: number;
  profit: number;
}[]> {
  const b = branch ?? getActiveBranch();
  const items = await getAllSaleItems(b);
  const products = (await getAllProducts(b)).map(normalizeProduct);
  const productMap = new Map(products.map(p => [p.id, p]));
  const tally: Record<string, { productId: string; name: string; category: string; sold: number; revenue: number; cost: number }> = {};
  for (const item of items) {
    const prod = productMap.get(item.product_id);
    const name = prod?.name || 'Unknown';
    const category = prod?.category || 'Uncategorized';
    const cost = variantCost(prod, item.variant_id);
    if (!tally[item.product_id]) tally[item.product_id] = { productId: item.product_id, name, category, sold: 0, revenue: 0, cost: 0 };
    tally[item.product_id].sold += item.quantity;
    tally[item.product_id].revenue += item.total;
    tally[item.product_id].cost += cost * item.quantity;
  }
  return Object.values(tally)
    .map(t => ({ ...t, profit: t.revenue - t.cost }))
    .sort((a, b) => b.profit - a.profit);
}

export async function getSlowMovingProducts(branch?: BranchId | 'all'): Promise<{ name: string; stock: number; lastSold: string | null }[]> {
  const b = branch ?? getActiveBranch();
  const products = await getAllProducts(b);
  const sales = await getAllSales(b);
  const items = await getAllSaleItems(b);
  const lastSoldMap: Record<string, string> = {};
  for (const sale of sales) {
    const saleItems = items.filter(i => i.sale_id === sale.id);
    for (const item of saleItems) {
      if (!lastSoldMap[item.product_id] || sale.created_at > lastSoldMap[item.product_id]) {
        lastSoldMap[item.product_id] = sale.created_at;
      }
    }
  }
  return products
    .filter(p => p.is_active)
    .map(p => ({ name: p.name, stock: p.quantity_in_stock, lastSold: lastSoldMap[p.id] || null }))
    .sort((a, b) => b.stock - a.stock);
}

export async function getDailySummary(
  date: string,
  exchangeRate = 1,
  branch?: BranchId | 'all',
): Promise<{ income: number; expenses: number; transactions: number }> {
  // `date` is a local calendar day, and sales are stored as UTC timestamps, so
  // the day is matched on the local date key rather than a UTC prefix. Amounts
  // are normalised to SSP so a USD sale is not added as if it were SSP.
  const b = branch ?? getActiveBranch();
  const allSales = await getAllSales(b);
  const sales = allSales.filter(s => dateKey(new Date(s.created_at)) === date);
  const expenses = (await getAllExpenses(b)).filter(e => e.date === date);
  const completedSales = sales.filter(s => s.status === 'completed');
  const toSsp = (amount: number, currency: string) =>
    currency === 'USD' ? amount * exchangeRate : amount;
  return {
    income: completedSales.reduce((sum, s) => sum + toSsp(s.total, s.currency), 0),
    expenses: expenses.reduce((sum, e) => sum + toSsp(e.amount, e.currency), 0),
    transactions: completedSales.length,
  };
}

export async function getTotalStockValue(branch?: BranchId | 'all'): Promise<{ ssp: number; usd: number }> {
  const products = (await getAllProducts(branch ?? getActiveBranch())).map(normalizeProduct);
  let ssp = 0, usd = 0;
  for (const p of products) {
    if (Array.isArray(p.variants) && p.variants.length > 0) {
      for (const v of p.variants) {
        const value = (Number(v.cost_price) || 0) * (Number(v.quantity) || 0);
        if (v.currency === 'USD') usd += value;
        else ssp += value;
      }
      continue;
    }
    if (p.currency === 'USD') usd += p.cost_price * p.quantity_in_stock;
    else ssp += p.cost_price * p.quantity_in_stock;
  }
  return { ssp, usd };
}
