'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { AuthGuard } from '@/components/auth-guard';
import { AppShell } from '@/components/layout/app-shell';
import { SaleReceiptModal } from '@/components/sale-receipt-modal';
import { Card, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Modal } from '@/components/ui/modal';
import { EmptyState } from '@/components/ui/empty-state';
import { Ban, Calendar, ChevronLeft, ChevronRight, Edit2, Eye, Plus, Search, ShoppingCart } from 'lucide-react';
import { formatCurrency, formatCurrencyPair } from '@/lib/utils';
import { formatTime, shopDay } from '@/lib/clock';
import { todayKey } from '@/lib/report-range';
import { useAuthStore } from '@/lib/auth';
import { useSettingsStore } from '@/lib/settings-store';
import { useRemoteRefresh } from '@/lib/use-remote-refresh';
import { getAllProducts, getAllSales, getAllStaff, saleAction } from '@/lib/offline-db';
import type { Product, Sale, Staff } from '@/types/database';

const PAGE_SIZE = 20;
const FIELD = 'h-10 w-full rounded-lg border border-border bg-white px-3 text-sm focus:outline-none focus:ring-2 focus:ring-primary';

const STATUS: Record<Sale['status'], { label: string; variant: 'success' | 'danger' | 'warning' }> = {
  completed: { label: 'Paid', variant: 'success' },
  open: { label: 'Open tab', variant: 'warning' },
  cancelled: { label: 'Voided', variant: 'danger' },
  returned: { label: 'Returned', variant: 'danger' },
};

export default function SalesPage() {
  const { user } = useAuthStore();
  const canManage = user?.role === 'owner' || user?.role === 'manager';
  const { exchangeRate } = useSettingsStore();
  const [sales, setSales] = useState<Sale[]>([]);
  const [products, setProducts] = useState<Product[]>([]);
  const [staff, setStaff] = useState<Staff[]>([]);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState('');
  const [day, setDay] = useState(() => todayKey());
  const [page, setPage] = useState(1);
  const [viewing, setViewing] = useState<Sale | null>(null);
  const [editing, setEditing] = useState<Sale | null>(null);
  const [voiding, setVoiding] = useState<Sale | null>(null);
  const [reason, setReason] = useState('');
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    const [s, p, st] = await Promise.all([getAllSales(), getAllProducts(), getAllStaff()]);
    setSales(s);
    setProducts(p);
    setStaff(st);
    setLoading(false);
  }, []);
  // eslint-disable-next-line react-hooks/set-state-in-effect
  useEffect(() => { void load(); }, [load]);
  useRemoteRefresh(['sales', 'sale_items'], load);

  const soldBy = (sale: Sale) => {
    if (sale.staff_name) return sale.staff_name;
    const s = staff.find((x) => x.id === sale.user_id);
    return s ? `${s.first_name} ${s.last_name}`.trim() : 'Unknown';
  };

  const q = search.trim().toLowerCase();
  const rows = useMemo(() => sales.filter((s) => {
    // A search looks through every day: whoever has the paper receipt in hand
    // rarely knows which day to pick.
    if (q) return [s.invoice_number, s.table_name, s.customer_name, s.notes].some((v) => (v || '').toLowerCase().includes(q));
    return shopDay(new Date(s.created_at)) === day;
  }), [sales, q, day]);
  const paid = rows.filter((s) => s.status === 'completed');
  const total = (c: 'SSP' | 'USD') => paid.reduce((t, s) => t + (s.currency === c ? s.total : 0), 0);
  const pages = Math.max(1, Math.ceil(rows.length / PAGE_SIZE));
  const at = Math.min(page, pages);

  const act = async (body: Parameters<typeof saleAction>[0], done: () => void) => {
    setError(null);
    try {
      await saleAction(body);
      done();
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'The change could not be saved.');
    }
  };

  return (
    <AuthGuard>
      <AppShell>
        <div className="space-y-6">
          <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
            <div>
              <h1 className="text-2xl font-bold">Sales</h1>
              <p className="text-sm text-muted-foreground">Every sale with its items. Open one to print it again.</p>
            </div>
            {/* Sales are only made at the till, where the items are chosen. The old
                form here saved a total with nothing under it. */}
            <Link href="/pos"><Button><Plus className="mr-2 h-4 w-4" /> New sale at the till</Button></Link>
          </div>

          <Card>
            <CardHeader className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
              <div className="flex flex-wrap items-center gap-3">
                <CardTitle>{q ? 'Search results' : day === todayKey() ? 'Today' : day}</CardTitle>
                <label className="flex items-center gap-2 rounded-lg bg-muted px-3 py-1.5">
                  <Calendar className="h-4 w-4 text-muted-foreground" />
                  <input type="date" value={day} max={todayKey()} aria-label="Day" className="bg-transparent text-sm font-medium focus:outline-none"
                    onChange={(e) => { setDay(e.target.value || todayKey()); setPage(1); }} />
                </label>
              </div>
              <div className="flex flex-wrap items-center gap-4 text-sm">
                <span>{paid.length} paid</span>
                {total('SSP') > 0 && <span className="font-semibold">{formatCurrency(total('SSP'), 'SSP')}</span>}
                {total('USD') > 0 && <span className="font-semibold">{formatCurrency(total('USD'), 'USD')}</span>}
                <div className="relative">
                  <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
                  <input value={search} onChange={(e) => { setSearch(e.target.value); setPage(1); }} placeholder="Invoice, table or customer"
                    className="w-60 rounded-lg border border-border py-1.5 pl-10 pr-3 text-sm focus:outline-none focus:ring-2 focus:ring-primary" />
                </div>
              </div>
            </CardHeader>
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b border-border bg-muted/50 text-left">
                    {['Invoice', 'Table', 'Sold by'].map((h) => <th key={h} className="p-3 font-medium">{h}</th>)}
                    <th className="p-3 text-right font-medium">Total</th>
                    {['Payment', 'Status', 'Time'].map((h) => <th key={h} className="p-3 font-medium">{h}</th>)}
                    <th className="p-3 text-right font-medium">Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.slice((at - 1) * PAGE_SIZE, at * PAGE_SIZE).map((sale) => (
                    <tr key={sale.id} className="border-b border-border hover:bg-muted/30">
                      <td className="p-3 font-mono text-xs font-medium">{sale.invoice_number}</td>
                      <td className="p-3">{sale.table_name || ''}</td>
                      <td className="p-3">{soldBy(sale)}</td>
                      <td className={`p-3 text-right font-semibold ${sale.status === 'cancelled' ? 'text-muted-foreground line-through' : ''}`}>
                        {formatCurrencyPair(sale.total, sale.currency || 'SSP', exchangeRate)}
                      </td>
                      <td className="p-3 capitalize">{sale.status === 'open' ? '' : sale.payment_method}{sale.customer_name ? `: ${sale.customer_name}` : ''}</td>
                      <td className="p-3"><Badge variant={STATUS[sale.status]?.variant ?? 'default'}>{STATUS[sale.status]?.label ?? sale.status}</Badge></td>
                      <td className="p-3 text-muted-foreground">{q ? `${shopDay(new Date(sale.created_at))} ` : ''}{formatTime(sale.created_at)}</td>
                      <td className="p-3">
                        <div className="flex justify-end gap-1">
                          <button onClick={() => setViewing(sale)} className="rounded p-2 hover:bg-muted" title="View and print" aria-label={`View ${sale.invoice_number}`}><Eye className="h-4 w-4" /></button>
                          {canManage && sale.status === 'completed' && (
                            <button onClick={() => { setError(null); setEditing({ ...sale }); }} className="rounded p-2 hover:bg-muted" title="Edit payment" aria-label={`Edit ${sale.invoice_number}`}><Edit2 className="h-4 w-4" /></button>
                          )}
                          {canManage && sale.status !== 'cancelled' && (
                            <button onClick={() => { setError(null); setReason(''); setVoiding(sale); }} className="rounded p-2 text-danger hover:bg-red-50" title="Void sale" aria-label={`Void ${sale.invoice_number}`}><Ban className="h-4 w-4" /></button>
                          )}
                        </div>
                      </td>
                    </tr>
                  ))}
                  {!loading && rows.length === 0 && (
                    <tr><td colSpan={8}><EmptyState icon={<ShoppingCart className="h-8 w-8 text-muted-foreground" />} title="No sales found" description={q ? 'Try the invoice number on the receipt.' : 'Nothing was sold on this day.'} /></td></tr>
                  )}
                </tbody>
              </table>
            </div>
            {rows.length > PAGE_SIZE && (
              <div className="flex items-center justify-between border-t border-border px-4 py-3 text-sm">
                <span className="text-muted-foreground">Page {at} of {pages}</span>
                <div className="flex gap-2">
                  <Button variant="ghost" size="sm" disabled={at <= 1} onClick={() => setPage(at - 1)}><ChevronLeft className="mr-1 h-4 w-4" /> Previous</Button>
                  <Button variant="ghost" size="sm" disabled={at >= pages} onClick={() => setPage(at + 1)}>Next <ChevronRight className="ml-1 h-4 w-4" /></Button>
                </div>
              </div>
            )}
          </Card>
        </div>

        <SaleReceiptModal sale={viewing} products={products} onClose={() => setViewing(null)} />

        <Modal open={!!editing} onClose={() => setEditing(null)} title={`Edit ${editing?.invoice_number ?? ''}`} size="md">
          {editing && (
            <form className="space-y-4" onSubmit={(e) => {
              e.preventDefault();
              void act({ op: 'edit', sale_id: editing.id, payment_method: editing.payment_method, customer_name: editing.customer_name, notes: editing.notes }, () => setEditing(null));
            }}>
              <p className="text-sm text-muted-foreground">The total comes from the items and cannot be typed over. To correct it, void this sale and ring it up again.</p>
              <label className="block text-sm font-medium">Payment
                <select value={editing.payment_method} className={`${FIELD} mt-1`} onChange={(e) => setEditing({ ...editing, payment_method: e.target.value as Sale['payment_method'] })}>
                  <option value="cash">Cash</option><option value="card">Card</option><option value="transfer">Transfer</option><option value="credit">Credit</option>
                </select>
              </label>
              <label className="block text-sm font-medium">Customer{editing.payment_method === 'credit' ? '' : ' (optional)'}
                <input value={editing.customer_name ?? ''} required={editing.payment_method === 'credit'} className={`${FIELD} mt-1`} onChange={(e) => setEditing({ ...editing, customer_name: e.target.value })} />
              </label>
              <label className="block text-sm font-medium">Note (optional)
                <input value={editing.notes ?? ''} className={`${FIELD} mt-1`} onChange={(e) => setEditing({ ...editing, notes: e.target.value })} />
              </label>
              {error && <p className="text-sm text-danger">{error}</p>}
              <div className="flex justify-end gap-3">
                <Button variant="ghost" type="button" onClick={() => setEditing(null)}>Cancel</Button>
                <Button type="submit">Save</Button>
              </div>
            </form>
          )}
        </Modal>

        <Modal open={!!voiding} onClose={() => setVoiding(null)} title={`Void ${voiding?.invoice_number ?? ''}`} size="md">
          {voiding && (
            <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); void act({ op: 'void_sale', sale_id: voiding.id, reason }, () => setVoiding(null)); }}>
              <p className="text-sm">
                {formatCurrency(voiding.total, voiding.currency)} comes off the day&apos;s sales and its items go back into stock. The record stays, marked as voided.
              </p>
              <label className="block text-sm font-medium">Reason
                <input value={reason} required autoFocus className={`${FIELD} mt-1`} placeholder="Rung up twice, wrong table..." onChange={(e) => setReason(e.target.value)} />
              </label>
              {error && <p className="text-sm text-danger">{error}</p>}
              <div className="flex justify-end gap-3">
                <Button variant="ghost" type="button" onClick={() => setVoiding(null)}>Keep sale</Button>
                <Button variant="danger" type="submit">Void sale</Button>
              </div>
            </form>
          )}
        </Modal>
      </AppShell>
    </AuthGuard>
  );
}
