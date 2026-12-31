import { clsx, type ClassValue } from 'clsx';
import { twMerge } from 'tailwind-merge';
import { v4 as uuidv4 } from 'uuid';
import type { Sale } from '@/types/database';

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}

export function generateId(): string {
  return uuidv4();
}

export function generateInvoiceNumber(prefix: string): string {
  const date = new Date();
  const dateStr = date.getFullYear().toString().slice(-2) +
    String(date.getMonth() + 1).padStart(2, '0') +
    String(date.getDate()).padStart(2, '0');
  const random = Math.floor(Math.random() * 10000).toString().padStart(4, '0');
  return `${prefix}-${dateStr}-${random}`;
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
    year: 'numeric',
    month: 'short',
    day: 'numeric',
  });
}

export function formatDateTime(dateStr: string): string {
  return new Date(dateStr).toLocaleString('en-NG', {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export const DEFAULT_LOGO_PATH = '';

export function resolveLogoUrl(logoBase64: string | null): string {
  return logoBase64 || '';
}

/** Brand wordmark printed at the top of every receipt. */
export const RECEIPT_BRAND = 'MUNUKI LINK BAR';

/**
 * The shop's own name, as configured in Settings, printed under the brand
 * wordmark.
 */
export function receiptStoreLine(storeName?: string | null): string {
  const name = (storeName || '').trim();
  if (!name) return '';
  return name.toUpperCase() === RECEIPT_BRAND ? '' : name;
}

/** Bold, upright, centred brand line. No logo image on receipts. */
export function receiptHeaderBlock(storeName?: string | null): string {
  const store = receiptStoreLine(storeName);
  return `<div class="brand">${RECEIPT_BRAND}</div>${store ? `<div class="store-name">${escapeHtml(store)}</div>` : ''}`;
}

/** Escapes text interpolated into the print window's markup. */
export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/**
 * Thermal printers cannot print within roughly the top 8mm of the roll, and the
 * browser's print pipeline hands the page straight to the driver, so whatever
 * sits at the very top of the page is fed past the print head and lost. The
 * receipt used to lose the MUNUKI LINK BAR wordmark and the first line of the shop
 * address this way. This spacer burns that dead zone with blank paper so the
 * shop name and address always make it onto the receipt.
 */
export const RECEIPT_TOP_LEAD = '<div class="top-lead"></div>';

/**
 * Blank paper below the receipt so the printer's own cutter has something to
 * grab, and to keep the cut line clear of the last line of text. Only used when
 * auto-cut is off: with auto-cut on, `sendPaperCut` feeds the paper over
 * ESC/POS before cutting, and printing this spacer as well fed it twice.
 */
export const RECEIPT_CUT_FEED = '<div class="cut-feed"></div>';

export const RECEIPT_PRINT_CSS = `
@page { size: 72mm auto; margin: 0; }
* { margin: 0; padding: 0; box-sizing: border-box; }
/* 9px monospace keeps the 48-column receipt inside a 72mm roll. */
body {
  font-family: 'Menlo', 'DejaVu Sans Mono', 'Courier New', monospace;
  font-size: 9px;
  font-weight: 600;
  line-height: 1.3;
  width: 72mm;
  padding: 1.2mm;
  color: #000;
  background: #fff;
}
/* Clears the printer's non-printable top edge so the header is not cropped.
   This is the only top spacing that applies to every print path, because the
   page is printed with @page margin 0 and therefore starts at the very
   physical edge of the paper. A thermal roll cannot print within roughly
   10-15mm of the tear bar, so the previous 9mm sat inside the dead zone and
   cropped the shop name on every receipt. 20mm is a real gap that clears it
   with room to spare on 58mm and 80mm stock, whatever the driver does with
   the margins. */
.top-lead { height: 20mm; }
.brand {
  font-family: Arial, Helvetica, sans-serif;
  font-weight: 800;
  font-style: normal;
  font-size: 14pt;
  line-height: 1.1;
  letter-spacing: 0.2em;
  text-indent: 0.2em;
  text-align: center;
  text-transform: uppercase;
  margin: 0 0 1mm;
  color: #000;
}
/* The trading name, so the receipt says who issued it. */
.store-name {
  font-family: Arial, Helvetica, sans-serif;
  font-weight: 700;
  font-size: 8.5pt;
  line-height: 1.2;
  text-align: center;
  text-transform: uppercase;
  margin: 0 0 1.5mm;
  color: #000;
}
pre { white-space: pre; margin: 0; }
table { width: 100%; border-collapse: collapse; }
.cut-feed { height: 14mm; }
`;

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
  win.addEventListener('afterprint', markPrinted, { once: true });
  // Safety net: thermal jobs are quick, so a late timer still beats no cut.
  setTimeout(markPrinted, 6000);
  let fired = false;
  const go = () => {
    if (fired) return;
    fired = true;
    win.focus();
    win.print();
    setTimeout(() => win.close(), 300);
  };
  const imgs = Array.from(win.document.images);
  const pending = imgs.filter((img) => !img.complete).length;
  if (pending === 0) {
    setTimeout(go, 150);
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
