import { v5 as uuidv5 } from 'uuid';
import type { Table } from 'dexie';
import { db } from '@/lib/db';
import { syncDb } from '@/lib/sync';
import type { Currency } from '@/lib/utils';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const ADMIN_STAFF_ID = 'a0000000-0000-0000-0000-000000000001';

const LEGACY_NS = 'a0000000-0000-4000-8000-0000000000aa';

// Stable name-based UUID so every device maps the same legacy short id
// (e.g. "p1") to the SAME uuid. Random uuids per device caused duplicate
// rows to accumulate on different machines.
export function deterministicLegacyUuid(legacyId: string): string {
  return uuidv5(`munuki-link-bar-pos:${legacyId}`, LEGACY_NS);
}

const P1 = '00000000-0000-4000-8000-000000000001';
const P2 = '00000000-0000-4000-8000-000000000002';
const P3 = '00000000-0000-4000-8000-000000000003';
const P4 = '00000000-0000-4000-8000-000000000004';
const P5 = '00000000-0000-4000-8000-000000000005';
const P6 = '00000000-0000-4000-8000-000000000006';
const P7 = '00000000-0000-4000-8000-000000000007';
const P8 = '00000000-0000-4000-8000-000000000008';

// Canonical deterministic product ids used by the seed set. Used by the
// reconciliation pass to prefer the canonical copy when deduplicating.
export const SEED_PRODUCT_IDS = [P1, P2, P3, P4, P5, P6, P7, P8];

const SUP1 = '10000000-0000-4000-8000-000000000001';
const SUP2 = '10000000-0000-4000-8000-000000000002';
const SUP3 = '10000000-0000-4000-8000-000000000003';
const SUP4 = '10000000-0000-4000-8000-000000000004';
const SUP5 = '10000000-0000-4000-8000-000000000005';

const C1 = '20000000-0000-4000-8000-000000000001';
const C2 = '20000000-0000-4000-8000-000000000002';
const C3 = '20000000-0000-4000-8000-000000000003';
const C4 = '20000000-0000-4000-8000-000000000004';
const C5 = '20000000-0000-4000-8000-000000000005';
const C6 = '20000000-0000-4000-8000-000000000006';

const S1 = '30000000-0000-4000-8000-000000000001';
const S2 = '30000000-0000-4000-8000-000000000002';
const S3 = '30000000-0000-4000-8000-000000000003';
const S4 = '30000000-0000-4000-8000-000000000004';
const S5 = '30000000-0000-4000-8000-000000000005';
const S6 = '30000000-0000-4000-8000-000000000006';

const PU1 = '40000000-0000-4000-8000-000000000001';
const PU2 = '40000000-0000-4000-8000-000000000002';
const PU3 = '40000000-0000-4000-8000-000000000003';
const PU4 = '40000000-0000-4000-8000-000000000004';
const PU5 = '40000000-0000-4000-8000-000000000005';

const E1 = '50000000-0000-4000-8000-000000000001';
const E2 = '50000000-0000-4000-8000-000000000002';
const E3 = '50000000-0000-4000-8000-000000000003';
const E4 = '50000000-0000-4000-8000-000000000004';
const E5 = '50000000-0000-4000-8000-000000000005';
const E6 = '50000000-0000-4000-8000-000000000006';

// ─── Legacy short-ID migration ────────────────────────────
// Older installs seeded demo rows with ids like 'p1', 'sup1', 's1'.
// Supabase primary keys are UUIDs, so those rows can never sync. This
// remaps every non-UUID id to a fresh UUID and rewrites references and
// queued mutations once per browser, so existing data starts syncing too.
export async function migrateLegacyIds() {
  if (typeof localStorage !== 'undefined' && localStorage.getItem('gp-legacy-migrated') === '1') return;

  const maps: Record<string, Record<string, string>> = {};
  const idTables = ['products', 'suppliers', 'customers', 'sales', 'purchases', 'expenses', 'payroll', 'staff'];

  for (const table of idTables) {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const store = (db as any)[table];
    if (!store) continue;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const rows = (await store.toArray()) as any[];
    const map: Record<string, string> = {};
    let changed = false;
    for (const row of rows) {
      if (typeof row.id === 'string' && !UUID_RE.test(row.id) && !map[row.id]) {
        map[row.id] = deterministicLegacyUuid(`${table}:${row.id}`);
        row.id = map[row.id];
        changed = true;
      }
    }
    if (changed) {
      maps[table] = map;
      await store.bulkPut(rows);
    }
  }

  if (Object.keys(maps).length > 0) {
    const remapField = async (rowTable: string, field: string, sourceTable: string) => {
      const map = maps[sourceTable];
      if (!map) return;
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const store = (db as any)[rowTable];
      if (!store) return;
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const rows = (await store.toArray()) as any[];
      let changed = false;
      for (const row of rows) {
        const value = row[field];
        if (typeof value === 'string' && map[value]) {
          row[field] = map[value];
          changed = true;
        }
      }
      if (changed) await store.bulkPut(rows);
    };

    await remapField('products', 'supplier_id', 'suppliers');
    await remapField('sales', 'customer_id', 'customers');
    await remapField('purchases', 'supplier_id', 'suppliers');
    await remapField('payroll', 'staff_id', 'staff');
    await remapField('sale_items', 'sale_id', 'sales');
    await remapField('sale_items', 'product_id', 'products');
    await remapField('purchase_items', 'purchase_id', 'purchases');
    await remapField('purchase_items', 'product_id', 'products');

    for (const table of ['sales', 'purchases', 'expenses']) {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const store = (db as any)[table];
      if (!store) continue;
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const rows = (await store.toArray()) as any[];
      let changed = false;
      for (const row of rows) {
        if (row.user_id === 'u1' || (typeof row.user_id === 'string' && !UUID_RE.test(row.user_id))) {
          row.user_id = ADMIN_STAFF_ID;
          changed = true;
        }
      }
      if (changed) await store.bulkPut(rows);
    }

    const pending = await syncDb.pendingMutations.toArray();
    for (const mutation of pending) {
      let mutated = false;
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const d = mutation.data as any;

      if (d && typeof d.id === 'string') {
        const map = maps[mutation.table];
        if (map && map[d.id]) {
          d.id = map[d.id];
          mutated = true;
        }
        if (d.user_id === 'u1' && (mutation.table === 'sales' || mutation.table === 'purchases' || mutation.table === 'expenses')) {
          d.user_id = ADMIN_STAFF_ID;
          mutated = true;
        }
        if (mutation.table === 'products' && typeof d.supplier_id === 'string') {
          const sm = maps['suppliers'];
          if (sm && sm[d.supplier_id]) { d.supplier_id = sm[d.supplier_id]; mutated = true; }
        }
        if (mutation.table === 'sales' && typeof d.customer_id === 'string') {
          const cm = maps['customers'];
          if (cm && cm[d.customer_id]) { d.customer_id = cm[d.customer_id]; mutated = true; }
        }
        if (mutation.table === 'purchases' && typeof d.supplier_id === 'string') {
          const sm2 = maps['suppliers'];
          if (sm2 && sm2[d.supplier_id]) { d.supplier_id = sm2[d.supplier_id]; mutated = true; }
        }
      }

      if (d && (d.sale || d.purchase)) {
        const parent = d.sale || d.purchase;
        const parentMap = maps[mutation.table];
        if (parent && typeof parent.id === 'string' && parentMap && parentMap[parent.id]) {
          parent.id = parentMap[parent.id];
          mutated = true;
        }
        if (parent && parent.user_id === 'u1') {
          parent.user_id = ADMIN_STAFF_ID;
          mutated = true;
        }
        const items = d.items || [];
        const productMap = maps['products'];
        for (const item of items) {
          if (productMap && typeof item.product_id === 'string' && productMap[item.product_id]) {
            item.product_id = productMap[item.product_id];
            mutated = true;
          }
          if (parentMap) {
            if (typeof item.sale_id === 'string' && parentMap[item.sale_id]) { item.sale_id = parentMap[item.sale_id]; mutated = true; }
            if (typeof item.purchase_id === 'string' && parentMap[item.purchase_id]) { item.purchase_id = parentMap[item.purchase_id]; mutated = true; }
          }
        }
      }

      if (typeof mutation.recordId === 'string') {
        const map = maps[mutation.table];
        if (map && map[mutation.recordId]) {
          mutation.recordId = map[mutation.recordId];
          mutated = true;
        }
      }

      if (mutated) await syncDb.pendingMutations.put(mutation);
    }
  }

  if (typeof localStorage !== 'undefined') {
    try { localStorage.setItem('gp-legacy-migrated', '1'); } catch { /* ignore */ }
  }
}

// ─── Legacy auth- key repair ──────────────────────────────
// `sales.user_id` / `expenses.user_id` / `purchases.user_id` are UUID columns,
// but sessions used to record the local sign-in key `auth-<staff uuid>` in
// them. Every such push was rejected by Postgres with
// `22P02 invalid input syntax for type uuid`, so those rows piled up in the
// and never reached other devices. The staff UUID is recoverable from
// the key, so both the stored rows and the queued mutations are rewritten in
// place and immediately eligible to sync.
const UUID_RE_2 = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function repairAuthPrefixedIds() {
  const toStaffUuid = (value: unknown): string => {
    if (typeof value !== 'string' || !value.startsWith('auth-')) return '';
    const stripped = value.slice('auth-'.length);
    return UUID_RE_2.test(stripped) ? stripped : '';
  };

  for (const table of ['sales', 'purchases', 'expenses', 'auditLogs']) {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const store = (db as any)[table];
    if (!store) continue;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const rows = (await store.toArray()) as any[];
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const changed: any[] = [];
    for (const row of rows) {
      const staffUuid = toStaffUuid(row.user_id ?? row.staff_id);
      if (!staffUuid) continue;
      if (row.user_id !== undefined) row.user_id = staffUuid;
      if (row.staff_id !== undefined) row.staff_id = staffUuid;
      changed.push(row);
    }
    if (changed.length > 0) await store.bulkPut(changed);
  }

  // Repair legacy bad local values so old cached rows do not hold invalid user ids.
  const pending = await syncDb.pendingMutations.toArray();
  for (const mutation of pending) {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const data = mutation.data as any;
    if (!data) continue;
    let mutated = false;
    const repair = (row: Record<string, unknown>) => {
      const staffUuid = toStaffUuid(row.user_id ?? row.staff_id);
      if (!staffUuid) return;
      if (row.user_id !== undefined) row.user_id = staffUuid;
      if (row.staff_id !== undefined) row.staff_id = staffUuid;
      mutated = true;
    };
    repair(data);
    if (data.sale) repair(data.sale);
    if (data.purchase) repair(data.purchase);
    if (mutated) await syncDb.pendingMutations.put(mutation);
  }
}

async function migrateStaffRoles() {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const rows = (await db.staff.toArray()) as any[];
  const roleMap: Record<string, string> = {
    admin: 'owner',
    general_manager: 'manager',
    store_manager: 'manager',
    cashier: 'attendant',
    pharmacist: 'attendant',
  };
  const deactivatedIds = new Set([
    'a0000000-0000-0000-0000-000000000003',
    'a0000000-0000-0000-0000-000000000005',
    'a0000000-0000-0000-0000-000000000006',
  ]);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const changed: any[] = [];
  for (const r of rows) {
    const next = { ...r };
    if (roleMap[r.role] && roleMap[r.role] !== r.role) next.role = roleMap[r.role];
    if (deactivatedIds.has(r.id) && r.is_active) next.is_active = false;
    if (next.role !== r.role || next.is_active !== r.is_active) changed.push(next);
  }
  if (changed.length > 0) await db.staff.bulkPut(changed);
}

async function migrateProductCategories() {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const rows = (await db.products.toArray()) as any[];
  const catMap: Record<string, string> = {
    clothing: 'clothes',
    bags: 'hand_bags',
    accessories: 'clothes',
  };
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const changed: any[] = [];
  for (const r of rows) {
    if (catMap[r.category] && catMap[r.category] !== r.category) {
      changed.push({ ...r, category: catMap[r.category] });
    }
  }
  if (changed.length > 0) await db.products.bulkPut(changed);
}

// One-time staff roster fix: rename the two seeded cashiers to Yom and Achot
// and demote the (legacy) manager slot to cashier so PIN sign-in lands on the
// POS only. Only touches rows that still carry the legacy seed names so an
// intentional rename by the owner is never overwritten.
const STAFF_STANDARDIZE: Record<string, { first_name: string; last_name: string; role: string; email: string }> = {
  'a0000000-0000-0000-0000-000000000002': { first_name: 'Yom', last_name: '', role: 'attendant', email: 'yom@munuki-link-bar.online' },
  'a0000000-0000-0000-0000-000000000004': { first_name: 'Achot', last_name: '', role: 'attendant', email: 'achot@munuki-link-bar.online' },
};
const LEGACY_STAFF_NAMES = ['denis', 'sebit', 'emmanuel', 'morbe'];

async function migrateStaffNames() {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const rows = (await db.staff.toArray()) as any[];
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const changed: any[] = [];
  for (const r of rows) {
    const target = STAFF_STANDARDIZE[r.id];
    if (!target) continue;
    const current = `${r.first_name ?? ''} ${r.last_name ?? ''}`.toLowerCase();
    if (!LEGACY_STAFF_NAMES.some(n => current.includes(n))) continue;
    const next = { ...r, ...target };
    if (next.first_name !== r.first_name || next.last_name !== r.last_name || next.role !== r.role || next.email !== r.email) {
      changed.push(next);
    }
  }
  if (changed.length > 0) {
    await db.staff.bulkPut(changed);
  }
}

const DATA_MIGRATIONS_KEY = 'gp-data-migrations-v2';

export async function seedLocalData() {
  await migrateLegacyIds();

  // The remaining repairs scan whole tables (sales, expenses, staff, products,
  // outbox) and only ever need to run once per browser. Re-running them on
  // every page load made navigation slower as the database grew.
  const migrationsDone = typeof localStorage !== 'undefined' && localStorage.getItem(DATA_MIGRATIONS_KEY) === '1';
  if (!migrationsDone) {
    await repairAuthPrefixedIds();
    await migrateStaffRoles();
    await migrateStaffNames();
    await migrateProductCategories();
    try { localStorage.setItem(DATA_MIGRATIONS_KEY, '1'); } catch { /* ignore */ }
  }

  const productCount = await db.products.count();
  if (productCount > 0) return;

  await db.products.bulkAdd([
    { id: P1, name: 'Drape Maxi Dress', generic_name: '', category: 'clothes', sku: 'DRP-MAXI', unit_price: 285000, cost_price: 190000, currency: 'SSP' as Currency, quantity_in_stock: 12, reorder_level: 5, expiry_date: '2030-12-31', alert_days: 0, batch_number: '', manufacturer: 'Munuki link Bar Atelier', description: 'Flowing drape maxi dress in soft fabric', image_url: null, is_active: true, supplier_id: null, product_code: 'AK-001', barcode: null, created_at: new Date().toISOString(), updated_at: new Date().toISOString() },
    { id: P2, name: 'The Marina Tote', generic_name: '', category: 'hand_bags', sku: 'MAR-TOTE', unit_price: 520000, cost_price: 350000, currency: 'SSP' as Currency, quantity_in_stock: 8, reorder_level: 3, expiry_date: '2030-12-31', alert_days: 0, batch_number: '', manufacturer: 'Munuki link Bar Leatherworks', description: 'Structured leather tote — everyday essential', image_url: null, is_active: true, supplier_id: null, product_code: 'AK-002', barcode: null, created_at: new Date().toISOString(), updated_at: new Date().toISOString() },
    { id: P3, name: 'Ashe Brass Cuff', generic_name: '', category: 'jewellery', sku: 'ASH-CUFF', unit_price: 96000, cost_price: 60000, currency: 'SSP' as Currency, quantity_in_stock: 20, reorder_level: 8, expiry_date: '2030-12-31', alert_days: 0, batch_number: '', manufacturer: 'Munuki link Bar Jewellery', description: 'Hand-finished brass cuff', image_url: null, is_active: true, supplier_id: null, product_code: 'AK-003', barcode: null, created_at: new Date().toISOString(), updated_at: new Date().toISOString() },
    { id: P4, name: 'Linen Camp Shirt', generic_name: '', category: 'clothes', sku: 'LIN-CAMP', unit_price: 180000, cost_price: 120000, currency: 'SSP' as Currency, quantity_in_stock: 15, reorder_level: 6, expiry_date: '2030-12-31', alert_days: 0, batch_number: '', manufacturer: 'Munuki link Bar Atelier', description: 'Breathable linen camp collar shirt', image_url: null, is_active: true, supplier_id: null, product_code: 'AK-004', barcode: null, created_at: new Date().toISOString(), updated_at: new Date().toISOString() },
    { id: P5, name: 'Silk Scarf', generic_name: '', category: 'clothes', sku: 'SLK-SCRF', unit_price: 68000, cost_price: 40000, currency: 'SSP' as Currency, quantity_in_stock: 25, reorder_level: 10, expiry_date: '2030-12-31', alert_days: 0, batch_number: '', manufacturer: 'Munuki link Bar Atelier', description: 'Luxury silk scarf — rich print', image_url: null, is_active: true, supplier_id: null, product_code: 'AK-005', barcode: null, created_at: new Date().toISOString(), updated_at: new Date().toISOString() },
    { id: P6, name: 'Stone Drop Earrings', generic_name: '', category: 'jewellery', sku: 'STN-ERNG', unit_price: 84000, cost_price: 52000, currency: 'SSP' as Currency, quantity_in_stock: 18, reorder_level: 6, expiry_date: '2030-12-31', alert_days: 0, batch_number: '', manufacturer: 'Munuki link Bar Jewellery', description: 'Statement stone drop earrings', image_url: null, is_active: true, supplier_id: null, product_code: 'AK-006', barcode: null, created_at: new Date().toISOString(), updated_at: new Date().toISOString() },
    { id: P7, name: 'Woven Straw Tote', generic_name: '', category: 'hand_bags', sku: 'WVN-TOTE', unit_price: 240000, cost_price: 155000, currency: 'SSP' as Currency, quantity_in_stock: 10, reorder_level: 4, expiry_date: '2030-12-31', alert_days: 0, batch_number: '', manufacturer: 'Munuki link Bar Leatherworks', description: 'Boho woven straw tote bag', image_url: null, is_active: true, supplier_id: null, product_code: 'AK-007', barcode: null, created_at: new Date().toISOString(), updated_at: new Date().toISOString() },
    { id: P8, name: 'Layered Chain Necklace', generic_name: '', category: 'jewellery', sku: 'LYR-CHN', unit_price: 45.00, cost_price: 28.00, currency: 'USD' as Currency, quantity_in_stock: 14, reorder_level: 5, expiry_date: '2030-12-31', alert_days: 0, batch_number: '', manufacturer: 'Munuki link Bar Jewellery', description: 'Modern layered chain necklace', image_url: null, is_active: true, supplier_id: null, product_code: 'AK-008', barcode: null, created_at: new Date().toISOString(), updated_at: new Date().toISOString() },
  ]);

  await db.sales.bulkAdd([
    { id: S1, invoice_number: 'AK-260801-0001', customer_id: null, user_id: ADMIN_STAFF_ID, subtotal: 285000, discount: 5000, tax: 0, total: 280000, currency: 'SSP' as Currency, payment_method: 'cash', status: 'completed', notes: 'Amina Deng', created_at: '2026-08-18T10:00:00Z' },
    { id: S2, invoice_number: 'AK-260801-0002', customer_id: null, user_id: ADMIN_STAFF_ID, subtotal: 45.00, discount: 0, tax: 0, total: 45.00, currency: 'USD' as Currency, payment_method: 'cash', status: 'completed', notes: 'Peter Garang', created_at: '2026-08-18T11:30:00Z' },
    { id: S3, invoice_number: 'AK-260801-0003', customer_id: null, user_id: ADMIN_STAFF_ID, subtotal: 180000, discount: 5000, tax: 0, total: 175000, currency: 'SSP' as Currency, payment_method: 'transfer', status: 'completed', notes: 'Sarah Nyabol', created_at: '2026-08-17T09:00:00Z' },
    { id: S4, invoice_number: 'AK-260801-0004', customer_id: null, user_id: ADMIN_STAFF_ID, subtotal: 96000, discount: 0, tax: 0, total: 96000, currency: 'SSP' as Currency, payment_method: 'card', status: 'completed', notes: 'James Bol', created_at: '2026-08-17T14:00:00Z' },
    { id: S5, invoice_number: 'AK-260801-0005', customer_id: null, user_id: ADMIN_STAFF_ID, subtotal: 68.00, discount: 6.00, tax: 0, total: 62.00, currency: 'USD' as Currency, payment_method: 'cash', status: 'returned', notes: 'Grace Akello', created_at: '2026-08-16T16:00:00Z' },
    { id: S6, invoice_number: 'AK-260801-0006', customer_id: null, user_id: ADMIN_STAFF_ID, subtotal: 520000, discount: 0, tax: 0, total: 520000, currency: 'SSP' as Currency, payment_method: 'credit', status: 'completed', notes: 'David Malual', created_at: '2026-08-16T08:00:00Z' },
  ]);

  await db.purchases.bulkAdd([
    { id: PU1, invoice_number: 'AK-PO-260801-0001', supplier_id: SUP1, user_id: ADMIN_STAFF_ID, subtotal: 1425000, tax: 0, total: 1425000, currency: 'SSP' as Currency, status: 'received', notes: null, created_at: '2026-08-01T10:00:00Z' },
    { id: PU2, invoice_number: 'AK-PO-260801-0002', supplier_id: SUP3, user_id: ADMIN_STAFF_ID, subtotal: 125.00, tax: 0, total: 125.00, currency: 'USD' as Currency, status: 'received', notes: null, created_at: '2026-08-05T10:00:00Z' },
    { id: PU3, invoice_number: 'AK-PO-260801-0003', supplier_id: SUP2, user_id: ADMIN_STAFF_ID, subtotal: 780000, tax: 0, total: 780000, currency: 'SSP' as Currency, status: 'ordered', notes: null, created_at: '2026-08-10T10:00:00Z' },
    { id: PU4, invoice_number: 'AK-PO-260801-0004', supplier_id: SUP4, user_id: ADMIN_STAFF_ID, subtotal: 2200000, tax: 0, total: 2200000, currency: 'SSP' as Currency, status: 'received', notes: null, created_at: '2026-08-12T10:00:00Z' },
    { id: PU5, invoice_number: 'AK-PO-260801-0005', supplier_id: SUP5, user_id: ADMIN_STAFF_ID, subtotal: 55.00, tax: 0, total: 55.00, currency: 'USD' as Currency, status: 'cancelled', notes: null, created_at: '2026-08-14T10:00:00Z' },
  ]);

  await db.suppliers.bulkAdd([
    { id: SUP1, name: 'Munuki link Bar Atelier', contact_person: 'John Bul', phone: '+211912345678', email: 'atelier@munuki-link-bar.online', address: 'Munuki Suk Libya', city: 'Juba', notes: 'In-house clothing line', is_active: true, created_at: new Date().toISOString() },
    { id: SUP2, name: 'Juba Textiles & Fabrics', contact_person: 'Peter Gatluak', phone: '+211923456789', email: 'sales@jubatextiles.ss', address: 'Custom Market', city: 'Juba', notes: 'Fabric & tailor supplies', is_active: true, created_at: new Date().toISOString() },
    { id: SUP3, name: 'Kampala Fashion House', contact_person: 'Mary Nyaluak', phone: '+256772345678', email: 'orders@kampalafashion.ug', address: 'Kampala Road', city: 'Kampala', notes: 'Imported ready-to-wear', is_active: true, created_at: new Date().toISOString() },
    { id: SUP4, name: 'Nimule Imports Ltd', contact_person: 'David Mawien', phone: '+211945678901', email: 'info@nimuleimports.ss', address: 'Nimule Border', city: 'Nimule', notes: 'Cross-border goods', is_active: true, created_at: new Date().toISOString() },
    { id: SUP5, name: 'Diaspora Goods & More', contact_person: 'Grace Akello', phone: '+211956789012', email: 'orders@diasporagoods.ss', address: 'Konyokonyo Market', city: 'Juba', notes: 'Bags & accessories', is_active: true, created_at: new Date().toISOString() },
  ]);

  await db.expenses.bulkAdd([
    { id: E1, category: 'rent', description: 'Monthly shop rent - August', amount: 2500000, currency: 'SSP' as Currency, date: '2026-08-01', user_id: ADMIN_STAFF_ID, receipt_url: null, created_at: new Date().toISOString() },
    { id: E2, category: 'utilities', description: 'Electricity bill (JEDCO)', amount: 350000, currency: 'SSP' as Currency, date: '2026-08-05', user_id: ADMIN_STAFF_ID, receipt_url: null, created_at: new Date().toISOString() },
    { id: E3, category: 'utilities', description: 'Zain internet subscription', amount: 150000, currency: 'SSP' as Currency, date: '2026-08-05', user_id: ADMIN_STAFF_ID, receipt_url: null, created_at: new Date().toISOString() },
    { id: E4, category: 'supplies', description: 'Receipt printer paper rolls', amount: 45000, currency: 'SSP' as Currency, date: '2026-08-10', user_id: ADMIN_STAFF_ID, receipt_url: null, created_at: new Date().toISOString() },
    { id: E5, category: 'transport', description: 'Delivery to Malakal customer', amount: 15.00, currency: 'USD' as Currency, date: '2026-08-12', user_id: ADMIN_STAFF_ID, receipt_url: null, created_at: new Date().toISOString() },
    { id: E6, category: 'maintenance', description: 'Generator fuel', amount: 200000, currency: 'SSP' as Currency, date: '2026-08-14', user_id: ADMIN_STAFF_ID, receipt_url: null, created_at: new Date().toISOString() },
  ]);

  await db.staff.bulkAdd([
    { id: 'a0000000-0000-0000-0000-000000000001', first_name: 'Admin', last_name: '', role: 'owner', phone: '', email: '', hire_date: '2026-01-01', salary: 0, is_active: true, created_at: new Date().toISOString() },
    { id: 'a0000000-0000-0000-0000-000000000002', first_name: 'Yom', last_name: '', role: 'attendant', phone: '+211915747474', email: 'yom@munuki-link-bar.online', hire_date: '2024-03-20', salary: 300000, is_active: true, created_at: new Date().toISOString() },
    { id: 'a0000000-0000-0000-0000-000000000004', first_name: 'Achot', last_name: '', role: 'attendant', phone: '+211929420661', email: 'achot@munuki-link-bar.online', hire_date: '2025-01-05', salary: 200000, is_active: true, created_at: new Date().toISOString() },
  ]);

  await db.payroll.bulkAdd([
    { id: '60000000-0000-4000-8000-000000000001', staff_id: 'a0000000-0000-0000-0000-000000000001', period_start: '2026-08-01', period_end: '2026-08-15', base_salary: 225000, allowances: 50000, deductions: 25000, net_pay: 250000, status: 'paid', paid_at: '2026-08-16', created_at: new Date().toISOString() },
    { id: '60000000-0000-4000-8000-000000000002', staff_id: 'a0000000-0000-0000-0000-000000000002', period_start: '2026-08-01', period_end: '2026-08-15', base_salary: 175000, allowances: 30000, deductions: 15000, net_pay: 190000, status: 'paid', paid_at: '2026-08-16', created_at: new Date().toISOString() },
    { id: '60000000-0000-4000-8000-000000000003', staff_id: 'a0000000-0000-0000-0000-000000000004', period_start: '2026-08-01', period_end: '2026-08-15', base_salary: 100000, allowances: 15000, deductions: 10000, net_pay: 105000, status: 'pending', paid_at: null, created_at: new Date().toISOString() },
  ]);

  await db.customers.bulkAdd([
    { id: C1, name: 'Amina Deng', phone: '+211920111111', email: null, address: null, date_of_birth: null, created_at: new Date().toISOString() },
    { id: C2, name: 'Peter Garang', phone: '+211920222222', email: null, address: null, date_of_birth: null, created_at: new Date().toISOString() },
    { id: C3, name: 'Sarah Nyabol', phone: '+211920333333', email: null, address: null, date_of_birth: null, created_at: new Date().toISOString() },
    { id: C4, name: 'James Bol', phone: '+211920444444', email: null, address: null, date_of_birth: null, created_at: new Date().toISOString() },
    { id: C5, name: 'Grace Akello', phone: '+211920555555', email: null, address: null, date_of_birth: null, created_at: new Date().toISOString() },
    { id: C6, name: 'David Malual', phone: '+211920666666', email: null, address: null, date_of_birth: null, created_at: new Date().toISOString() },
  ]);

  // The seed rows above are written straight to IndexedDB, after the v6
  // upgrade that adds branches, so they land without one and are invisible to
  // the branch-scoped reads (`where('branch').equals(...)`). Tag them here so a
  // fresh install shows its demo catalogue instead of an empty POS.
  const seedStores = [db.products, db.sales, db.purchases, db.suppliers, db.expenses, db.staff, db.payroll, db.customers] as unknown as Table<{ branch?: string }, string>[];
  for (const store of seedStores) {
    await store.toCollection().modify((row) => {
      if (!row.branch) row.branch = 'munuki';
    });
  }
}

