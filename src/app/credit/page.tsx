'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import { AuthGuard } from '@/components/auth-guard';
import { AppShell } from '@/components/layout/app-shell';
import { SaleReceiptModal } from '@/components/sale-receipt-modal';
import { Card, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Modal } from '@/components/ui/modal';
import { EmptyState } from '@/components/ui/empty-state';
import { BookUser, Download } from 'lucide-react';
import { formatCurrency, formatDate, generateId, type Currency } from '@/lib/utils';
import { todayKey } from '@/lib/report-range';
import { getAllProducts, getAllSales, getCreditPayments, saleAction } from '@/lib/offline-db';
import { useRemoteRefresh } from '@/lib/use-remote-refresh';
import { downloadExcel } from '@/lib/excel';
import type { CreditPayment, Product, Sale } from '@/types/database';

const FIELD = 'mt-1 h-10 w-full rounded-lg border border-border bg-white px-3 text-sm focus:outline-none focus:ring-2 focus:ring-primary';
interface Debt { sale: Sale; repaid: number; owed: number }

export default function CreditPage() {
  const [sales, setSales] = useState<Sale[]>([]);
  const [payments, setPayments] = useState<CreditPayment[]>([]);
  const [products, setProducts] = useState<Product[]>([]);
  const [loading, setLoading] = useState(true);
  const [showPaid, setShowPaid] = useState(false);
  const [viewing, setViewing] = useState<Sale | null>(null);
  const [paying, setPaying] = useState<(Debt & { id: string }) | null>(null);
  const [amount, setAmount] = useState('');
  const [method, setMethod] = useState('cash');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    const [s, c, p] = await Promise.all([getAllSales(), getCreditPayments(), getAllProducts()]);
    setSales(s);
    setPayments(c);
    setProducts(p);
    setLoading(false);
  }, []);
  // eslint-disable-next-line react-hooks/set-state-in-effect
  useEffect(() => { void load(); }, [load]);
  useRemoteRefresh(['sales', 'credit_payments'], load);

  const debts = useMemo<Debt[]>(() => sales
    .filter((s) => s.payment_method === 'credit' && s.status === 'completed')
    .map((sale) => {
      const repaid = payments.filter((p) => p.sale_id === sale.id).reduce((t, p) => t + p.amount, 0);
      return { sale, repaid, owed: Math.round((sale.total - repaid) * 100) / 100 };
    }), [sales, payments]);
  const shown = debts.filter((d) => showPaid || d.owed > 0);
  const owed = (c: Currency) => debts.reduce((t, d) => t + (d.sale.currency === c ? d.owed : 0), 0);

  const pay = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!paying || busy) return;
    setBusy(true);
    setError(null);
    try {
      await saleAction({ op: 'credit_payment', id: paying.id, sale_id: paying.sale.id, amount: Number(amount), payment_method: method });
      setPaying(null);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'The payment could not be saved.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <AuthGuard allowedRoles={['owner', 'manager']}>
      <AppShell>
        <div className="space-y-6">
          <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
            <div>
              <h1 className="text-2xl font-bold">Credit book</h1>
              <p className="text-sm text-muted-foreground">
                Customers owe {formatCurrency(owed('SSP'), 'SSP')}{owed('USD') > 0 ? ` and ${formatCurrency(owed('USD'), 'USD')}` : ''}
              </p>
            </div>
            <Button variant="outline" onClick={() => void downloadExcel(`credit-book-${todayKey()}.xlsx`, [{
              name: 'Credit book', title: `Credit book, ${formatDate(new Date().toISOString())}`,
              columns: ['Customer', 'Invoice', 'Date', 'Currency', 'Taken', 'Repaid', 'Still owes'],
              rows: shown.map((d) => ({
                Customer: d.sale.customer_name || d.sale.notes || 'Not recorded', Invoice: d.sale.invoice_number, Date: formatDate(d.sale.created_at),
                Currency: d.sale.currency, Taken: d.sale.total, Repaid: d.repaid, 'Still owes': d.owed,
              })),
            }])}><Download className="mr-2 h-4 w-4" /> Excel</Button>
          </div>

          <Card>
            <CardHeader className="flex flex-row items-center justify-between gap-3">
              <CardTitle>{showPaid ? 'All credit' : 'Still owing'}</CardTitle>
              <label className="flex items-center gap-2 text-sm">
                <input type="checkbox" className="h-4 w-4 accent-primary" checked={showPaid} onChange={(e) => setShowPaid(e.target.checked)} /> Show repaid
              </label>
            </CardHeader>
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b border-border bg-muted/50 text-left">
                    <th className="p-3 font-medium">Customer</th><th className="p-3 font-medium">Invoice</th><th className="p-3 font-medium">Date</th>
                    <th className="p-3 text-right font-medium">Taken</th><th className="p-3 text-right font-medium">Repaid</th><th className="p-3 text-right font-medium">Still owes</th><th className="p-3" />
                  </tr>
                </thead>
                <tbody>
                  {shown.map((d) => (
                    <tr key={d.sale.id} className="border-b border-border">
                      <td className="p-3 font-medium">{d.sale.customer_name || d.sale.notes || 'Not recorded'}</td>
                      <td className="p-3"><button className="font-mono text-xs underline" onClick={() => setViewing(d.sale)}>{d.sale.invoice_number}</button></td>
                      <td className="p-3">{formatDate(d.sale.created_at)}</td>
                      <td className="p-3 text-right">{formatCurrency(d.sale.total, d.sale.currency)}</td>
                      <td className="p-3 text-right">{formatCurrency(d.repaid, d.sale.currency)}</td>
                      <td className="p-3 text-right font-bold">{d.owed > 0 ? formatCurrency(d.owed, d.sale.currency) : 'Paid'}</td>
                      <td className="p-3 text-right">
                        {d.owed > 0 && <Button size="sm" onClick={() => { setPaying({ ...d, id: generateId() }); setAmount(String(d.owed)); setMethod('cash'); setError(null); }}>Record payment</Button>}
                      </td>
                    </tr>
                  ))}
                  {!loading && shown.length === 0 && (
                    <tr><td colSpan={7}><EmptyState icon={<BookUser className="h-8 w-8 text-muted-foreground" />} title="Nobody owes anything" description="Sales paid by Credit at the till appear here." /></td></tr>
                  )}
                </tbody>
              </table>
            </div>
          </Card>
        </div>

        <SaleReceiptModal sale={viewing} products={products} onClose={() => setViewing(null)} />
        <Modal open={!!paying} onClose={() => setPaying(null)} title={`Payment from ${paying?.sale.customer_name || 'customer'}`} size="md">
          {paying && (
            <form className="space-y-4" onSubmit={pay}>
              <p className="text-sm">Owes {formatCurrency(paying.owed, paying.sale.currency)} on {paying.sale.invoice_number}.</p>
              <label className="block text-sm font-medium">Amount ({paying.sale.currency})
                <input type="number" inputMode="decimal" step="any" min="0" max={paying.owed} required autoFocus value={amount} onChange={(e) => setAmount(e.target.value)} className={FIELD} />
              </label>
              <label className="block text-sm font-medium">Paid by
                <select value={method} onChange={(e) => setMethod(e.target.value)} className={FIELD}>
                  <option value="cash">Cash</option><option value="transfer">Transfer</option><option value="card">Card</option>
                </select>
              </label>
              {error && <p className="text-sm text-danger">{error}</p>}
              <div className="flex justify-end gap-3">
                <Button variant="ghost" type="button" onClick={() => setPaying(null)}>Cancel</Button>
                <Button type="submit" disabled={busy}>{busy ? 'Saving...' : 'Save payment'}</Button>
              </div>
            </form>
          )}
        </Modal>
      </AppShell>
    </AuthGuard>
  );
}
