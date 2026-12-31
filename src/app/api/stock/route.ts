import type { NextRequest } from 'next/server';
import { getSql, ensureSchema } from '@/lib/neon';
import { fail, json, serverError } from '@/lib/server/http';
import { audit } from '@/lib/server/audit';
import { getSession, isManager } from '@/lib/server/session';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** Receives stock: records the purchase and adds the units in one step. */
export async function POST(req: NextRequest) {
  try {
    await ensureSchema();
    const s = await getSession(req);
    if (!s) return fail('Sign in again to continue.', 401, 'NO_SESSION');
    if (!isManager(s)) return fail('Only the owner or a manager can change stock.', 403, 'FORBIDDEN');
    const b = await req.json() as {
      id: string; product_id: string; variant_id?: string | null; quantity: number;
      unit_cost?: number; supplier?: string; paid_from_till?: boolean;
      kind: 'restock' | 'count'; reason?: string;
    };
    const sql = getSql();
    const [p] = await sql.query(`SELECT id, name, currency, quantity_in_stock, variants FROM products WHERE id = $1`, [b.product_id]) as unknown as
      { id: string; name: string; currency: string; quantity_in_stock: number; variants: { id: string; quantity: number }[] }[];
    if (!p) return fail('That product no longer exists.', 404);
    const variants = Array.isArray(p.variants) ? p.variants : [];
    if (variants.length && !variants.some((v) => v.id === b.variant_id)) return fail('Choose which size to change.', 422);
    if (!Number.isInteger(b.quantity) || b.quantity < 0 || (b.kind === 'restock' && b.quantity === 0)) {
      return fail('Enter a whole number of units.', 422);
    }

    const variantId = variants.length ? b.variant_id! : null;
    const had = variantId ? Number(variants.find((v) => v.id === variantId)!.quantity) || 0 : p.quantity_in_stock;
    const change = b.kind === 'count' ? b.quantity - had : b.quantity;
    const reason = b.kind === 'count' ? `stock count: ${(b.reason || 'no reason given').trim()}` : 'restock';
    const cost = Number(b.unit_cost) || 0;
    const q = [];
    // The movement row carries the request's id: a repeat inserts nothing, and
    // the stock only changes when it did insert.
    q.push(sql.query(
      `WITH m AS (
         INSERT INTO stock_movements (id, product_id, variant_id, change, reason, reference, staff_name)
         VALUES ($1,$2,$3::text,$4::int,$5,$6,$7) ON CONFLICT (id) DO NOTHING RETURNING change)
       UPDATE products SET
         quantity_in_stock = GREATEST(0, quantity_in_stock + m.change),
         cost_price = CASE WHEN $8::numeric > 0 THEN $8::numeric ELSE cost_price END,
         variants = CASE WHEN $3::text IS NULL THEN variants ELSE (
           SELECT jsonb_agg(CASE WHEN e.item->>'id' = $3::text THEN jsonb_set(e.item, '{quantity}',
             to_jsonb(GREATEST(0, COALESCE((e.item->>'quantity')::numeric, 0) + m.change))) ELSE e.item END ORDER BY e.ord)
           FROM jsonb_array_elements(variants) WITH ORDINALITY AS e(item, ord)) END,
         updated_at = now()
       FROM m WHERE id = $2`,
      [b.id, b.product_id, variantId, change, reason, (b.supplier || '').trim() || null, s.name, b.kind === 'restock' ? cost : 0]));
    if (b.kind === 'restock' && cost > 0) {
      const total = cost * b.quantity;
      q.push(sql.query(
        `INSERT INTO purchases (id, invoice_number, user_id, subtotal, total, currency, status, notes, paid_from_till)
         VALUES ($1,$2,$3,$4,$4,$5,'received',$6,$7) ON CONFLICT (id) DO NOTHING`,
        [b.id, `IN-${b.id.slice(0, 8).toUpperCase()}`, s.staff_id, total, p.currency, (b.supplier || '').trim() || null, b.paid_from_till === true]));
      q.push(sql.query(
        `INSERT INTO purchase_items (id, purchase_id, product_id, product_name, quantity, unit_cost, total)
         VALUES ($1,$1,$2,$3,$4,$5,$6) ON CONFLICT (id) DO NOTHING`,
        [b.id, p.id, p.name, b.quantity, cost, total]));
    }
    await sql.transaction(q);
    await audit(s, 'update', 'product', p.id, p.name,
      b.kind === 'count' ? `Stock count for ${p.name}: ${had} → ${b.quantity} (${reason})` : `Received ${b.quantity} × ${p.name}`);
    return json({ data: true, error: null });
  } catch (e) { return serverError(e); }
}
