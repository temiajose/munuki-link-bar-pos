import { NextResponse } from 'next/server';

/** Every answer carries the server's time; tills correct their own clock by it. */
export function json(body: unknown, status = 200): NextResponse {
  return NextResponse.json(body, {
    status,
    headers: { 'x-server-time': String(Date.now()), 'cache-control': 'no-store' },
  });
}

export function fail(message: string, status = 400, code = 'BAD_REQUEST'): NextResponse {
  return json({ data: null, error: { message, code } }, status);
}

export function serverError(e: unknown): NextResponse {
  const err = e as { message?: string; code?: string };
  // 22/23 are Postgres' data and constraint classes: the request is wrong and
  // resending it cannot help. Anything else may clear up, so the till retries.
  const refused = /^(22|23|42)/.test(err?.code || '');
  console.error(e);
  return fail(err?.message || String(e), refused ? 422 : 503, err?.code || 'SERVER');
}
