import type { NextRequest } from 'next/server';
import { getSql, ensureSchema } from '@/lib/neon';
import { fail, json, serverError } from '@/lib/server/http';
import { getSession, isManager, type Session } from '@/lib/server/session';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

type Op = 'select' | 'upsert' | 'insert' | 'update' | 'delete';
type Rule = Partial<Record<Op, 'all' | 'manager' | 'owner'>>;

/**
 * What each role may do through this route. Anything not listed is refused.
 * Sales, their lines, credit and stock movements are read-only here: money and
 * stock change together in /api/sales and /api/stock, or not at all. Sign-in
 * details are not reachable from here for anyone.
 */
const RULES: Record<string, Rule> = {
  products: { select: 'all', upsert: 'manager', update: 'manager', delete: 'manager' },
  suppliers: { select: 'manager', upsert: 'manager', update: 'manager', delete: 'manager' },
  customers: { select: 'all', upsert: 'all', update: 'manager', delete: 'manager' },
  sales: { select: 'all' },
  sale_items: { select: 'all' },
  credit_payments: { select: 'all' },
  stock_movements: { select: 'manager' },
  purchases: { select: 'all', delete: 'owner' },
  purchase_items: { select: 'manager' },
  expenses: { select: 'all', upsert: 'all', update: 'manager', delete: 'all' },
  staff: { select: 'all', upsert: 'manager', update: 'manager', delete: 'owner' },
  payroll: { select: 'manager', upsert: 'manager', update: 'manager', delete: 'owner' },
  budgets: { select: 'manager', upsert: 'manager', update: 'manager', delete: 'manager' },
  audit_logs: { select: 'owner', upsert: 'all' },
  daily_closes: { select: 'all', upsert: 'all', update: 'all', delete: 'owner' },
  settings: { select: 'all', upsert: 'manager' },
};

const JSON_COLUMNS = new Set(['variants', 'old_values', 'new_values', 'value']);

/** The driver writes a JS array as a Postgres array, which JSONB refuses. */
function param(column: string, value: unknown): unknown {
  if (value === undefined) return null;
  return JSON_COLUMNS.has(column) && value !== null ? JSON.stringify(value) : value;
}

function allowed(s: Session, table: string, op: Op): boolean {
  const need = RULES[table]?.[op];
  if (!need) return false;
  return need === 'all' || (need === 'manager' ? isManager(s) : s.role === 'owner');
}

/** Cost prices, pay and contact details are not for the till. */
function redact(s: Session, table: string, rows: Record<string, unknown>[]): Record<string, unknown>[] {
  if (isManager(s)) return rows;
  if (table === 'staff') return rows.map(({ id, first_name, last_name, role, is_active, branch }) => ({ id, first_name, last_name, role, is_active, branch }));
  if (table === 'products') {
    return rows.map((r) => ({
      ...r,
      ...('cost_price' in r ? { cost_price: 0 } : {}),
      ...(Array.isArray(r.variants) ? { variants: r.variants.map((v: Record<string, unknown>) => ({ ...v, cost_price: 0 })) } : {}),
    }));
  }
  return rows;
}

function okName(name: unknown): name is string {
  return typeof name === 'string' && /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(name);
}

const err = (message: string) => fail(message, 422);

function num(v: unknown): number {
  const n = typeof v === 'number' ? v : Number(v);
  return Number.isFinite(n) ? n : 0;
}

export async function POST(req: NextRequest) {
  try {
    await ensureSchema();
    const body = await req.json();
    const { op, table } = body as { op: Op; table: string };
    const s = await getSession(req);
    if (!s) return fail('Sign in again to continue.', 401, 'NO_SESSION');
    if (!Object.hasOwn(RULES, table) || !allowed(s, table, op)) {
      return fail('Your role does not allow this.', 403, 'FORBIDDEN');
    }

    const input = (Array.isArray(body.data) ? body.data : body.data ? [body.data] : []) as Record<string, unknown>[];
    if (table === 'audit_logs') {
      for (const row of input) Object.assign(row, { staff_id: s.staff_id, staff_name: s.name, staff_role: s.role });
    }
    // Stamped here so a till with a wrong clock cannot hide a change.
    if (table === 'products' && (op === 'upsert' || op === 'update')) {
      for (const row of input) row.updated_at = new Date().toISOString();
    }
    // Only the owner can create an owner, promote to one, or edit one.
    if (table === 'staff' && op !== 'select' && s.role !== 'owner') {
      const ids = [...input.map((r) => r.id), ...(body.filters || []).map((f: { value: unknown }) => f.value)].filter(Boolean).map(String);
      const hit = await getSql().query(`SELECT 1 FROM staff WHERE role::text = 'owner' AND id::text = ANY($1::text[])`, [ids]) as unknown[];
      if (hit.length || input.some((r) => r.role === 'owner')) return fail('Only the owner can change the owner.', 403, 'FORBIDDEN');
    }
    // The till may correct its own entries but not someone else's.
    if (table === 'expenses' && !isManager(s)) {
      for (const row of input) row.user_id = s.staff_id;
      const ids = [...input.map((r) => r.id), ...(body.filters || []).map((f: { value: unknown }) => f.value)].filter(Boolean).map(String);
      const other = await getSql().query(`SELECT 1 FROM expenses WHERE id::text = ANY($1::text[]) AND user_id <> $2`, [ids, s.staff_id]) as unknown[];
      if (other.length) return fail('Only the person who recorded this expense or a manager can change it.', 403, 'FORBIDDEN');
    }

    const sql = getSql();

    if (op === 'select') {
      const select = typeof body.select === 'string' && body.select.trim() ? body.select.trim() : '*';
      // allow "col1,col2" or "*"
      const cols = select === '*' ? '*' : select.split(',').map((s: string) => s.trim()).filter(Boolean);
      if (cols !== '*') {
        for (const c of cols) if (!okName(c)) return err(`Bad column: ${c}`);
      }
      const colSql = cols === '*' ? '*' : (cols as string[]).map((c) => `"${c}"`).join(', ');

      const filters: { type: string; column: string; value: unknown }[] = Array.isArray(body.filters) ? body.filters : [];
      const where: string[] = [];
      const params: unknown[] = [];
      for (const f of filters) {
        if (!okName(f.column)) return err(`Bad filter column: ${f.column}`);
        if (f.type === 'eq') {
          params.push(f.value);
          where.push(`"${f.column}" = $${params.length}`);
        } else if (f.type === 'gt') {
          params.push(f.value);
          where.push(`"${f.column}" > $${params.length}`);
        } else {
          return err(`Unsupported filter: ${f.type}`);
        }
      }

      let q = `SELECT ${colSql} FROM "${table}"`;
      if (where.length) q += ` WHERE ${where.join(' AND ')}`;

      if (body.order && okName(body.order.column)) {
        q += ` ORDER BY "${body.order.column}" ${body.order.ascending === false ? 'DESC' : 'ASC'}`;
      }

      if (body.range && Number.isFinite(body.range.from) && Number.isFinite(body.range.to)) {
        const from = Math.max(0, num(body.range.from));
        const to = Math.max(from, num(body.range.to));
        const limit = to - from + 1;
        params.push(limit); q += ` LIMIT $${params.length}`;
        params.push(from); q += ` OFFSET $${params.length}`;
      } else if (body.limit != null) {
        params.push(Math.max(0, num(body.limit)));
        q += ` LIMIT $${params.length}`;
      }

      const rows = redact(s, table, (await sql.query(q, params)) as Record<string, unknown>[]);

      if (body.maybeSingle) {
        return json({ data: rows[0] ?? null, error: null });
      }
      if (body.single) {
        if (rows.length !== 1) return fail('Not found', 404, 'PGRST116');
        return json({ data: rows[0], error: null });
      }
      return json({ data: rows, error: null });
    }

    if (op === 'upsert') {
      const rowsInput = Array.isArray(body.data) ? body.data : [body.data];
      if (rowsInput.length === 0) return json({ data: [], error: null });
      const onConflict = typeof body.onConflict === 'string' && okName(body.onConflict) ? body.onConflict : 'id';
      const cols = Object.keys(rowsInput[0] || {});
      if (cols.length === 0) return err('No columns');
      for (const c of cols) if (!okName(c)) return err(`Bad column: ${c}`);

      const out: unknown[] = [];
      for (const row of rowsInput) {
        const values = cols.map((c) => param(c, (row as any)[c]));
        const params = values.slice();
        const placeholders = cols.map((_, i) => `$${i + 1}`);
        const updateCols = cols.filter((c) => c !== onConflict);
        const updateSql = updateCols.length
          ? `DO UPDATE SET ${updateCols.map((c) => `"${c}" = EXCLUDED."${c}"`).join(', ')}`
          : `DO NOTHING`;
        const q = `INSERT INTO "${table}" (${cols.map((c) => `"${c}"`).join(', ')}) VALUES (${placeholders.join(', ')}) ON CONFLICT ("${onConflict}") ${updateSql} RETURNING *`;
        const res = (await sql.query(q, params)) as any[];
        out.push(res[0] ?? null);
      }
      return json({ data: Array.isArray(body.data) ? out : out[0], error: null });
    }

    if (op === 'insert') {
      const row = body.data || {};
      const cols = Object.keys(row);
      if (cols.length === 0) return err('No columns');
      for (const c of cols) if (!okName(c)) return err(`Bad column: ${c}`);
      const params = cols.map((c) => param(c, (row as any)[c]));
      const placeholders = cols.map((_, i) => `$${i + 1}`);
      const q = `INSERT INTO "${table}" (${cols.map((c) => `"${c}"`).join(', ')}) VALUES (${placeholders.join(', ')}) RETURNING *`;
      const res = (await sql.query(q, params)) as any[];
      return json({ data: res[0] ?? null, error: null });
    }

    if (op === 'update') {
      const filters: { type: string; column: string; value: unknown }[] = Array.isArray(body.filters) ? body.filters : [];
      const changes = body.data || {};
      const cols = Object.keys(changes);
      if (cols.length === 0) return err('No changes');
      for (const c of cols) if (!okName(c)) return err(`Bad column: ${c}`);
      const params: unknown[] = [];
      const sets = cols.map((c) => { params.push(param(c, (changes as any)[c])); return `"${c}" = $${params.length}`; });
      const where: string[] = [];
      for (const f of filters) {
        if (!okName(f.column)) return err(`Bad filter column: ${f.column}`);
        if (f.type === 'eq') { params.push(f.value); where.push(`"${f.column}" = $${params.length}`); }
        else return err(`Unsupported filter: ${f.type}`);
      }
      if (!where.length) return err('Update requires a filter');
      const q = `UPDATE "${table}" SET ${sets.join(', ')} WHERE ${where.join(' AND ')} RETURNING *`;
      const res = (await sql.query(q, params)) as any[];
      return json({ data: res, error: null });
    }

    if (op === 'delete') {
      const filters: { type: string; column: string; value: unknown }[] = Array.isArray(body.filters) ? body.filters : [];
      const where: string[] = [];
      const params: unknown[] = [];
      for (const f of filters) {
        if (!okName(f.column)) return err(`Bad filter column: ${f.column}`);
        if (f.type === 'eq') { params.push(f.value); where.push(`"${f.column}" = $${params.length}`); }
        else return err(`Unsupported filter: ${f.type}`);
      }
      if (!where.length) return err('Delete requires a filter');
      const q = `DELETE FROM "${table}" WHERE ${where.join(' AND ')} RETURNING id`;
      const res = (await sql.query(q, params)) as any[];
      return json({ data: res, error: null });
    }

    return err(`Unknown op: ${op}`);
  } catch (e) { return serverError(e); }
}
