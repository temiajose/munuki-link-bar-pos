/**
 * The reporting period.
 *
 * Reports used to filter only one card by date while every other figure on the
 * page was silently all-time, so the same screen mixed "today" with "since
 * opening" and read as nonsense. Everything now derives from one range built
 * here, so a period means the same thing to every section and to the export.
 */

export type PeriodPreset =
  | 'today' | 'yesterday' | 'week' | 'lastWeek' | 'month' | 'lastMonth' | 'custom';

export interface DateRange {
  /** Local calendar day, `YYYY-MM-DD`, inclusive. */
  from: string;
  /** Local calendar day, `YYYY-MM-DD`, inclusive. */
  to: string;
}

/**
 * A local date key. `toISOString()` is deliberately not used anywhere near
 * these: it converts to UTC first, so a sale rung up at 23:30 in Juba lands on
 * tomorrow's report and a morning sale can disappear from the day it happened.
 */
export function dateKey(d: Date): string {
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  return `${d.getFullYear()}-${mm}-${dd}`;
}

export function todayKey(now: Date = new Date()): string {
  return dateKey(now);
}

/** Midnight local time on a `YYYY-MM-DD` key. */
export function parseKey(key: string): Date {
  const [y, m, d] = key.split('-').map(Number);
  return new Date(y, (m || 1) - 1, d || 1);
}

function addDays(d: Date, n: number): Date {
  const next = new Date(d);
  next.setDate(next.getDate() + n);
  return next;
}

/** Weeks run Monday to Sunday, the way a trading week is counted. */
function startOfWeek(d: Date): Date {
  const day = d.getDay(); // 0 = Sunday
  return addDays(d, day === 0 ? -6 : 1 - day);
}

function startOfMonth(d: Date): Date {
  return new Date(d.getFullYear(), d.getMonth(), 1);
}

function endOfMonth(d: Date): Date {
  return new Date(d.getFullYear(), d.getMonth() + 1, 0);
}

/**
 * Turns the chosen control into the range it means. A custom range whose dates
 * were entered the wrong way round is swapped rather than silently matching
 * nothing, and is capped at the first day when only one end was filled in.
 */
export function resolveRange(
  preset: PeriodPreset,
  custom: { from: string; to: string },
  now: Date = new Date(),
): DateRange {
  switch (preset) {
    case 'yesterday': {
      const y = addDays(now, -1);
      return { from: dateKey(y), to: dateKey(y) };
    }
    case 'week': {
      const s = startOfWeek(now);
      return { from: dateKey(s), to: dateKey(now) };
    }
    case 'lastWeek': {
      const s = addDays(startOfWeek(now), -7);
      return { from: dateKey(s), to: dateKey(addDays(s, 6)) };
    }
    case 'month': {
      return { from: dateKey(startOfMonth(now)), to: dateKey(now) };
    }
    case 'lastMonth': {
      const s = startOfMonth(addDays(startOfMonth(now), -1));
      return { from: dateKey(s), to: dateKey(endOfMonth(s)) };
    }
    case 'custom': {
      const from = custom.from || todayKey(now);
      const to = custom.to || from;
      return from <= to ? { from, to } : { from: to, to: from };
    }
    case 'today':
    default:
      return { from: dateKey(now), to: dateKey(now) };
  }
}

/** Inclusive membership test against a `YYYY-MM-DD` key. */
export function inRange(key: string, range: DateRange): boolean {
  return key >= range.from && key <= range.to;
}

/** Every day in the range, oldest first. */
export function eachDay(range: DateRange): string[] {
  const out: string[] = [];
  const end = parseKey(range.to);
  const cur = parseKey(range.from);
  // Guard against a reversed or malformed range producing an endless loop.
  let guard = 0;
  while (cur <= end && guard < 400) {
    out.push(dateKey(cur));
    cur.setDate(cur.getDate() + 1);
    guard++;
  }
  return out;
}

export function daysInRange(range: DateRange): number {
  return eachDay(range).length;
}

/** Human label for the range, used in headings and export filenames. */
export function rangeLabel(range: DateRange, now: Date = new Date()): string {
  const today = todayKey(now);
  if (range.from === range.to) {
    if (range.from === today) return 'Today';
    if (range.from === dateKey(addDays(parseKey(today), -1))) return 'Yesterday';
    return formatLong(range.from);
  }
  return `${formatLong(range.from)} – ${formatLong(range.to)}`;
}

function formatLong(key: string): string {
  return parseKey(key).toLocaleDateString('en-GB', {
    day: 'numeric', month: 'short', year: 'numeric',
  });
}

/** Compact form for export filenames. */
export function rangeSlug(range: DateRange): string {
  return range.from === range.to ? range.from : `${range.from}_to_${range.to}`;
}
