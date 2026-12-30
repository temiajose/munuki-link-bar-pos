import { NextRequest, NextResponse } from 'next/server';
import { getSql, ensureSchema } from '@/lib/neon';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const TABLES = new Set([
  'products','suppliers','customers','sales','sale_items','purchases','purchase_items',
  'expenses','staff','payroll','budgets','audit_logs','daily_closes','staff_pins','settings'
]);

function okName(name: string): boolean {
  return /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(name);
}

function err(message: string, status = 400, code?: string) {
  return NextResponse.json({ data: null, error: { message, code: code || 'BAD_REQUEST' } }, { status });
}

function num(v: unknown): number {
  const n = typeof v === 'number' ? v : Number(v);
  return Number.isFinite(n) ? n : 0;
}

export async function POST(req: NextRequest) {
  try {
    await ensureSchema();
    const body = await req.json();
    const { op, table } = body as { op: string; table: string };
    if (!table || !TABLES.has(table)) return err(`Unknown table: ${table}`);
    if (!okName(table)) return err('Bad table');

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

      const rows = (await sql.query(q, params)) as any[];

      if (body.maybeSingle) {
        return NextResponse.json({ data: rows[0] ?? null, error: null });
      }
      if (body.single) {
        if (rows.length !== 1) return NextResponse.json({ data: null, error: { message: 'Not found', code: 'PGRST116' } }, { status: 404 });
        return NextResponse.json({ data: rows[0], error: null });
      }
      return NextResponse.json({ data: rows, error: null });
    }

    if (op === 'upsert') {
      const rowsInput = Array.isArray(body.data) ? body.data : [body.data];
      if (rowsInput.length === 0) return NextResponse.json({ data: [], error: null });
      const onConflict = typeof body.onConflict === 'string' && okName(body.onConflict) ? body.onConflict : 'id';
      const cols = Object.keys(rowsInput[0] || {});
      if (cols.length === 0) return err('No columns');
      for (const c of cols) if (!okName(c)) return err(`Bad column: ${c}`);

      const out: unknown[] = [];
      for (const row of rowsInput) {
        const values = cols.map((c) => (row as any)[c] ?? null);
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
      return NextResponse.json({ data: Array.isArray(body.data) ? out : out[0], error: null });
    }

    if (op === 'insert') {
      const row = body.data || {};
      const cols = Object.keys(row);
      if (cols.length === 0) return err('No columns');
      for (const c of cols) if (!okName(c)) return err(`Bad column: ${c}`);
      const params = cols.map((c) => (row as any)[c] ?? null);
      const placeholders = cols.map((_, i) => `$${i + 1}`);
      const q = `INSERT INTO "${table}" (${cols.map((c) => `"${c}"`).join(', ')}) VALUES (${placeholders.join(', ')}) RETURNING *`;
      const res = (await sql.query(q, params)) as any[];
      return NextResponse.json({ data: res[0] ?? null, error: null });
    }

    if (op === 'update') {
      const filters: { type: string; column: string; value: unknown }[] = Array.isArray(body.filters) ? body.filters : [];
      const changes = body.data || {};
      const cols = Object.keys(changes);
      if (cols.length === 0) return err('No changes');
      for (const c of cols) if (!okName(c)) return err(`Bad column: ${c}`);
      const params: unknown[] = [];
      const sets = cols.map((c) => { params.push((changes as any)[c]); return `"${c}" = $${params.length}`; });
      const where: string[] = [];
      for (const f of filters) {
        if (!okName(f.column)) return err(`Bad filter column: ${f.column}`);
        if (f.type === 'eq') { params.push(f.value); where.push(`"${f.column}" = $${params.length}`); }
        else return err(`Unsupported filter: ${f.type}`);
      }
      if (!where.length) return err('Update requires a filter');
      const q = `UPDATE "${table}" SET ${sets.join(', ')} WHERE ${where.join(' AND ')} RETURNING *`;
      const res = (await sql.query(q, params)) as any[];
      return NextResponse.json({ data: res, error: null });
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
      return NextResponse.json({ data: res, error: null });
    }

    return err(`Unknown op: ${op}`);
  } catch (e: any) {
    const message = e?.message || String(e);
    const code = e?.code;
    return NextResponse.json({ data: null, error: { message, code } }, { status: 500 });
  }
}
