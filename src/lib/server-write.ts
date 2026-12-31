'use client';

import { supabase } from '@/lib/supabase';

/**
 * A write the server refused or could not receive. The local cache is left
 * untouched so the screen and the database cannot disagree: in this app the
 * server is the record, IndexedDB is only its cache.
 */
export class ServerWriteError extends Error {
  /** PostgREST/Postgres code, e.g. `23505` for a duplicate key. */
  readonly code?: string;
  /** HTTP status; `0` means the server never answered. */
  readonly status?: number;

  constructor(message: string, options: { code?: string; status?: number } = {}) {
    super(message);
    this.name = 'ServerWriteError';
    this.code = options.code;
    this.status = options.status;
  }
}

/**
 * True when the write never reached the server (timeout, network error, 5xx), so
 * nothing on it changed. A refusal (constraint, RLS, unknown column) is not
 * this: retrying it would fail the same way.
 */
export function isUnreachableWrite(error: unknown): error is ServerWriteError {
  if (!(error instanceof ServerWriteError)) return false;
  return error.status === 0 || (error.status ?? 0) >= 500;
}

export const SERVER_WRITE_ERROR_EVENT = 'munuki-link-bar:server-write-error';

/**
 * A write that never answers used to leave the till on "Saving..." for
 * minutes with no way out. Every write gives up after this long instead, so
 * the page can report the failure and let the user retry.
 */
const WRITE_TIMEOUT_MS = 20_000;

function fail(error: { message: string; code?: string } | null, status?: number): void {
  if (!error) return;
  // An aborted request surfaces as `AbortError: ...`; the till should read
  // what actually happened instead of the DOM exception's name.
  const message = status === 0 && /abort/i.test(error.message)
    ? 'The server did not answer in time. Check the connection and try again.'
    : error.message || 'The server rejected the change.';
  // Unreachable is handled by whoever is saving; only a refusal is news here.
  if (typeof window !== 'undefined' && status !== 0) {
    window.dispatchEvent(new CustomEvent(SERVER_WRITE_ERROR_EVENT, { detail: { message } }));
  }
  throw new ServerWriteError(message, { code: error.code, status });
}

function isAbort(error: unknown): boolean {
  return !!error && typeof error === 'object' && (error as { name?: string }).name === 'AbortError';
}

function isMissingDbConfig(error: { message: string; code?: string } | null): boolean {
  const msg = (error?.message || '').toLowerCase();
  return msg.includes('database_url is not set') || msg.includes('database_url is not configured');
}

async function runWrite<T extends { error: { message: string; code?: string } | null; status?: number }>(
  request: (signal: AbortSignal) => PromiseLike<T>,
): Promise<void> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), WRITE_TIMEOUT_MS);
  try {
    const { error, status } = await request(controller.signal);
    // Local-dev fallback: if no Neon DB is configured, allow local-only operation.
    if (error && isMissingDbConfig(error)) return;
    fail(error, status);
  } catch (error) {
    if (error instanceof ServerWriteError) {
      if (isMissingDbConfig({ message: error.message, code: error.code })) return;
      throw error;
    }
    if (isAbort(error)) {
      throw new ServerWriteError('The server did not answer in time. Check the connection and try again.', { status: 0 });
    }
    const msg = error instanceof Error ? error.message : String(error);
    if (msg.toLowerCase().includes('database_url is not set')) return;
    throw new ServerWriteError(msg, { status: 0 });
  } finally {
    clearTimeout(timer);
  }
}

/** Insert or replace one row by primary key. */
export async function pushRow(table: string, row: Record<string, unknown>): Promise<void> {
  await runWrite((signal) =>
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (supabase.from(table as any) as any).upsert(row, { onConflict: 'id' }).abortSignal(signal),
  );
}

/** Insert or replace several rows in one request. */
export async function pushRows(table: string, rows: Record<string, unknown>[]): Promise<void> {
  if (rows.length === 0) return;
  await runWrite((signal) =>
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (supabase.from(table as any) as any).upsert(rows, { onConflict: 'id' }).abortSignal(signal),
  );
}

/** Patch the given columns of one row. */
export async function updateRow(table: string, id: string, changes: Record<string, unknown>): Promise<void> {
  await runWrite((signal) =>
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (supabase.from(table as any) as any).update(changes).eq('id', id).abortSignal(signal),
  );
}

export async function removeRow(table: string, id: string): Promise<void> {
  await runWrite((signal) =>
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (supabase.from(table as any) as any).delete().eq('id', id).abortSignal(signal),
  );
}

export async function removeRowsBy(table: string, column: string, value: string): Promise<void> {
  await runWrite((signal) =>
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (supabase.from(table as any) as any).delete().eq(column, value).abortSignal(signal),
  );
}

/** Upsert one row on a table whose primary key is not `id` (e.g. settings.key). */
export async function upsertOn(table: string, row: Record<string, unknown>, conflictColumn: string): Promise<void> {
  await runWrite((signal) =>
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (supabase.from(table as any) as any).upsert(row, { onConflict: conflictColumn }).abortSignal(signal),
  );
}
