'use client';

import { useState, useEffect, useCallback, useRef } from 'react';
import { AuthGuard } from '@/components/auth-guard';
import { AppShell } from '@/components/layout/app-shell';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Modal } from '@/components/ui/modal';
import { FileText, Printer, Download, Search, Eye, ShoppingCart, Scissors } from 'lucide-react';
import { getAllSales, getSaleItemsBySale, getAllProducts } from '@/lib/offline-db';
import { seedLocalData } from '@/lib/seed-data';
import { useSettingsStore } from '@/lib/settings-store';
import { useAuthStore } from '@/lib/auth';
import { normalizeBranch } from '@/lib/branches';
import { useRemoteRefresh } from '@/lib/use-remote-refresh';
import { formatCurrency, formatDate } from '@/lib/utils';
import { paymentInstructionsText, hasBankDetails } from '@/lib/payment-instructions';
import {
  RECEIPT_BRAND, RECEIPT_CUT_FEED, RECEIPT_PRINT_CSS, RECEIPT_TOP_LEAD,
  printWindowWithImages, receiptHeaderBlock, receiptStoreLine,
} from '@/lib/utils';
import {
  escPosSupported, preparePaperCut, sendPaperCutWithRetry, sendTopFeed,
  readAutoCutPreference, writeAutoCutPreference,
} from '@/lib/escpos';
import { variantLabel } from '@/lib/variants';
import type { Sale, SaleItem, Product } from '@/types/database';
import * as XLSX from 'xlsx';

export default function InvoicesPage() {
  const settings = useSettingsStore();
  const { activeBranch, dashboardBranch, user } = useAuthStore();
  const isOwner = user?.role === 'owner';
  const branch = isOwner ? (dashboardBranch === 'all' ? activeBranch : dashboardBranch) : normalizeBranch(activeBranch);
  const [sales, setSales] = useState<Sale[]>([]);
  const [products, setProducts] = useState<Product[]>([]);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState('');
  const [viewing, setViewing] = useState<Sale | null>(null);
  const [viewItems, setViewItems] = useState<(SaleItem & { productName: string })[]>([]);
  const receiptRef = useRef<HTMLDivElement>(null);
  const [autoCut, setAutoCut] = useState(readAutoCutPreference);
  const autoCutRef = useRef(autoCut);

  const toggleAutoCut = async (next: boolean) => {
    autoCutRef.current = next;
    setAutoCut(next);
    writeAutoCutPreference(next);
    if (next) await preparePaperCut();
  };

  const load = useCallback(async () => {
    await seedLocalData();
    const [s, p] = await Promise.all([getAllSales(branch), getAllProducts(branch)]);
    setSales(s);
    setProducts(p);
    setLoading(false);
  }, [branch]);

  useEffect(() => { load(); }, [load]);

  // Live refresh when another device records a sale in realtime.
  useRemoteRefresh(['sales', 'sale_items'], load);

  const productName = (id: string) => products.find(p => p.id === id)?.name || 'Unknown';
  const variantLabelFor = (productId: string, variantId: string | null) => {
    if (!variantId) return '';
    const variant = products.find(p => p.id === productId)?.variants?.find(v => v.id === variantId);
    return variantLabel(variant);
  };

  const filtered = sales.filter(s =>
    s.invoice_number.toLowerCase().includes(search.toLowerCase()) ||
    s.id.toLowerCase().includes(search.toLowerCase())
  );

  const viewInvoice = async (sale: Sale) => {
    const items = await getSaleItemsBySale(sale.id);
    setViewItems(items.map(i => ({ ...i, productName: productName(i.product_id) })));
    setViewing(sale);
  };

  const printReceipt = async () => {
    if (!receiptRef.current) return;
    const w = window.open('', '_blank', 'width=320,height=600');
    if (!w) return;
    w.document.write(`<html><head><title>Invoice ${viewing?.invoice_number}</title><style>
      ${RECEIPT_PRINT_CSS}
      /* The receipt markup reuses screen utility classes, which have no
         stylesheet in this window, so the ones that carry layout are restated. */
      .center, .text-center { text-align: center; }
      .bold, .font-bold { font-weight: 700; }
      .block { display: block; }
      .text-right { text-align: right; }
      .flex { display: flex; justify-content: space-between; gap: 6px; }
      .grid { display: grid; grid-template-columns: 1fr 1fr; gap: 0 6px; font-size: 9px; }
      .grid > :nth-child(even) { text-align: right; }
      .border-t { border-top: 1px dashed #000; margin: 2mm 0; }
      table { width: 100%; font-size: 9px; }
      th, td { padding: 1px 0; }
      th:not(:first-child), td:not(:first-child) { text-align: right; }
    </style></head><body>`);
    w.document.write(RECEIPT_TOP_LEAD);
    w.document.write(receiptHeaderBlock(settings.legalName || settings.storeName));
    const receiptContent = receiptRef.current.cloneNode(true) as HTMLElement;
    receiptContent.querySelector('[data-receipt-wordmark]')?.remove();
    w.document.write(receiptContent.innerHTML);
    // With auto-cut on, `sendPaperCut` already feeds the paper (ESC d) before
    // cutting. Printing a trailing spacer as well fed it twice, leaving a long
    // blank tail that the cut then trimmed. One feed, one predictable gap.
    if (!autoCutRef.current) w.document.write(RECEIPT_CUT_FEED);
    w.document.write('</body></html>');
    w.document.close();
    if (autoCutRef.current && await preparePaperCut()) {
      await sendTopFeed();
    }
    printWindowWithImages(w, () => {
      if (!autoCutRef.current) return;
      void sendPaperCutWithRetry();
    });
  };

  const exportInvoice = () => {
    if (!viewing) return;
    const data = viewItems.map(i => ({
      Product: i.productName,
      Variant: variantLabelFor(i.product_id, i.variant_id),
      Qty: i.quantity,
      'Unit Price': i.unit_price,
      Discount: i.discount,
      Total: i.total,
    }));
    data.push({ Product: 'SUBTOTAL', Variant: '', Qty: 0, 'Unit Price': 0, Discount: 0, Total: viewing.subtotal });
    data.push({ Product: 'TAX', Variant: '', Qty: 0, 'Unit Price': 0, Discount: 0, Total: viewing.tax });
    data.push({ Product: 'TOTAL', Variant: '', Qty: 0, 'Unit Price': 0, Discount: 0, Total: viewing.total });
    const ws = XLSX.utils.json_to_sheet(data);
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, 'Invoice');
    XLSX.writeFile(wb, `invoice-${viewing.invoice_number}.xlsx`);
  };

  const statusColor = (s: string) => s === 'completed' ? 'success' : s === 'returned' ? 'warning' : 'danger';
  const payColor = (p: string) => p === 'cash' ? 'success' : p === 'card' ? 'info' : p === 'credit' ? 'warning' : 'default';

  return (
    <AuthGuard>
      <AppShell>
      <div className="space-y-6">
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
          <div>
            <h1 className="text-2xl font-bold flex items-center gap-2"><FileText className="w-6 h-6" /> Invoices</h1>
            <p className="text-sm text-muted-foreground">{sales.length} invoices generated from sales</p>
          </div>
        </div>

        <Card>
          <CardContent className="p-4">
            <div className="relative">
              <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-muted-foreground" />
              <input
                placeholder="Search by invoice number..."
                value={search}
                onChange={e => setSearch(e.target.value)}
                className="w-full h-10 pl-10 pr-4 rounded-lg border border-border bg-white text-sm focus:outline-none focus:ring-2 focus:ring-primary"
              />
            </div>
          </CardContent>
        </Card>

        <Card>
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-border bg-muted/50">
                  <th className="text-left p-3 font-medium">Invoice #</th>
                  <th className="text-left p-3 font-medium">Date</th>
                  <th className="text-right p-3 font-medium">Total</th>
                  <th className="text-left p-3 font-medium">Payment</th>
                  <th className="text-left p-3 font-medium">Status</th>
                  <th className="text-right p-3 font-medium">Actions</th>
                </tr>
              </thead>
              <tbody>
                {filtered.map(s => (
                  <tr key={s.id} className="border-b border-border hover:bg-muted/30">
                    <td className="p-3 font-mono text-xs font-medium">{s.invoice_number}</td>
                    <td className="p-3 text-muted-foreground text-xs">{formatDate(s.created_at)}</td>
                    <td className="p-3 text-right font-medium">{formatCurrency(s.total, s.currency)}</td>
                    <td className="p-3"><Badge variant={payColor(s.payment_method)}>{s.payment_method}</Badge></td>
                    <td className="p-3"><Badge variant={statusColor(s.status)}>{s.status}</Badge></td>
                    <td className="p-3 text-right">
                      <Button variant="ghost" size="sm" onClick={() => viewInvoice(s)}><Eye className="w-4 h-4" /></Button>
                    </td>
                  </tr>
                ))}
                {filtered.length === 0 && (
                  <tr><td colSpan={6} className="p-8 text-center text-muted-foreground"><FileText className="w-12 h-12 mx-auto mb-2 opacity-30" />{search ? 'No invoices match' : 'No invoices yet'}</td></tr>
                )}
              </tbody>
            </table>
          </div>
        </Card>
      </div>

      <Modal open={!!viewing} onClose={() => setViewing(null)} title={`Invoice ${viewing?.invoice_number || ''}`}>
        {viewing && (
          <div className="space-y-4">
            <div className="bg-white border border-border rounded-lg p-4" ref={receiptRef}>
              <div className="text-center mb-2">
                <p data-receipt-wordmark className="font-extrabold text-xl tracking-[0.35em] pl-[0.35em]">{RECEIPT_BRAND}</p>
                {receiptStoreLine(settings.legalName || settings.storeName) && (
                  <p className="text-[11px] font-bold uppercase tracking-wide text-foreground -mt-1">{receiptStoreLine(settings.legalName || settings.storeName)}</p>
                )}
                <p className="text-xs text-muted-foreground">{settings.address || 'Munuki Suk Libya, Juba, South Sudan'}</p>
                <p className="text-xs text-muted-foreground">Tel: {settings.phone || '+211925172226'}</p>
                {settings.secondaryPhone && <p className="text-xs text-muted-foreground">Tel: {settings.secondaryPhone}</p>}
              </div>
              <div className="border-t border-dashed border-border my-2" />
              <p className="text-center font-bold text-sm mb-2">INVOICE</p>
              <div className="grid grid-cols-2 gap-1 text-xs mb-2">
                <span className="text-muted-foreground">Invoice:</span><span className="text-right font-mono">{viewing.invoice_number}</span>
                <span className="text-muted-foreground">Date:</span><span className="text-right">{formatDate(viewing.created_at)}</span>
                <span className="text-muted-foreground">Payment:</span><span className="text-right uppercase">{viewing.payment_method}</span>
                <span className="text-muted-foreground">Status:</span><span className="text-right capitalize">{viewing.status}</span>
              </div>
              <div className="border-t border-dashed border-border my-2" />
              <table className="w-full text-xs mb-2">
                <thead><tr className="border-b border-border"><th className="text-left py-1">Item</th><th className="text-right py-1">Qty</th><th className="text-right py-1">Price</th><th className="text-right py-1">Total</th></tr></thead>
                <tbody>
                  {viewItems.map((item, i) => {
                    const variant = variantLabelFor(item.product_id, item.variant_id);
                    return (
                      <tr key={i} className="border-b border-border/50">
                        <td className="py-1 max-w-[120px] truncate">
                          {item.productName}
                          {variant && <span className="block text-[10px] text-muted-foreground">{variant}</span>}
                        </td>
                        <td className="text-right py-1">{item.quantity}</td>
                        <td className="text-right py-1">{formatCurrency(item.unit_price, viewing.currency)}</td>
                        <td className="text-right py-1 font-medium">{formatCurrency(item.total, viewing.currency)}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
              <div className="border-t border-dashed border-border my-2" />
              <div className="text-xs space-y-1">
                <div className="flex justify-between"><span className="text-muted-foreground">Subtotal</span><span>{formatCurrency(viewing.subtotal, viewing.currency)}</span></div>
                <div className="flex justify-between"><span className="text-muted-foreground">Tax</span><span>{formatCurrency(viewing.tax, viewing.currency)}</span></div>
                <div className="flex justify-between font-bold text-sm border-t border-border pt-1"><span>TOTAL</span><span>{formatCurrency(viewing.total, viewing.currency)}</span></div>
                {viewing.payment_method === 'cash' && viewing.amount_paid != null && (
                  <>
                    <div className="flex justify-between"><span className="text-muted-foreground">Paid</span><span>{formatCurrency(viewing.amount_paid, viewing.currency)}</span></div>
                    <div className="flex justify-between"><span className="text-muted-foreground">Change</span><span>{formatCurrency(viewing.change_due ?? 0, viewing.currency)}</span></div>
                  </>
                )}
              </div>
              {viewing.payment_method === 'transfer' && hasBankDetails({
                bankName: settings.bankName,
                bankAccountName: settings.bankAccountName,
                bankAccountNumber: settings.bankAccountNumber,
                whatsappNumber: settings.whatsappNumber,
              }) && (
                <>
                  {/* The same 48-column block the POS prints, so a transfer
                      invoice cannot contradict the till receipt. `pre` is what
                      keeps the fixed-width alignment in the print window. */}
                  <div className="border-t border-dashed border-border my-2" />
                  <pre className="text-[9px] leading-[1.3]">{paymentInstructionsText({
                    bankName: settings.bankName,
                    bankAccountName: settings.bankAccountName,
                    bankAccountNumber: settings.bankAccountNumber,
                    whatsappNumber: settings.whatsappNumber,
                    amount: viewing.total,
                    currency: viewing.currency,
                    reference: viewing.invoice_number,
                  }, 48)}</pre>
                </>
              )}
              <p className="text-center text-xs text-muted-foreground mt-3">Thank you for your purchase!</p>
            </div>

            <div className="flex gap-2 justify-end pt-2 items-center">
              {escPosSupported() && (
                <label className="mr-auto flex items-center gap-1.5 text-xs text-muted-foreground cursor-pointer select-none">
                  <input
                    type="checkbox"
                    checked={autoCut}
                    onChange={(e) => void toggleAutoCut(e.target.checked)}
                    className="w-3.5 h-3.5 accent-primary"
                  />
                  <Scissors className="w-3.5 h-3.5" />
                  Cut after printing
                </label>
              )}
              <Button variant="outline" onClick={exportInvoice}><Download className="w-4 h-4 mr-2" /> Export Excel</Button>
              <Button onClick={printReceipt}><Printer className="w-4 h-4 mr-2" /> Print</Button>
            </div>
          </div>
        )}
      </Modal>
      </AppShell>
    </AuthGuard>
  );
}
