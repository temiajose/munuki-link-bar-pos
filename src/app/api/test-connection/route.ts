import { NextResponse } from 'next/server';
import { getSql, ensureSchema } from '@/lib/neon';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET() {
  try {
    await ensureSchema();
    const sql = getSql();
    const rows = await sql.query('SELECT 1 as ok');
    return NextResponse.json({ ok: true, rows });
  } catch (e: any) {
    return NextResponse.json({ ok: false, error: e?.message || String(e) }, { status: 500 });
  }
}
