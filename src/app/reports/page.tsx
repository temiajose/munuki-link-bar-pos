'use client';

import { useState, useEffect, useCallback, useMemo } from 'react';
import { AuthGuard } from '@/components/auth-guard';
import { AppShell } from '@/components/layout/app-shell';
import { Card, CardHeader, CardTitle, CardContent } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Download, TrendingUp, Package, ShoppingCart, CreditCard, Wallet, Calendar, ArrowUpRight } from 'lucide-react';
import { formatCurrency, formatUsdFirst, formatDate, convertCurrency, summarizeCashTender } from '@/lib/utils';
import { useSettingsStore } from '@/lib/settings-store';
import { useAuthStore } from '@/lib/auth';
import { useRemoteRefresh } from '@/lib/use-remote-refresh';
import {
  getAllProducts, getAllSales, getAllExpenses, getAllPurchases, getAllStaff,
  getAllSaleItems,
} from '@/lib/offline-db';
import { seedLocalData } from '@/lib/seed-data';
import {
  type PeriodPreset, resolveRange, rangeLabel, rangeSlug,
  inRange, eachDay, daysInRange, todayKey, dateKey,
} from '@/lib/report-range';
import type { Product, Sale, SaleItem, Expense, Purchase, Staff } from '@/types/database';

const PRESETS: { id: PeriodPreset; label: string }[] = [
  { id: 'today', label: 'Today' },
  { id: 'yesterday', label: 'Yesterday' },
  { id: 'week', label: 'This Week' },
  { id: 'lastWeek', label: 'Last Week' },
  { id: 'month', label: 'This Month' },
  { id: 'lastMonth', label: 'Last Month' },
  { id: 'custom', label: 'Custom' },
];

export default function ReportsPage() {
  const settings = useSettingsStore();
  const { dashboardBranch, activeBranch, user } = useAuthStore();
  const isOwner = user?.role === 'owner';
  const scopeBranch = isOwner ? dashboardBranch : activeBranch;
  const [products, setProducts] = useState<Product[]>([]);
  const [sales, setSales] = useState<Sale[]>([]);
  const [expenses, setExpenses] = useState<Expense[]>([]);
  const [purchases, setPurchases] = useState<Purchase[]>([]);
  const [staffList, setStaffList] = useState<Staff[]>([]);
  const [saleItems, setSaleItems] = useState<SaleItem[]>([]);
  const [loading, setLoading] = useState(true);

  const [preset, setPreset] = useState<PeriodPreset>('today');
  const [custom, setCustom] = useState<{ from: string; to: string }>(() => {
    const t = todayKey();
    return { from: t, to: t };
  });

  const loadData = useCallback(async () => {
    await seedLocalData();
    const [p, s, e, pu, st, si] = await Promise.all([
      getAllProducts(scopeBranch), getAllSales(scopeBranch), getAllExpenses(scopeBranch), getAllPurchases(scopeBranch), getAllStaff(scopeBranch), getAllSaleItems(scopeBranch),
    ]);
    setProducts(p);
    setSales(s);
    setExpenses(e);
    setPurchases(pu);
    setStaffList(st);
    setSaleItems(si);
    setLoading(false);
  }, [scopeBranch]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    loadData();
  }, [loadData]);

  // Live refresh when another device changes data in realtime.
  useRemoteRefresh('any', loadData);

  const rate = settings.exchangeRate;

  /** One range for the whole page. Every figure below is scoped by it. */
  const range = useMemo(() => resolveRange(preset, custom), [preset, custom]);
  const label = useMemo(() => rangeLabel(range), [range]);
  const dayCount = daysInRange(range);
  const slug = rangeSlug(range);

  /**
   * Everything is totalled in SSP so a USD sale and an SSP sale can be added
   * together. A raw sum mixed the two, which understated revenue by a factor
   * of roughly the exchange rate whenever a dollar sale came through.
   */
  const toSsp = useCallback(
    (amount: number, currency?: string | null) =>
      currency === 'USD' ? convertCurrency(amount, 'USD', 'SSP', rate) : amount,
    [rate],
  );

  /**
   * Which local calendar day a timestamp belongs to. Slice the ISO string and
   * you get the UTC day, which files an evening sale under tomorrow.
   */
  const localDay = useCallback((iso: string) => dateKey(new Date(iso)), []);

  const productMap = useMemo(() => new Map(products.map(p => [p.id, p])), [products]);

  const periodSales = useMemo(
    () => sales.filter(s => s.status === 'completed' && inRange(localDay(s.created_at), range)),
    [sales, range, localDay],
  );

  const periodExpenses = useMemo(
    () => expenses.filter(e => inRange(e.date, range)),
    [expenses, range],
  );

  // Only the lines belonging to sales inside the range, so an item from a sale
  // last month cannot inflate this week's product ranking.
  const periodItems = useMemo(() => {
    const ids = new Set(periodSales.map(s => s.id));
    return saleItems.filter(i => ids.has(i.sale_id));
  }, [saleItems, periodSales]);

  const summary = useMemo(() => {
    const income = periodSales.reduce((sum, s) => sum + toSsp(s.total, s.currency), 0);
    const expenseTotal = periodExpenses.reduce((sum, e) => sum + toSsp(e.amount, e.currency), 0);
    return {
      income,
      expenseTotal,
      net: income - expenseTotal,
      transactions: periodSales.length,
      average: periodSales.length ? income / periodSales.length : 0,
    };
  }, [periodSales, periodExpenses, toSsp]);

  /** Per-day income, spending and net, so a week or month reads as a trend. */
  const dailyRows = useMemo(() => {
    return eachDay(range).map(day => {
      const ds = periodSales.filter(s => localDay(s.created_at) === day);
      const de = periodExpenses.filter(e => e.date === day);
      const income = ds.reduce((sum, s) => sum + toSsp(s.total, s.currency), 0);
      const spend = de.reduce((sum, e) => sum + toSsp(e.amount, e.currency), 0);
      return {
        day,
        income,
        expenseTotal: spend,
        net: income - spend,
        transactions: ds.length,
        expenses: de.length,
        isToday: day === todayKey(),
      };
    });
  }, [range, periodSales, periodExpenses, localDay, toSsp]);

  /** Gross cash in, change out and the net the drawer should hold, per currency. */
  const cashTender = useMemo(() => summarizeCashTender(periodSales), [periodSales]);

  /** Best day in the range, for the "vs best" note. */
  const bestDay = useMemo(
    () => dailyRows.reduce<(typeof dailyRows)[number] | null>(
      (best, r) => (r.income > 0 && (!best || r.income > best.income) ? r : best), null),
    [dailyRows],
  );

  const staffNameMap = useMemo(() => {
    const m: Record<string, string> = {};
    for (const s of staffList) m[s.id] = `${s.first_name} ${s.last_name}`.trim() || s.id;
    return m;
  }, [staffList]);

  const expenseByCategory = useMemo(() => {
    const byCat: Record<string, number> = {};
    for (const e of periodExpenses) {
      byCat[e.category] = (byCat[e.category] || 0) + toSsp(e.amount, e.currency);
    }
    return Object.entries(byCat).sort((a, b) => b[1] - a[1]);
  }, [periodExpenses, toSsp]);

  /** Top sellers inside the range, ranked by the revenue actually taken. */
  const topProducts = useMemo(() => {
    const tally: Record<string, { name: string; sold: number; revenue: number }> = {};
    for (const item of periodItems) {
      const sale = periodSales.find(s => s.id === item.sale_id);
      const revenue = toSsp(item.total, sale?.currency);
      const entry = tally[item.product_id] ||= { name: 'Unknown', sold: 0, revenue: 0 };
      entry.name = productMap.get(item.product_id)?.name || 'Unknown';
      entry.sold += item.quantity;
      entry.revenue += revenue;
    }
    return Object.values(tally).sort((a, b) => b.revenue - a.revenue);
  }, [periodItems, periodSales, productMap, toSsp]);

  /** Profit per product, matched against the product's own cost price. */
  const profitRows = useMemo(() => {
    const tally: Record<string, { productId: string; name: string; category: string; sold: number; revenue: number; cost: number; profit: number }> = {};
    for (const item of periodItems) {
      const sale = periodSales.find(s => s.id === item.sale_id);
      const product = productMap.get(item.product_id);
      const revenue = toSsp(item.total, sale?.currency);
      const cost = toSsp((product?.cost_price || 0) * item.quantity, product?.currency);
      const entry = tally[item.product_id] ||= {
        productId: item.product_id,
        name: product?.name || 'Unknown',
        category: product?.category || 'Uncategorised',
        sold: 0, revenue: 0, cost: 0, profit: 0,
      };
      entry.sold += item.quantity;
      entry.revenue += revenue;
      entry.cost += cost;
      entry.profit += revenue - cost;
    }
    return Object.values(tally).sort((a, b) => b.profit - a.profit);
  }, [periodItems, periodSales, productMap, toSsp]);

  const profitByCategory = useMemo(() => {
    const map: Record<string, { revenue: number; cost: number; profit: number }> = {};
    for (const r of profitRows) {
      const entry = (map[r.category] ||= { revenue: 0, cost: 0, profit: 0 });
      entry.revenue += r.revenue;
      entry.cost += r.cost;
      entry.profit += r.profit;
    }
    return Object.entries(map)
      .map(([category, v]) => ({ category, ...v }))
      .sort((a, b) => b.profit - a.profit);
  }, [profitRows]);

  /**
   * Products still on the shelf that moved in the range. Inherently a
   * judgement about the period: with a one-day range this is simply today's
   * unsold stock, which is the point.
   */
  const slowMoving = useMemo(() => {
    const sold = new Set(periodItems.map(i => i.product_id));
    return products
      .filter(p => p.is_active && p.quantity_in_stock > 0 && !sold.has(p.id))
      .map(p => ({ id: p.id, name: p.name, stock: p.quantity_in_stock, value: toSsp(p.quantity_in_stock * (p.cost_price || p.unit_price || 0), p.currency) }))
      .sort((a, b) => b.value - a.value);
  }, [products, periodItems, toSsp]);

  // A stock count is a photograph of now, not a total over a period, so it
  // stays outside the range and says so on the card.
  const lowStock = useMemo(
    () => products.filter(p => p.is_active && p.quantity_in_stock <= p.reorder_level),
    [products],
  );

  const stockValue = useMemo(
    () => products.reduce((sum, p) => sum + toSsp(p.quantity_in_stock * (p.cost_price || 0), p.currency), 0),
    [products, toSsp],
  );

  const periodPurchases = useMemo(
    () => purchases.filter(p => inRange(localDay(p.created_at), range)),
    [purchases, range, localDay],
  );

  // ─── Exports, all scoped to the chosen period ───────────────────────────
  const exportSales = async () => {
    const XLSX = await import('xlsx');
    const data = periodSales.map(s => ({
      Invoice: s.invoice_number,
      Date: localDay(s.created_at),
      Time: new Date(s.created_at).toLocaleTimeString(),
      Items: saleItems.filter(i => i.sale_id === s.id).reduce((n, i) => n + i.quantity, 0),
      Total: s.total,
      Currency: s.currency,
      'Total (SSP)': toSsp(s.total, s.currency),
      Payment: s.payment_method,
      'Cash Received': s.amount_paid ?? '',
      'Change Given': s.change_due ?? '',
      Staff: staffNameMap[s.user_id] || 'Unknown',
    }));
    const ws = XLSX.utils.json_to_sheet(data);
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, 'Sales');
    XLSX.writeFile(wb, `munuki-link-bar-pos-sales-${slug}.xlsx`);
  };

  const exportExpenses = async () => {
    const XLSX = await import('xlsx');
    const data = periodExpenses.map(e => ({
      Date: e.date,
      Category: e.category,
      Description: e.description,
      Amount: e.amount,
      Currency: e.currency,
      'Amount (SSP)': toSsp(e.amount, e.currency),
      Staff: staffNameMap[e.user_id] || 'Unknown',
    }));
    const ws = XLSX.utils.json_to_sheet(data);
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, 'Expenses');
    XLSX.writeFile(wb, `munuki-link-bar-pos-expenses-${slug}.xlsx`);
  };

  const exportInventory = async () => {
    const XLSX = await import('xlsx');
    const data = products.map(p => ({
      Name: p.name,
      'SKU': p.sku, 'Product Code': p.product_code,
      Category: p.category,
      Stock: p.quantity_in_stock,
      'Unit Price': p.unit_price,
      'Cost Price': p.cost_price,
      Currency: p.currency,
      Manufacturer: p.manufacturer,
    }));
    const ws = XLSX.utils.json_to_sheet(data);
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, 'Inventory');
    XLSX.writeFile(wb, `munuki-link-bar-pos-inventory-${slug}.xlsx`);
  };

  const exportAll = async () => {
    const XLSX = await import('xlsx');
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(dailyRows.map(r => ({
      Date: r.day, Income: r.income, Expenses: r.expenseTotal, Net: r.net,
      Transactions: r.transactions, 'Expenses Logged': r.expenses,
    }))), 'Daily Summary');
    XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(periodSales.map(s => ({
      Invoice: s.invoice_number, Date: localDay(s.created_at), Total: s.total,
      Currency: s.currency, 'Total (SSP)': toSsp(s.total, s.currency),
      Payment: s.payment_method, Status: s.status,
      'Cash Received': s.amount_paid ?? '', 'Change Given': s.change_due ?? '',
    }))), 'Sales');
    XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(periodExpenses.map(e => ({
      Date: e.date, Category: e.category, Description: e.description,
      Amount: e.amount, Currency: e.currency, 'Amount (SSP)': toSsp(e.amount, e.currency),
    }))), 'Expenses');
    XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(topProducts.map(p => ({
      Product: p.name, 'Units Sold': p.sold, 'Revenue (SSP)': p.revenue,
    }))), 'Top Products');
    XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(products.map(p => ({
      Name: p.name, 'SKU': p.sku, Stock: p.quantity_in_stock,
      Price: p.unit_price, Currency: p.currency,
    }))), 'Inventory');
    XLSX.writeFile(wb, `munuki-link-bar-pos-report-${slug}.xlsx`);
  };

  return (
    <AuthGuard>
      <AppShell>
      <div className="space-y-6">
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
          <div>
            <h1 className="text-2xl font-bold">Reports &amp; Analytics</h1>
            <p className="text-sm text-muted-foreground">
              Every figure below covers {label.toLowerCase()}
              {dayCount > 1 ? ` (${dayCount} days)` : ''}
            </p>
          </div>
          <Button onClick={exportAll}><Download className="w-4 h-4 mr-2" /> Export {label}</Button>
        </div>

        {/* The one control the whole page answers to. */}
        <Card>
          <CardContent className="p-4">
            <div className="flex flex-col gap-3">
              <div className="flex flex-wrap items-center gap-2">
                <Calendar className="w-4 h-4 text-muted-foreground" />
                <span className="text-sm text-muted-foreground mr-1">Period</span>
                {PRESETS.map(p => (
                  <button
                    key={p.id}
                    onClick={() => setPreset(p.id)}
                    className={`px-3 py-1.5 rounded-lg text-sm font-medium border transition-colors ${
                      preset === p.id
                        ? 'bg-primary text-primary-foreground border-primary'
                        : 'border-border hover:bg-muted'
                    }`}
                  >
                    {p.label}
                  </button>
                ))}
              </div>

              {preset === 'custom' && (
                <div className="flex flex-wrap items-center gap-3 pt-1">
                  <label className="text-sm text-muted-foreground">From</label>
                  <input
                    type="date" value={custom.from} max={custom.to || todayKey()}
                    onChange={e => setCustom(c => ({ ...c, from: e.target.value }))}
                    className="rounded-lg border border-border px-3 py-1.5 text-sm focus:outline-none focus:ring-2 focus:ring-primary"
                  />
                  <label className="text-sm text-muted-foreground">To</label>
                  <input
                    type="date" value={custom.to} min={custom.from} max={todayKey()}
                    onChange={e => setCustom(c => ({ ...c, to: e.target.value }))}
                    className="rounded-lg border border-border px-3 py-1.5 text-sm focus:outline-none focus:ring-2 focus:ring-primary"
                  />
                  <span className="text-sm text-muted-foreground">
                    {dayCount} day{dayCount !== 1 ? 's' : ''} selected
                  </span>
                </div>
              )}

              <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                <Badge variant="info">Showing {label}</Badge>
                <span>
                  {periodSales.length} sale{periodSales.length !== 1 ? 's' : ''},{' '}
                  {periodExpenses.length} expense{periodExpenses.length !== 1 ? 's' : ''}
                  {periodSales.length > 0 && ` · average ${formatUsdFirst(summary.average, 'SSP', rate)} per sale`}
                </span>
              </div>
            </div>
          </CardContent>
        </Card>

        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-3">
          <Card>
            <CardContent className="p-4">
              <div className="flex items-center gap-2 text-muted-foreground text-xs mb-1">
                <TrendingUp className="w-4 h-4" /> Revenue
              </div>
              <p className="text-lg font-bold">{formatUsdFirst(summary.income, 'SSP', rate)}</p>
              <p className="text-xs text-muted-foreground">{summary.transactions} completed sale{summary.transactions !== 1 ? 's' : ''}</p>
            </CardContent>
          </Card>
          <Card>
            <CardContent className="p-4">
              <div className="flex items-center gap-2 text-muted-foreground text-xs mb-1">
                <CreditCard className="w-4 h-4" /> Expenses
              </div>
              <p className="text-lg font-bold text-danger">{formatUsdFirst(summary.expenseTotal, 'SSP', rate)}</p>
              <p className="text-xs text-muted-foreground">{periodExpenses.length} entr{periodExpenses.length !== 1 ? 'ies' : 'y'}</p>
            </CardContent>
          </Card>
          <Card>
            <CardContent className="p-4">
              <div className="flex items-center gap-2 text-muted-foreground text-xs mb-1">
                <Wallet className="w-4 h-4" /> Net
              </div>
              <p className={`text-lg font-bold ${summary.net >= 0 ? 'text-success' : 'text-danger'}`}>
                {formatUsdFirst(summary.net, 'SSP', rate)}
              </p>
              <p className="text-xs text-muted-foreground">
                {summary.income > 0 ? `${((summary.net / summary.income) * 100).toFixed(1)}% of revenue` : 'no revenue yet'}
              </p>
            </CardContent>
          </Card>
          <Card>
            <CardContent className="p-4">
              <div className="flex items-center gap-2 text-muted-foreground text-xs mb-1">
                <ShoppingCart className="w-4 h-4" /> Sales Made
              </div>
              <p className="text-lg font-bold">{summary.transactions}</p>
              <p className="text-xs text-muted-foreground">
                {dayCount > 1 ? `${(summary.transactions / dayCount).toFixed(1)} per day` : 'single day'}
              </p>
            </CardContent>
          </Card>
          <Card>
            <CardContent className="p-4">
              <div className="flex items-center gap-2 text-muted-foreground text-xs mb-1">
                <Package className="w-4 h-4" /> Gross Profit
              </div>
              <p className={`text-lg font-bold ${profitRows.reduce((n, r) => n + r.profit, 0) >= 0 ? 'text-success' : 'text-danger'}`}>
                {formatUsdFirst(profitRows.reduce((n, r) => n + r.profit, 0), 'SSP', rate)}
              </p>
              <p className="text-xs text-muted-foreground">on the items sold in this period</p>
            </CardContent>
          </Card>
        </div>

        <Card>
          <CardHeader className="flex flex-row items-center justify-between gap-3 flex-wrap">
            <CardTitle>Cash takings</CardTitle>
            <span className="text-sm text-muted-foreground">{label}</span>
          </CardHeader>
          <CardContent>
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b border-border bg-muted/50">
                    <th className="text-left p-3 font-medium">Cash</th>
                    <th className="text-right p-3 font-medium">SSP</th>
                    <th className="text-right p-3 font-medium">USD</th>
                  </tr>
                </thead>
                <tbody>
                  <tr className="border-b border-border">
                    <td className="p-3">Collected from customers</td>
                    <td className="p-3 text-right">{formatCurrency(cashTender.collected.SSP, 'SSP')}</td>
                    <td className="p-3 text-right">{formatCurrency(cashTender.collected.USD, 'USD')}</td>
                  </tr>
                  <tr className="border-b border-border">
                    <td className="p-3">Change given back</td>
                    <td className="p-3 text-right text-danger">− {formatCurrency(cashTender.change.SSP, 'SSP')}</td>
                    <td className="p-3 text-right text-danger">− {formatCurrency(cashTender.change.USD, 'USD')}</td>
                  </tr>
                  <tr className="bg-muted/50 font-semibold">
                    <td className="p-3">Net cash kept</td>
                    <td className="p-3 text-right">{formatCurrency(cashTender.net.SSP, 'SSP')}</td>
                    <td className="p-3 text-right">{formatCurrency(cashTender.net.USD, 'USD')}</td>
                  </tr>
                </tbody>
              </table>
            </div>
            <p className="mt-3 text-xs text-muted-foreground">
              Cash sales only; card, transfer and credit appear under “Sales in this period”. Net cash comes from the
              sale totals, so cash taken before tendering was recorded still counts toward it.
            </p>
          </CardContent>
        </Card>

        {/* The per-day read of the range. On a one-day period this is a single
            row; across a week or month it is the trend the report exists for. */}
        <Card>
          <CardHeader className="flex flex-row items-center justify-between gap-3 flex-wrap">
            <CardTitle>Day by day</CardTitle>
            <span className="text-sm text-muted-foreground">{label}</span>
          </CardHeader>
          <CardContent>
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b border-border bg-muted/50">
                    <th className="text-left p-3 font-medium">Day</th>
                    <th className="text-right p-3 font-medium">Sales</th>
                    <th className="text-right p-3 font-medium">Revenue</th>
                    <th className="text-right p-3 font-medium">Expenses</th>
                    <th className="text-right p-3 font-medium">Net</th>
                  </tr>
                </thead>
                <tbody>
                  {dailyRows.map(r => (
                    <tr key={r.day} className="border-b border-border last:border-0 hover:bg-muted/30">
                      <td className="p-3 font-medium">
                        {formatDate(r.day)}
                        {r.isToday && <Badge variant="info" className="ml-2">Today</Badge>}
                        {bestDay && r.day === bestDay.day && r.income > 0 && (
                          <span className="ml-2 inline-flex items-center text-xs text-success">
                            <ArrowUpRight className="w-3 h-3" /> best
                          </span>
                        )}
                      </td>
                      <td className="p-3 text-right">{r.transactions}</td>
                      <td className="p-3 text-right font-medium text-success">{formatUsdFirst(r.income, 'SSP', rate)}</td>
                      <td className="p-3 text-right text-danger">
                        {r.expenses > 0 ? formatUsdFirst(r.expenseTotal, 'SSP', rate) : '—'}
                      </td>
                      <td className={`p-3 text-right font-semibold ${r.net >= 0 ? 'text-success' : 'text-danger'}`}>
                        {r.income > 0 || r.expenseTotal > 0 ? formatUsdFirst(r.net, 'SSP', rate) : '—'}
                      </td>
                    </tr>
                  ))}
                </tbody>
                <tfoot>
                  <tr className="border-t-2 border-border font-semibold">
                    <td className="p-3">Total</td>
                    <td className="p-3 text-right">{summary.transactions}</td>
                    <td className="p-3 text-right">{formatUsdFirst(summary.income, 'SSP', rate)}</td>
                    <td className="p-3 text-right">{formatUsdFirst(summary.expenseTotal, 'SSP', rate)}</td>
                    <td className={`p-3 text-right ${summary.net >= 0 ? 'text-success' : 'text-danger'}`}>
                      {formatUsdFirst(summary.net, 'SSP', rate)}
                    </td>
                  </tr>
                </tfoot>
              </table>
            </div>
          </CardContent>
        </Card>

        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          <Card className="lg:col-span-2">
            <CardHeader className="flex flex-row items-center justify-between gap-3 flex-wrap">
              <CardTitle>Sales in this period</CardTitle>
              <Button variant="outline" size="sm" onClick={exportSales}>
                <Download className="w-4 h-4 mr-1" /> Export sales
              </Button>
            </CardHeader>
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b border-border bg-muted/50">
                    <th className="text-left p-3 font-medium">Invoice</th>
                    <th className="text-left p-3 font-medium">When</th>
                    <th className="text-left p-3 font-medium">Staff</th>
                    <th className="text-left p-3 font-medium">Payment</th>
                    <th className="text-right p-3 font-medium">Total</th>
                  </tr>
                </thead>
                <tbody>
                  {periodSales.length === 0 ? (
                    <tr><td colSpan={5} className="p-6 text-center text-muted-foreground">No sales in {label.toLowerCase()}</td></tr>
                  ) : periodSales.map(s => (
                    <tr key={s.id} className="border-b border-border last:border-0">
                      <td className="p-3 font-mono text-xs font-medium">{s.invoice_number}</td>
                      <td className="p-3 text-muted-foreground text-xs">
                        {formatDate(localDay(s.created_at))} · {new Date(s.created_at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                      </td>
                      <td className="p-3">{staffNameMap[s.user_id] || 'Unknown'}</td>
                      <td className="p-3"><Badge variant="default">{s.payment_method}</Badge></td>
                      <td className="p-3 text-right font-semibold">{formatUsdFirst(toSsp(s.total, s.currency), 'SSP', rate)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </Card>

          <Card>
            <CardHeader className="flex flex-row items-center justify-between">
              <CardTitle>Expenses by category</CardTitle>
              <Button variant="outline" size="sm" onClick={exportExpenses}>
                <Download className="w-4 h-4 mr-1" /> Export
              </Button>
            </CardHeader>
            <CardContent>
              {expenseByCategory.length === 0 ? (
                <p className="text-sm text-muted-foreground text-center py-4">No expenses in {label.toLowerCase()}</p>
              ) : expenseByCategory.map(([cat, amount]) => (
                <div key={cat} className="flex items-center justify-between py-2 border-b border-border last:border-0">
                  <span className="text-sm font-medium capitalize">{cat}</span>
                  <span className="text-sm font-medium">{formatUsdFirst(amount, 'SSP', rate)}</span>
                </div>
              ))}
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>Expense entries</CardTitle>
            </CardHeader>
            <CardContent>
              {periodExpenses.length === 0 ? (
                <p className="text-sm text-muted-foreground text-center py-4">No expenses in {label.toLowerCase()}</p>
              ) : (
                <div className="divide-y divide-border max-h-80 overflow-y-auto">
                  {periodExpenses.map(e => (
                    <div key={e.id} className="py-2 flex items-center gap-3">
                      <div className="flex-1 min-w-0">
                        <p className="text-sm font-medium truncate">{e.description || e.category}</p>
                        <p className="text-xs text-muted-foreground capitalize">
                          {formatDate(e.date)} · {e.category} · {staffNameMap[e.user_id] || 'Unknown'}
                        </p>
                      </div>
                      <div className="text-right shrink-0">
                        <p className="text-sm font-semibold">{formatCurrency(e.amount, e.currency)}</p>
                        <p className="text-xs text-muted-foreground">({formatUsdFirst(toSsp(e.amount, e.currency), 'SSP', rate).replace(/^\(|\)$/g, '').trim()})</p>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </CardContent>
          </Card>

          <Card>
            <CardHeader className="flex flex-row items-center justify-between">
              <CardTitle>Top selling products</CardTitle>
              <span className="text-xs text-muted-foreground">{label}</span>
            </CardHeader>
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b border-border bg-muted/50">
                    <th className="text-left p-3 font-medium">#</th>
                    <th className="text-left p-3 font-medium">Product</th>
                    <th className="text-right p-3 font-medium">Units</th>
                    <th className="text-right p-3 font-medium">Revenue</th>
                  </tr>
                </thead>
                <tbody>
                  {topProducts.length === 0 ? (
                    <tr><td colSpan={4} className="p-6 text-center text-muted-foreground">Nothing sold in {label.toLowerCase()}</td></tr>
                  ) : topProducts.slice(0, 8).map((p, i) => (
                    <tr key={i} className="border-b border-border last:border-0">
                      <td className="p-3"><Badge variant="info">{i + 1}</Badge></td>
                      <td className="p-3 font-medium">{p.name}</td>
                      <td className="p-3 text-right">{p.sold}</td>
                      <td className="p-3 text-right font-medium">{formatUsdFirst(p.revenue, 'SSP', rate)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </Card>

          <Card>
            <CardHeader className="flex flex-row items-center justify-between">
              <CardTitle>Profit by category</CardTitle>
              <span className="text-xs text-muted-foreground">{label}</span>
            </CardHeader>
            <CardContent>
              {profitByCategory.length === 0 ? (
                <p className="text-sm text-muted-foreground text-center py-4">No sales in {label.toLowerCase()}</p>
              ) : profitByCategory.map(({ category, revenue, cost, profit }) => (
                <div key={category} className="flex items-center justify-between py-2 border-b border-border last:border-0">
                  <div>
                    <span className="text-sm font-medium capitalize">{category}</span>
                    <p className="text-xs text-muted-foreground">
                      {formatUsdFirst(revenue, 'SSP', rate)} rev · {formatUsdFirst(cost, 'SSP', rate)} cost
                    </p>
                  </div>
                  <span className={`text-sm font-bold ${profit >= 0 ? 'text-success' : 'text-danger'}`}>
                    {profit >= 0 ? '+' : '-'}{formatUsdFirst(Math.abs(profit), 'SSP', rate)}
                  </span>
                </div>
              ))}
            </CardContent>
          </Card>

          <Card>
            <CardHeader className="flex flex-row items-center justify-between">
              <CardTitle>Most profitable products</CardTitle>
              <span className="text-xs text-muted-foreground">{label}</span>
            </CardHeader>
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b border-border bg-muted/50">
                    <th className="text-left p-3 font-medium">Product</th>
                    <th className="text-right p-3 font-medium">Sold</th>
                    <th className="text-right p-3 font-medium">Revenue</th>
                    <th className="text-right p-3 font-medium">Profit</th>
                  </tr>
                </thead>
                <tbody>
                  {profitRows.length === 0 ? (
                    <tr><td colSpan={4} className="p-6 text-center text-muted-foreground">No sales in {label.toLowerCase()}</td></tr>
                  ) : profitRows.slice(0, 8).map((r, i) => (
                    <tr key={r.productId} className="border-b border-border last:border-0">
                      <td className="p-3">
                        <div className="flex items-center gap-2">
                          <Badge variant="info">{i + 1}</Badge>
                          <div>
                            <p className="font-medium">{r.name}</p>
                            <p className="text-xs text-muted-foreground capitalize">{r.category}</p>
                          </div>
                        </div>
                      </td>
                      <td className="p-3 text-right">{r.sold}</td>
                      <td className="p-3 text-right">{formatUsdFirst(r.revenue, 'SSP', rate)}</td>
                      <td className={`p-3 text-right font-bold ${r.profit >= 0 ? 'text-success' : 'text-danger'}`}>
                        {r.profit >= 0 ? '+' : '-'}{formatUsdFirst(Math.abs(r.profit), 'SSP', rate)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </Card>

          <Card>
            <CardHeader className="flex flex-row items-center justify-between">
              <CardTitle>Not selling in this period</CardTitle>
              <span className="text-xs text-muted-foreground">{label}</span>
            </CardHeader>
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b border-border bg-muted/50">
                    <th className="text-left p-3 font-medium">Product</th>
                    <th className="text-right p-3 font-medium">Stock</th>
                    <th className="text-right p-3 font-medium">Value at cost</th>
                  </tr>
                </thead>
                <tbody>
                  {slowMoving.length === 0 ? (
                    <tr><td colSpan={3} className="p-6 text-center text-muted-foreground">Everything in stock sold in {label.toLowerCase()}</td></tr>
                  ) : slowMoving.slice(0, 8).map(p => (
                    <tr key={p.id} className="border-b border-border last:border-0">
                      <td className="p-3 font-medium">{p.name}</td>
                      <td className="p-3 text-right">{p.stock}</td>
                      <td className="p-3 text-right">{formatUsdFirst(p.value, 'SSP', rate)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </Card>

          <Card>
            <CardHeader className="flex flex-row items-center justify-between">
              <CardTitle>Low stock now</CardTitle>
              <span className="text-xs text-muted-foreground">current count, not period</span>
            </CardHeader>
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b border-border bg-muted/50">
                    <th className="text-left p-3 font-medium">Product</th>
                    <th className="text-right p-3 font-medium">Stock</th>
                    <th className="text-right p-3 font-medium">Reorder at</th>
                  </tr>
                </thead>
                <tbody>
                  {lowStock.length > 0 ? lowStock.map(p => (
                    <tr key={p.id} className="border-b border-border bg-red-50/50 last:border-0">
                      <td className="p-3 font-medium">{p.name}</td>
                      <td className="p-3 text-right font-bold text-red-600">{p.quantity_in_stock}</td>
                      <td className="p-3 text-right">{p.reorder_level}</td>
                    </tr>
                  )) : (
                    <tr><td colSpan={3} className="p-6 text-center text-muted-foreground">All stock levels healthy</td></tr>
                  )}
                </tbody>
              </table>
            </div>
          </Card>

          <Card>
            <CardHeader className="flex flex-row items-center justify-between">
              <CardTitle>Purchases in this period</CardTitle>
              <span className="text-xs text-muted-foreground">{periodPurchases.length} recorded</span>
            </CardHeader>
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b border-border bg-muted/50">
                    <th className="text-left p-3 font-medium">Invoice</th>
                    <th className="text-left p-3 font-medium">Date</th>
                    <th className="text-right p-3 font-medium">Total</th>
                  </tr>
                </thead>
                <tbody>
                  {periodPurchases.length === 0 ? (
                    <tr><td colSpan={3} className="p-6 text-center text-muted-foreground">No purchases in {label.toLowerCase()}</td></tr>
                  ) : periodPurchases.map(pu => (
                    <tr key={pu.id} className="border-b border-border last:border-0">
                      <td className="p-3 font-mono text-xs font-medium">{pu.invoice_number}</td>
                      <td className="p-3 text-muted-foreground text-xs">{formatDate(localDay(pu.created_at))}</td>
                      <td className="p-3 text-right font-medium">{formatUsdFirst(toSsp(pu.total, pu.currency), 'SSP', rate)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </Card>

          <Card>
            <CardHeader className="flex flex-row items-center justify-between">
              <CardTitle>Inventory snapshot</CardTitle>
              <Button variant="outline" size="sm" onClick={exportInventory}>
                <Download className="w-4 h-4 mr-1" /> Export
              </Button>
            </CardHeader>
            <CardContent>
              <div className="space-y-2 text-sm">
                <div className="flex justify-between">
                  <span className="text-muted-foreground">Active products</span>
                  <span className="font-medium">{products.filter(p => p.is_active).length}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-muted-foreground">Stock value at cost</span>
                  <span className="font-medium">{formatUsdFirst(stockValue, 'SSP', rate)}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-muted-foreground">Below reorder level</span>
                  <span className={`font-medium ${lowStock.length ? 'text-danger' : ''}`}>{lowStock.length}</span>
                </div>
                <p className="text-[10px] text-muted-foreground pt-1 border-t border-border">
                  Counts are a photograph of right now. Stock on hand is not a total over a period,
                  so the {label.toLowerCase()} filter does not apply to this card.
                </p>
              </div>
            </CardContent>
          </Card>
        </div>

        {loading && <p className="text-sm text-muted-foreground text-center py-4">Loading report…</p>}
      </div>
    </AppShell>
    </AuthGuard>
  );
}
