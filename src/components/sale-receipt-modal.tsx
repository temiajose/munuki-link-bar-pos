'use client';

import { useEffect, useState } from 'react';
import { Download, Printer, Scissors } from 'lucide-react';
import { Modal } from '@/components/ui/modal';
import { Button } from '@/components/ui/button';
import { getSaleItemsBySale } from '@/lib/offline-db';
import { escPosSupported, preparePaperCut, readAutoCutPreference, writeAutoCutPreference } from '@/lib/escpos';
import { lineName, printReceipt, receiptHtml } from '@/lib/receipt';
import { downloadExcel } from '@/lib/excel';
import { useSettingsStore } from '@/lib/settings-store';
import { formatDateTime } from '@/lib/utils';
import type { Product, Sale, SaleItem } from '@/types/database';

/** Any past sale: see it, print it again, or save it to Excel. */
export function SaleReceiptModal({ sale, products, onClose, actions }: {
  sale: Sale | null; products: Product[]; onClose: () => void; actions?: React.ReactNode;
}) {
  const settings = useSettingsStore();
  const [loaded, setLoaded] = useState<{ id: string; items: SaleItem[] } | null>(null);
  const [autoCut, setAutoCut] = useState(readAutoCutPreference);
  const [problem, setProblem] = useState<string | null>(null);

  useEffect(() => {
    if (!sale) return;
    let current = true;
    void getSaleItemsBySale(sale.id).then((items) => { if (current) setLoaded({ id: sale.id, items }); });
    return () => { current = false; };
  }, [sale]);

  if (!sale) return null;
  const items = loaded?.id === sale.id ? loaded.items : null;
  const productName = (id: string) => products.find((p) => p.id === id)?.name;
  const input = { sale, items: items ?? [], settings, productName, kind: sale.status === 'open' ? 'bill' as const : 'receipt' as const };

  const exportExcel = () => downloadExcel(`receipt-${sale.invoice_number}.xlsx`, [{
    name: 'Receipt',
    title: settings.storeName || 'Munuki Link Bar',
    facts: [
      ['Invoice', sale.invoice_number],
      ['Date', formatDateTime(sale.created_at)],
      ...(sale.table_name ? [['Table', sale.table_name] as [string, string]] : []),
      ...(sale.staff_name ? [['Served by', sale.staff_name] as [string, string]] : []),
      ...(sale.customer_name ? [['Customer', sale.customer_name] as [string, string]] : []),
      ['Payment', sale.payment_method],
    ],
    columns: ['Item', 'Quantity', `Price (${sale.currency})`, `Amount (${sale.currency})`],
    rows: input.items.map((i) => ({
      Item: lineName(i, productName) + (i.variant_label ? ` (${i.variant_label})` : ''),
      Quantity: i.quantity,
      [`Price (${sale.currency})`]: i.unit_price,
      [`Amount (${sale.currency})`]: i.total,
    })),
    totals: [
      ...(sale.discount > 0 ? [['Discount', -sale.discount] as [string, number]] : []),
      ['TOTAL', sale.total],
      ...(sale.payment_method === 'cash' && sale.amount_paid != null
        ? [['Cash received', sale.amount_paid], ['Change', sale.change_due ?? 0]] as [string, number][] : []),
    ],
  }]);

  return (
    <Modal open onClose={onClose} title={`Receipt ${sale.invoice_number}`}>
      <div className="space-y-4">
        <div className="rounded-lg border border-border bg-white p-3">
          {items ? (
            <iframe
              title="Receipt"
              srcDoc={receiptHtml(input)}
              className="mx-auto block w-[290px] bg-white"
              onLoad={(e) => {
                const doc = e.currentTarget.contentDocument;
                if (doc) e.currentTarget.style.height = `${doc.documentElement.scrollHeight + 8}px`;
              }}
            />
          ) : <p className="p-8 text-center text-sm text-muted-foreground">Loading items...</p>}
        </div>
        {problem && <p className="text-sm text-danger">{problem}</p>}
        {escPosSupported() && (
          <label className="flex items-center gap-2 text-sm text-muted-foreground">
            <input
              type="checkbox" checked={autoCut} className="h-4 w-4 accent-primary"
              onChange={(e) => { setAutoCut(e.target.checked); writeAutoCutPreference(e.target.checked); if (e.target.checked) void preparePaperCut(); }}
            />
            <Scissors className="h-4 w-4" /> Cut after printing
          </label>
        )}
        <div className="flex flex-wrap justify-end gap-2">
          {actions}
          <Button variant="outline" disabled={!items} onClick={() => void exportExcel()}><Download className="mr-2 h-4 w-4" /> Excel</Button>
          <Button disabled={!items} onClick={async () => setProblem(await printReceipt(input, autoCut))}><Printer className="mr-2 h-4 w-4" /> Print</Button>
        </div>
      </div>
    </Modal>
  );
}
