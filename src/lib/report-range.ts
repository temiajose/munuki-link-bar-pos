/**
 * The reporting period.
 *
 * Reports used to filter only one card by date while every other figure on the
 * page was silently all-time, so the same screen mixed "today" with "since
 * opening" and read as nonsense. Everything now derives from one range built
 * here, so a period means the same thing to every section and to the export.
 */

import { shopDay, shopNow } from '@/lib/clock';

export type PeriodPreset =
  | 'today' | 'yesterday' | 'week' | 'lastWeek' | 'month' | 'lastMonth' | 'custom';

export interface DateRange {
  /** Local calendar day, `YYYY-MM-DD`, inclusive. */
  from: string;
  /** Local calendar day, `YYYY-MM-DD`, inclusive. */
  to: string;
}

/**
 * The shop's calendar day for a moment. Always Juba's day, so a sale rung up at
 * 23:30 stays on the day it happened even on a device set to another zone.
 */
export function dateKey(d: Date): string {
  return shopDay(d);
}

export function todayKey(now: Date = shopNow()): string {
  return shopDay(now);
}

/** Noon UTC on a `YYYY-MM-DD` key: the same calendar day in Juba. */
export function parseKey(key: string): Date {
  return new Date(`${key}T12:00:00Z`);
}

const toKey = (d: Date) => d.toISOString().slice(0, 10);

function addDays(key: string, n: number): string {
  const d = parseKey(key);
  d.setUTCDate(d.getUTCDate() + n);
  return toKey(d);
}

/** Weeks run Monday to Sunday, the way a trading week is counted. */
function startOfWeek(key: string): string {
  const day = parseKey(key).getUTCDay(); // 0 = Sunday
  return addDays(key, day === 0 ? -6 : 1 - day);
}

const startOfMonth = (key: string) => `${key.slice(0, 7)}-01`;

/**
 * Turns the chosen control into the range it means. A custom range whose dates
 * were entered the wrong way round is swapped rather than silently matching
 * nothing, and is capped at the first day when only one end was filled in.
 */
export function resolveRange(
  preset: PeriodPreset,
  custom: { from: string; to: string },
  now: Date = shopNow(),
): DateRange {
  const today = todayKey(now);
  switch (preset) {
    case 'yesterday': {
      const y = addDays(today, -1);
      return { from: y, to: y };
    }
    case 'week':
      return { from: startOfWeek(today), to: today };
    case 'lastWeek': {
      const from = addDays(startOfWeek(today), -7);
      return { from, to: addDays(from, 6) };
    }
    case 'month':
      return { from: startOfMonth(today), to: today };
    case 'lastMonth': {
      const to = addDays(startOfMonth(today), -1);
      return { from: startOfMonth(to), to };
    }
    case 'custom': {
      const from = custom.from || today;
      const to = custom.to || from;
      return from <= to ? { from, to } : { from: to, to: from };
    }
    case 'today':
    default:
      return { from: today, to: today };
  }
}

/** Inclusive membership test against a `YYYY-MM-DD` key. */
export function inRange(key: string, range: DateRange): boolean {
  return key >= range.from && key <= range.to;
}

/** Every day in the range, oldest first. */
export function eachDay(range: DateRange): string[] {
  const out: string[] = [];
  // Capped, so a reversed or malformed range cannot loop forever.
  for (let day = range.from; day <= range.to && out.length < 400; day = addDays(day, 1)) out.push(day);
  return out;
}

export function daysInRange(range: DateRange): number {
  return eachDay(range).length;
}

/** Human label for the range, used in headings and export filenames. */
export function rangeLabel(range: DateRange, now: Date = shopNow()): string {
  const today = todayKey(now);
  if (range.from === range.to) {
    if (range.from === today) return 'Today';
    if (range.from === addDays(today, -1)) return 'Yesterday';
    return formatLong(range.from);
  }
  return `${formatLong(range.from)} – ${formatLong(range.to)}`;
}

function formatLong(key: string): string {
  return parseKey(key).toLocaleDateString('en-GB', {
    day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC',
  });
}

/** Compact form for export filenames. */
export function rangeSlug(range: DateRange): string {
  return range.from === range.to ? range.from : `${range.from}_to_${range.to}`;
}
