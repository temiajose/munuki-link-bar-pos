/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * Neon-backed shim that preserves the small Supabase-like surface used by the app.
 * The actual database is Neon Postgres, accessed via /api/db.
 */

type Filter = { type: 'eq' | 'gt'; column: string; value: unknown };

type Result<T = any> = { data: T | null; error: { message: string; code?: string } | null; status?: number };

async function callDb(body: Record<string, unknown>, signal?: AbortSignal): Promise<Result> {
  try {
    const res = await fetch('/api/db', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
      signal,
    });
    const json = await res.json().catch(() => ({ data: null, error: { message: `HTTP ${res.status}` } }));
    if (!res.ok) {
      return {
        data: json?.data ?? null,
        error: json?.error || { message: `HTTP ${res.status}` },
        status: res.status,
      };
    }
    return { data: json?.data ?? null, error: json?.error ?? null, status: res.status };
  } catch (e: any) {
    if (e?.name === 'AbortError') throw e;
    return { data: null, error: { message: e?.message || String(e) }, status: 0 };
  }
}

class QueryBuilder {
  private table: string;
  private op: 'select' | 'update' | 'delete' | 'upsert' | 'insert';
  private _select = '*';
  private _filters: Filter[] = [];
  private _order: { column: string; ascending: boolean } | null = null;
  private _limit: number | null = null;
  private _range: { from: number; to: number } | null = null;
  private _data: any = undefined;
  private _onConflict: string | undefined;
  private _maybeSingle = false;
  private _single = false;
  private _signal: AbortSignal | undefined;

  constructor(table: string, op: 'select' | 'update' | 'delete' | 'upsert' | 'insert', data?: any) {
    this.table = table;
    this.op = op;
    this._data = data;
  }

  select(cols = '*') {
    this._select = cols;
    // For upsert/update/delete in supabase-js, .select() means return rows - we always return rows.
    return this;
  }
  eq(column: string, value: unknown) { this._filters.push({ type: 'eq', column, value }); return this; }
  gt(column: string, value: unknown) { this._filters.push({ type: 'gt', column, value }); return this; }
  order(column: string, opts?: { ascending?: boolean }) { this._order = { column, ascending: opts?.ascending !== false }; return this; }
  limit(n: number) { this._limit = n; return this; }
  range(from: number, to: number) { this._range = { from, to }; return this; }
  maybeSingle() { this._maybeSingle = true; return this; }
  single() { this._single = true; return this; }
  abortSignal(signal: AbortSignal) { this._signal = signal; return this; }

  then<TResult1 = Result, TResult2 = never>(
    onfulfilled?: ((value: Result) => TResult1 | PromiseLike<TResult1>) | null,
    onrejected?: ((reason: any) => TResult2 | PromiseLike<TResult2>) | null,
  ): Promise<TResult1 | TResult2> {
    return this.exec().then(onfulfilled as any, onrejected as any);
  }

  private async exec(): Promise<Result> {
    const body: Record<string, unknown> = {
      op: this.op,
      table: this.table,
      filters: this._filters,
    };
    if (this.op === 'select') {
      body.select = this._select;
      if (this._order) body.order = this._order;
      if (this._limit != null) body.limit = this._limit;
      if (this._range) body.range = this._range;
      if (this._maybeSingle) body.maybeSingle = true;
      if (this._single) body.single = true;
    } else if (this.op === 'upsert') {
      body.data = this._data;
      body.onConflict = this._onConflict || 'id';
      body.select = this._select;
    } else if (this.op === 'insert') {
      body.data = this._data;
    } else if (this.op === 'update') {
      body.data = this._data;
    } else if (this.op === 'delete') {
      // no data
    }
    return callDb(body, this._signal);
  }
}

class UpsertBuilder extends QueryBuilder {
  constructor(table: string, data: any, opts?: { onConflict?: string }) {
    super(table, 'upsert', data);
    (this as any)._onConflict = opts?.onConflict || 'id';
  }
}

function from(table: string) {
  return {
    select: (cols = '*') => new QueryBuilder(table, 'select').select(cols),
    upsert: (data: any, opts?: { onConflict?: string }) => new UpsertBuilder(table, data, opts),
    insert: (data: any) => new QueryBuilder(table, 'insert', data),
    update: (data: any) => new QueryBuilder(table, 'update', data),
    delete: () => new QueryBuilder(table, 'delete'),
  };
}

// No-op realtime channel (polling/sync handles freshness).
function channel(_name: string) {
  const ch = {
    on() { return ch; },
    subscribe() { return ch; },
  };
  return ch;
}
async function removeChannel(_ch: any) { return; }

export const supabase: any = { from, channel, removeChannel };

export function getSupabaseAdmin() {
  return supabase;
}
