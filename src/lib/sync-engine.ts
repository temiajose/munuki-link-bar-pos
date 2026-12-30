import { supabase } from '@/lib/supabase';
import { db } from '@/lib/db';
import { reconcileProducts } from '@/lib/reconcile';
import { syncSettings } from '@/lib/settings-sync';
import { normalizeProductVariants } from '@/lib/variants';
import type { Product } from '@/types/database';

export interface SyncResult {
  pushed: number;
  pulled: number;
  error: string | null;
  online: boolean;
  /** Mutations the server rejected this cycle, with the reason it gave. */
  failures: PushFailure[];
}

export interface PushFailure {
  table: string;
  recordId: string;
  error: string;
}

type TableName =
  | 'products' | 'suppliers' | 'customers' | 'sales' | 'sale_items'
  | 'purchases' | 'purchase_items' | 'expenses' | 'staff' | 'payroll' | 'budgets' | 'auditLogs' | 'dailyCloses';

interface PullConfig {
  table: TableName;
  remoteName: string;
  /**
   * The IndexedDB store this table lands in. Differs from `table` for the line
   * item tables, which are `sale_items` in Postgres but `saleItems` in Dexie.
   * Left unset the store name is taken from `table`.
   */
  localTable?: string;
  tsColumn: 'updated_at' | 'created_at' | null;
  numeric: string[];
  defaults?: Record<string, unknown>;
}

const PULL_CONFIG: Record<TableName, PullConfig> = {
  products: {
    table: 'products', remoteName: 'products', tsColumn: 'updated_at',
    numeric: ['unit_price', 'cost_price', 'quantity_in_stock', 'reorder_level', 'alert_days'],
    defaults: { currency: 'SSP', alert_days: 30, branch: 'munuki' },
  },
  suppliers: {
    table: 'suppliers', remoteName: 'suppliers', tsColumn: 'created_at', numeric: [],
    defaults: { branch: 'munuki' },
  },
  customers: {
    table: 'customers', remoteName: 'customers', tsColumn: 'created_at', numeric: [],
    defaults: { branch: 'munuki' },
  },
  sales: {
    table: 'sales', remoteName: 'sales', tsColumn: 'created_at',
    numeric: ['subtotal', 'discount', 'tax', 'total', 'amount_paid', 'change_due'],
    defaults: { currency: 'SSP', branch: 'munuki' },
  },
  purchases: {
    table: 'purchases', remoteName: 'purchases', tsColumn: 'created_at',
    numeric: ['subtotal', 'tax', 'total'],
    defaults: { currency: 'SSP', branch: 'munuki' },
  },
  expenses: {
    table: 'expenses', remoteName: 'expenses', tsColumn: 'created_at',
    numeric: ['amount'],
    defaults: { currency: 'SSP', branch: 'munuki' },
  },
  staff: {
    // The staff table has no `updated_at` column, only `created_at`. Ordering
    // by `updated_at` made every staff pull fail with 42703, and the error was
    // swallowed below, so staff never actually synced from the server.
    table: 'staff', remoteName: 'staff', tsColumn: 'created_at', numeric: ['salary'],
    defaults: { branch: 'munuki' },
  },
  payroll: {
    table: 'payroll', remoteName: 'payroll', tsColumn: 'created_at',
    numeric: ['base_salary', 'allowances', 'deductions', 'net_pay'],
    defaults: { branch: 'munuki' },
  },
  budgets: {
    table: 'budgets', remoteName: 'budgets', tsColumn: 'created_at',
    numeric: ['amount', 'spent'],
    defaults: { currency: 'SSP', branch: 'munuki' },
  },
  auditLogs: {
    table: 'auditLogs', remoteName: 'audit_logs', tsColumn: 'created_at', numeric: [],
    defaults: { branch: 'munuki' },
  },
  dailyCloses: {
    table: 'dailyCloses', remoteName: 'daily_closes', tsColumn: 'created_at',
    numeric: [
      'sales_total_ssp', 'sales_total_usd', 'cash_ssp', 'cash_usd', 'transfer_ssp', 'transfer_usd',
      'card_ssp', 'card_usd', 'credit_ssp', 'credit_usd',
      'expenses_total_ssp', 'expenses_total_usd', 'purchases_total_ssp', 'purchases_total_usd',
      'invoice_count', 'opening_float_ssp', 'opening_float_usd', 'expected_cash_ssp', 'expected_cash_usd',
      'counted_cash_ssp', 'counted_cash_usd', 'variance_ssp', 'variance_usd',
    ],
    defaults: { branch: 'munuki' },
  },
  sale_items: {
    table: 'sale_items', remoteName: 'sale_items', localTable: 'saleItems', tsColumn: 'created_at',
    numeric: ['quantity', 'unit_price', 'discount', 'total'],
    defaults: { branch: 'munuki' },
  },
  purchase_items: {
    table: 'purchase_items', remoteName: 'purchase_items', localTable: 'purchaseItems', tsColumn: 'created_at',
    numeric: ['quantity', 'unit_cost', 'total'],
    defaults: { branch: 'munuki' },
  },
};

function normalizeRow(config: PullConfig, row: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = { ...config.defaults };
  for (const [key, value] of Object.entries(row)) {
    if (value === null) {
      out[key] = null;
    } else if (config.numeric.includes(key)) {
      out[key] = typeof value === 'string' ? Number(value) : value;
    } else {
      out[key] = value;
    }
  }
  return out;
}

function errorMessage(error: unknown): string {
  if (error && typeof error === 'object' && 'message' in error) {
    return String((error as { message: unknown }).message);
  }
  return String(error);
}

export async function checkConnection(): Promise<boolean> {
  if (typeof navigator !== 'undefined' && !navigator.onLine) return false;
  try {
    const { error } = await supabase.from('products').select('id').limit(1);
    return !error;
  } catch {
    return false;
  }
}

// Postgres names that differ from their IndexedDB store.
const LOCAL_TABLE: Record<string, string> = {
  daily_closes: 'dailyCloses',
  sale_items: 'saleItems',
  purchase_items: 'purchaseItems',
};


const PULL_PAGE_SIZE = 1000;
const PULL_MAX_PAGES = 200;

/**
 * Watermark key for the per-table "last pulled" timestamps. Read on every poll,
 * so it lives in localStorage rather than IndexedDB to keep the hot path cheap.
 */
const PULL_WATERMARK_KEY = 'munuki-link-bar-pos:pull-watermarks';

/**
 * How far back to rewind each watermark. Rows written in the same instant the
 * previous pull finished are given a second chance on the next one, because a
 * strictly-greater-than filter can otherwise skip a row that shares a
 * timestamp with the boundary. Re-pulling a row is harmless: every write path
 * is an idempotent upsert keyed on id.
 */
const PULL_OVERLAP_MS = 10_000;

type PullWatermarks = Partial<Record<string, string>>;

function readWatermarks(): PullWatermarks {
  try {
    const raw = localStorage.getItem(PULL_WATERMARK_KEY);
    return raw ? (JSON.parse(raw) as PullWatermarks) : {};
  } catch {
    // A corrupt or unreadable watermark just means one full pull to re-baseline.
    return {};
  }
}

function writeWatermarks(marks: PullWatermarks): void {
  try {
    localStorage.setItem(PULL_WATERMARK_KEY, JSON.stringify(marks));
  } catch {
    // Storage full or blocked: the sync still works, it just re-baselines next launch.
  }
}

/** ISO timestamp for the per-table watermark, rewound to absorb the overlap. */
function watermarkFor(now: number): string {
  return new Date(now - PULL_OVERLAP_MS).toISOString();
}

interface PullPage {
  data: Record<string, unknown>[] | null;
  /** PostgREST puts the SQLSTATE in `code`, which the 42703 fallback below needs. */
  error: { message: string; code?: string } | null;
}

async function fetchAllPages(
  remoteName: string,
  orderColumn: string | null,
  sinceValue?: string,
  select = '*',
): Promise<PullPage> {
  const run = async (column: string | null, since?: string): Promise<PullPage> => {
    const rows: Record<string, unknown>[] = [];
    for (let page = 0; page < PULL_MAX_PAGES; page += 1) {
      const from = page * PULL_PAGE_SIZE;
      const to = from + PULL_PAGE_SIZE - 1;
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      let query = (supabase.from(remoteName) as any).select(select);
      // Only ask for rows touched since the last successful pull. Without this
      // the poll re-downloads every table in full on every tick, which is what
      // burned through the project's egress quota.
      if (column && since) query = query.gt(column, since);
      if (column) query = query.order(column, { ascending: true });
      // Tie-break on the primary key. Rows sharing a timestamp have no
      // guaranteed order otherwise, so a page boundary falling between them
      // could return one twice and skip another.
      query = query.order('id', { ascending: true });
      const { data, error } = (await query.range(from, to)) as PullPage;
      if (error) return { data: null, error };
      if (!data || data.length === 0) return { data: rows, error: null };
      rows.push(...data);
      // A short page means the table is exhausted.
      if (data.length < PULL_PAGE_SIZE) return { data: rows, error: null };
    }
    return { data: rows, error: null };
  };

  const first = await run(orderColumn, sinceValue);
  // 42703 = undefined_column. The line-item tables only gained created_at in
  // supabase/sale-items-created-at.sql, so a build that reaches a database
  // where that migration has not run yet still has to sync: drop the column
  // from the query and read the table in full instead of failing every 30s.
  if (first.error && first.error.code === '42703') {
    return run(null);
  }
  return first;
}

export async function pullFromSupabase(): Promise<number> {
  const pendingRecordIds = new Set<string>();
  let pulled = 0;

  // Sales and their line items are insert-only from remote: we pull NEW
  // sales made on other devices so all reports are complete, but we never
  // overwrite a local sale that was created on this device.
  const INSERT_ONLY = new Set(['sales', 'sale_items', 'purchases', 'purchase_items', 'auditLogs']);

  const watermarks = readWatermarks();
  const nextWatermarks: PullWatermarks = { ...watermarks };

  for (const config of Object.values(PULL_CONFIG)) {
    try {
      const since = config.tsColumn ? watermarks[config.remoteName] : undefined;
      // Stamp the watermark from *before* the request goes out: a row written
      // while this pull is in flight then has a timestamp the next pull picks up.
      const pullStartedAt = Date.now();

      const { data, error } = await fetchAllPages(config.remoteName, config.tsColumn, since);
      // The watermark advances only after this table has been read *and* written
      // back to IndexedDB successfully. It used to be stamped before `error` was
      // checked, so one failed page advanced past every row on it and those rows
      // were never asked for again — a sale recorded on another till during a
      // blip simply never arrived on this one.
      if (error) continue;
      if (!data) continue;

      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const store = (db as any)[config.localTable ?? config.table];
      if (!store) continue;

      const toUpsert: Record<string, unknown>[] = [];
      const isInsertOnly = INSERT_ONLY.has(config.table);
      // Only insert-only tables need to know what already exists locally, and
      // even then only for the ids in this page. Reading the whole store on
      // every poll was the expensive part of a pull on a large database.
      let localMap: Map<string, Record<string, unknown>> | null = null;
      if (isInsertOnly) {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const ids = (data as any[]).map((r) => r.id).filter(Boolean);
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const rows = (await store.bulkGet(ids)) as any[];
        localMap = new Map(rows.filter(Boolean).map((r) => [r.id, r]));
      }

      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      for (const raw of data as any[]) {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const id = raw.id as any;
        if (!id || pendingRecordIds.has(id)) continue;

        const row = normalizeRow(config, raw);
        // Variants arrive as raw JSONB. Rows created before sizes existed have
        // no `size`/`cost_price`, so fill them in before they hit IndexedDB.
        if (config.table === 'products' && Array.isArray(row.variants)) {
          row.variants = normalizeProductVariants(row as unknown as Product);
        }
        if (isInsertOnly) {
          // Sales / sale_items / purchases / purchase_items: pull only NEW
          // records that don't exist locally yet; never overwrite existing.
          if (!localMap?.has(id)) {
            toUpsert.push(row);
          }
        } else {
          // Everything else (products, staff, expenses, etc.): remote always
          // wins — the server data is the single source of truth.
          toUpsert.push(row);
        }
      }

      if (toUpsert.length > 0) {
        await store.bulkPut(toUpsert);
        pulled += toUpsert.length;
      }
      if (config.tsColumn) nextWatermarks[config.remoteName] = watermarkFor(pullStartedAt);
    } catch {
      continue;
    }
  }
  writeWatermarks(nextWatermarks);
  return pulled;
}

export async function runSync(): Promise<SyncResult> {
  const online = await checkConnection();
  if (!online) {
    return { pushed: 0, pulled: 0, error: 'No internet connection.', online: false, failures: [] };
  }

  let pulled = 0;
  let error: string | null = null;

  try {
    pulled = await pullFromSupabase();
  } catch (e) {
    error = `Refresh failed: ${errorMessage(e)}`;
  }

  try {
    const reconcileError = await reconcileProducts();
    if (reconcileError && !error) error = `Reconcile failed: ${reconcileError}`;
  } catch (e) {
    const recError = `Reconcile failed: ${errorMessage(e)}`;
    error = error ? `${error}; ${recError}` : recError;
  }

  try {
    const settingsError = await syncSettings();
    if (settingsError && !error) error = `Settings sync failed: ${settingsError}`;
  } catch (e) {
    const setError = `Settings sync failed: ${errorMessage(e)}`;
    error = error ? `${error}; ${setError}` : setError;
  }

  return { pushed: 0, pulled, error, online: true, failures: [] };
}