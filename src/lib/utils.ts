import { clsx, type ClassValue } from 'clsx';
import { twMerge } from 'tailwind-merge';
import { v4 as uuidv4 } from 'uuid';
import { SHOP_TIME_ZONE } from '@/lib/clock';
import type { Sale } from '@/types/database';

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}

export function generateId(): string {
  return uuidv4();
}

export type Currency = 'SSP' | 'USD';

export function formatCurrency(amount: number, currency: Currency = 'SSP'): string {
  if (currency === 'USD') {
    return `$${amount.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  }
  return `SSP ${amount.toLocaleString('en-SS', { minimumFractionDigits: 0, maximumFractionDigits: 0 })}`;
}

export function convertCurrency(amount: number, from: Currency, to: Currency, rate: number): number {
  if (from === to) return amount;
  if (from === 'USD' && to === 'SSP') return Math.round(amount * rate);
  if (from === 'SSP' && to === 'USD') return Number((amount / rate).toFixed(2));
  return amount;
}

export function formatCurrencyPair(amount: number, currency: Currency, rate: number): string {
  const other: Currency = currency === 'SSP' ? 'USD' : 'SSP';
  const converted = convertCurrency(amount, currency, other, rate);
  return `${formatCurrency(amount, currency)} (${formatCurrency(converted, other)})`;
}

export interface CashTenderTotals {
  collected: Record<Currency, number>;
  change: Record<Currency, number>;
  net: Record<Currency, number>;
}

/**
 * Cash-drawer totals for a set of sales, split by currency because SSP and USD
 * are counted separately. `collected` is what customers handed over,
 * `change` is what was handed back, and `net` is the sale totals — the cash
 * the drawer should hold. Net comes from the sale total rather than
 * collected minus change so sales recorded before tendering existed still
 * count; for a fully tendered day the two agree.
 */
export function summarizeCashTender(sales: Sale[]): CashTenderTotals {
  const totals: CashTenderTotals = {
    collected: { SSP: 0, USD: 0 },
    change: { SSP: 0, USD: 0 },
    net: { SSP: 0, USD: 0 },
  };
  for (const sale of sales) {
    if (sale.payment_method !== 'cash') continue;
    const currency = sale.currency as Currency;
    if (currency !== 'USD' && currency !== 'SSP') continue;
    totals.net[currency] += Number(sale.total) || 0;
    totals.collected[currency] += Number(sale.amount_paid) || 0;
    totals.change[currency] += Number(sale.change_due) || 0;
  }
  return totals;
}

/**
 * Reports lead with the dollar figure, because that is the number anyone
 * outside the shop can act on, and carry the SSP total in brackets behind it:
 * "($35.67) SSP 265,000".
 *
 * The rate is the one an admin set in Settings, so the same figure is quoted
 * everywhere and changing it moves the whole report together. A figure already
 * in dollars needs no second currency and is returned untouched — repeating it
 * as "($35.67) $35.67" would only crowd the line.
 */
export function formatUsdFirst(amount: number, currency: Currency, rate: number): string {
  if (!Number.isFinite(amount)) return formatCurrency(0, currency);
  if (currency === 'USD') return formatCurrency(amount, 'USD');
  // A loss has to read as minus-dollars. Building the sign into the number
  // renders it as "($-248.72)", which reads as a positive with a stray dash.
  const usd = convertCurrency(amount, 'SSP', 'USD', rate);
  const money = formatCurrency(Math.abs(usd), 'USD');
  return `(${usd < 0 ? '-' : ''}${money}) ${formatCurrency(amount, 'SSP')}`;
}

export function formatDate(dateStr: string): string {
  return new Date(dateStr).toLocaleDateString('en-NG', {
    timeZone: SHOP_TIME_ZONE,
    year: 'numeric',
    month: 'short',
    day: 'numeric',
  });
}

export function formatDateTime(dateStr: string): string {
  return new Date(dateStr).toLocaleString('en-NG', {
    timeZone: SHOP_TIME_ZONE,
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

/**
 * Opens a new window's print dialog only after any embedded images have
 * finished loading. If an image never fires (blocked or unreachable), a
 * fallback timer still prints so a missing image never blocks the receipt.
 *
 * `onPrinted` runs once the print job is handed off / the dialog closes, which
 * is where the ESC/POS paper cut is triggered from.
 */
export function printWindowWithImages(win: Window | null, onPrinted?: () => void): void {
  const firePrinted = () => { onPrinted?.(); };
  if (!win) {
    window.print();
    firePrinted();
    return;
  }
  let printed = false;
  const markPrinted = () => {
    if (printed) return;
    printed = true;
    firePrinted();
  };
  win.addEventListener('afterprint', () => {
    markPrinted();
    try { win.close(); } catch { /* already closed */ }
  }, { once: true });
  // Safety net: thermal jobs are quick, so a late timer still beats no cut.
  setTimeout(markPrinted, 6000);
  let fired = false;
  const go = () => {
    if (fired) return;
    fired = true;
    // Wait for two paints so the inline print stylesheet is definitely applied.
    // Closing the window shortly after print() can cancel the spool on some
    // browsers, so it is closed from afterprint instead.
    const raf = win.requestAnimationFrame || requestAnimationFrame;
    raf(() => raf(() => {
      try { win.focus(); win.print(); } catch { /* print cancelled */ }
    }));
  };
  const imgs = Array.from(win.document.images);
  const pending = imgs.filter((img) => !img.complete).length;
  if (pending === 0) {
    go();
    return;
  }
  let settled = 0;
  const onImg = () => {
    settled += 1;
    if (settled >= pending) go();
  };
  for (const img of imgs) {
    if (img.complete) continue;
    img.onload = onImg;
    img.onerror = onImg;
  }
  setTimeout(go, 2000);
}
