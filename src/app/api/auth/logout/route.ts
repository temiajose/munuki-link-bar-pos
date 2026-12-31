import type { NextRequest } from 'next/server';
import { json } from '@/lib/server/http';
import { audit } from '@/lib/server/audit';
import { clearSession, getSession } from '@/lib/server/session';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(req: NextRequest) {
  const s = await getSession(req).catch(() => null);
  if (s) await audit(s, 'logout', 'auth', null, s.name, `${s.name} (${s.role}) logged out`);
  const res = json({ ok: true });
  clearSession(res);
  return res;
}
