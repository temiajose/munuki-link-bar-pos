import { formatDate, printWindowWithImages, convertCurrency, type Currency } from '@/lib/utils';
import { formatTime } from '@/lib/clock';
import { hasBankDetails } from '@/lib/payment-instructions';
import { preparePaperCut, sendPaperCutWithRetry, sendTopFeed } from '@/lib/escpos';
import type { StoreSettings } from '@/lib/settings-store';
import type { Sale, SaleItem } from '@/types/database';

/**
 * One receipt for the whole system. The till, Sales and Invoices print this
 * exact page, and the preview shows the same HTML.
 *
 * The layout is a fixed 44-column monospace grid built from text, not CSS
 * boxes. Thermal drivers often drop borders, greys, custom font sizes and
 * @page widths, but every one of them prints spaces and fixed-width
 * characters. 44 columns at 10px Courier is ~70mm, filling the 72mm printable
 * width of an 80mm roll without clipping, wrapping or wasting paper.
 */
export interface ReceiptInput {
  sale: Sale;
  items: SaleItem[];
  settings: StoreSettings;
  /** Names for lines saved before the name was kept on the line itself. */
  productName?: (productId: string) => string | undefined;
  /** A bill is handed over before payment and says so. */
  kind?: 'receipt' | 'bill';
}

const esc = (v: unknown) => String(v ?? '')
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

const plain = (n: number, c: Currency) => Number(n || 0).toLocaleString('en-US', {
  useGrouping: false,
  minimumFractionDigits: c === 'USD' ? 2 : 0,
  maximumFractionDigits: c === 'USD' ? 2 : 0,
});

export const lineName = (i: SaleItem, lookup?: ReceiptInput['productName']) =>
  i.product_name || lookup?.(i.product_id) || 'Item no longer in stock list';

const W = 44;
const RULE = '-'.repeat(W);
const NAME_W = 20;
const QTY_W = 3;
const PRICE_W = 9;
const AMOUNT_W = 9;
const GRID_RULE = '-'.repeat(NAME_W) + '+' + '-'.repeat(QTY_W) + '+' + '-'.repeat(PRICE_W) + '+' + '-'.repeat(AMOUNT_W);

const fit = (s: string, w: number) => s.length <= w ? s : s.slice(0, w);
const left = (s: string, w: number) => fit(s, w).padEnd(w);
const right = (s: string, w: number) => fit(s, w).padStart(w);
const center = (s: string) => {
  if (s.length >= W) return fit(s, W);
  const space = W - s.length;
  const pad = Math.floor(space / 2);
  return ' '.repeat(pad) + s + ' '.repeat(space - pad);
};
const field = (label: string, value: string) => left(label, 14) + right(value, W - 14);
const row = (name: string, qty: string, price: string, amount: string) =>
  left(name, NAME_W) + '|' + right(qty, QTY_W) + '|' + right(price, PRICE_W) + '|' + right(amount, AMOUNT_W);
const blankName = ' '.repeat(W - NAME_W);

function wrap(text: string, width: number): string[] {
  const out: string[] = [];
  let line = '';
  for (const raw of String(text || '').split(/\s+/).filter(Boolean)) {
    let word = raw;
    if (!line) {
      while (word.length > width) { out.push(word.slice(0, width)); word = word.slice(width); }
      line = word;
    } else if (`${line} ${word}`.length <= width) {
      line = `${line} ${word}`;
    } else {
      out.push(line);
      while (word.length > width) { out.push(word.slice(0, width)); word = word.slice(width); }
      line = word;
    }
  }
  if (line) out.push(line);
  return out.length ? out : [''];
}

/** The exact text that is printed and shown in the receipt preview. */
export function receiptText({ sale, items, settings, productName, kind = 'receipt' }: ReceiptInput): string {
  const c: Currency = sale.currency === 'USD' ? 'USD' : 'SSP';
  const other: Currency = c === 'SSP' ? 'USD' : 'SSP';
  const store = settings.storeName || 'Munuki Link Bar';
  const lines: string[] = [];

  lines.push(center('THANK YOU FOR COMING!'));
  lines.push(center(store.toUpperCase()));
  for (const l of wrap(settings.address, W)) lines.push(center(l));
  for (const p of [settings.phone, settings.secondaryPhone].filter(Boolean)) lines.push(center(`Tel: ${p}`));
  if (settings.licenseNumber) lines.push(center(`Licence: ${settings.licenseNumber}`));

  lines.push(sale.status === 'cancelled' ? center('VOIDED SALE') : kind === 'bill' ? center('BILL, NOT YET PAID') : center('SALES RECEIPT'));
  lines.push(RULE);
  lines.push(field('Invoice', sale.invoice_number));
  lines.push(field('Date', `${formatDate(sale.created_at)}, ${formatTime(sale.created_at)}`));
  if (sale.table_name) lines.push(field('Table', sale.table_name));
  if (sale.staff_name) lines.push(field('Served by', sale.staff_name));
  if (sale.customer_name) lines.push(field('Customer', sale.customer_name));
  lines.push(GRID_RULE);
  lines.push(row('ITEM', 'QTY', 'PRICE', 'AMOUNT'));
  lines.push(GRID_RULE);

  if (items.length) {
    for (const i of items) {
      const name = lineName(i, productName) + (i.variant_label ? ` (${i.variant_label})` : '');
      const parts = wrap(name, NAME_W);
      lines.push(row(parts[0], String(i.quantity), plain(i.unit_price, c), plain(i.total, c)));
      for (const more of parts.slice(1)) lines.push(left(more, NAME_W) + blankName);
    }
  } else {
    lines.push('No item lines were saved with this sale.');
  }

  lines.push(GRID_RULE);
  if (sale.discount > 0) lines.push(field('Discount', `-${plain(sale.discount, c)}`));
  const count = items.reduce((n, i) => n + Number(i.quantity || 0), 0);
  lines.push(left(`TOTAL (${count}) ${c}`, 22) + right(plain(sale.total, c), 22));
  lines.push(RULE);

  if (kind === 'bill') {
    if (settings.exchangeRate > 0) {
      lines.push(field(`Or in ${other}`, `${other} ${plain(convertCurrency(sale.total, c, other, settings.exchangeRate), other)}`));
    }
  } else {
    const paidBy = { cash: 'Cash', card: 'Card', transfer: 'Bank transfer', credit: 'On credit, not yet paid' }[sale.payment_method] || sale.payment_method;
    lines.push(field('Payment', paidBy));
    if (sale.payment_method === 'cash' && sale.amount_paid != null) {
      lines.push(field('Cash received', plain(sale.amount_paid, c)));
      lines.push(field('Change', plain(sale.change_due ?? 0, c)));
    }
    if (sale.payment_method === 'transfer' && hasBankDetails({
      bankName: settings.bankName, bankAccountName: settings.bankAccountName,
      bankAccountNumber: settings.bankAccountNumber, whatsappNumber: settings.whatsappNumber,
    })) {
      lines.push(field('Bank', settings.bankName));
      lines.push(field('Account', settings.bankAccountNumber));
      if (settings.bankAccountName) lines.push(field('Acc name', settings.bankAccountName));
    }
  }

  lines.push('');
  lines.push(center('Powered by Cyberville Bar POS'));
  return lines.join('\n');
}

const CSS = `
@page { size: auto; margin: 0; }
* { margin: 0; padding: 0; box-sizing: border-box; }
html, body { background: #fff; color: #000; }
body { padding: 1mm 1mm 0; font-family: 'Courier New', Courier, monospace; }
pre { font: 10px/1.2 'Courier New', Courier, monospace; color: #000; white-space: pre; }
.cut { height: 3mm; }
`;

export function receiptHtml(input: ReceiptInput, cutFeed = false): string {
  return `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><title>${esc(input.sale.invoice_number)}</title><style>${CSS}</style></head><body>
<pre>${esc(receiptText(input))}</pre>
${cutFeed ? '<div class="cut"></div>' : ''}
</body></html>`;
}

/** Call from a click: browsers only allow the print window and the printer port then. */
export async function printReceipt(input: ReceiptInput, autoCut: boolean): Promise<string | null> {
  const w = window.open('', '_blank', 'width=340,height=700');
  if (!w) return 'The browser blocked the print window. Allow pop-ups for this site and print again.';
  const html = receiptHtml(input, !autoCut);
  w.document.open();
  w.document.write(html);
  w.document.close();
  // Fed in the printer's own units, so the header clears the edge it cannot print on.
  if (autoCut && await preparePaperCut()) await sendTopFeed();
  printWindowWithImages(w, () => { if (autoCut) void sendPaperCutWithRetry(); });
  return null;
}
