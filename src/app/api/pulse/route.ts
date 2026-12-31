import type { NextRequest } from 'next/server';
import { getSql, ensureSchema } from '@/lib/neon';
import { fail, json, serverError } from '@/lib/server/http';
import { getSession } from '@/lib/server/session';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * A fingerprint per table. Tills ask for this every few seconds and only
 * download a table when its fingerprint moved, so a tab opened on one phone
 * shows on the others without everyone re-reading the database.
 */
export async function GET(req: NextRequest) {
  try {
    await ensureSchema();
    const s = await getSession(req);
    if (!s) return fail('Sign in again to continue.', 401, 'NO_SESSION');
    const rows = await getSql().query(`SELECT
      (SELECT count(*) || ':' || coalesce(max(updated_at)::text, '') FROM products) AS products,
      (SELECT count(*) || ':' || coalesce(max(updated_at)::text, '') FROM sales) AS sales,
      (SELECT count(*) || ':' || coalesce(max(created_at)::text, '') || ':' || coalesce(sum(amount), 0) FROM expenses) AS expenses,
      (SELECT count(*) || ':' || coalesce(max(created_at)::text, '') FROM credit_payments) AS credit_payments,
      (SELECT count(*) || ':' || coalesce(max(created_at)::text, '') FROM purchases) AS purchases,
      (SELECT count(*) || ':' || coalesce(max(updated_at)::text, '') FROM settings) AS settings`) ;
    return json({ data: { staff_id: s.staff_id, tables: rows[0] }, error: null });
  } catch (e) { return serverError(e); }
}
