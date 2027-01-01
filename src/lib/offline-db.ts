/* eslint-disable @typescript-eslint/no-explicit-any */
import type { Table } from 'dexie';
import { callApi, supabase, type Result } from '@/lib/supabase';
import { db, type OutboxItem } from '@/lib/db';
import { shopNow } from '@/lib/clock';
import { logAudit } from '@/lib/audit';
import type { Product, Supplier, Customer, Sale, SaleItem, Purchase, Expense, Staff, Payroll, Budget, AuditLog, DailyClose, CreditPayment } from '@/types/database';
import { convertCurrency, generateId } from '@/lib/utils';
import { normalizeProduct } from '@/lib/variants';
import { normalizeBranch, type BranchId } from '@/lib/branches';
import { v5 as uuidv5 } from 'uuid';

const DAILY_CLOSE_NAMESPACE = 'a0000000-0000-4000-8000-0000000000cc';
const BALANCE_ID_NAMESPACE = 'a0000000-0000-4000-8000-0000000000b5';
const BALANCE_PRODUCT_ID = '00000000-0000-4000-8000-0000000000b4';
function dailyCloseId(branch: BranchId, businessDate: string): string {
  return uuidv5(`munuki-link-bar-pos:daily-close:${branch}:${businessDate}`, DAILY_CLOSE_NAMESPACE);
}
function balanceLineId(saleId: string): string {
  return uuidv5(`tab-balance:${saleId}`, BALANCE_ID_NAMESPACE);
}
const now = () => shopNow().toISOString();

const NUMERIC_FIELDS = new Set([
  'unit_price','cost_price','quantity_in_stock','reorder_level','alert_days',
  'subtotal','discount','tax','total','amount_paid','change_due',
  'amount','spent','salary','base_salary','allowances','deductions','net_pay',
  'quantity','unit_cost','change',
  'sales_total_ssp','sales_total_usd','cash_ssp','cash_usd','transfer_ssp','transfer_usd','card_ssp','card_usd','credit_ssp','credit_usd',
  'credit_repaid_ssp','credit_repaid_usd',
  'expenses_total_ssp','expenses_total_usd','purchases_total_ssp','purchases_total_usd',
  'invoice_count','opening_float_ssp','opening_float_usd','expected_cash_ssp','expected_cash_usd','counted_cash_ssp','counted_cash_usd','variance_ssp','variance_usd',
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
  products: 'products', sales: 'sales', sale_items: 'saleItems', expenses: 'expenses', customers: 'customers', suppliers: 'suppliers',
  purchases: 'purchases', purchase_items: 'purchaseItems', staff: 'staff', payroll: 'payroll', daily_closes: 'dailyCloses',
  credit_payments: 'creditPayments',
};

function localTable(name: string): Table<any, string> | null {
  const key = TABLE_MAP[name];
  return key ? (db as any)[key] : null;
}

/** The server refused, or could not be reached. The message is meant for the cashier. */
export class SaveError extends Error {
  constructor(message: string, readonly status: number, readonly code?: string) { super(message); }
}

/**
 * Worth keeping and sending again: no answer, a server fault, or a session that
 * ran out. A refusal is not, because the same request would be refused again.
 */
const canRetry = (status: number | undefined) => !status || status === 401 || status === 429 || status >= 500;

export type SyncState = { pending: number; refused: OutboxItem[]; needsLogin: boolean; online: boolean };
let state: SyncState = { pending: 0, refused: [], needsLogin: false, online: true };
const listeners = new Set<() => void>();
export const getSyncState = () => state;
export function onSyncState(fn: () => void): () => void {
  listeners.add(fn);
  return () => { listeners.delete(fn); };
}
function setState(patch: Partial<SyncState>) {
  const next = { ...state, ...patch };
  if (JSON.stringify(next) === JSON.stringify(state)) return;
  state = next;
  listeners.forEach((fn) => fn());
}
let failedAt = 0;
/**
 * WiFi with no internet behind it answers nothing and takes seconds to say so.
 * After one failure the till works from this device at once and leaves the
 * checking to the background sync, instead of making each tap wait.
 */
const knownOffline = () => !state.online && Date.now() - failedAt < 30_000;
const UNREACHABLE: Result = { data: null, error: { message: 'No connection to the server.' }, status: 0 };

/** The server knows this device as someone else, e.g. after a change of staff while offline. */
export const setNeedsLogin = (needsLogin: boolean) => setState({ needsLogin });

export function noteAnswer(status: number | undefined) {
  if (!status) { failedAt = Date.now(); setState({ online: false }); return; }
  setState(status === 401 ? { online: true, needsLogin: true } : { online: true });
}

async function countOutbox() {
  try {
    const rows = await db.outbox.toArray();
    setState({ pending: rows.filter((r) => !r.error).length, refused: rows.filter((r) => r.error) });
  } catch { /* storage blocked */ }
}

/** Throws when even this device cannot keep it: silence here is how sales were lost. */
async function enqueue(table: string, op: OutboxItem['op'], payload: any): Promise<void> {
  try {
    await db.outbox.put({ id: generateId(), table, op, payload, created_at: now() });
  } catch {
    throw new SaveError('No connection, and this device could not store the entry. Write it down and try again.', 0);
  }
  await countOutbox();
}

/** Queue entries written by versions that sent a sale header without its lines. */
async function upgradeLegacy(item: OutboxItem): Promise<any | null> {
  if (item.table !== 'sales') return null;
  const row = { ...(await db.sales.get(item.payload.id)), ...item.payload };
  if (!row.invoice_number) return null;
  return { op: 'save', legacy: true, queued: true, items: [], sale: { ...row, notes: 'Saved offline by an older version without its items' } };
}

async function send(item: OutboxItem): Promise<Result> {
  if (item.op === 'sale' || item.op === 'action') return callApi('/api/sales', item.payload);
  if (item.op === 'stock') return callApi('/api/stock', item.payload);
  const legacy = await upgradeLegacy(item);
  if (legacy) return callApi('/api/sales', legacy);
  if (item.op === 'delete') return supabase.from(item.table).delete().eq('id', item.payload.id);
  if (item.op === 'update') {
    const { id, ...changes } = item.payload;
    return supabase.from(item.table).update(changes).eq('id', id);
  }
  return supabase.from(item.table).upsert(item.payload, { onConflict: 'id' });
}

let flushing: Promise<number> | null = null;

/** Sends what was kept while offline, oldest first. Never runs twice at once. */
export function flushOutbox(): Promise<number> {
  flushing ??= (async () => {
    let sent = 0;
    const touched = new Set<string>();
    try {
      const items = await db.outbox.orderBy('created_at').toArray();
      for (const item of items) {
        if (item.error) continue;
        const { error, status } = await send(item);
        noteAnswer(status);
        if (!error) {
          await db.outbox.delete(item.id);
          sent++;
        } else if (canRetry(status)) {
          break;
        } else if (status === 403 && (item.op === 'action' || item.op === 'stock')) {
          // Done offline by a manager, sent while an attendant is signed in.
          // It waits for the manager rather than being thrown out.
          setState({ needsLogin: true });
          continue;
        } else {
          // Kept and shown, and the rest of the queue moves on. One bad entry
          // used to block everything recorded after it.
          await db.outbox.update(item.id, { error: error.message });
        }
        touched.add(item.op === 'sale' || item.op === 'action' ? 'sales' : item.op === 'stock' ? 'products' : item.table);
      }
    } catch { /* storage blocked */ } finally {
      await countOutbox();
      flushing = null;
    }
    if (touched.size) emitChange([...touched, 'products']);
    return sent;
  })();
  return flushing;
}

export async function retryRefused(id: string): Promise<void> {
  const item = await db.outbox.get(id);
  if (!item) return;
  // Items rung up offline for a tab that was paid meanwhile elsewhere: they go
  // on a tab of their own, since that customer still owes for them.
  const payload = item.op === 'sale' && /already closed/.test(item.error || '')
    ? { ...item.payload, sale: { ...item.payload.sale, id: generateId(), invoice_number: `${item.payload.sale.invoice_number}-B`, total: 0 } }
    : item.payload;
  await db.outbox.put({ id: item.id, table: item.table, op: item.op, payload, created_at: item.created_at });
  await flushOutbox();
}
export async function discardRefused(id: string): Promise<void> {
  const item = await db.outbox.get(id);
  await db.outbox.delete(id);
  if (item) await logAudit('delete', 'sale', null, item.payload?.sale?.invoice_number || item.table, `Discarded an entry the server refused: ${item.error}`);
  await countOutbox();
}

/** Ids this device has changed but not yet sent, which the server's copy lacks. */
async function unsentIds(table: string): Promise<{ keep: Set<string>; gone: Set<string> }> {
  const keep = new Set<string>();
  const gone = new Set<string>();
  for (const item of await db.outbox.toArray()) {
    if (item.op === 'sale') {
      if (table === 'sales') keep.add(item.payload.sale.id);
      if (table === 'sale_items') for (const i of item.payload.items) keep.add(i.id);
      if (table === 'products') for (const i of item.payload.items) keep.add(i.product_id);
    } else if (item.op === 'action') {
      const a = item.payload;
      if (table === 'sales') keep.add(a.sale_id);
      if (table === 'sale_items' && a.op === 'void_item') gone.add(a.item_id);
      if (table === 'credit_payments' && a.op === 'credit_payment') keep.add(a.id);
      if (table === 'products') for (const id of a.products ?? []) keep.add(id);
    } else if (item.op === 'stock') {
      if (table === 'products') keep.add(item.payload.product_id);
      if (table === 'purchases') keep.add(item.payload.id);
    } else if (item.table === table) {
      (item.op === 'delete' ? gone : keep).add(item.payload.id);
    }
  }
  return { keep, gone };
}

async function readCache<T>(table: string, where?: (r: any) => boolean): Promise<T[]> {
  try {
    const rows = await localTable(table)?.toArray() ?? [];
    return (where ? rows.filter(where) : rows).map(coerceRow) as T[];
  } catch { return []; }
}

const sorted = <T,>(rows: T[], col?: string, asc = false): T[] => col
  ? [...rows].sort((a: any, b: any) => String(a[col] ?? '').localeCompare(String(b[col] ?? '')) * (asc ? 1 : -1))
  : rows;

/**
 * Reads from the server, falling back to this device's copy when it cannot be
 * reached. Entries still waiting to be sent are laid over the server's answer,
 * so a sale made offline does not disappear from the screen in between.
 */
async function all<T>(table: string, orderCol?: string, asc = false): Promise<T[]> {
  const offline = knownOffline();
  if (state.pending && !offline) await flushOutbox();
  const { data, error, status } = offline ? UNREACHABLE : await supabase.from(table).select('*') as Result;
  if (!offline) noteAnswer(status);
  if (error) {
    // A refusal means this role may not see it; stale rows would be a leak.
    return canRetry(status) ? sorted(await readCache<T>(table), orderCol, asc) : [];
  }
  let rows = ((data || []) as any[]).map(coerceRow) as any[];
  try {
    const { keep, gone } = await unsentIds(table);
    if (keep.size || gone.size) {
      const mine = await readCache<any>(table, (r) => keep.has(r.id));
      const ids = new Set(mine.map((r) => r.id));
      rows = [...rows.filter((r) => !ids.has(r.id) && !gone.has(r.id)), ...mine];
    }
    const t = localTable(table);
    // Replaced, not merged: a row deleted on another till has to go here too.
    if (t) await db.transaction('rw', t, async () => { await t.clear(); await t.bulkPut(rows); });
  } catch { /* storage blocked: the page still has the rows */ }
  return sorted(rows as T[], orderCol, asc);
}

function emitChange(tables: string[]) {
  if (typeof window !== 'undefined') window.dispatchEvent(new CustomEvent('pos-data-changed', { detail: { tables } }));
}
export { emitChange };

const withoutUndefined = (row: any) => Object.fromEntries(Object.entries(row || {}).filter(([, v]) => v !== undefined));

async function ins<T>(table: string, row: T): Promise<T> {
  const clean = withoutUndefined(row);
  const offline = knownOffline() || state.pending > 0;
  const { data, error, status } = offline ? UNREACHABLE : await supabase.from(table).upsert(clean, { onConflict: 'id' }) as Result;
  if (!offline) noteAnswer(status);
  if (error) {
    if (!canRetry(status)) throw new SaveError(error.message, status || 0, error.code);
    await enqueue(table, 'upsert', clean);
  }
  const saved = coerceRow<T>(data || clean);
  await localTable(table)?.put(saved).catch(() => undefined);
  emitChange([table]);
  return saved;
}

async function upd(table: string, id: string, patch: Record<string, unknown>): Promise<void> {
  const clean = withoutUndefined(patch);
  delete (clean as any).id;
  const offline = knownOffline() || state.pending > 0;
  const { error, status } = offline ? UNREACHABLE : await supabase.from(table).update(clean).eq('id', id) as Result;
  if (!offline) noteAnswer(status);
  if (error) {
    if (!canRetry(status)) throw new SaveError(error.message, status || 0, error.code);
    await enqueue(table, 'update', { id, ...clean });
  }
  await localTable(table)?.update(id, clean).catch(() => undefined);
  emitChange([table]);
}

async function del(table: string, id: string): Promise<void> {
  const offline = knownOffline() || state.pending > 0;
  const { error, status } = offline ? UNREACHABLE : await supabase.from(table).delete().eq('id', id) as Result;
  if (!offline) noteAnswer(status);
  if (error) {
    if (!canRetry(status)) throw new SaveError(error.message, status || 0, error.code);
    await enqueue(table, 'delete', { id });
  }
  await localTable(table)?.delete(id).catch(() => undefined);
  emitChange([table]);
}

export async function getAllProducts(_branch?: BranchId | 'all'): Promise<Product[]> {
  // By name: the database returns whatever sold last at the end, which moved
  // the buttons under the cashier's finger after every sale.
  return (await all<Product>('products')).map(normalizeProduct).sort((a, b) => a.name.localeCompare(b.name));
}
export async function addProduct(data: Omit<Product, 'id' | 'created_at' | 'updated_at'>): Promise<Product> {
  return normalizeProduct(await ins('products', {
    ...data, id: generateId(), created_at: now(), updated_at: now(),
    images: data.images ?? [], variants: data.variants ?? [], expiry_date: data.expiry_date || '2030-12-31',
    branch: normalizeBranch((data as any).branch),
  } as Product));
}
/** Sends only what is given. It used to fill the rest with blanks, which wiped the SKU on every restock. */
export async function updateProduct(id: string, data: Partial<Product>): Promise<void> {
  const patch: any = { ...data, updated_at: now() };
  if ('images' in patch) patch.images ??= [];
  if ('variants' in patch) patch.variants ??= [];
  await upd('products', id, patch);
}
export async function deleteProduct(id: string): Promise<void> { await del('products', id); }

/** Stock only ever changes here or through a sale, and every change is recorded with who and why. */
export async function changeStock(input: {
  product_id: string; variant_id?: string | null; quantity: number; kind: 'restock' | 'count';
  unit_cost?: number; supplier?: string; paid_from_till?: boolean; reason?: string;
}): Promise<void> {
  const payload = { id: generateId(), ...input };
  const product = await db.products.get(input.product_id).catch(() => undefined);
  if (await postOrQueue('/api/stock', 'stock', { ...payload, label: `${input.kind === 'restock' ? 'Restock' : 'Stock count'}: ${input.quantity} × ${product?.name ?? 'item'}` })) {
    if (product) {
      const sized = Array.isArray(product.variants) && product.variants.length > 0;
      const had = sized ? Number(product.variants.find((v: any) => v.id === input.variant_id)?.quantity) || 0 : Number(product.quantity_in_stock);
      const change = input.kind === 'count' ? input.quantity - had : input.quantity;
      await addLocalStock([{ product_id: input.product_id, variant_id: input.variant_id ?? null, quantity: change }]);
      if (input.kind === 'restock' && input.unit_cost) {
        await db.products.update(input.product_id, { cost_price: input.unit_cost });
        const total = input.unit_cost * input.quantity;
        await db.purchases.put({
          id: payload.id, invoice_number: `IN-${payload.id.slice(0, 8).toUpperCase()}`, subtotal: total, tax: 0, total, currency: product.currency,
          status: 'received', notes: input.supplier || null, paid_from_till: input.paid_from_till === true, created_at: now(), branch: 'munuki',
        });
      }
    }
  }
  emitChange(['products', 'purchases']);
}

/** Adds to (or takes from) this device's copy of the stock. */
async function addLocalStock(lines: { product_id: string; variant_id: string | null; quantity: number }[]): Promise<void> {
  for (const l of lines) {
    const p = await db.products.get(l.product_id);
    if (!p) continue;
    await db.products.update(l.product_id, {
      quantity_in_stock: Math.max(0, Number(p.quantity_in_stock) + l.quantity),
      variants: (Array.isArray(p.variants) ? p.variants : []).map((v: any) => v.id === l.variant_id
        ? { ...v, quantity: Math.max(0, Number(v.quantity) + l.quantity) } : v),
    });
  }
}

/**
 * Sends one change, or keeps it for later when the server cannot be reached.
 * Returns true when it was kept, so the caller shows its effect here. Every
 * change carries ids, so the server applies it once however often it arrives.
 */
async function postOrQueue(path: string, op: 'action' | 'stock', payload: Record<string, unknown>): Promise<boolean> {
  if (state.pending && !knownOffline()) await flushOutbox();
  if (!knownOffline() && !state.pending) {
    const { error, status } = await callApi(path, payload);
    noteAnswer(status);
    if (!error) return false;
    if (!canRetry(status)) throw new SaveError(error.message, status || 0, error.code);
  }
  await enqueue(op === 'stock' ? 'products' : 'sales', op, { ...payload, queued: true });
  return true;
}
export async function getStockMovements(productId: string): Promise<any[]> {
  const { data } = await supabase.from('stock_movements').select('*').eq('product_id', productId).order('created_at', { ascending: false }).limit(20);
  return ((data || []) as any[]).map(coerceRow) as any[];
}

export async function getAllSuppliers(_branch?: BranchId | 'all'): Promise<Supplier[]> { return all<Supplier>('suppliers'); }
export async function addSupplier(data: Omit<Supplier, 'id' | 'created_at'>): Promise<Supplier> {
  return ins('suppliers', { ...data, id: generateId(), created_at: now(), branch: normalizeBranch((data as any).branch || 'munuki') } as Supplier);
}
export async function updateSupplier(id: string, data: Partial<Supplier>): Promise<void> { await upd('suppliers', id, data as any); }
export async function deleteSupplier(id: string): Promise<void> { await del('suppliers', id); }

export async function getAllCustomers(_branch?: BranchId | 'all'): Promise<Customer[]> { return all<Customer>('customers'); }
export async function addCustomer(data: Omit<Customer, 'id' | 'created_at'>): Promise<Customer> {
  return ins('customers', { ...data, id: generateId(), created_at: now(), branch: normalizeBranch((data as any).branch || 'munuki') } as Customer);
}
export async function updateCustomer(id: string, data: Partial<Customer>): Promise<void> { await upd('customers', id, data as any); }
export async function deleteCustomer(id: string): Promise<void> { await del('customers', id); }

export async function getAllSales(_branch?: BranchId | 'all'): Promise<Sale[]> {
  return all<Sale>('sales', 'created_at');
}
/** Exactly the rows of a sale, in print order: balance first, then entry order. */
function sortSaleItems(items: SaleItem[]): SaleItem[] {
  return [...items].sort((a, b) => {
    const ab = a.product_id === BALANCE_PRODUCT_ID ? 0 : 1;
    const bb = b.product_id === BALANCE_PRODUCT_ID ? 0 : 1;
    if (ab !== bb) return ab - bb;
    return String((a as any).created_at || '').localeCompare(String((b as any).created_at || '')) || String(a.id).localeCompare(String(b.id));
  });
}

/** Replace, never merge: stale rows left by older versions corrupt totals and receipts. */
async function replaceLocalItems(saleId: string, items: SaleItem[]): Promise<void> {
  await db.transaction('rw', db.saleItems, async () => {
    await db.saleItems.where('sale_id').equals(saleId).delete();
    if (items.length) await db.saleItems.bulkPut(items);
  }).catch(() => undefined);
}

export async function getSaleItemsBySale(saleId: string): Promise<SaleItem[]> {
  const offline = knownOffline();
  if (state.pending && !offline) await flushOutbox();
  const { data, error, status } = offline ? UNREACHABLE : await supabase.from('sale_items').select('*').eq('sale_id', saleId) as Result;
  if (!offline) noteAnswer(status);
  const local = await readCache<SaleItem>('sale_items', (r) => r.sale_id === saleId);
  if (error) return sortSaleItems(local);
  const rows = ((data || []) as any[]).map(coerceRow) as SaleItem[];
  const { keep, gone } = await unsentIds('sale_items').catch(() => ({ keep: new Set<string>(), gone: new Set<string>() }));
  const have = new Set(rows.map((r) => r.id));
  const merged = sortSaleItems([...rows.filter((r) => !gone.has(r.id)), ...local.filter((r) => keep.has(r.id) && !have.has(r.id))]);
  await replaceLocalItems(saleId, merged);
  return merged;
}
export async function getAllSaleItems(_branch?: BranchId | 'all'): Promise<SaleItem[]> { return all<SaleItem>('sale_items'); }

export async function getOpenTabs(_branch?: BranchId | 'all'): Promise<Sale[]> {
  const offline = knownOffline();
  if (state.pending && !offline) await flushOutbox();
  const isTab = (s: any) => s.status === 'open' && s.table_name;
  const { data, error, status } = offline ? UNREACHABLE : await supabase.from('sales').select('*').eq('status', 'open') as Result;
  if (!offline) noteAnswer(status);
  if (error) return readCache<Sale>('sales', isTab);
  const { keep } = await unsentIds('sales').catch(() => ({ keep: new Set<string>() }));
  const mine = await readCache<Sale>('sales', (r) => keep.has(r.id));
  const rows = [...((data || []) as any[]).map(coerceRow<Sale>).filter((r) => !keep.has(r.id)), ...mine];
  await db.transaction('rw', db.sales, async () => {
    // Tabs closed on another till must not stay open on this one.
    await db.sales.where('status').equals('open').delete();
    await db.sales.bulkPut(rows);
  }).catch(() => undefined);
  return rows.filter(isTab);
}

export interface SaleLine {
  id: string; product_id: string; variant_id: string | null; product_name: string;
  variant_label: string | null; quantity: number; unit_price: number;
  created_at?: string;
}
export function balanceLine(sale: Sale): SaleLine {
  return {
    id: balanceLineId(sale.id), product_id: BALANCE_PRODUCT_ID, variant_id: null,
    product_name: 'Previous tab balance', variant_label: null, quantity: 1,
    unit_price: Math.round(Number(sale.total || 0) * 100) / 100,
    created_at: sale.created_at || now(),
  };
}

export interface Settlement {
  id: string; payment_method: Sale['payment_method']; currency: 'SSP' | 'USD'; exchange_rate: number;
  amount_paid: number | null; customer_name: string | null; paid_at: string;
}
export interface SavedSale { sale: Sale; items: SaleItem[]; queued: boolean }

/** What the server will store, worked out here so the till can show and print it offline. */
async function applyLocally(sale: Sale, lines: SaleLine[], settle?: Settlement): Promise<{ sale: Sale; items: SaleItem[] }> {
  const before = await readCache<SaleItem>('sale_items', (r) => r.sale_id === sale.id);
  // Money from a tab saved by an older version without its lines is carried
  // forward as a real line. It is never added or subtracted as a fudge factor
  // on top of the items, which is what made totals jump when new items arrived.
  const beforeSum = before.reduce((t, i) => t + Number(i.total || 0), 0);
  const carryGap = Math.round((Number(sale.total || 0) - beforeSum) * 100) / 100;
  const cid = balanceLineId(sale.id);
  const carry: SaleItem[] = carryGap > 1 && !before.some((i) => i.id === cid) ? [{
    id: cid, sale_id: sale.id, product_id: BALANCE_PRODUCT_ID, variant_id: null,
    product_name: 'Previous tab balance', variant_label: null, quantity: 1,
    unit_price: carryGap, total: carryGap, discount: 0, created_at: sale.created_at || now(),
  } as SaleItem] : [];
  const incoming = lines.map((l, idx) => ({
    ...l, sale_id: sale.id, discount: 0, total: l.unit_price * l.quantity,
    created_at: l.created_at || new Date(shopNow().getTime() + idx).toISOString(),
  }) as SaleItem);
  let items = [...before, ...carry, ...incoming];
  if (settle && settle.currency !== sale.currency) {
    items = items.map((i) => {
      const unit_price = convertCurrency(i.unit_price, sale.currency, settle.currency, settle.exchange_rate);
      return { ...i, unit_price, total: unit_price * i.quantity };
    });
  }
  items = sortSaleItems(items);
  const total = items.reduce((t, i) => t + Number(i.total || 0), 0);
  const next: Sale = {
    ...sale, subtotal: total, total,
    ...(settle ? {
      status: 'completed' as const, payment_method: settle.payment_method, currency: settle.currency, customer_name: settle.customer_name,
      amount_paid: settle.amount_paid, change_due: settle.amount_paid === null ? null : Math.max(0, settle.amount_paid - total), created_at: settle.paid_at,
    } : {}),
  };
  await db.transaction('rw', db.sales, db.saleItems, db.products, async () => {
    await db.sales.put(next);
    await db.saleItems.where('sale_id').equals(sale.id).delete();
    await db.saleItems.bulkPut(items);
    await addLocalStock(lines.filter((l) => l.product_id !== BALANCE_PRODUCT_ID).map((l) => ({ ...l, quantity: -l.quantity })));
  });
  return { sale: next, items };
}

/**
 * Saves a sale, its lines, its payment and the stock it uses as one request.
 *
 * These used to be separate writes: with no connection the sale was kept for
 * later, its lines were dropped, and the cashier saw an error and rang it up
 * again. That is where the receipts with a total and no items came from. The
 * ids are made here, so sending the same sale twice stores it once.
 */
export async function saveSale(sale: Sale, lines: SaleLine[], settle?: Settlement): Promise<SavedSale> {
  const payload = { op: 'save', sale, items: lines, settle: settle ?? null };
  // Anything already waiting has to arrive first: a tab before its payment.
  if (state.pending && !knownOffline()) await flushOutbox();
  const waiting = state.pending > 0 || knownOffline();
  const { data, error, status } = waiting ? { data: null, error: { message: '' } as { message: string; code?: string }, status: 0 } : await callApi('/api/sales', payload);
  if (!waiting) noteAnswer(status);
  if (!error) {
    const saved = { sale: coerceRow<Sale>(data.sale), items: sortSaleItems((data.items as any[]).map(coerceRow) as SaleItem[]) };
    await db.sales.put(saved.sale).catch(() => undefined);
    await replaceLocalItems(saved.sale.id, saved.items);
    emitChange(['sales', 'sale_items', 'products']);
    return { ...saved, queued: false };
  }
  if (!canRetry(status)) throw new SaveError(error.message, status || 0, error.code);
  await enqueue('sale', 'sale', { ...payload, queued: true });
  const saved = await applyLocally(sale, lines, settle);
  emitChange(['sales', 'sale_items', 'products']);
  return { ...saved, queued: true };
}

type SaleAction = Record<string, unknown> & { op: 'void_item' | 'void_sale' | 'edit' | 'move_table' | 'credit_payment' };

/** Changes to a sale already saved. Kept and shown on this device when offline. */
export async function saleAction(body: SaleAction): Promise<void> {
  const cached = body.op === 'void_item' ? await db.saleItems.get(String(body.item_id)).catch(() => undefined) : undefined;
  const saleId = String(body.sale_id ?? cached?.sale_id ?? '');
  const sale = saleId ? await db.sales.get(saleId).catch(() => undefined) : undefined;
  const lines = sale ? await readCache<SaleItem>('sale_items', (r) => r.sale_id === saleId) : [];
  const returned = body.op === 'void_item' ? lines.filter((l) => l.id === body.item_id) : body.op === 'void_sale' ? lines : [];
  if (body.op === 'move_table' && await db.sales.filter((s) => s.status === 'open' && s.table_name === body.table_name && s.id !== saleId).count()) {
    throw new SaveError('That table already has an open tab.', 422);
  }
  const what = { void_item: 'Remove from tab', void_sale: 'Void', edit: 'Edit', move_table: 'Move table', credit_payment: 'Credit repaid' }[body.op];
  const kept = await postOrQueue('/api/sales', 'action', {
    ...body, sale_id: saleId, products: returned.map((l) => l.product_id), label: `${what}: ${sale?.invoice_number ?? 'sale'}`,
  });
  if (kept && sale) {
    const back = returned.map((l) => ({ product_id: l.product_id, variant_id: l.variant_id, quantity: l.quantity }));
    if (body.op === 'void_sale' && sale.status !== 'cancelled') {
      await db.sales.update(saleId, { status: 'cancelled' });
      await addLocalStock(back);
    } else if (body.op === 'void_item' && returned.length) {
      const total = Math.max(0, Number(sale.total) - returned[0].total);
      await db.saleItems.delete(returned[0].id);
      await db.sales.update(saleId, { subtotal: total, total, status: lines.length === 1 ? 'cancelled' : sale.status });
      await addLocalStock(back);
    } else if (body.op === 'move_table') {
      await db.sales.update(saleId, { table_name: body.table_name });
    } else if (body.op === 'edit') {
      await db.sales.update(saleId, { payment_method: body.payment_method, customer_name: body.customer_name, notes: body.notes });
    } else if (body.op === 'credit_payment') {
      await db.creditPayments.put({
        id: body.id, sale_id: saleId, amount: Number(body.amount), currency: sale.currency, payment_method: body.payment_method, staff_name: null, created_at: now(),
      });
    }
  }
  emitChange(['sales', 'sale_items', 'products', 'credit_payments']);
}
export async function getCreditPayments(): Promise<CreditPayment[]> { return all<CreditPayment>('credit_payments', 'created_at'); }

export async function getAllPurchases(_branch?: BranchId | 'all'): Promise<Purchase[]> { return all<Purchase>('purchases', 'created_at'); }

export async function getAllExpenses(_branch?: BranchId | 'all'): Promise<Expense[]> {
  return all<Expense>('expenses', 'date');
}
export async function addExpense(data: Omit<Expense, 'id' | 'created_at'>): Promise<Expense> {
  return ins('expenses', { ...data, id: generateId(), created_at: now(), branch: normalizeBranch((data as any).branch || 'munuki') } as Expense);
}
export async function updateExpense(id: string, data: Partial<Expense>): Promise<void> { await upd('expenses', id, data as any); }
export async function deleteExpense(id: string): Promise<void> { await del('expenses', id); }

export async function getAllStaff(_branch?: BranchId | 'all'): Promise<Staff[]> { return all<Staff>('staff'); }
export async function addStaff(data: Omit<Staff, 'id' | 'created_at'>): Promise<Staff> {
  return ins('staff', { ...data, id: generateId(), created_at: now(), branch: normalizeBranch((data as any).branch || 'munuki') } as Staff);
}
export async function updateStaff(id: string, data: Partial<Staff>): Promise<void> { await upd('staff', id, data as any); }
export async function deleteStaff(id: string): Promise<void> { await del('staff', id); }

export async function getAllPayroll(_branch?: BranchId | 'all'): Promise<Payroll[]> { return all<Payroll>('payroll'); }
export async function addPayroll(data: Omit<Payroll, 'id' | 'created_at'>): Promise<Payroll> { return ins('payroll', { ...data, id: generateId(), created_at: now(), branch: normalizeBranch((data as any).branch || 'munuki') } as Payroll); }
export async function updatePayroll(id: string, data: Partial<Payroll>): Promise<void> { await upd('payroll', id, data as any); }

export async function getAllBudgets(_branch?: BranchId | 'all'): Promise<Budget[]> { return all<Budget>('budgets'); }
export async function addBudget(data: Omit<Budget, 'id' | 'created_at'>): Promise<Budget> { return ins('budgets', { ...data, id: generateId(), created_at: now(), branch: normalizeBranch((data as any).branch || 'munuki') } as Budget); }
export async function updateBudget(id: string, data: Partial<Budget>): Promise<void> { await upd('budgets', id, data as any); }
export async function deleteBudget(id: string): Promise<void> { await del('budgets', id); }

export async function getAllAuditLogs(_branch?: BranchId | 'all'): Promise<AuditLog[]> {
  const { data } = await supabase.from('audit_logs').select('*').order('created_at', { ascending: false }).limit(1000);
  return (data || []) as AuditLog[];
}

export async function getAllDailyCloses(_branch?: BranchId | 'all'): Promise<DailyClose[]> {
  return all<DailyClose>('daily_closes', 'business_date');
}
export async function getDailyCloses(): Promise<DailyClose[]> { return getAllDailyCloses(); }
export async function getDailyCloseByDate(businessDate: string): Promise<DailyClose | null> {
  return (await getAllDailyCloses()).find((c) => c.business_date === businessDate) ?? null;
}
export async function addDailyClose(data: any): Promise<DailyClose> {
  const branch = normalizeBranch(data.branch);
  return ins<DailyClose>('daily_closes', { ...data, id: dailyCloseId(branch, String(data.business_date)), created_at: now(), branch });
}
export async function updateDailyClose(id: string, data: Partial<DailyClose>): Promise<void> { await upd('daily_closes', id, data as any); }
export async function deleteDailyClose(id: string): Promise<void> { await del('daily_closes', id); }

export async function getTotalStockValue(branch?: BranchId | 'all'): Promise<{ ssp: number; usd: number }> {
  const products = await getAllProducts(branch);
  let ssp = 0, usd = 0;
  for (const p of products) {
    const v = Number(p.cost_price || 0) * Number(p.quantity_in_stock || 0);
    if ((p as any).currency === 'USD') usd += v; else ssp += v;
  }
  return { ssp, usd };
}
export async function getTopSellingProducts(branch?: BranchId | 'all', limit = 5): Promise<{ name: string; sold: number; revenue: number }[]> {
  const [lines, products, sales] = await Promise.all([getAllSaleItems(branch), getAllProducts(branch), getAllSales(branch)]);
  const sold = new Set(sales.filter((s) => s.status === 'completed').map((s) => s.id));
  const items = lines.filter((i) => sold.has(i.sale_id));
  const nameById = new Map(products.map(p => [p.id, p.name]));
  const map = new Map<string, { name: string; quantity: number; revenue: number }>();
  for (const it of items) {
    const key = it.product_id;
    const cur = map.get(key) || { name: nameById.get(key) || it.product_name || 'Item', quantity: 0, revenue: 0 };
    cur.quantity += Number(it.quantity || 0);
    cur.revenue += Number(it.total || 0);
    map.set(key, cur);
  }
  return [...map.values()].sort((a,b)=> b.quantity - a.quantity).slice(0, limit).map(x => ({ name: x.name, sold: x.quantity, revenue: x.revenue }));
}
