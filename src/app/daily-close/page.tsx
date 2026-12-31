'use client';

import { useState, useEffect, useCallback, useMemo } from 'react';
import { AuthGuard } from '@/components/auth-guard';
import { AppShell } from '@/components/layout/app-shell';
import { Card, CardHeader, CardTitle, CardContent } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Receipt, Printer, CheckCircle2, AlertTriangle, Pencil, Trash2 } from 'lucide-react';
import { formatCurrency, formatDate, formatDateTime, summarizeCashTender } from '@/lib/utils';
import { useSettingsStore } from '@/lib/settings-store';
import { useRemoteRefresh } from '@/lib/use-remote-refresh';
import { useAuthStore } from '@/lib/auth';
import { BRANCHES, branchLabel, normalizeBranch, type BranchId } from '@/lib/branches';
import {
  getAllSales, getAllExpenses, getAllPurchases,
  getDailyCloses, getDailyCloseByDate, addDailyClose, updateDailyClose, deleteDailyClose, getCreditPayments,
} from '@/lib/offline-db';
import { dateKey, todayKey, parseKey } from '@/lib/report-range';
import type { Sale, Expense, Purchase, DailyClose, CreditPayment } from '@/types/database';

interface Totals {
  ssp: number;
  usd: number;
}

const emptyTotals = (): Totals => ({ ssp: 0, usd: 0 });

interface Breakdown {
  byMethod: Record<string, Totals>;
  totals: Totals;
  exp: Totals;
  pur: Totals;
  /** Cash customers paid back on earlier credit. It is in the drawer too. */
  repaid: Totals;
}

/**
 * Totals for one business day. Kept outside the component so the save path can
 * recompute it from a fresh read of IndexedDB instead of trusting the copy React
 * rendered minutes ago.
 */
function buildBreakdown(sales: Sale[], expenses: Expense[], purchases: Purchase[], credit: CreditPayment[]): Breakdown {
  const byMethod: Record<string, Totals> = {
    cash: emptyTotals(), card: emptyTotals(), transfer: emptyTotals(), credit: emptyTotals(),
  };
  const totals = emptyTotals();
  for (const s of sales) {
    const m = byMethod[s.payment_method] || emptyTotals();
    const amount = Number(s.total) || 0;
    if (s.currency === 'USD') { m.usd += amount; totals.usd += amount; }
    else { m.ssp += amount; totals.ssp += amount; }
  }
  const exp = emptyTotals();
  for (const e of expenses) {
    const amount = Number(e.amount) || 0;
    if (e.currency === 'USD') exp.usd += amount; else exp.ssp += amount;
  }
  const pur = emptyTotals();
  // Stock paid for by transfer or on account never left the drawer.
  for (const p of purchases.filter((x) => x.paid_from_till)) {
    const amount = Number(p.total) || 0;
    if (p.currency === 'USD') pur.usd += amount; else pur.ssp += amount;
  }
  const repaid = emptyTotals();
  for (const c of credit.filter((x) => x.payment_method === 'cash')) {
    if (c.currency === 'USD') repaid.usd += c.amount; else repaid.ssp += c.amount;
  }
  return { byMethod, totals, exp, pur, repaid };
}

export default function DailyClosePage() {
  const settings = useSettingsStore();
  const { user, activeBranch } = useAuthStore();
  const isOwner = user?.role === 'owner';
  // The close belongs to the till's branch. It follows the active branch by
  // default (a stale dashboard filter used to send the close to the wrong
  // shop), and an admin can pick another branch explicitly on this page.
  const [closeBranch, setCloseBranch] = useState<BranchId>(() => normalizeBranch(activeBranch));
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setCloseBranch(normalizeBranch(activeBranch));
  }, [activeBranch]);
  const branch = isOwner ? closeBranch : normalizeBranch(activeBranch);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [sales, setSales] = useState<Sale[]>([]);
  const [expenses, setExpenses] = useState<Expense[]>([]);
  const [purchases, setPurchases] = useState<Purchase[]>([]);
  const [credit, setCredit] = useState<CreditPayment[]>([]);
  const [history, setHistory] = useState<DailyClose[]>([]);
  const [todayClose, setTodayClose] = useState<DailyClose | null>(null);

  const [countedCashSsp, setCountedCashSsp] = useState<string>('');
  const [countedCashUsd, setCountedCashUsd] = useState<string>('');
  const [openingFloatSsp, setOpeningFloatSsp] = useState<string>('');
  const [openingFloatUsd, setOpeningFloatUsd] = useState<string>('');
  const [notes, setNotes] = useState<string>('');
  const [saved, setSaved] = useState(false);
  /** The saved close could not reach the server and waits in the sync queue. */
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  /** A closed day can be reopened for correction; whoever ran the till needs it. */
  const [editing, setEditing] = useState(false);

  // The Z-report is for the local business day; a UTC slice would move the
  // day boundary two hours for the Juba store. `today` tracks the real date so
  // the picker cannot offer the future; `businessDate` is the day being closed,
  // which may be any earlier day that was missed.
  const [today, setToday] = useState(() => todayKey());
  const [businessDate, setBusinessDate] = useState(() => todayKey());
  useEffect(() => {
    const timer = setInterval(() => setToday(todayKey()), 60_000);
    return () => clearInterval(timer);
  }, []);

  const loadData = useCallback(async () => {
    try {
      setLoadError(null);
      const day = businessDate;
      const [s, e, pu, closes, tc, cp] = await Promise.all([
        getAllSales(branch), getAllExpenses(branch), getAllPurchases(branch), getDailyCloses(), getDailyCloseByDate(day), getCreditPayments(),
      ]);
      setSales(s);
      setExpenses(e);
      setPurchases(pu);
      setCredit(cp);
      setHistory(closes);
      setTodayClose(tc);
    } catch (error) {
      // A failed read used to leave the page spinning forever, so the till
      // looked broken with no reason on screen. Show it and offer a retry.
      setLoadError(error instanceof Error ? error.message : String(error));
    } finally {
      setLoading(false);
    }
  }, [branch, businessDate]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    loadData();
  }, [loadData]);

  // Keep the form in step with the saved close: after a reload the counted
  // fields used to be empty while the variance line still computed against
  // them, so a correctly closed day showed a fake shortage.
  useEffect(() => {
    if (!todayClose || editing) return;
    /* eslint-disable react-hooks/set-state-in-effect */
    setCountedCashSsp(todayClose.counted_cash_ssp ? String(todayClose.counted_cash_ssp) : '');
    setCountedCashUsd(todayClose.counted_cash_usd ? String(todayClose.counted_cash_usd) : '');
    setOpeningFloatSsp(todayClose.opening_float_ssp ? String(todayClose.opening_float_ssp) : '');
    setOpeningFloatUsd(todayClose.opening_float_usd ? String(todayClose.opening_float_usd) : '');
    setNotes(todayClose.notes || '');
    /* eslint-enable react-hooks/set-state-in-effect */
  }, [todayClose, editing]);

  // Switching branch or day starts a fresh close. Without this the
  // counted-cash fields kept the previous shop's numbers and could be saved
  // against the new one before its data finished loading.
  useEffect(() => {
    /* eslint-disable react-hooks/set-state-in-effect */
    setEditing(false);
    setSaved(false);
    setSaveError(null);
    setCountedCashSsp('');
    setCountedCashUsd('');
    setOpeningFloatSsp('');
    setOpeningFloatUsd('');
    setNotes('');
    /* eslint-enable react-hooks/set-state-in-effect */
  }, [branch, businessDate]);

  useRemoteRefresh('any', loadData);

  const daySales = useMemo(
    () => sales.filter(s => dateKey(new Date(s.created_at)) === businessDate && s.status === 'completed'),
    [sales, businessDate]
  );
  const dayExpenses = useMemo(
    () => expenses.filter(e => e.date === businessDate),
    [expenses, businessDate]
  );
  const dayPurchases = useMemo(
    () => purchases.filter(p => dateKey(new Date(p.created_at)) === businessDate),
    [purchases, businessDate]
  );

  const dayCredit = useMemo(
    () => credit.filter(c => dateKey(new Date(c.created_at)) === businessDate),
    [credit, businessDate]
  );
  /** Tabs nobody has paid yet. Closing the day with these open hides money owed. */
  const openTabs = useMemo(() => sales.filter(s => s.status === 'open'), [sales]);

  const breakdown = useMemo(
    () => buildBreakdown(daySales, dayExpenses, dayPurchases, dayCredit),
    [daySales, dayExpenses, dayPurchases, dayCredit],
  );

  // Gross cash in versus change out, so the owner can see both halves of the
  // drawer rather than only the net that the method table shows.
  const cashTender = useMemo(() => summarizeCashTender(daySales), [daySales]);

  // What the drawer should hold: the change fund plus cash sales, minus the
  // cash paid out for expenses and purchases. Leaving the payouts out made a
  // perfectly balanced day look short by exactly what was spent.
  const openingSsp = useMemo(() => Number(openingFloatSsp) || 0, [openingFloatSsp]);
  const openingUsd = useMemo(() => Number(openingFloatUsd) || 0, [openingFloatUsd]);
  const expectedCashSsp = openingSsp + breakdown.byMethod.cash.ssp + breakdown.repaid.ssp - breakdown.exp.ssp - breakdown.pur.ssp;
  const expectedCashUsd = openingUsd + breakdown.byMethod.cash.usd + breakdown.repaid.usd - breakdown.exp.usd - breakdown.pur.usd;
  const countedSsp = useMemo(() => Number(countedCashSsp) || 0, [countedCashSsp]);
  const countedUsd = useMemo(() => Number(countedCashUsd) || 0, [countedCashUsd]);

  // A saved close is a snapshot. While it is only being viewed, the figures
  // come from the row rather than from the day's live sales, so the screen and
  // the printed Z-report cannot disagree with what was saved.
  const viewingSaved = !!todayClose && !editing;
  const locked = !!todayClose && !editing;
  const displayExpectedSsp = viewingSaved ? todayClose!.expected_cash_ssp : expectedCashSsp;
  const displayExpectedUsd = viewingSaved ? todayClose!.expected_cash_usd : expectedCashUsd;
  const displayCountedSsp = viewingSaved ? todayClose!.counted_cash_ssp : countedSsp;
  const displayCountedUsd = viewingSaved ? todayClose!.counted_cash_usd : countedUsd;
  const displayVarianceSsp = displayCountedSsp - displayExpectedSsp;
  const displayVarianceUsd = displayCountedUsd - displayExpectedUsd;
  const closesForDay = history.filter((h) => h.business_date === businessDate);
  // The breakdown has to add up to the figure it explains, so a saved close
  // shows its own stored components rather than the day's live sales.
  const recon = viewingSaved
    ? {
      openingSsp: todayClose!.opening_float_ssp || 0,
      openingUsd: todayClose!.opening_float_usd || 0,
      cashSsp: todayClose!.cash_ssp,
      cashUsd: todayClose!.cash_usd,
      repaidSsp: todayClose!.credit_repaid_ssp || 0,
      repaidUsd: todayClose!.credit_repaid_usd || 0,
      expSsp: todayClose!.expenses_total_ssp,
      expUsd: todayClose!.expenses_total_usd,
      purSsp: todayClose!.purchases_total_ssp,
      purUsd: todayClose!.purchases_total_usd,
    }
    : {
      openingSsp,
      openingUsd,
      cashSsp: breakdown.byMethod.cash.ssp,
      cashUsd: breakdown.byMethod.cash.usd,
      repaidSsp: breakdown.repaid.ssp,
      repaidUsd: breakdown.repaid.usd,
      expSsp: breakdown.exp.ssp,
      expUsd: breakdown.exp.usd,
      purSsp: breakdown.pur.ssp,
      purUsd: breakdown.pur.usd,
    };

  const startCorrection = () => {
    if (!todayClose) return;
    setEditing(true);
    setSaved(false);
    setSaveError(null);
  };

  const handleSave = async () => {
    if (!user || saving) return;
    if (todayClose && !editing) return;
    setSaving(true);
    setSaveError(null);
    try {
      const day = businessDate;
      // The picker is capped at the current day, but a typed value can still be
      // in the future and would only produce an empty report.
      if (day > todayKey()) {
        setSaveError('That day has not happened yet. Pick today or an earlier date.');
        return;
      }

      // Read the day's rows again instead of using what React last rendered.
      // The page becomes usable before a background sync finishes, so a close
      // taken in that window used to snapshot 0 sales even though the sales
      // were already in IndexedDB.
      const [s, e, pu, cp] = await Promise.all([
        getAllSales(branch), getAllExpenses(branch), getAllPurchases(branch), getCreditPayments(),
      ]);
      setSales(s);
      setExpenses(e);
      setPurchases(pu);
      const freshSales = s.filter(x => dateKey(new Date(x.created_at)) === day && x.status === 'completed');
      const freshExpenses = e.filter(x => x.date === day);
      const freshPurchases = pu.filter(x => dateKey(new Date(x.created_at)) === day);
      const freshCredit = cp.filter(x => dateKey(new Date(x.created_at)) === day);
      const fresh = buildBreakdown(freshSales, freshExpenses, freshPurchases, freshCredit);

      const freshOpeningSsp = Number(openingFloatSsp) || 0;
      const freshOpeningUsd = Number(openingFloatUsd) || 0;
      const freshExpectedSsp = freshOpeningSsp + fresh.byMethod.cash.ssp + fresh.repaid.ssp - fresh.exp.ssp - fresh.pur.ssp;
      const freshExpectedUsd = freshOpeningUsd + fresh.byMethod.cash.usd + fresh.repaid.usd - fresh.exp.usd - fresh.pur.usd;
      const freshCountedSsp = Number(countedCashSsp) || 0;
      const freshCountedUsd = Number(countedCashUsd) || 0;

      // Another tab or till may have closed this branch/day while this page
      // was open. Adopt it rather than silently overwriting it.
      const existing = todayClose ?? await getDailyCloseByDate(day);
      if (existing && !editing) {
        setTodayClose(existing);
        setSaveError('This day was already closed on another till. Review the saved report, then use Correct if it needs changing.');
        return;
      }

      const payload = {
        business_date: day,
        branch,
        opened_by: null,
        sales_total_ssp: fresh.totals.ssp,
        sales_total_usd: fresh.totals.usd,
        cash_ssp: fresh.byMethod.cash.ssp,
        cash_usd: fresh.byMethod.cash.usd,
        transfer_ssp: fresh.byMethod.transfer.ssp,
        transfer_usd: fresh.byMethod.transfer.usd,
        card_ssp: fresh.byMethod.card.ssp,
        card_usd: fresh.byMethod.card.usd,
        credit_ssp: fresh.byMethod.credit.ssp,
        credit_usd: fresh.byMethod.credit.usd,
        credit_repaid_ssp: fresh.repaid.ssp,
        credit_repaid_usd: fresh.repaid.usd,
        expenses_total_ssp: fresh.exp.ssp,
        expenses_total_usd: fresh.exp.usd,
        purchases_total_ssp: fresh.pur.ssp,
        purchases_total_usd: fresh.pur.usd,
        invoice_count: freshSales.length,
        opening_float_ssp: freshOpeningSsp,
        opening_float_usd: freshOpeningUsd,
        expected_cash_ssp: freshExpectedSsp,
        expected_cash_usd: freshExpectedUsd,
        counted_cash_ssp: freshCountedSsp,
        counted_cash_usd: freshCountedUsd,
        variance_ssp: freshCountedSsp - freshExpectedSsp,
        variance_usd: freshCountedUsd - freshExpectedUsd,
        notes: notes.trim() || null,
        closed_by: `${user.first_name} ${user.last_name}`.trim(),
      };
      if (todayClose && editing) await updateDailyClose(todayClose.id, payload);
      else await addDailyClose(payload);
      setEditing(false);
      setSaved(true);
      await loadData();
    } catch (error) {
      setSaveError(error instanceof Error ? error.message : String(error));
    } finally {
      setSaving(false);
    }
  };

  const handlePrint = () => {
    window.print();
  };

  if (loading) {
    return (
      <AuthGuard allowedRoles={['owner', 'manager', 'attendant']}>
        <AppShell>
          <div className="flex items-center justify-center h-[60vh]">
            <div className="text-center">
              <div className="inline-block h-10 w-10 animate-spin rounded-full border-4 border-primary border-t-transparent" />
              <p className="mt-4 text-sm text-muted-foreground">Loading daily close...</p>
            </div>
          </div>
        </AppShell>
      </AuthGuard>
    );
  }

  const methodLabel: Record<string, string> = { cash: 'Cash', card: 'Card', transfer: 'Transfer', credit: 'Credit' };

  return (
    <AuthGuard allowedRoles={['owner', 'manager', 'attendant']}>
      <AppShell>
        <div className="space-y-6">
          <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4 no-print">
            <div>
              <h1 className="text-2xl font-bold">Daily Close / Z-Report</h1>
              <p className="text-sm text-muted-foreground">
                {formatDate(parseKey(businessDate).toISOString())} · <span className="font-medium text-foreground">{branchLabel(branch)}</span> branch
                {businessDate !== today && <span className="ml-2 font-medium text-amber-700">(past day)</span>}
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <Input
                type="date"
                value={businessDate}
                max={today}
                onChange={(e) => setBusinessDate(e.target.value || todayKey())}
                className="h-9 w-[150px]"
                title="Business day to close"
                aria-label="Business day to close"
              />
              {businessDate !== today && (
                <Button variant="outline" onClick={() => setBusinessDate(today)}>Today</Button>
              )}
              {isOwner && (
                <select
                  value={branch}
                  onChange={(e) => setCloseBranch(e.target.value as BranchId)}
                  className="h-9 rounded-lg border border-border bg-white px-3 text-sm"
                  title="Branch this close belongs to"
                >
                  {BRANCHES.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
                </select>
              )}
              <Button variant="outline" onClick={handlePrint} disabled={!todayClose}><Printer className="w-4 h-4 mr-2" /> Print Z-Report</Button>
            </div>
          </div>

          {loadError && (
            <div className="no-print rounded-lg bg-red-50 border border-red-200 p-4 flex items-center gap-3">
              <AlertTriangle className="w-5 h-5 text-red-600 shrink-0" />
              <p className="flex-1 text-sm text-red-800">Could not load this day&apos;s figures: {loadError}</p>
              <Button variant="outline" size="sm" onClick={() => loadData()}>Retry</Button>
            </div>
          )}
          {saveError && (
            <div className="no-print rounded-lg bg-red-50 border border-red-200 p-4 flex items-center gap-3">
              <AlertTriangle className="w-5 h-5 text-red-600 shrink-0" />
              <p className="text-sm text-red-800">{saveError}</p>
            </div>
          )}
          {saved && (
            <div className="no-print rounded-lg border border-green-200 bg-green-50 p-4 flex items-center gap-3">
              <CheckCircle2 className="w-5 h-5 text-green-600" />
              <div>
                <p className="text-sm font-medium text-green-800">Daily close saved for {businessDate} · {branchLabel(branch)}</p>
                <p className="text-xs text-green-700">Print the Z-report for your records.</p>
              </div>
            </div>
          )}
          {todayClose && (
            <div className="no-print rounded-lg bg-amber-50 border border-amber-200 p-4 flex items-start gap-3">
              <AlertTriangle className="w-5 h-5 text-amber-600 shrink-0" />
              <div className="flex-1">
                <p className="text-sm font-medium text-amber-800">
                  {editing ? 'Correcting the close' : `Already closed for ${branchLabel(branch)}`}
                </p>
                <p className="text-xs text-amber-700">
                  Closed by {todayClose.closed_by || 'unknown'} at {formatDateTime(todayClose.created_at)}.
                  {editing ? ' Saving will replace the saved figures for this branch and day.' : ' The figures below are the saved report.'}
                </p>
              </div>
              {!editing && (
                <Button variant="outline" size="sm" onClick={startCorrection}>
                  <Pencil className="w-3.5 h-3.5 mr-1.5" /> Correct
                </Button>
              )}
            </div>
          )}
          {openTabs.length > 0 && !todayClose && (
            <div className="no-print rounded-lg bg-amber-50 border border-amber-200 p-4 flex items-center gap-3">
              <AlertTriangle className="w-5 h-5 text-amber-600 shrink-0" />
              <p className="text-sm text-amber-900">
                {openTabs.length} {openTabs.length === 1 ? 'tab is' : 'tabs are'} still unpaid ({openTabs.map((t) => t.table_name || t.invoice_number).join(', ')}), worth {formatCurrency(openTabs.reduce((n, t) => n + t.total, 0), 'SSP')}. They are not in these figures.
              </p>
            </div>
          )}
          {closesForDay.length > 1 && (
            <div className="no-print rounded-lg bg-red-50 border border-red-200 p-4 flex items-center gap-3">
              <AlertTriangle className="w-5 h-5 text-red-600" />
              <p className="text-sm text-red-800">
                {closesForDay.length} closes exist for {businessDate} in {branchLabel(branch)}. The newest one is shown below;
                delete the extras in the history so the Z-report is unambiguous.
              </p>
            </div>
          )}

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
            {/* Live summary */}
            <Card className="print:col-span-2">
              <CardHeader>
                <CardTitle>Sales Summary</CardTitle>
              </CardHeader>
              <CardContent>
                <div className="overflow-x-auto">
                  <table className="w-full text-sm">
                    <thead>
                      <tr className="border-b border-border bg-muted/50">
                        <th className="text-left p-3 font-medium">Payment Method</th>
                        <th className="text-right p-3 font-medium">SSP</th>
                        <th className="text-right p-3 font-medium">USD</th>
                      </tr>
                    </thead>
                    <tbody>
                      {Object.entries(breakdown.byMethod).map(([method, t]) => (
                        <tr key={method} className="border-b border-border">
                          <td className="p-3 capitalize">{methodLabel[method]}</td>
                          <td className="p-3 text-right">{formatCurrency(t.ssp, 'SSP')}</td>
                          <td className="p-3 text-right">{formatCurrency(t.usd, 'USD')}</td>
                        </tr>
                      ))}
                      <tr className="border-b border-border bg-muted/50 font-semibold">
                        <td className="p-3">Total Sales ({daySales.length} invoices)</td>
                        <td className="p-3 text-right">{formatCurrency(breakdown.totals.ssp, 'SSP')}</td>
                        <td className="p-3 text-right">{formatCurrency(breakdown.totals.usd, 'USD')}</td>
                      </tr>
                    </tbody>
                  </table>
                </div>
                <div className="grid grid-cols-2 gap-3 mt-4">
                  <div className="rounded-lg bg-muted p-3">
                    <p className="text-xs text-muted-foreground">Expenses Today</p>
                    <p className="text-sm font-bold">{formatCurrency(breakdown.exp.ssp, 'SSP')}{breakdown.exp.usd > 0 && ` · ${formatCurrency(breakdown.exp.usd, 'USD')}`}</p>
                  </div>
                  <div className="rounded-lg bg-muted p-3">
                    <p className="text-xs text-muted-foreground">Stock paid from the till</p>
                    <p className="text-sm font-bold">{formatCurrency(breakdown.pur.ssp, 'SSP')}{breakdown.pur.usd > 0 && ` · ${formatCurrency(breakdown.pur.usd, 'USD')}`}</p>
                  </div>
                  <div className="rounded-lg bg-primary-50 p-3">
                    <p className="text-xs text-primary">Expected Cash (SSP)</p>
                    <p className="text-sm font-bold text-primary">{formatCurrency(expectedCashSsp, 'SSP')}</p>
                  </div>
                  <div className="rounded-lg bg-primary-50 p-3">
                    <p className="text-xs text-primary">Expected Cash (USD)</p>
                    <p className="text-sm font-bold text-primary">{formatCurrency(expectedCashUsd, 'USD')}</p>
                  </div>
                </div>
                <div className="mt-4 border-t border-border pt-3">
                  <p className="text-xs font-semibold text-muted-foreground mb-2">Cash drawer</p>
                  <div className="space-y-1 text-sm">
                    <div className="flex justify-between">
                      <span className="text-muted-foreground">Cash collected (gross)</span>
                      <span className="font-medium">
                        {formatCurrency(cashTender.collected.SSP, 'SSP')}
                        {cashTender.collected.USD > 0 && ` · ${formatCurrency(cashTender.collected.USD, 'USD')}`}
                      </span>
                    </div>
                    <div className="flex justify-between">
                      <span className="text-muted-foreground">Change given</span>
                      <span className="font-medium">
                        {formatCurrency(cashTender.change.SSP, 'SSP')}
                        {cashTender.change.USD > 0 && ` · ${formatCurrency(cashTender.change.USD, 'USD')}`}
                      </span>
                    </div>
                    <div className="flex justify-between">
                      <span className="text-muted-foreground">Cash sales (net)</span>
                      <span className="font-medium">
                        {formatCurrency(cashTender.net.SSP, 'SSP')}
                        {cashTender.net.USD > 0 && ` · ${formatCurrency(cashTender.net.USD, 'USD')}`}
                      </span>
                    </div>
                  </div>
                </div>
              </CardContent>
            </Card>

            {/* Counted cash + save */}
            <Card className="print:col-span-2">
              <CardHeader>
                <CardTitle>Counted Cash & Close</CardTitle>
              </CardHeader>
              <CardContent>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div className="space-y-2">
                    <label htmlFor="float-ssp" className="block text-sm font-medium text-foreground mb-1">Opening Float (SSP)</label>
                    <Input
                      id="float-ssp"
                      type="number"
                      inputMode="decimal"
                      min="0"
                      step="any"
                      value={openingFloatSsp}
                      onChange={(e) => setOpeningFloatSsp(e.target.value)}
                      disabled={locked}
                      placeholder="Change fund at start of day"
                    />
                  </div>
                  <div className="space-y-2">
                    <label htmlFor="float-usd" className="block text-sm font-medium text-foreground mb-1">Opening Float (USD)</label>
                    <Input
                      id="float-usd"
                      type="number"
                      inputMode="decimal"
                      min="0"
                      step="any"
                      value={openingFloatUsd}
                      onChange={(e) => setOpeningFloatUsd(e.target.value)}
                      disabled={locked}
                      placeholder="Change fund at start of day"
                    />
                  </div>
                </div>

                <div className="mt-4 rounded-lg border border-border p-3 text-sm">
                  <p className="text-xs font-semibold text-muted-foreground mb-2">Expected cash in drawer</p>
                  <div className="space-y-1">
                    <div className="flex justify-between"><span className="text-muted-foreground">Opening float</span><span>{formatCurrency(recon.openingSsp, 'SSP')}{recon.openingUsd > 0 && ` · ${formatCurrency(recon.openingUsd, 'USD')}`}</span></div>
                    <div className="flex justify-between"><span className="text-muted-foreground">+ Cash sales (net)</span><span>{formatCurrency(recon.cashSsp, 'SSP')}{recon.cashUsd > 0 && ` · ${formatCurrency(recon.cashUsd, 'USD')}`}</span></div>
                    {(recon.repaidSsp > 0 || recon.repaidUsd > 0) && <div className="flex justify-between"><span className="text-muted-foreground">+ Credit repaid in cash</span><span>{formatCurrency(recon.repaidSsp, 'SSP')}{recon.repaidUsd > 0 && ` · ${formatCurrency(recon.repaidUsd, 'USD')}`}</span></div>}
                    <div className="flex justify-between"><span className="text-muted-foreground">− Expenses paid</span><span>{formatCurrency(recon.expSsp, 'SSP')}{recon.expUsd > 0 && ` · ${formatCurrency(recon.expUsd, 'USD')}`}</span></div>
                    <div className="flex justify-between"><span className="text-muted-foreground">− Stock paid from the till</span><span>{formatCurrency(recon.purSsp, 'SSP')}{recon.purUsd > 0 && ` · ${formatCurrency(recon.purUsd, 'USD')}`}</span></div>
                    <div className="flex justify-between font-bold border-t border-border pt-1"><span>Expected</span><span>{formatCurrency(displayExpectedSsp, 'SSP')}{displayExpectedUsd !== 0 && ` · ${formatCurrency(displayExpectedUsd, 'USD')}`}</span></div>
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 mt-4">
                  <div className="space-y-2">
                    <label htmlFor="counted-ssp" className="block text-sm font-medium text-foreground mb-1">Counted Cash (SSP)</label>
                    <Input
                      id="counted-ssp"
                      type="number"
                      inputMode="decimal"
                      min="0"
                      step="any"
                      value={countedCashSsp}
                      onChange={(e) => setCountedCashSsp(e.target.value)}
                      disabled={locked}
                      placeholder="0.00"
                    />
                    <p className={`text-xs ${displayVarianceSsp === 0 ? 'text-muted-foreground' : displayVarianceSsp > 0 ? 'text-green-600' : 'text-red-600'}`}>
                      Variance: {displayVarianceSsp >= 0 ? '+' : '-'}{formatCurrency(Math.abs(displayVarianceSsp), 'SSP')}
                    </p>
                  </div>
                  <div className="space-y-2">
                    <label htmlFor="counted-usd" className="block text-sm font-medium text-foreground mb-1">Counted Cash (USD)</label>
                    <Input
                      id="counted-usd"
                      type="number"
                      inputMode="decimal"
                      min="0"
                      step="any"
                      value={countedCashUsd}
                      onChange={(e) => setCountedCashUsd(e.target.value)}
                      disabled={locked}
                      placeholder="0.00"
                    />
                    <p className={`text-xs ${displayVarianceUsd === 0 ? 'text-muted-foreground' : displayVarianceUsd > 0 ? 'text-green-600' : 'text-red-600'}`}>
                      Variance: {displayVarianceUsd >= 0 ? '+' : '-'}{formatCurrency(Math.abs(displayVarianceUsd), 'USD')}
                    </p>
                  </div>
                </div>
                <div className="space-y-2 mt-4">
                  <label htmlFor="notes" className="block text-sm font-medium text-foreground mb-1">Notes</label>
                  <textarea
                    id="notes"
                    value={notes}
                    onChange={(e) => setNotes(e.target.value)}
                    disabled={locked}
                    placeholder="E.g. cash deposited at bank, discrepancies..."
                    rows={3}
                    className="w-full rounded-lg border border-border p-3 text-sm h-20 focus:outline-none focus:ring-2 focus:ring-primary"
                  />
                </div>
                <div className="flex items-center gap-2 mt-4">
                  <Button onClick={handleSave} disabled={locked || saving || !!loadError}>
                    <Receipt className="w-4 h-4 mr-2" /> {saving ? 'Saving...' : editing ? 'Save Correction' : todayClose ? 'Already Closed' : 'Close Day & Save Z-Report'}
                  </Button>
                  {editing && (
                    <Button variant="ghost" onClick={() => setEditing(false)}>Cancel</Button>
                  )}
                  {todayClose && (
                    <Button variant="outline" onClick={handlePrint}><Printer className="w-4 h-4 mr-2" /> Print</Button>
                  )}
                </div>
              </CardContent>
            </Card>

            {/* Z-report (saved) */}
            {todayClose && (
              <div className="lg:col-span-2 print:col-span-2">
                <div className="rounded-lg border border-border bg-white p-6 print:shadow-none">
                  <div className="flex items-center justify-between border-b border-border pb-4 mb-4">
                    <div>
                      <h2 className="text-lg font-bold">{settings.storeName || 'Munuki link Bar'}</h2>
                      <p className="text-xs text-muted-foreground">Daily Z-Report · {businessDate} · {branchLabel(branch)}</p>
                    </div>
                    <div className="text-right text-xs text-muted-foreground">
                      <p>Closed by: {todayClose.closed_by || '—'}</p>
                      <p>Closed at: {formatDateTime(todayClose.created_at)}</p>
                    </div>
                  </div>
                  <div className="text-sm space-y-1">
                    <div className="flex justify-between"><span>Total Sales (SSP)</span><span className="font-bold">{formatCurrency(todayClose.sales_total_ssp, 'SSP')}</span></div>
                    <div className="flex justify-between"><span>Total Sales (USD)</span><span className="font-bold">{formatCurrency(todayClose.sales_total_usd, 'USD')}</span></div>
                    <div className="flex justify-between"><span>Cash (SSP)</span><span>{formatCurrency(todayClose.cash_ssp, 'SSP')}</span></div>
                    <div className="flex justify-between"><span>Cash (USD)</span><span>{formatCurrency(todayClose.cash_usd, 'USD')}</span></div>

                    <div className="flex justify-between"><span>Transfer</span><span>{formatCurrency(todayClose.transfer_ssp, 'SSP')}{todayClose.transfer_usd > 0 && ` · ${formatCurrency(todayClose.transfer_usd, 'USD')}`}</span></div>
                    <div className="flex justify-between"><span>Card</span><span>{formatCurrency(todayClose.card_ssp, 'SSP')}{todayClose.card_usd > 0 && ` · ${formatCurrency(todayClose.card_usd, 'USD')}`}</span></div>
                    <div className="flex justify-between"><span>Credit</span><span>{formatCurrency(todayClose.credit_ssp, 'SSP')}{todayClose.credit_usd > 0 && ` · ${formatCurrency(todayClose.credit_usd, 'USD')}`}</span></div>
                    <div className="flex justify-between"><span>Invoices</span><span className="font-bold">{todayClose.invoice_count}</span></div>
                    <div className="my-2 border-t border-dashed border-border" />
                    <div className="flex justify-between"><span>Expenses</span><span>{formatCurrency(todayClose.expenses_total_ssp, 'SSP')}{todayClose.expenses_total_usd > 0 && ` · ${formatCurrency(todayClose.expenses_total_usd, 'USD')}`}</span></div>
                    <div className="flex justify-between"><span>Purchases</span><span>{formatCurrency(todayClose.purchases_total_ssp, 'SSP')}{todayClose.purchases_total_usd > 0 && ` · ${formatCurrency(todayClose.purchases_total_usd, 'USD')}`}</span></div>
                    <div className="my-2 border-t border-dashed border-border" />
                    <div className="flex justify-between text-muted-foreground"><span>Opening Float</span><span>{formatCurrency(todayClose.opening_float_ssp || 0, 'SSP')}{(todayClose.opening_float_usd || 0) > 0 && ` · ${formatCurrency(todayClose.opening_float_usd || 0, 'USD')}`}</span></div>
                    <div className="flex justify-between"><span>Expected Cash (SSP)</span><span>{formatCurrency(todayClose.expected_cash_ssp, 'SSP')}</span></div>
                    <div className="flex justify-between"><span>Counted Cash (SSP)</span><span>{formatCurrency(todayClose.counted_cash_ssp, 'SSP')}</span></div>
                    <div className={`flex justify-between font-bold ${todayClose.variance_ssp >= 0 ? 'text-success' : 'text-danger'}`}>
                      <span>Variance (SSP)</span><span>{todayClose.variance_ssp >= 0 ? '+' : '-'}{formatCurrency(Math.abs(todayClose.variance_ssp), 'SSP')}</span>
                    </div>
                    <div className="flex justify-between"><span>Expected Cash (USD)</span><span>{formatCurrency(todayClose.expected_cash_usd, 'USD')}</span></div>
                    <div className="flex justify-between"><span>Counted Cash (USD)</span><span>{formatCurrency(todayClose.counted_cash_usd, 'USD')}</span></div>
                    <div className={`flex justify-between font-bold ${todayClose.variance_usd >= 0 ? 'text-success' : 'text-danger'}`}>
                      <span>Variance (USD)</span><span>{todayClose.variance_usd >= 0 ? '+' : '-'}{formatCurrency(Math.abs(todayClose.variance_usd), 'USD')}</span>
                    </div>
                    {todayClose.notes && <p className="mt-3 text-xs text-muted-foreground">Notes: {todayClose.notes}</p>}
                  </div>
                </div>
              </div>
            )}

            {/* History */}
            <Card className="lg:col-span-2 no-print">
              <CardHeader>
                <CardTitle>Close History</CardTitle>
              </CardHeader>
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead>
                    <tr className="border-b border-border bg-muted/50">
                      <th className="text-left p-3 font-medium">Date</th>
                      <th className="text-right p-3 font-medium">SSP Sales</th>
                      <th className="text-right p-3 font-medium">USD Sales</th>
                      <th className="text-right p-3 font-medium">Invoices</th>
                      <th className="text-right p-3 font-medium">Cash (SSP)</th>
                      <th className="text-right p-3 font-medium">Variance (SSP)</th>
                      <th className="text-left p-3 font-medium">Closed By</th>
                      {isOwner && <th className="p-3" />}
                    </tr>
                  </thead>
                  <tbody>
                    {history.length > 0 ? history.map((c) => (
                      <tr key={c.id} className="border-b border-border">
                        <td className="p-3 font-medium">{c.business_date}</td>
                        <td className="p-3 text-right">{formatCurrency(c.sales_total_ssp, 'SSP')}</td>
                        <td className="p-3 text-right">{formatCurrency(c.sales_total_usd, 'USD')}</td>
                        <td className="p-3 text-right">{c.invoice_count}</td>
                        <td className="p-3 text-right">{formatCurrency(c.cash_ssp, 'SSP')}</td>
                        <td className={`p-3 text-right font-medium ${c.variance_ssp >= 0 ? 'text-success' : 'text-danger'}`}>
                          {c.variance_ssp >= 0 ? '+' : '-'}{formatCurrency(Math.abs(c.variance_ssp), 'SSP')}
                        </td>
                        <td className="p-3">{c.closed_by || '—'}</td>
                        {isOwner && (
                          <td className="p-3 text-right">
                            <button
                              onClick={async () => {
                                if (!confirm(`Delete the ${c.business_date} close for ${branchLabel(branch)}? This removes it from the cloud too.`)) return;
                                await deleteDailyClose(c.id);
                                await loadData();
                              }}
                              className="text-red-500 hover:text-red-700"
                              title="Delete this close"
                            >
                              <Trash2 className="w-4 h-4" />
                            </button>
                          </td>
                        )}
                      </tr>
                    )) : (
                      <tr><td colSpan={isOwner ? 8 : 7} className="p-6 text-center text-muted-foreground">No daily closes saved yet</td></tr>
                    )}
                  </tbody>
                </table>
              </div>
            </Card>
          </div>
        </div>
      </AppShell>
    </AuthGuard>
  );
}