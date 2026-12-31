import { createHash, createHmac, randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';
import type { NextRequest, NextResponse } from 'next/server';
import { getSql } from '@/lib/neon';

/**
 * Sign-in is proved by an HMAC-signed, http-only cookie. Every API route reads
 * it, because the browser's own idea of who is signed in cannot be trusted.
 */
export const SESSION_COOKIE = 'munuki_session';
const SESSION_DAYS = 7;

export interface Session {
  staff_id: string;
  name: string;
  role: string;
}

function secret(): string {
  if (process.env.AUTH_SECRET) return process.env.AUTH_SECRET;
  // Falls back to a key only the server can derive, so a deployment without
  // AUTH_SECRET is still signed. Rotating the database password signs out all.
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error('DATABASE_URL is not set');
  return createHash('sha256').update(`munuki-session:${url}`).digest('hex');
}

function sign(payload: string): string {
  return createHmac('sha256', secret()).update(payload).digest('base64url');
}

function safeEqual(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

export function setSession(res: NextResponse, staffId: string): void {
  const payload = Buffer.from(JSON.stringify({
    s: staffId,
    e: Date.now() + SESSION_DAYS * 86_400_000,
  })).toString('base64url');
  res.cookies.set(SESSION_COOKIE, `${payload}.${sign(payload)}`, {
    httpOnly: true,
    sameSite: 'lax',
    secure: process.env.NODE_ENV === 'production',
    path: '/',
    maxAge: SESSION_DAYS * 86_400,
  });
}

export function clearSession(res: NextResponse): void {
  res.cookies.set(SESSION_COOKIE, '', { httpOnly: true, sameSite: 'lax', path: '/', maxAge: 0 });
}

/**
 * The role comes from the staff row on every request, so deactivating someone
 * or changing their role takes effect at once rather than when the cookie ends.
 */
export async function getSession(req: NextRequest): Promise<Session | null> {
  const raw = req.cookies.get(SESSION_COOKIE)?.value;
  if (!raw) return null;
  const [payload, mac] = raw.split('.');
  if (!payload || !mac || !safeEqual(mac, sign(payload))) return null;
  let staffId = '';
  try {
    const data = JSON.parse(Buffer.from(payload, 'base64url').toString()) as { s?: string; e?: number };
    if (!data.s || !data.e || data.e < Date.now()) return null;
    staffId = data.s;
  } catch {
    return null;
  }
  const rows = await getSql().query(
    `SELECT id, first_name, last_name, role FROM staff WHERE id = $1 AND is_active = true`,
    [staffId],
  ) as { id: string; first_name: string; last_name: string; role: string }[];
  const row = rows[0];
  if (!row) return null;
  return { staff_id: row.id, name: `${row.first_name} ${row.last_name}`.trim(), role: row.role };
}

export const isManager = (s: Session) => s.role === 'owner' || s.role === 'manager';

export function hashSecret(value: string): string {
  const salt = randomBytes(16).toString('hex');
  return `scrypt$${salt}$${scryptSync(value, salt, 32).toString('hex')}`;
}

export const isHashed = (stored: string) => stored.startsWith('scrypt$');

/** Accepts rows written before hashing existed; the caller upgrades them. */
export function verifySecret(value: string, stored: string | null | undefined): boolean {
  if (!stored || !value) return false;
  if (!isHashed(stored)) return safeEqual(value, stored);
  const [, salt, hash] = stored.split('$');
  return safeEqual(scryptSync(value, salt, 32).toString('hex'), hash);
}

/** Published in this project's history, so they must never stay in use. */
export const PUBLISHED_PINS = new Set(['1948', '0887', '5184', '2741']);
export const PUBLISHED_PASSWORD = 'admin123';
