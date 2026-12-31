import { formatDate, printWindowWithImages, convertCurrency, type Currency } from '@/lib/utils';
import { formatTime } from '@/lib/clock';
import { paymentInstructionsText, hasBankDetails } from '@/lib/payment-instructions';
import { preparePaperCut, sendPaperCutWithRetry, sendTopFeed } from '@/lib/escpos';
import type { StoreSettings } from '@/lib/settings-store';
import type { Sale, SaleItem } from '@/types/database';

/**
 * One receipt for the whole system. The till, Sales and Invoices each had their
 * own version, and they disagreed. What is shown on screen is this same page.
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

const money = (n: number, c: Currency) => Number(n || 0).toLocaleString('en-US', c === 'USD'
  ? { minimumFractionDigits: 2, maximumFractionDigits: 2 } : { maximumFractionDigits: 0 });

export const lineName = (i: SaleItem, lookup?: ReceiptInput['productName']) =>
  i.product_name || lookup?.(i.product_id) || 'Item no longer in stock list';

// Thermal heads print pure black only: no greys, no hairlines under a dot.
// 72mm is the printable width of an 80mm roll.
const CSS = `
@page { size: 72mm auto; margin: 0; }
* { margin: 0; padding: 0; box-sizing: border-box; }
body { width: 72mm; padding: 4mm 1.5mm 2mm; background: #fff; color: #000; font: 600 11px/1.3 Arial, Helvetica, sans-serif; }
h1 { font-size: 19px; font-weight: 800; text-align: center; line-height: 1.15; text-transform: uppercase; }
.c { text-align: center; }
.kind { margin: 2mm 0; padding: 1mm 0; border-top: 1.5px solid #000; border-bottom: 1.5px solid #000; text-align: center; font-size: 13px; font-weight: 800; }
.meta { width: 100%; border-collapse: collapse; margin-bottom: 2mm; }
.meta td { padding: .3mm 0; vertical-align: top; }
.meta td + td { text-align: right; }
.items { width: 100%; border-collapse: collapse; table-layout: fixed; }
.items th, .items td { border: 1px solid #000; padding: 1mm; vertical-align: top; }
.items th { font-weight: 800; text-align: left; }
.items .q { width: 9mm; text-align: center; }
.items .p { width: 14.5mm; text-align: right; }
.items .a { width: 17mm; text-align: right; }
.items td.n { overflow-wrap: anywhere; }
.items td.p, .items td.a { font-variant-numeric: tabular-nums; white-space: nowrap; }
.items tfoot td { font-size: 14px; font-weight: 800; border-top-width: 2px; }
.items tr { break-inside: avoid; }
.note { border: 1px dashed #000; padding: 1.5mm; margin-top: 2mm; }
pre { margin-top: 2mm; font: 600 8.6px/1.3 'Courier New', monospace; white-space: pre; }
.foot { margin-top: 3mm; text-align: center; }
.cut { height: 14mm; }
`;

export function receiptHtml({ sale, items, settings, productName, kind = 'receipt' }: ReceiptInput, cutFeed = false): string {
  const c = sale.currency;
  const row = (label: string, value: string) => `<tr><td>${esc(label)}</td><td>${esc(value)}</td></tr>`;
  const count = items.reduce((n, i) => n + i.quantity, 0);
  const paidBy = { cash: 'Cash', card: 'Card', transfer: 'Bank transfer', credit: 'On credit, not yet paid' }[sale.payment_method];
  const bank = {
    bankName: settings.bankName, bankAccountName: settings.bankAccountName, bankAccountNumber: settings.bankAccountNumber,
    whatsappNumber: settings.whatsappNumber, amount: sale.total, currency: c, reference: sale.invoice_number,
  };
  const other: Currency = c === 'SSP' ? 'USD' : 'SSP';
  return `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><title>${esc(sale.invoice_number)}</title><style>${CSS}</style></head><body>
<h1>${esc(settings.storeName || 'Munuki Link Bar')}</h1>
<p class="c">${esc(settings.address)}</p>
${[settings.phone, settings.secondaryPhone].filter(Boolean).map((p) => `<p class="c">Tel: ${esc(p)}</p>`).join('')}
${settings.licenseNumber ? `<p class="c">Licence: ${esc(settings.licenseNumber)}</p>` : ''}
<p class="kind">${sale.status === 'cancelled' ? 'VOIDED SALE' : kind === 'bill' ? 'BILL, NOT YET PAID' : 'SALES RECEIPT'}</p>
<table class="meta">
${row('Invoice', sale.invoice_number)}
${row('Date', `${formatDate(sale.created_at)}, ${formatTime(sale.created_at)}`)}
${sale.table_name ? row('Table', sale.table_name) : ''}
${sale.staff_name ? row('Served by', sale.staff_name) : ''}
${sale.customer_name ? row('Customer', sale.customer_name) : ''}
</table>
${items.length ? `<table class="items">
<thead><tr><th>Item</th><th class="q">Qty</th><th class="p">Price</th><th class="a">Amount</th></tr></thead>
<tbody>${items.map((i) => `<tr><td class="n">${esc(lineName(i, productName))}${i.variant_label ? `<br>${esc(i.variant_label)}` : ''}</td><td class="q">${i.quantity}</td><td class="p">${money(i.unit_price, c)}</td><td class="a">${money(i.total, c)}</td></tr>`).join('')}</tbody>
<tfoot>
${sale.discount > 0 ? `<tr><td colspan="3">Discount</td><td class="a">-${money(sale.discount, c)}</td></tr>` : ''}
<tr><td colspan="2">TOTAL (${count})</td><td colspan="2" class="a">${c} ${money(sale.total, c)}</td></tr>
</tfoot></table>`
    : `<p class="note">The items on this sale were not saved when it was made, so only the total is known.</p>
<table class="items"><tfoot><tr><td>TOTAL</td><td class="a" style="width:32mm">${c} ${money(sale.total, c)}</td></tr></tfoot></table>`}
<table class="meta" style="margin-top:2mm">
${kind === 'bill' ? (settings.exchangeRate > 0 ? row(`Or in ${other}`, `${other} ${money(convertCurrency(sale.total, c, other, settings.exchangeRate), other)}`) : '') : row('Payment', paidBy)}
${kind === 'receipt' && sale.payment_method === 'cash' && sale.amount_paid != null
    ? row('Cash received', `${c} ${money(sale.amount_paid, c)}`) + row('Change', `${c} ${money(sale.change_due ?? 0, c)}`) : ''}
</table>
${sale.payment_method === 'transfer' && kind === 'receipt' && hasBankDetails(bank) ? `<pre>${esc(paymentInstructionsText(bank, 48))}</pre>` : ''}
<p class="foot">Thank you for coming to ${esc(settings.storeName || 'Munuki Link Bar')}</p>
<p class="c">Powered by Cyberville Bar POS</p>
${cutFeed ? '<div class="cut"></div>' : ''}
</body></html>`;
}

/** Call from a click: browsers only allow the print window and the printer port then. */
export async function printReceipt(input: ReceiptInput, autoCut: boolean): Promise<string | null> {
  const w = window.open('', '_blank', 'width=320,height=640');
  if (!w) return 'The browser blocked the print window. Allow pop-ups for this site and print again.';
  w.document.write(receiptHtml(input, !autoCut));
  w.document.close();
  // Fed in the printer's own units, so the header clears the edge it cannot print on.
  if (autoCut && await preparePaperCut()) await sendTopFeed();
  printWindowWithImages(w, () => { if (autoCut) void sendPaperCutWithRetry(); });
  return null;
}
