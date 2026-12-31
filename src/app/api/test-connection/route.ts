import { getSql } from '@/lib/neon';
import { json } from '@/lib/server/http';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** Health check. Open to anyone, so it says up or down and nothing else. */
export async function GET() {
  try {
    await getSql().query('SELECT 1');
    return json({ ok: true });
  } catch (e) {
    console.error(e);
    return json({ ok: false }, 503);
  }
}
