import { randomUUID } from 'node:crypto';
import type { NextRequest } from 'next/server';
import { getSql, ensureSchema } from '@/lib/neon';
import { json } from '@/lib/server/http';
import { audit } from '@/lib/server/audit';
import {
  hashSecret, isHashed, setSession, verifySecret, PUBLISHED_PASSWORD, PUBLISHED_PINS,
} from '@/lib/server/session';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const MAX_FAILURES = 15;

interface PinRow {
  id: string; staff_id: string; pin: string; username: string | null; password: string | null;
  first_name: string; last_name: string; role: string; branch: string | null;
}

/**
 * A brand-new database needs one owner. This runs only while nobody can sign
 * in; it used to run on every sign-in and put the owner's PIN and password
 * back to the defaults each time.
 */
async function seedOwner(): Promise<void> {
  const sql = getSql();
  const any = await sql.query(`SELECT 1 FROM staff_pins LIMIT 1`) as unknown[];
  if (any.length > 0) return;
  const pin = process.env.INITIAL_OWNER_PIN;
  if (!pin || !/^\d{4}$/.test(pin)) {
    throw new Error('No staff exist yet. Set INITIAL_OWNER_PIN (4 digits) on the server to create the owner.');
  }
  const id = randomUUID();
  await sql.query(`INSERT INTO staff (id, first_name, last_name, role) VALUES ($1, 'Owner', '', 'owner')`, [id]);
  await sql.query(
    `INSERT INTO staff_pins (id, staff_id, pin, first_name, role) VALUES ($1, $2, $3, 'Owner', 'owner')`,
    [randomUUID(), id, hashSecret(pin)],
  );
}

export async function POST(req: NextRequest) {
  try {
    await ensureSchema();
    await seedOwner();
    const { mode, pin, username, password } = await req.json() as Record<string, string>;
    const sql = getSql();
    const ip = (req.headers.get('x-forwarded-for') || 'local').split(',')[0].trim();

    const recent = await sql.query(
      `SELECT count(*)::int AS n FROM login_attempts WHERE ip = $1 AND created_at > now() - interval '10 minutes'`, [ip],
    ) as { n: number }[];
    if (recent[0].n >= MAX_FAILURES) {
      return json({ ok: false, error: 'Too many wrong attempts. Wait 10 minutes and try again.' }, 429);
    }

    // The staff row decides the name, the role and whether they still work here.
    const rows = await sql.query(
      `SELECT p.id, p.staff_id, p.pin, p.username, p.password, s.first_name, s.last_name, s.role::text AS role, s.branch
       FROM staff_pins p JOIN staff s ON s.id = p.staff_id
       WHERE p.is_active = true AND s.is_active = true`,
    ) as unknown as PinRow[];

    let user: PinRow | undefined;
    if (mode === 'pin') {
      user = rows.find((r) => verifySecret(String(pin || ''), r.pin));
    } else if (mode === 'password') {
      if (password === PUBLISHED_PASSWORD) {
        return json({ ok: false, error: 'The default password is switched off. Sign in with your PIN and set a new one in Settings.' }, 401);
      }
      user = rows.find((r) => (r.username || '').toLowerCase() === String(username || '').trim().toLowerCase()
        && verifySecret(String(password || ''), r.password));
    } else {
      return json({ ok: false, error: 'Invalid mode' }, 400);
    }

    if (!user) {
      await sql.query(`INSERT INTO login_attempts (ip) VALUES ($1)`, [ip]);
      return json({ ok: false, error: mode === 'pin' ? 'Invalid PIN' : 'Invalid username or password' }, 401);
    }

    await sql.query(`DELETE FROM login_attempts WHERE ip = $1 OR created_at < now() - interval '1 day'`, [ip]);
    // Rows written before hashing existed are upgraded as people sign in.
    if (mode === 'pin' && !isHashed(user.pin)) {
      await sql.query(`UPDATE staff_pins SET pin = $1 WHERE id = $2`, [hashSecret(pin), user.id]);
    }
    if (mode === 'password' && user.password && !isHashed(user.password)) {
      await sql.query(`UPDATE staff_pins SET password = $1 WHERE id = $2`, [hashSecret(password), user.id]);
    }

    const name = `${user.first_name} ${user.last_name}`.trim();
    await audit({ staff_id: user.staff_id, name, role: user.role }, 'login', 'auth', null, name, `${name} (${user.role}) logged in`);
    const res = json({
      ok: true,
      user: {
        id: user.staff_id, staff_id: user.staff_id, first_name: user.first_name, last_name: user.last_name,
        role: user.role, branch: user.branch || 'munuki',
        must_change_pin: mode === 'pin' && PUBLISHED_PINS.has(pin),
      },
    });
    setSession(res, user.staff_id);
    return res;
  } catch (e) {
    console.error(e);
    return json({ ok: false, error: e instanceof Error ? e.message : String(e) }, 503);
  }
}
