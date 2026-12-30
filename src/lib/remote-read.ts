/**
 * PostgREST answers at most `max-rows` rows per request (1000 on Supabase), so
 * a single `select('*')` silently truncates a table once it grows past that.
 * Every read that can span a whole table goes through here instead.
 *
 * The caller's query must have a stable order (the primary key is ideal):
 * without one, two pages can overlap or skip rows while the table is written
 * between requests.
 */

export const REMOTE_PAGE_SIZE = 1000;

export interface RemotePage<T> {
  data: T[] | null;
  error: { message: string; code?: string } | null;
}

export async function readAllPages<T>(
  page: (from: number, to: number) => PromiseLike<RemotePage<T>>,
  pageSize: number = REMOTE_PAGE_SIZE,
): Promise<RemotePage<T>> {
  const rows: T[] = [];
  for (let from = 0; ; from += pageSize) {
    const { data, error } = await page(from, from + pageSize - 1);
    // No partial result on failure: a caller that treats half a table as the
    // whole one would reconcile against a wrong picture.
    if (error) return { data: null, error };
    if (!data || data.length === 0) return { data: rows, error: null };
    rows.push(...data);
    // A short page means the table is exhausted.
    if (data.length < pageSize) return { data: rows, error: null };
  }
}
