/**
 * The shop's clock.
 *
 * A till at Munuki ran about 15 hours fast, so every sale was dated tomorrow:
 * missing from today's report and wrong on the receipt. Each answer from the
 * server carries its time; the difference is remembered here, also for when
 * the internet is down, and the device's own clock is never trusted alone.
 */
export const SHOP_TIME_ZONE = 'Africa/Juba';
const KEY = 'munuki-clock-offset';

let offset: number | null = null;

function readOffset(): number {
  if (offset !== null) return offset;
  offset = 0;
  try { offset = Number(localStorage.getItem(KEY)) || 0; } catch { /* private mode */ }
  return offset;
}

export function learnServerTime(header: string | null, sentAt: number): void {
  const server = Number(header);
  if (!server) return;
  const received = Date.now();
  // Half the round trip is roughly how old the server's answer is.
  const next = Math.round(server + (received - sentAt) / 2 - received);
  if (Math.abs(next - readOffset()) < 2000) return;
  offset = next;
  try { localStorage.setItem(KEY, String(next)); } catch { /* private mode */ }
}

export function shopNow(): Date {
  return new Date(Date.now() + readOffset());
}

/** How wrong this device's own clock is, in minutes. */
export function clockErrorMinutes(): number {
  return Math.round(-readOffset() / 60_000);
}

const dayParts = new Intl.DateTimeFormat('en-CA', {
  timeZone: SHOP_TIME_ZONE, year: 'numeric', month: '2-digit', day: '2-digit',
});

/** The shop's calendar day for a moment, `YYYY-MM-DD`, whatever zone the device is set to. */
export function shopDay(d: Date): string {
  return dayParts.format(d);
}

export function formatTime(iso: string | Date): string {
  return new Date(iso).toLocaleTimeString('en-GB', { timeZone: SHOP_TIME_ZONE, hour: '2-digit', minute: '2-digit' });
}
