import { randomUUID } from 'node:crypto';
import type { NextRequest } from 'next/server';
import { getSql, ensureSchema } from '@/lib/neon';
import { fail, json, serverError } from '@/lib/server/http';
import { audit } from '@/lib/server/audit';
import { getSession, hashSecret, isManager, verifySecret, PUBLISHED_PASSWORD, PUBLISHED_PINS } from '@/lib/server/session';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** Who has a PIN. The PINs themselves never leave the server. */
export async function GET(req: NextRequest) {
  try {
    await ensureSchema();
    const s = await getSession(req);
    if (!s) return fail('Sign in again to continue.', 401, 'NO_SESSION');
    if (!isManager(s)) return fail('Only the owner or a manager can see this.', 403, 'FORBIDDEN');
    const rows = await getSql().query(`SELECT staff_id, username FROM staff_pins WHERE is_active = true`);
    return json({ data: rows, error: null });
  } catch (e) { return serverError(e); }
}

export async function POST(req: NextRequest) {
  try {
    await ensureSchema();
    const s = await getSession(req);
    if (!s) return fail('Sign in again to continue.', 401, 'NO_SESSION');
    const body = await req.json() as { staff_id?: string; pin?: string; username?: string; password?: string; active?: boolean };
    const target = body.staff_id || s.staff_id;
    const sql = getSql();
    const staff = (await sql.query(`SELECT first_name, last_name, role::text AS role FROM staff WHERE id = $1`, [target]) as unknown as
      { first_name: string; last_name: string; role: string }[])[0];
    if (!staff) return fail('That staff member no longer exists.', 404);
    // Managers run the attendants; only the owner may touch the owner's access.
    if (target !== s.staff_id && (!isManager(s) || (staff.role === 'owner' && s.role !== 'owner'))) {
      return fail('You cannot change this person\'s sign-in.', 403, 'FORBIDDEN');
    }
    const existing = await sql.query(`SELECT id, staff_id, pin FROM staff_pins WHERE is_active = true`) as { id: string; staff_id: string; pin: string }[];
    const own = (await sql.query(`SELECT id FROM staff_pins WHERE staff_id = $1`, [target]) as unknown as { id: string }[])[0];
    const name = `${staff.first_name} ${staff.last_name}`.trim();

    if (body.active === false) {
      await sql.query(`UPDATE staff_pins SET is_active = false WHERE staff_id = $1`, [target]);
      await audit(s, 'update', 'staff member', target, name, `Sign-in switched off for ${name}`);
      return json({ data: true, error: null });
    }

    if (body.pin !== undefined) {
      if (!/^\d{4}$/.test(body.pin)) return fail('The PIN must be exactly 4 digits.', 422);
      if (PUBLISHED_PINS.has(body.pin) || /^(\d)\1{3}$/.test(body.pin) || ['1234', '4321', '0123'].includes(body.pin)) {
        return fail('That PIN is too easy to guess. Choose another.', 422);
      }
      // The PIN alone says who is at the till, so two people cannot share one.
      if (existing.some((r) => r.staff_id !== target && verifySecret(body.pin!, r.pin))) {
        return fail('That PIN is taken. Choose another.', 422);
      }
      if (own) {
        await sql.query(`UPDATE staff_pins SET pin = $1, is_active = true WHERE id = $2`, [hashSecret(body.pin), own.id]);
      } else {
        await sql.query(
          `INSERT INTO staff_pins (id, staff_id, pin, first_name, last_name, role) VALUES ($1,$2,$3,$4,$5,$6)`,
          [randomUUID(), target, hashSecret(body.pin), staff.first_name, staff.last_name, staff.role],
        );
      }
      await audit(s, 'update', 'staff member', target, name, `PIN changed for ${name}`);
    }

    if (body.username !== undefined || body.password) {
      const username = (body.username || '').trim();
      if (!username) return fail('Enter a username.', 422);
      if (body.password && (body.password.length < 8 || body.password === PUBLISHED_PASSWORD)) {
        return fail('Use a password of at least 8 characters.', 422);
      }
      const clash = await sql.query(
        `SELECT 1 FROM staff_pins WHERE lower(username) = lower($1) AND staff_id <> $2`, [username, target]) as unknown[];
      if (clash.length) return fail('That username is taken.', 422);
      await sql.query(`UPDATE staff_pins SET username = $1 WHERE staff_id = $2`, [username, target]);
      if (body.password) await sql.query(`UPDATE staff_pins SET password = $1 WHERE staff_id = $2`, [hashSecret(body.password), target]);
      await audit(s, 'update', 'staff member', target, name, `Username or password changed for ${name}`);
    }
    return json({ data: true, error: null });
  } catch (e) { return serverError(e); }
}
