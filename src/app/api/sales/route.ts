import type { NextRequest } from 'next/server';
import { v5 as uuidv5 } from 'uuid';
import { getSql, ensureSchema } from '@/lib/neon';
import { fail, json, serverError } from '@/lib/server/http';
import { audit } from '@/lib/server/audit';
import { getSession, isManager } from '@/lib/server/session';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const METHODS = ['cash', 'card', 'transfer', 'credit'];

/** Synthetic line that carries forward money from a tab saved without item lines. */
const BALANCE_PRODUCT_ID = '00000000-0000-4000-8000-0000000000b4';
const BALANCE_ID_NAMESPACE = 'a0000000-0000-4000-8000-0000000000b5';
const balanceLineId = (saleId: string) => uuidv5(`tab-balance:${saleId}`, BALANCE_ID_NAMESPACE);

interface Line {
  id: string; product_id: string; variant_id?: string | null; product_name: string;
  variant_label?: string | null; quantity: number; unit_price: number;
  created_at?: string;
}

/**
 * Moves stock for exactly the lines that `src` yields and records each move.
 * `sign` is -1 for a sale and +1 for a return. Running inside the statement
 * that writes the lines is what keeps the two from ever disagreeing: a line
 * already saved yields nothing, so a repeated request takes no more stock.
 */
const moveStock = (sign: 1 | -1) => `
  agg AS (
    SELECT product_id, sum(quantity)::int AS qty FROM src GROUP BY product_id
  ), vagg AS (
    SELECT product_id, variant_id, sum(quantity)::int AS qty FROM src WHERE variant_id IS NOT NULL GROUP BY 1, 2
  ), moved AS (
    UPDATE products p SET
      quantity_in_stock = GREATEST(0, p.quantity_in_stock ${sign < 0 ? '-' : '+'} agg.qty),
      variants = CASE WHEN jsonb_typeof(p.variants) = 'array' THEN COALESCE((
        SELECT jsonb_agg(CASE WHEN v.qty IS NULL THEN e.item ELSE jsonb_set(e.item, '{quantity}',
          to_jsonb(GREATEST(0, COALESCE((e.item->>'quantity')::numeric, 0) ${sign < 0 ? '-' : '+'} v.qty))) END ORDER BY e.ord)
        FROM jsonb_array_elements(p.variants) WITH ORDINALITY AS e(item, ord)
        LEFT JOIN vagg v ON v.product_id = p.id AND v.variant_id = e.item->>'id'
      ), '[]'::jsonb) ELSE '[]'::jsonb END,
      updated_at = now()
    FROM agg WHERE p.id = agg.product_id RETURNING p.id
  )`;

const logMoves = (sign: 1 | -1, reason: string, ref: string, who: string) => `
  INSERT INTO stock_movements (product_id, variant_id, change, reason, reference, staff_name)
  SELECT product_id, variant_id, ${sign} * quantity, ${reason}, ${ref}, ${who} FROM src`;

async function load(id: string) {
  const sql = getSql();
  const [sale] = await sql.query(`SELECT * FROM sales WHERE id = $1`, [id]) as Record<string, unknown>[];
  const items = await sql.query(
    `SELECT * FROM sale_items WHERE sale_id = $1
     ORDER BY CASE WHEN product_id = $2 THEN 0 ELSE 1 END, created_at, id`, [id, BALANCE_PRODUCT_ID]);
  return { sale, items };
}

export async function POST(req: NextRequest) {
  try {
    await ensureSchema();
    const s = await getSession(req);
    if (!s) return fail('Sign in again to continue.', 401, 'NO_SESSION');
    const body = await req.json();
    const sql = getSql();

    if (body.op === 'save') {
      const sale = body.sale || {};
      const items = (Array.isArray(body.items) ? body.items : []) as Line[];
      const settle = body.settle || null;
      const queued = body.queued === true;
      if (!UUID.test(sale.id || '') || !sale.invoice_number) return fail('The sale has no valid id.', 422);
      for (const i of items) {
        if (!UUID.test(i.id || '') || !UUID.test(i.product_id || '') || !i.product_name
          || !Number.isInteger(i.quantity) || i.quantity <= 0 || !Number.isFinite(i.unit_price) || i.unit_price < 0) {
          return fail('One of the items is not valid.', 422);
        }
      }
      if (settle && (!METHODS.includes(settle.payment_method) || !['SSP', 'USD'].includes(settle.currency) || !settle.id)) {
        return fail('The payment is not valid.', 422);
      }
      if (settle?.payment_method === 'credit' && !String(settle.customer_name || '').trim()) {
        return fail('Write the name of the customer taking credit.', 422);
      }

      // Two tills can open the same table at once. The second joins the first
      // one's tab instead of starting another that nobody would see.
      if (sale.table_name && items.length) {
        const [mine] = await sql.query(`SELECT 1 FROM sales WHERE id = $1`, [sale.id]) as unknown[];
        if (!mine) {
          const [saved] = await sql.query(`SELECT sale_id FROM sale_items WHERE id = $1`, [items[0].id]) as unknown as { sale_id: string }[];
          if (saved) return json({ data: await load(saved.sale_id), error: null });
          const [other] = await sql.query(
            `SELECT id, invoice_number FROM sales WHERE table_name = $1 AND status = 'open' LIMIT 1`, [sale.table_name]) as unknown as
            { id: string; invoice_number: string }[];
          if (other && settle && !queued) {
            return fail(`${sale.table_name} already has an open tab from another till. Open the table again to see it.`, 409, 'TABLE_BUSY');
          }
          if (other && !settle) { sale.id = other.id; sale.invoice_number = other.invoice_number; }
        }
      }

      const existing = (await sql.query(`SELECT status, currency, settle_id, total, discount FROM sales WHERE id = $1`, [sale.id]) as unknown as
        { status: string; currency: string; settle_id: string | null; total: number; discount: number }[])[0];
      if (!existing && items.length === 0 && !body.legacy) return fail('Add at least one item first.', 422);

      if (existing && existing.status !== 'open') {
        // A repeat of a request that already went through gets the same answer.
        const known = items.length === 0 ? [] : await sql.query(
          `SELECT id FROM sale_items WHERE sale_id = $1 AND id = ANY($2::uuid[])`, [sale.id, items.map((i) => i.id)]) as unknown[];
        const replay = known.length === items.length && (!settle || existing.settle_id === settle.id);
        if (replay || body.legacy) return json({ data: await load(sale.id), error: null });
        return fail('This tab was already closed on another till.', 409, 'TAB_CLOSED');
      }

      // Older versions saved a tab total without its lines. Materialise that
      // money as a first line instead of letting the recomputation below wipe
      // it the moment a new item or payment is saved on the tab.
      const extra: Line[] = [];
      if (existing && existing.status === 'open' && Number(existing.total) > 0) {
        const [sumRow] = await sql.query(
          `SELECT coalesce(sum(total), 0) AS sum FROM sale_items WHERE sale_id = $1`, [sale.id]) as unknown as { sum: number }[];
        const gap = Math.round((Number(existing.total) - Number(sumRow?.sum || 0)) * 100) / 100;
        const cid = balanceLineId(sale.id);
        const knownCarry = await sql.query(`SELECT 1 FROM sale_items WHERE id = $1`, [cid]);
        if (gap > 0.009 && !knownCarry.length && !items.some((i) => i.id === cid)) {
          extra.push({
            id: cid, product_id: BALANCE_PRODUCT_ID, variant_id: null,
            product_name: 'Previous tab balance', variant_label: null, quantity: 1, unit_price: gap,
            created_at: sale.created_at || new Date().toISOString(),
          });
        }
      }
      const allItems = [...extra, ...items];

      const rate = Number(settle?.exchange_rate) || 0;
      if (settle) {
        const from = existing?.currency || sale.currency || 'SSP';
        if (from !== settle.currency && rate <= 0) return fail('The exchange rate is not set.', 422);
        if (settle.payment_method === 'cash' && !queued) {
          // The total is worked out here, from the lines, not taken from the till.
          const [before] = await sql.query(
            `SELECT coalesce(json_agg(json_build_object('q', quantity, 'p', unit_price)), '[]') AS lines
             FROM sale_items WHERE sale_id = $1 AND NOT (id = ANY($2::uuid[]))`, [sale.id, allItems.map((i) => i.id)]) as unknown as
            { lines: { q: number; p: number }[] }[];
          const conv = (p: number) => from === settle.currency ? p
            : settle.currency === 'USD' ? Math.round((p / rate) * 100) / 100 : Math.round(p * rate);
          const due = [...before.lines, ...allItems.map((i) => ({ q: i.quantity, p: i.unit_price }))]
            .reduce((t, l) => t + conv(Number(l.p)) * l.q, 0);
          if (Number(settle.amount_paid) + 0.009 < due) return fail('The amount received is less than the total.', 422);
        }
      }

      const owner = UUID.test(sale.user_id || '') ? sale.user_id : s.staff_id;
      const q = [];
      q.push(sql.query(
        `INSERT INTO sales (id, invoice_number, user_id, staff_name, subtotal, total, currency, payment_method, status, notes, table_name, branch, created_at)
         VALUES ($1,$2,$3,$4,$5,$5,$6,'cash',$7,$8,$9,'munuki', LEAST($10::timestamptz, now()))
         ON CONFLICT (id) DO NOTHING`,
        [sale.id, sale.invoice_number, owner, sale.staff_name || s.name, body.legacy ? Number(sale.total) || 0 : 0,
          sale.currency === 'USD' ? 'USD' : 'SSP', body.legacy && sale.status === 'completed' ? 'completed' : 'open',
          sale.notes || null, sale.table_name || null, sale.created_at || new Date().toISOString()]));
      if (allItems.length) {
        q.push(sql.query(
          `WITH inserted AS (
             INSERT INTO sale_items (id, sale_id, product_id, variant_id, product_name, variant_label, quantity, unit_price, total, created_at)
             SELECT x.id, $1, x.product_id, x.variant_id, x.product_name, x.variant_label, x.quantity, x.unit_price, x.quantity * x.unit_price,
               LEAST(COALESCE(x.created_at::timestamptz, now()), now())
             FROM jsonb_to_recordset($2::jsonb) AS x(id uuid, product_id uuid, variant_id text, product_name text,
               variant_label text, quantity int, unit_price numeric, created_at text)
             WHERE EXISTS (SELECT 1 FROM sales WHERE id = $1 AND status = 'open')
             ON CONFLICT (id) DO NOTHING
             RETURNING product_id, variant_id, quantity
           ), src AS (SELECT * FROM inserted WHERE product_id <> $5), ${moveStock(-1)} ${logMoves(-1, `'sale'`, '$3', '$4')}`,
          [sale.id, JSON.stringify(allItems), sale.invoice_number, sale.staff_name || s.name, BALANCE_PRODUCT_ID]));
      }
      if (settle && rate > 0) {
        q.push(sql.query(
          `UPDATE sale_items i SET unit_price = c.price, total = c.price * i.quantity
           FROM (SELECT si.id, CASE WHEN $2 = 'USD' THEN round(si.unit_price / $3::numeric, 2) ELSE round(si.unit_price * $3::numeric) END AS price
                 FROM sale_items si JOIN sales sa ON sa.id = si.sale_id
                 WHERE si.sale_id = $1 AND sa.status = 'open' AND sa.currency <> $2) c
           WHERE c.id = i.id`, [sale.id, settle.currency, rate]));
      }
      q.push(sql.query(
        `UPDATE sales SET subtotal = t.sum, total = GREATEST(0, t.sum - discount), updated_at = now()
         FROM (SELECT sum(total) AS sum FROM sale_items WHERE sale_id = $1) t
         WHERE id = $1 AND status = 'open' AND t.sum IS NOT NULL`, [sale.id]));
      if (settle) {
        q.push(sql.query(
          `UPDATE sales SET status = 'completed', payment_method = $2, currency = $3, settle_id = $4, customer_name = $5,
             amount_paid = $6::numeric, change_due = CASE WHEN $6::numeric IS NULL THEN NULL ELSE GREATEST(0, $6::numeric - total) END,
             paid_at = LEAST($7::timestamptz, now()), created_at = CASE WHEN table_name IS NULL THEN created_at ELSE LEAST($7::timestamptz, now()) END,
             updated_at = now()
           WHERE id = $1 AND status = 'open'`,
          [sale.id, settle.payment_method, settle.currency, settle.id, String(settle.customer_name || '').trim() || null,
            settle.payment_method === 'cash' && settle.amount_paid != null ? Number(settle.amount_paid) : null,
            settle.paid_at || new Date().toISOString()]));
      }
      await sql.transaction(q);

      const result = await load(sale.id);
      const final = result.sale as { status: string; settle_id: string | null; total: number; currency: string };
      if (settle && final.settle_id !== settle.id) return fail('This tab was already closed on another till.', 409, 'TAB_CLOSED');
      if (settle) {
        await audit(s, 'create', 'sale', sale.id, sale.invoice_number,
          `Sale ${sale.invoice_number}${sale.table_name ? ` (${sale.table_name})` : ''} paid by ${settle.payment_method}: ${final.currency} ${Number(final.total).toLocaleString('en-US')}, ${(result.items as unknown[]).length} line(s)`);
      }
      return json({ data: result, error: null });
    }

    if (body.op === 'void_item') {
      if (!isManager(s)) return fail('Only the owner or a manager can remove an item from a tab.', 403, 'FORBIDDEN');
      const [line] = await sql.query(
        `SELECT i.*, s.invoice_number, s.status FROM sale_items i JOIN sales s ON s.id = i.sale_id WHERE i.id = $1`, [body.item_id]) as unknown as
        { sale_id: string; status: string; invoice_number: string; product_name: string; quantity: number }[];
      // Sent again after the first answer was lost: it is already done.
      if (!line && body.queued) return json({ data: true, error: null });
      if (!line) return fail('That item is no longer on the tab.', 404);
      if (line.status !== 'open') return fail('This tab is already closed.', 409, 'TAB_CLOSED');
      await sql.transaction([
        sql.query(`WITH src AS (DELETE FROM sale_items WHERE id = $1 RETURNING product_id, variant_id, quantity), ${moveStock(1)}
          ${logMoves(1, `'item removed'`, '$2', '$3')}`, [body.item_id, line.invoice_number, s.name]),
        sql.query(`UPDATE sales SET subtotal = t.sum, total = GREATEST(0, t.sum - discount), updated_at = now(),
            status = CASE WHEN t.n = 0 THEN 'cancelled' ELSE status END
          FROM (SELECT coalesce(sum(total), 0) AS sum, count(*) AS n FROM sale_items WHERE sale_id = $1) t WHERE id = $1`, [line.sale_id]),
      ]);
      await audit(s, 'delete', 'sale', line.sale_id, line.invoice_number,
        `Removed ${line.quantity} × ${line.product_name || 'item'} from ${line.invoice_number}. Reason: ${body.reason || 'none given'}`);
      return json({ data: await load(line.sale_id), error: null });
    }

    if (body.op === 'void_sale') {
      if (!isManager(s)) return fail('Only the owner or a manager can void a sale.', 403, 'FORBIDDEN');
      const reason = String(body.reason || '').trim();
      if (!reason) return fail('Write why this sale is being voided.', 422);
      const { sale } = await load(body.sale_id);
      if (!sale) return fail('That sale no longer exists.', 404);
      // The status flips first and only once, so voiding twice returns stock once.
      await sql.query(
        `WITH v AS (UPDATE sales SET status = 'cancelled', notes = concat_ws(' · ', notes, $2::text), updated_at = now()
            WHERE id = $1 AND status <> 'cancelled' RETURNING id),
          src AS (SELECT i.product_id, i.variant_id, i.quantity FROM sale_items i JOIN v ON v.id = i.sale_id), ${moveStock(1)}
          ${logMoves(1, `'sale voided'`, '$3', '$4')}`,
        [body.sale_id, `Voided by ${s.name}: ${reason}`, sale.invoice_number, s.name]);
      await audit(s, 'delete', 'sale', body.sale_id, String(sale.invoice_number),
        `Voided sale ${sale.invoice_number} (${sale.currency} ${Number(sale.total).toLocaleString('en-US')}). Reason: ${reason}`);
      return json({ data: await load(body.sale_id), error: null });
    }

    if (body.op === 'move_table') {
      const table = String(body.table_name || '').trim();
      const [busy] = await sql.query(`SELECT 1 FROM sales WHERE table_name = $1 AND status = 'open' AND id <> $2`, [table, body.sale_id]) as unknown[];
      if (!table || busy) return fail('That table already has an open tab.', 422);
      await sql.query(`UPDATE sales SET table_name = $2, updated_at = now() WHERE id = $1 AND status = 'open'`, [body.sale_id, table]);
      return json({ data: await load(body.sale_id), error: null });
    }

    if (body.op === 'edit') {
      if (!isManager(s)) return fail('Only the owner or a manager can edit a sale.', 403, 'FORBIDDEN');
      if (!METHODS.includes(body.payment_method)) return fail('Choose a payment method.', 422);
      const customer = String(body.customer_name || '').trim();
      if (body.payment_method === 'credit' && !customer) return fail('Write the name of the customer taking credit.', 422);
      const { sale } = await load(body.sale_id);
      if (!sale) return fail('That sale no longer exists.', 404);
      await sql.query(
        `UPDATE sales SET payment_method = $2, customer_name = $3, notes = $4, updated_at = now() WHERE id = $1`,
        [body.sale_id, body.payment_method, customer || null, String(body.notes || '').trim() || null]);
      await audit(s, 'update', 'sale', body.sale_id, String(sale.invoice_number),
        `Edited ${sale.invoice_number}: payment ${sale.payment_method} → ${body.payment_method}`);
      return json({ data: await load(body.sale_id), error: null });
    }

    if (body.op === 'credit_payment') {
      const amount = Number(body.amount);
      if (!UUID.test(body.id || '') || !(amount > 0) || !['cash', 'card', 'transfer'].includes(body.payment_method)) {
        return fail('Enter the amount that was paid.', 422);
      }
      // One statement, so two tills cannot both collect the last of a debt.
      const done = await sql.query(
        `INSERT INTO credit_payments (id, sale_id, amount, currency, payment_method, staff_name)
         SELECT $1, s.id, $3::numeric, s.currency, $4, $5 FROM sales s
         WHERE s.id = $2 AND s.status = 'completed' AND s.payment_method = 'credit'
           AND $3::numeric <= s.total - coalesce((SELECT sum(amount) FROM credit_payments WHERE sale_id = s.id), 0)
         ON CONFLICT (id) DO NOTHING RETURNING id`, [body.id, body.sale_id, amount, body.payment_method, s.name]) as unknown[];
      const repeat = await sql.query(`SELECT 1 FROM credit_payments WHERE id = $1`, [body.id]) as unknown[];
      if (!done.length && !repeat.length) return fail('That is more than the customer still owes.', 422);
      const { sale } = await load(body.sale_id);
      await audit(s, 'create', 'sale', body.sale_id, String(sale.invoice_number),
        `${sale.customer_name || 'Customer'} repaid ${sale.currency} ${amount.toLocaleString('en-US')} on ${sale.invoice_number}`);
      return json({ data: true, error: null });
    }

    return fail('Unknown request.');
  } catch (e) { return serverError(e); }
}
