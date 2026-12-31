'use client';

import { useState, useEffect, useCallback, useRef, useMemo } from 'react';
import { useRouter } from 'next/navigation';
import { AuthGuard } from '@/components/auth-guard';
import { useAuthStore, staffIdFromSession } from '@/lib/auth';
import { normalizeBranch } from '@/lib/branches';
import { useSettingsStore } from '@/lib/settings-store';
import { useSync } from '@/lib/use-sync';
import { useRemoteRefresh } from '@/lib/use-remote-refresh';
import { SyncNowButton } from '@/components/sync-now-button';
import {
  getAllProducts,
  getAllExpenses,
  addSale,
  addExpense,
  deleteExpense,
  decrementStockForSaleItems,
  getOpenTabs,
  addItemsToSale,
  closeSale,
  getSaleItemsBySale,
  updateSale,
} from '@/lib/offline-db';
import { seedLocalData } from '@/lib/seed-data';
import { formatCurrency, formatCurrencyPair, convertCurrency, type Currency } from '@/lib/utils';
import {
  RECEIPT_BRAND, RECEIPT_CUT_FEED, RECEIPT_PRINT_CSS, RECEIPT_TOP_LEAD,
  printWindowWithImages, receiptHeaderBlock, receiptStoreLine,
} from '@/lib/utils';
import {
  escPosSupported, preparePaperCut, sendPaperCutWithRetry, sendTopFeed,
  readAutoCutPreference, writeAutoCutPreference,
} from '@/lib/escpos';
import { variantLabel } from '@/lib/variants';
import { todayKey } from '@/lib/report-range';
import { paymentInstructionsText, hasBankDetails, formatTransferAmount } from '@/lib/payment-instructions';
import type { Product, ProductVariant, Sale, SaleItem, Expense } from '@/types/database';
import {
  Search, ShoppingCart, Plus, Minus, Trash2, X,
  CreditCard, Banknote, ArrowRightLeft, User,
  CheckCircle2, Printer, Package, LogOut, Palette, ReceiptText, Scissors, CalendarCheck,
} from 'lucide-react';

interface CartItem {
  product: Product;
  variant: ProductVariant | null;
  quantity: number;
}

// A variant carries its own price *and* its own currency. Reading the price but
// converting with the product's currency (or falling back when the price is 0)
// is what made the cart total disagree with the price shown on the variant
// card. The variant is authoritative when it has a price; only an unpriced
// variant falls back to the product price.
function cartItemPricing(item: CartItem): { amount: number; currency: Currency } {
  const variantPrice = Number(item.variant?.unit_price);
  if (item.variant && Number.isFinite(variantPrice) && variantPrice > 0) {
    const variantCurrency = item.variant.currency;
    return {
      amount: variantPrice,
      currency: variantCurrency === 'USD' || variantCurrency === 'SSP' ? variantCurrency : item.product.currency,
    };
  }
  return { amount: Number(item.product.unit_price) || 0, currency: item.product.currency };
}

function cartItemConvertedPrice(item: CartItem, to: Currency, rate: number): number {
  const { amount, currency: from } = cartItemPricing(item);
  return convertCurrency(amount, from, to, rate);
}

const posExpenseCategories = [
  { value: 'rent', label: 'Rent' }, { value: 'utilities', label: 'Utilities' },
  { value: 'salaries', label: 'Salaries' }, { value: 'supplies', label: 'Supplies' },
  { value: 'maintenance', label: 'Maintenance' }, { value: 'transport', label: 'Transport' },
  { value: 'marketing', label: 'Marketing' }, { value: 'insurance', label: 'Insurance' },
  { value: 'taxes', label: 'Taxes' }, { value: 'other', label: 'Other' },
];

export default function POSPage() {
  const { user, logout, activeBranch } = useAuthStore();
  // `sales.user_id` / `expenses.user_id` are UUID columns, so the staff UUID is
  // what gets recorded — never the local `auth-…` sign-in key.
  const staffId = user?.staff_id || staffIdFromSession(user?.id);
  const branch = normalizeBranch(activeBranch);
  const router = useRouter();
  const settings = useSettingsStore();
  const { refreshCount } = useSync();
  const [products, setProducts] = useState<Product[]>([]);
  const [cart, setCart] = useState<CartItem[]>([]);
  const [search, setSearch] = useState('');
  const [category, setCategory] = useState('all');
  const [paymentMethod, setPaymentMethod] = useState<'cash' | 'card' | 'transfer' | 'credit'>('cash');
  const [currency, setCurrency] = useState<'SSP' | 'USD'>('SSP');
  const [amountPaid, setAmountPaid] = useState('');
  const [showPayment, setShowPayment] = useState(false);
  const [cartOpen, setCartOpen] = useState(false);
  const [showReceipt, setShowReceipt] = useState(false);
  const [completedSale, setCompletedSale] = useState<{ sale: Sale; items: CartItem[] } | null>(null);
  const [processing, setProcessing] = useState(false);
  const [variantPicker, setVariantPicker] = useState<Product | null>(null);
  const [posTab, setPosTab] = useState<'tables' | 'products' | 'expenses'>('tables');
  const [todayExpenses, setTodayExpenses] = useState<Expense[]>([]);
  const [selectedTable, setSelectedTable] = useState<string | null>(null);
  const [openTabs, setOpenTabs] = useState<Sale[]>([]);
  const [activeTabSale, setActiveTabSale] = useState<Sale | null>(null);
  const [activeTabItems, setActiveTabItems] = useState<SaleItem[]>([]);
  const canAuthorizePayment = user?.role === 'cashier' || user?.role === 'owner';
  const tables = settings.tables && settings.tables.length > 0 ? settings.tables : Array.from({ length: 30 }, (_, i) => `Table ${i + 1}`);
  const [autoCut, setAutoCut] = useState(readAutoCutPreference);
  const [cutNote, setCutNote] = useState('');
  const autoCutRef = useRef(autoCut);
  const searchRef = useRef<HTMLInputElement>(null);
  const receiptRef = useRef<HTMLDivElement>(null);

  const toggleAutoCut = async (next: boolean) => {
    autoCutRef.current = next;
    setAutoCut(next);
    writeAutoCutPreference(next);
    if (!next) {
      setCutNote('');
      return;
    }
    setCutNote('Choose the receipt printer port...');
    const ready = await preparePaperCut();
    setCutNote(ready ? 'Auto-cut connected' : 'Auto-cut unavailable - check the printer');
  };

  const categoryLabel = (c: string) => {
    if (c === 'all') return 'All';
    const labels: Record<string, string> = {
      hand_bags: 'Hand Bags', jewellery: 'Jewelry', clothes: 'Clothes', shoes: 'Shoes',
    };
    return labels[c] || c.charAt(0).toUpperCase() + c.slice(1);
  };

  const loadProducts = useCallback(async () => {
    await seedLocalData();
    const data = await getAllProducts(branch);
    setProducts(data.filter(p => p.is_active));
  }, [branch]);

  const loadTodayExpenses = useCallback(async () => {
    const today = todayKey();
    const all = await getAllExpenses(branch);
    setTodayExpenses(all.filter(e => e.date === today).sort((a, b) => (b.created_at || '').localeCompare(a.created_at || '')));
  }, [branch]);

  const loadOpenTabs = useCallback(async () => {
    const tabs = await getOpenTabs(branch);
    setOpenTabs(tabs as any);
  }, [branch]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    loadProducts();
    // eslint-disable-next-line react-hooks/set-state-in-effect
    loadTodayExpenses();
    // eslint-disable-next-line react-hooks/set-state-in-effect
    loadOpenTabs();
  }, [loadProducts, loadTodayExpenses, loadOpenTabs]);

  // Live refresh when another device updates product stock or logs an expense in realtime.
  useRemoteRefresh(['products'], loadProducts);
  useRemoteRefresh(['expenses'], loadTodayExpenses);
  useRemoteRefresh(['sales'], loadOpenTabs);

  const categories = useMemo(() => {
    const cats = new Set(products.map(p => p.category));
    return ['all', ...Array.from(cats).sort()];
  }, [products]);

  const filtered = useMemo(() => {
    return products.filter(p => {
      const matchSearch = p.name.toLowerCase().includes(search.toLowerCase()) ||
        p.sku.toLowerCase().includes(search.toLowerCase()) ||
        p.generic_name.toLowerCase().includes(search.toLowerCase());
      const matchCategory = category === 'all' || p.category === category;
      return matchSearch && matchCategory;
    });
  }, [products, search, category]);

  const addToCart = (product: Product) => {
    setCart(prev => {
      const existing = prev.find(c => c.product.id === product.id && !c.variant);
      if (existing) {
        if (existing.quantity >= product.quantity_in_stock) return prev;
        return prev.map(c => (c.product.id === product.id && !c.variant) ? { ...c, quantity: c.quantity + 1 } : c);
      }
      return [...prev, { product, variant: null, quantity: 1 }];
    });
  };

  const addVariantToCart = (product: Product, variant: ProductVariant) => {
    setCart(prev => {
      const existing = prev.find(c => c.product.id === product.id && c.variant?.id === variant.id);
      if (existing) {
        if (existing.quantity >= Number(variant.quantity)) return prev;
        return prev.map(c => (c.product.id === product.id && c.variant?.id === variant.id) ? { ...c, quantity: c.quantity + 1 } : c);
      }
      return [...prev, { product, variant, quantity: 1 }];
    });
  };

  const onProductTap = (product: Product) => {
    if (product.quantity_in_stock <= 0) return;
    if (product.variants && product.variants.length > 0) {
      setVariantPicker(product);
    } else {
      addToCart(product);
    }
  };

  const updateCartQty = (productId: string, variantId: string | null, delta: number) => {
    setCart(prev => {
      return prev.map(c => {
        if (c.product.id !== productId || (c.variant?.id ?? null) !== variantId) return c;
        const newQty = c.quantity + delta;
        if (newQty <= 0) return null;
        const max = c.variant ? Number(c.variant.quantity) : c.product.quantity_in_stock;
        if (newQty > max) return c;
        return { ...c, quantity: newQty };
      }).filter(Boolean) as CartItem[];
    });
  };

  const removeFromCart = (productId: string, variantId: string | null) => {
    setCart(prev => prev.filter(c => !(c.product.id === productId && (c.variant?.id ?? null) === variantId)));
  };

  const subtotal = useMemo(() => {
    return cart.reduce((sum, item) => {
      return sum + (cartItemConvertedPrice(item, currency, settings.exchangeRate) * item.quantity);
    }, 0);
  }, [cart, currency, settings.exchangeRate]);

  const existingTabTotal = activeTabSale ? Number((activeTabSale as any).total || 0) : 0;
  const amountDue = subtotal + existingTabTotal;
  const itemCount = useMemo(() => cart.reduce((sum, item) => sum + item.quantity, 0), [cart]);

  // Cash tendering: the attendant types what the customer handed over and the
  // change is worked out live. Rounded to cents so a dollar figure cannot show
  // a floating-point tail. `cashShort` covers both "nothing entered yet" and
  // "less than the total", which is what gates the Confirm button.
  const paidAmount = Number(amountPaid);
  const hasTender = paymentMethod === 'cash' && amountPaid.trim() !== '' && !Number.isNaN(paidAmount);
  const changeDue = hasTender ? Math.round((paidAmount - amountDue) * 100) / 100 : 0;
  const cashShort = paymentMethod === 'cash' && (!hasTender || paidAmount < subtotal);

  const handlePay = async () => {
    if ((cart.length === 0 && !activeTabSale) || processing) return;
    if (user?.role !== 'cashier' && user?.role !== 'owner') {
      alert('Only the cashier can authorize that payment has been received.');
      return;
    }
    if (activeTabSale && user?.role !== 'owner') {
      const creator = String((activeTabSale as any).user_id || '');
      if (creator && creator !== staffId) {
        alert('Only the waiter/waitress who opened this tab (or the owner) can close it.');
        return;
      }
    }
    const cashShortNow = paymentMethod === 'cash' && (!amountPaid || Number(amountPaid) < (amountDue || 0));
    if (cashShortNow) return;
    setProcessing(true);

    try {
      const invoiceNumber = activeTabSale?.invoice_number || `POS-${Date.now().toString(36).toUpperCase()}`;
      const newItems = cart.map(item => {
        const convertedPrice = cartItemConvertedPrice(item, currency, settings.exchangeRate);
        return {
          product_id: item.product.id,
          variant_id: item.variant?.id ?? null,
          quantity: item.quantity,
          unit_price: convertedPrice,
          discount: 0,
          total: convertedPrice * item.quantity,
        };
      });
      const newItemsTotal = newItems.reduce((sum, i) => sum + Number(i.total || 0), 0);
      const existingTotal = Number((activeTabSale as any)?.total || 0);
      const finalTotal = activeTabSale ? existingTotal + newItemsTotal : subtotal;

      let sale: any;
      if (activeTabSale) {
        if (newItems.length > 0) {
          await addItemsToSale(activeTabSale.id, newItems as any, branch);
        }
        await updateSale(activeTabSale.id, {
          subtotal: finalTotal,
          total: finalTotal,
          currency,
          payment_method: paymentMethod,
          status: 'completed' as any,
          amount_paid: hasTender ? paidAmount : null,
          change_due: hasTender ? changeDue : null,
          table_name: selectedTable || (activeTabSale as any).table_name || null,
        } as any);
        sale = { ...activeTabSale, invoice_number: invoiceNumber, total: finalTotal, subtotal: finalTotal, currency, payment_method: paymentMethod, status: 'completed' };
      } else {
        sale = await addSale({
          invoice_number: invoiceNumber,
          customer_id: null,
          user_id: staffId || '',
          subtotal,
          discount: 0,
          tax: 0,
          total: subtotal,
          currency,
          payment_method: paymentMethod,
          status: 'completed',
          notes: null,
          amount_paid: hasTender ? paidAmount : null,
          change_due: hasTender ? changeDue : null,
          branch,
          table_name: selectedTable || null,
        } as any, newItems);
      }

      try {
        const stockItems = cart.map(item => ({ product_id: item.product.id, variant_id: item.variant?.id ?? null, quantity: item.quantity }));
        if (stockItems.length > 0) await decrementStockForSaleItems(stockItems);
      } catch (stockError) {
        console.error('Stock update failed after the sale was saved', stockError);
      }

      await refreshCount();
      await loadOpenTabs();
      setCompletedSale({ sale: { ...sale, created_at: new Date().toISOString() }, items: [...cart] });
      setCart([]);
      setActiveTabSale(null);
      setActiveTabItems([]);
      setAmountPaid('');
      setShowPayment(false);
      setShowReceipt(true);
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Could not save the sale.';
      alert(`Could not confirm sale: ${message}`);
    } finally {
      setProcessing(false);
    }
  };

  const printReceipt = async () => {
    if (!completedSale) return;
    const addr = settings.address || 'Munuki Suk Libya, Juba, South Sudan';
    const phone = settings.phone || '';
    const secondaryPhone = settings.secondaryPhone || '';
    const license = settings.licenseNumber || '';
    const dateStr = new Date(completedSale.sale.created_at).toLocaleDateString('en-SS');
    const timeStr = new Date(completedSale.sale.created_at).toLocaleTimeString('en-SS');
    const attendantName = user ? `${user.first_name} ${user.last_name}` : '';
    const W = 48;
    const hr = '─'.repeat(W);

    const pad = (s: string, w: number) => s.length >= w ? s.slice(0, w) : s + ' '.repeat(w - s.length);
    const padR = (s: string, w: number) => s.length >= w ? s.slice(0, w) : ' '.repeat(w - s.length) + s;
    const center = (s: string, w: number) => {
      const space = w - s.length;
      if (space <= 0) return s.slice(0, w);
      const left = Math.floor(space / 2);
      return ' '.repeat(left) + s + ' '.repeat(space - left);
    };
    const line = (label: string, value: string) => pad(label, W - value.length) + value;
    const num = (n: number) => n.toLocaleString('en-US', { maximumFractionDigits: 2 });
    // Long header lines wrap to the receipt width and stay centred.
    const centerBlock = (s: string) => {
      const lines: string[] = [];
      for (const word of s.split(/\s+/).filter(Boolean)) {
        const last = lines[lines.length - 1];
        if (last === undefined) lines.push(word);
        else if (last.length + 1 + word.length <= W) lines[lines.length - 1] = `${last} ${word}`;
        else lines.push(word);
      }
      return lines.map(l => center(l, W)).join('\n');
    };

    let receipt = '';
    receipt += center('MUNUKI LINK BAR', W) + '\n';
    receipt += hr + '\n';
    receipt += center('Thank you for coming to Munuki Link Bar', W) + '\n';
    receipt += centerBlock(addr) + '\n';
    if (phone) receipt += center(`Tel: ${phone}`, W) + '\n';
    if (secondaryPhone) receipt += center(`Tel: ${secondaryPhone}`, W) + '\n';
    if (license) receipt += center(`Lic: ${license}`, W) + '\n';
    receipt += hr + '\n';
    receipt += center('SALES RECEIPT', W) + '\n';
    receipt += hr + '\n';
    receipt += line('Invoice: ', completedSale.sale.invoice_number) + '\n';
    receipt += line('Date: ', dateStr) + '\n';
    receipt += line('Time: ', timeStr) + '\n';
    receipt += line('Attendant: ', attendantName) + '\n';
    if ((completedSale.sale as any).table_name) receipt += line('Table: ', String((completedSale.sale as any).table_name)) + '\n';
    receipt += hr + '\n';
    receipt += pad('ITEM', 27) + padR('QTY', 3) + padR('PRICE', 9) + padR('TOTAL', 9) + '\n';
    receipt += hr + '\n';
    for (const item of completedSale.items) {
      const label = item.product.name + (item.variant ? ` / ${variantLabel(item.variant)}` : '');
      const name = label.length > 27 ? label.slice(0, 24) + '...' : label;
      // The receipt is issued in the sale currency, so a cart priced in the
      // product/variant currency is converted exactly the way the saved sale
      // lines were. Printing the raw price under a USD TOTAL read as a wrong
      // price on the receipt.
      const receiptPrice = cartItemConvertedPrice(item, completedSale.sale.currency, settings.exchangeRate);
      const price = num(receiptPrice);
      const total = num(receiptPrice * item.quantity);
      receipt += pad(name, 27) + padR(String(item.quantity), 3) + padR(price, 9) + padR(total, 9) + '\n';
    }
    receipt += hr + '\n';
    receipt += pad(`TOTAL (${completedSale.sale.currency}):`, W - 13) + padR(num(completedSale.sale.total), 13) + '\n';
    receipt += pad('Payment:', W - 13) + padR(completedSale.sale.payment_method.toUpperCase(), 13) + '\n';
    if (completedSale.sale.payment_method === 'cash' && completedSale.sale.amount_paid != null) {
      receipt += pad('Paid:', W - 13) + padR(num(completedSale.sale.amount_paid), 13) + '\n';
      receipt += pad('Change:', W - 13) + padR(num(completedSale.sale.change_due ?? 0), 13) + '\n';
    }
    receipt += hr + '\n';
    // A transfer sale is only confirmed once the customer sends the bank
    // receipt back on WhatsApp, so the slip carries the account and the
    // instructions rather than leaving the cashier to write them out.
    if (completedSale.sale.payment_method === 'transfer') {
      receipt += paymentInstructionsText({
        bankName: settings.bankName,
        bankAccountName: settings.bankAccountName,
        bankAccountNumber: settings.bankAccountNumber,
        whatsappNumber: settings.whatsappNumber,
        amount: completedSale.sale.total,
        currency: completedSale.sale.currency,
        reference: completedSale.sale.invoice_number,
      }, W);
    }
    receipt += hr + '\n';
    receipt += center('Powered by Cyberville Bar POS', W) + '\n';
    receipt += center('Cyberville: 0922734334 | +211 928 000 601', W) + '\n';

    const printWin = window.open('', '_blank', 'width=280,height=480');
    if (!printWin) return;
    printWin.document.write(`<!DOCTYPE html>
<html><head><title>Receipt</title>
<style>${RECEIPT_PRINT_CSS}</style></head><body>
${RECEIPT_TOP_LEAD}
${receiptHeaderBlock(settings.legalName || settings.storeName)}
<pre>${receipt}</pre>
${autoCutRef.current ? '' : RECEIPT_CUT_FEED}
</body></html>`);
    printWin.document.close();

    // The port picker only opens during a user gesture, so it is kicked off
    // here rather than from the print-done callback below. Once the port is
    // open, feed the paper in the printer's own units so the header clears the
    // non-printable top edge, instead of trusting the browser's `margin: 0`.
    if (autoCutRef.current && await preparePaperCut()) {
      await sendTopFeed();
    }

    printWindowWithImages(printWin, () => {
      if (!autoCutRef.current) return;
      void sendPaperCutWithRetry().then((cut) => {
        setCutNote(cut ? 'Receipt printed and cut' : 'Receipt printed - cut unavailable');
      });
    });
  };

  useEffect(() => {
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === '/' && document.activeElement !== searchRef.current && !showPayment && !showReceipt) {
        e.preventDefault();
        searchRef.current?.focus();
      }
    };
    window.addEventListener('keydown', handleKey);
    return () => window.removeEventListener('keydown', handleKey);
  }, [showPayment, showReceipt]);

  const handleAddExpense = async (e: React.FormEvent) => {
    e.preventDefault();
    const form = e.target as HTMLFormElement;
    const amount = Number((form.querySelector('#pamount') as HTMLInputElement).value);
    const description = (form.querySelector('#pdesc') as HTMLInputElement).value.trim();
    if (!description || isNaN(amount) || amount <= 0) {
      alert('Enter a description and a valid amount.');
      return;
    }
    await addExpense({ branch, 
      category: (form.querySelector('#pcategory') as HTMLSelectElement).value,
      description,
      amount,
      currency: (form.querySelector('#pcurrency') as HTMLSelectElement).value as Currency,
      date: (form.querySelector('#pdate') as HTMLInputElement).value,
      user_id: staffId || '',
      receipt_url: null,
    });
    await refreshCount();
    await loadTodayExpenses();
    form.reset();
    (form.querySelector('#pdate') as HTMLInputElement).value = todayKey();
  };

  // `expenses.user_id` holds a staff UUID, but rows written before that was
  // fixed hold the `auth-…` sign-in key, so both forms count as "mine".
  const isOwnExpense = (expenseUserId: string) => expenseUserId === staffId || expenseUserId === user?.id;

  const handleDeleteExpense = async (id: string, expenseUserId: string) => {
    if (user && user.role !== 'owner' && user.role !== 'manager' && !isOwnExpense(expenseUserId)) return;
    if (!confirm('Delete this expense?')) return;
    await deleteExpense(id);
    await refreshCount();
    await loadTodayExpenses();
  };

  const todayStr = todayKey();
  const todayExpenseTotal = todayExpenses.reduce(
    (sum, e) => sum + (e.currency === 'USD' ? convertCurrency(e.amount, 'USD', 'SSP', settings.exchangeRate) : e.amount),
    0
  );

  const expensesTabBlock = (
    <div className="flex-1 overflow-y-auto p-3">
      <div className="bg-white rounded-xl border border-gray-200 p-3 mb-3">
        <h3 className="font-bold text-sm mb-2 flex items-center gap-2">
          <ReceiptText className="w-4 h-4 text-primary" /> Record Expense
        </h3>
        <form className="grid grid-cols-2 sm:grid-cols-3 gap-2" onSubmit={handleAddExpense}>
          <div>
            <label className="block text-xs font-medium text-gray-500 mb-1">Category</label>
            <select id="pcategory" className="w-full p-2 rounded-lg border border-gray-300 text-sm bg-white">
              {posExpenseCategories.map(c => <option key={c.value} value={c.value}>{c.label}</option>)}
            </select>
          </div>
          <div>
            <label className="block text-xs font-medium text-gray-500 mb-1">Currency</label>
            <select id="pcurrency" className="w-full p-2 rounded-lg border border-gray-300 text-sm bg-white">
              <option value="SSP">SSP</option>
              <option value="USD">USD</option>
            </select>
          </div>
          <div>
            <label className="block text-xs font-medium text-gray-500 mb-1">Amount</label>
            <input id="pamount" type="number" step="0.01" min="0" required placeholder="0.00" className="w-full p-2 rounded-lg border border-gray-300 text-sm" />
          </div>
          <div className="col-span-2">
            <label className="block text-xs font-medium text-gray-500 mb-1">Description</label>
            <input id="pdesc" type="text" required placeholder="e.g. Taxi fare to market" className="w-full p-2 rounded-lg border border-gray-300 text-sm" />
          </div>
          <div>
            <label className="block text-xs font-medium text-gray-500 mb-1">Date</label>
            <input id="pdate" type="date" required defaultValue={todayStr} max={todayStr} className="w-full p-2 rounded-lg border border-gray-300 text-sm" />
          </div>
          <div className="flex items-end">
            <button
              type="submit"
              className="w-full py-2 rounded-lg bg-primary text-white font-semibold text-sm flex items-center justify-center gap-1.5 active:scale-[0.98]"
            >
              <Plus className="w-4 h-4" /> Save Expense
            </button>
          </div>
        </form>
      </div>

      <div className="bg-white rounded-xl border border-gray-200 p-3">
        <div className="flex items-center justify-between gap-2 mb-2">
          <h3 className="font-bold text-sm">Today&apos;s Expenses</h3>
          <span className="text-sm text-gray-600">Total: <span className="font-bold text-primary">{formatCurrency(todayExpenseTotal, 'SSP')}</span></span>
        </div>
        {todayExpenses.length === 0 ? (
          <p className="text-sm text-gray-400 text-center py-6">No expenses recorded today</p>
        ) : (
          <div className="divide-y divide-gray-100">
            {todayExpenses.map(e => (
              <div key={e.id} className="py-2 flex items-center gap-3">
                <div className="flex-1 min-w-0">
                  <div className="font-medium text-sm truncate">{e.description}</div>
                  <div className="text-xs text-gray-500 capitalize">
                    {e.category} · {(e.created_at ? new Date(e.created_at) : new Date(`${e.date}T00:00:00`)).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                  </div>
                </div>
                <div className="text-right shrink-0">
                  <div className="font-semibold text-sm">{formatCurrencyPair(e.amount, e.currency, settings.exchangeRate)}</div>
                  {user && (user.role !== 'attendant' || isOwnExpense(e.user_id)) && (
                    <button onClick={() => handleDeleteExpense(e.id, e.user_id)} className="text-red-400 hover:text-red-600 mt-0.5">
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );

  const paymentLegend = (
    <div className="p-3 border-b border-gray-200 flex gap-2">
      <div className="flex rounded-lg border border-gray-300 overflow-hidden flex-1">
        <button
          onClick={() => setCurrency('SSP')}
          className={`flex-1 py-1.5 text-xs font-medium ${currency === 'SSP' ? 'bg-primary text-white' : 'bg-gray-50 text-gray-600'}`}
        >
          SSP
        </button>
        <button
          onClick={() => setCurrency('USD')}
          className={`flex-1 py-1.5 text-xs font-medium ${currency === 'USD' ? 'bg-primary text-white' : 'bg-gray-50 text-gray-600'}`}
        >
          USD
        </button>
      </div>
    </div>
  );

  const cartItemsBlock = (
    <div className="flex-1 overflow-y-auto">
      {cart.length === 0 ? (
        <div className="flex flex-col items-center justify-center h-full text-gray-400">
          <ShoppingCart className="w-10 h-10 mb-2" />
          <p className="text-sm">Tap a product to add</p>
        </div>
      ) : (
        <div className="divide-y divide-gray-100">
          {cart.map(item => {
            const convertedPrice = cartItemConvertedPrice(item, currency, settings.exchangeRate);
            const itemTotal = convertedPrice * item.quantity;
            const image = item.variant?.image || item.product.image_url;
            return (
              <div key={`${item.product.id}:${item.variant?.id ?? '_'}`} className="p-3 flex gap-2">
                {image ? (
                  <img src={image} alt={item.product.name} className="w-10 h-10 rounded-lg object-cover bg-gray-50 border border-gray-100 shrink-0" />
                ) : (
                  <div className="w-10 h-10 rounded-lg bg-gray-50 border border-gray-100 flex items-center justify-center text-gray-300 shrink-0">
                    <Package className="w-4 h-4" />
                  </div>
                )}
                <div className="flex-1 min-w-0">
                  <div className="font-medium text-sm truncate">{item.product.name}</div>
                  {variantLabel(item.variant) && (
                    <div className="text-xs font-medium text-violet-700">
                      <span className="capitalize">{item.variant?.color}</span>
                      {item.variant?.size && <span> · Size {item.variant.size}</span>}
                    </div>
                  )}
                  <div className="text-xs text-gray-500">
                    {formatCurrency(convertedPrice, currency)} each
                  </div>
                </div>
                <div className="flex items-center gap-1.5">
                  <button
                    onClick={() => updateCartQty(item.product.id, item.variant?.id ?? null, -1)}
                    className="w-7 h-7 rounded-lg border border-gray-300 flex items-center justify-center hover:bg-gray-100"
                  >
                    <Minus className="w-3 h-3" />
                  </button>
                  <span className="w-8 text-center text-sm font-bold">{item.quantity}</span>
                  <button
                    onClick={() => updateCartQty(item.product.id, item.variant?.id ?? null, 1)}
                    className="w-7 h-7 rounded-lg border border-gray-300 flex items-center justify-center hover:bg-gray-100"
                  >
                    <Plus className="w-3 h-3" />
                  </button>
                </div>
                <div className="text-right shrink-0">
                  <div className="font-bold text-sm">
                    {formatCurrency(itemTotal, currency)}
                  </div>
                  <button
                    onClick={() => removeFromCart(item.product.id, item.variant?.id ?? null)}
                    className="text-red-400 hover:text-red-600 mt-0.5"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );

  const openTable = async (tableName: string) => {
    setSelectedTable(tableName);
    setCart([]);
    setSearch('');
    setCategory('all');
    const freshTabs = await getOpenTabs(branch);
    setOpenTabs(freshTabs as any);
    const existing = (freshTabs as any[]).find((t: any) => t.table_name === tableName && t.status === 'open');
    if (existing) {
      setActiveTabSale(existing);
      const items = await getSaleItemsBySale(existing.id);
      setActiveTabItems(items);
    } else {
      setActiveTabSale(null);
      setActiveTabItems([]);
    }
  };

  const runTab = async () => {
    if (cart.length === 0 || !selectedTable) return;
    setProcessing(true);
    try {
      const items = cart.map(item => {
        const { amount, currency: from } = cartItemPricing(item);
        const unitPrice = convertCurrency(amount, from, 'SSP', settings.exchangeRate);
        return {
          product_id: item.product.id,
          variant_id: item.variant?.id ?? null,
          quantity: item.quantity,
          unit_price: unitPrice,
          discount: 0,
          total: unitPrice * item.quantity,
        };
      });
      const total = items.reduce((sum, i) => sum + i.total, 0);
      if (activeTabSale) {
        await addItemsToSale(activeTabSale.id, items as any, branch);
        const newTotal = Number((activeTabSale as any).total || 0) + total;
        await updateSale(activeTabSale.id, { status: 'open' as any, total: newTotal, subtotal: newTotal, table_name: selectedTable, payment_method: 'credit', currency: 'SSP' } as any);
      } else {
        await addSale({
          invoice_number: `TAB-${Date.now().toString().slice(-6)}`,
          customer_id: null,
          user_id: staffId,
          subtotal: total,
          discount: 0,
          tax: 0,
          total,
          currency: 'SSP',
          payment_method: 'credit',
          status: 'open' as any,
          notes: `Tab for ${selectedTable}`,
          amount_paid: 0,
          change_due: 0,
          branch,
          table_name: selectedTable,
        } as any, items as any);
      }
      setCart([]);
      await loadOpenTabs();
      await openTable(selectedTable);
    } finally {
      setProcessing(false);
    }
  };

  const cartFooterBlock = (onPay?: () => void) => (
    <div className="border-t border-gray-200 p-3 shrink-0">
      {existingTabTotal > 0 && (
        <div className="flex justify-between text-sm mb-1 text-amber-700">
          <span>Running tab</span>
          <span className="font-medium">{formatCurrency(existingTabTotal, currency)}</span>
        </div>
      )}
      <div className="flex justify-between text-sm mb-1">
        <span className="text-gray-500">{existingTabTotal > 0 ? 'New items' : 'Subtotal'}</span>
        <span className="font-medium">{formatCurrency(subtotal, currency)}</span>
      </div>
      <div className="flex justify-between text-lg font-bold mb-3">
        <span>Total</span>
        <span className="text-primary">{formatCurrency(amountDue, currency)}</span>
      </div>
      <div className="flex gap-2">
        {selectedTable && (
          <button
            onClick={runTab}
            disabled={cart.length === 0 || processing}
            className="flex-1 py-3 rounded-xl bg-amber-500 text-white font-bold text-sm hover:bg-amber-600 transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
          >
            {processing ? 'Saving...' : 'Run Tab'}
          </button>
        )}
        <button
          onClick={() => { if (!canAuthorizePayment) { alert('Only the cashier can authorize that payment has been received.'); return; } if (cart.length > 0 || activeTabSale) { onPay?.(); setShowPayment(true); } }}
          disabled={(cart.length === 0 && !activeTabSale) || processing}
          className="flex-1 py-3 rounded-xl bg-primary text-white font-bold text-sm hover:bg-primary/90 transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
        >
          Pay {cart.length > 0 ? formatCurrency(subtotal, currency) : (activeTabSale ? formatCurrency(Number((activeTabSale as any).total || 0), ((activeTabSale as any).currency || 'SSP')) : '')}
        </button>
      </div>
    </div>
  );

  return (
    <AuthGuard>
      <div className="h-screen flex flex-col bg-gray-50 overflow-hidden">
        {/* Top Bar */}
        <header className="h-14 bg-primary text-white flex items-center px-4 gap-4 shrink-0">
          <div className="flex items-center gap-2">
            {settings.logoBase64 ? (
              <img src={settings.logoBase64} alt="" className="h-8 w-8 rounded object-cover" />
            ) : (
              <div className="h-8 w-8 rounded bg-[#2f6fd6] text-white flex items-center justify-center text-xs font-bold">ML</div>
            )}
            <span className="font-bold text-lg hidden sm:block">{settings.storeName || 'Munuki link Bar'}</span>
          </div>
          <span className="text-white/70 text-sm hidden sm:block">Point of Sale</span>
          <div className="flex-1" />
          <SyncNowButton label="Sync" inverted showCount={false} className="hidden xs:flex mr-2" />
          <SyncNowButton label="" inverted showCount={false} className="xs:hidden mr-2" />
          {/* The till is full-screen and has no sidebar, so end-of-day close has
              to be reachable from here — otherwise an attendant (who only ever
              sees this screen) has no way to close the drawer. */}
          <button
            onClick={() => router.push('/daily-close')}
            className="flex items-center gap-1.5 p-2 sm:px-3 sm:py-1.5 rounded-lg bg-white/15 hover:bg-white/25 border border-white/30 text-white text-sm font-medium transition-colors mr-2"
            title="Close the day (end-of-day reconciliation)"
          >
            <CalendarCheck className="w-4 h-4" />
            <span className="hidden sm:inline">Close Day</span>
          </button>
          {user && user.role !== 'attendant' && (
            <>
              <a href="/dashboard" className="text-white/80 hover:text-white text-sm hidden sm:block">Dashboard</a>
              <span className="text-white/50 text-sm hidden md:block">{user.first_name} {user.last_name}</span>
            </>
          )}
          <button
            onClick={() => { logout(); router.replace('/'); }}
            className="flex items-center gap-1.5 p-2 sm:px-3 sm:py-1.5 rounded-lg bg-white/15 hover:bg-white/25 border border-white/30 text-white text-sm font-medium transition-colors"
            title="Log out"
          >
            <LogOut className="w-4 h-4" />
            <span className="hidden sm:inline">Log out</span>
          </button>
        </header>

        <div className="flex flex-1 overflow-hidden">
          {/* Left: Product Grid / Expenses */}
          <div className="flex-1 flex flex-col overflow-hidden">
            {/* Tab bar */}
            <div className="bg-white border-b border-gray-200 px-3 pt-2 shrink-0">
              <div className="flex gap-1 rounded-xl bg-gray-100 p-1">
                <button
                  onClick={() => setPosTab('tables')}
                  className={`flex-1 flex items-center justify-center gap-1.5 py-2 rounded-lg text-sm font-medium transition-colors ${
                    posTab === 'tables' ? 'bg-primary text-white shadow' : 'text-gray-600 hover:bg-gray-200'
                  }`}
                >
                  Tables
                </button>
                <button
                  onClick={() => setPosTab('products')}
                  className={`flex-1 flex items-center justify-center gap-1.5 py-2 rounded-lg text-sm font-medium transition-colors ${
                    posTab === 'products' ? 'bg-primary text-white shadow' : 'text-gray-600 hover:bg-gray-200'
                  }`}
                >
                  <ShoppingCart className="w-4 h-4" /> Products
                </button>
                <button
                  onClick={() => setPosTab('expenses')}
                  className={`flex-1 flex items-center justify-center gap-1.5 py-2 rounded-lg text-sm font-medium transition-colors ${
                    posTab === 'expenses' ? 'bg-primary text-white shadow' : 'text-gray-600 hover:bg-gray-200'
                  }`}
                >
                  <ReceiptText className="w-4 h-4" /> Expenses
                </button>
              </div>
            </div>

            {posTab === 'tables' ? (
              <div className="flex-1 overflow-y-auto p-4">
                <div className="mb-4 flex items-start justify-between gap-3">
                  <div>
                    <h2 className="text-lg font-bold text-gray-900">Tables</h2>
                    <p className="text-sm text-gray-500">Select a table to open an order. Occupied tables have a running tab.</p>
                    {selectedTable && (
                      <div className="mt-2 text-sm text-primary font-medium">Current table: {selectedTable}</div>
                    )}
                  </div>
                  {user?.role === 'owner' && (
                    <button
                      onClick={async () => {
                        const name = prompt('New table name (e.g. Table 31, VIP 1):');
                        if (!name?.trim()) return;
                        const next = [...tables, name.trim()];
                        await settings.updateSettings({ tables: next } as any);
                      }}
                      className="shrink-0 px-3 py-2 rounded-lg bg-primary text-white text-sm font-medium hover:bg-primary/90"
                    >
                      + Add Table
                    </button>
                  )}
                </div>
                <div className="grid grid-cols-2 sm:grid-cols-3 xl:grid-cols-4 gap-3">
                  {tables.map((t) => {
                    const tab = openTabs.find((x: any) => x.table_name === t && x.status === 'open');
                    const occupied = !!tab;
                    return (
                      <button
                        key={t}
                        onClick={async () => { await openTable(t); setPosTab('products'); }}
                        className={`rounded-2xl border-2 p-4 text-left transition-all ${occupied ? 'border-red-500 bg-red-100 shadow-md ring-2 ring-red-200' : 'border-green-200 bg-white hover:border-primary/40 hover:bg-gray-50'}`}
                      >
                        <div className="flex items-center justify-between mb-2">
                          <span className="font-bold text-gray-900">{t}</span>
                          <span className={`text-[11px] px-2 py-0.5 rounded-full font-bold ${occupied ? 'bg-red-600 text-white' : 'bg-green-100 text-green-700'}`}>
                            {occupied ? 'OCCUPIED' : 'Free'}
                          </span>
                        </div>
                        <div className={`text-sm font-semibold ${occupied ? 'text-red-800' : 'text-gray-500'}`}>
                          {occupied ? `Running tab: ${formatCurrency(Number((tab as any).total || 0), ((tab as any).currency || 'SSP'))}` : 'No open tab'}
                        </div>
                      </button>
                    );
                  })}
                </div>
              </div>
            ) : posTab === 'products' ? (
            <>
            {selectedTable && (
              <div className="bg-amber-50 border-b border-amber-200 px-3 py-2 flex items-center gap-2 shrink-0">
                <span className="text-sm font-medium text-amber-900">Table: {selectedTable}</span>
                {activeTabSale && <span className="text-xs text-amber-700">(running tab {formatCurrency(Number((activeTabSale as any).total || 0), ((activeTabSale as any).currency || 'SSP'))})</span>}
                <div className="flex-1" />
                <button onClick={() => { setSelectedTable(null); setActiveTabSale(null); setActiveTabItems([]); setCart([]); setPosTab('tables'); }} className="text-xs px-2 py-1 rounded bg-white border border-amber-300 text-amber-800">Back to Tables</button>
              </div>
            )}
            {/* Search + Filters */}
            <div className="p-3 bg-white border-b border-gray-200 flex flex-col sm:flex-row gap-2 shrink-0">
              <div className="relative flex-1">
                <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-gray-400" />
                <input
                  ref={searchRef}
                  type="text"
                  placeholder="Search products... (press /)"
                  value={search}
                  onChange={e => setSearch(e.target.value)}
                  className="w-full pl-10 pr-4 py-2.5 rounded-lg border border-gray-300 text-sm focus:outline-none focus:ring-2 focus:ring-primary focus:border-primary"
                />
              </div>
              <div className="flex gap-1 flex-wrap">
                {categories.map(c => (
                  <button
                    key={c}
                    onClick={() => setCategory(c)}
                    className={`px-3 py-1.5 rounded-full text-xs font-medium transition-colors ${
                      category === c
                        ? 'bg-primary text-white'
                        : 'bg-gray-100 text-gray-600 hover:bg-gray-200'
                    }`}
                  >
                    {categoryLabel(c)}
                  </button>
                ))}
              </div>
            </div>

            {/* Product Grid */}
            <div className="flex-1 overflow-y-auto p-3">
              <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 gap-2">
                {filtered.map(product => {
                  const cartLines = cart.filter(c => c.product.id === product.id);
                  const inCartQty = cartLines.reduce((n, c) => n + c.quantity, 0);
                  const outOfStock = product.quantity_in_stock <= 0;
                  const lowStock = product.quantity_in_stock <= product.reorder_level;
                  const hasVariants = !!product.variants && product.variants.length > 0;
                  return (
                    <button
                      key={product.id}
                      onClick={() => !outOfStock && onProductTap(product)}
                      disabled={outOfStock}
                      className={`relative p-3 rounded-xl border-2 text-left transition-all ${
                        inCartQty > 0
                          ? 'border-primary bg-primary/5 ring-2 ring-primary/30'
                          : outOfStock
                            ? 'border-gray-200 bg-gray-50 opacity-50 cursor-not-allowed'
                            : 'border-gray-200 bg-white hover:border-primary hover:shadow-md cursor-pointer'
                      }`}
                    >
                      {inCartQty > 0 && (
                        <span className="absolute -top-2 -right-2 bg-primary text-white text-xs w-6 h-6 rounded-full flex items-center justify-center font-bold shadow">
                          {inCartQty}
                        </span>
                      )}
                      {outOfStock && (
                        <span className="absolute -top-2 -left-2 bg-red-600 text-white text-[10px] px-2 py-0.5 rounded-full font-bold shadow">
                          OUT
                        </span>
                      )}
                      {!outOfStock && lowStock && (
                        <span className="absolute -top-2 -left-2 bg-orange-500 text-white text-[10px] px-2 py-0.5 rounded-full font-bold shadow">
                          LOW
                        </span>
                      )}
                      {hasVariants && !outOfStock && (
                        <span className="absolute -top-2 left-8 bg-violet-600 text-white text-[10px] px-2 py-0.5 rounded-full font-bold shadow flex items-center gap-1">
                          <Palette className="w-2.5 h-2.5" /> Pick colour/size
                        </span>
                      )}
                      {product.image_url ? (
                        <img src={product.image_url} alt={product.name} className="w-full h-16 sm:h-20 object-cover rounded-lg mb-2 bg-gray-50 border border-gray-100" />
                      ) : (
                        <div className="w-full h-16 sm:h-20 rounded-lg mb-2 bg-gray-50 border border-gray-100 flex items-center justify-center text-gray-300">
                          <Package className="w-6 h-6" />
                        </div>
                      )}
                      <div className="font-semibold text-sm leading-tight mb-1 line-clamp-2">{product.name}</div>
                      <div className="text-xs text-gray-500 mb-1">{product.manufacturer}</div>
                      <div className="text-xs text-gray-400 mb-2">SKU: {product.sku}</div>
                      <div className="font-bold text-primary text-sm">
                        {formatCurrencyPair(product.unit_price, product.currency, settings.exchangeRate)}
                      </div>
                      <div className={`text-xs mt-1 font-medium ${outOfStock ? 'text-red-600' : lowStock ? 'text-orange-600' : 'text-green-600'}`}>
                        {hasVariants
                          ? `Stock: ${product.quantity_in_stock} (${product.variants!.length} variant${product.variants!.length === 1 ? '' : 's'})`
                          : `Stock: ${product.quantity_in_stock}`}
                      </div>
                    </button>
                  );
                })}
              </div>
              {filtered.length === 0 && (
                <div className="flex flex-col items-center justify-center h-48 text-gray-400">
                  <Package className="w-12 h-12 mb-2" />
                  <p>No products found</p>
                </div>
              )}
            </div>
            </>
            ) : (
              expensesTabBlock
            )}
          </div>

          {/* Right: Cart Panel (desktop) */}
          <div className="hidden lg:flex w-80 lg:w-96 bg-white border-l border-gray-200 flex-col shrink-0">
            {/* Cart Header */}
            <div className="p-3 border-b border-gray-200 flex items-center gap-2">
              <ShoppingCart className="w-5 h-5 text-primary" />
              <span className="font-bold text-sm">Cart</span>
              <span className="text-xs text-gray-500">({itemCount} items)</span>
              <div className="flex-1" />
              {cart.length > 0 && (
                <button onClick={() => setCart([])} className="text-xs text-red-500 hover:text-red-700">Clear</button>
              )}
            </div>
            {paymentLegend}
            {cartItemsBlock}
            {cartFooterBlock()}
          </div>
        </div>

        {/* Mobile: cart bottom bar */}
        {cart.length > 0 && (
          <div className="lg:hidden border-t border-gray-200 bg-white px-3 pt-2 pb-2 shrink-0" style={{ paddingBottom: 'calc(0.5rem + env(safe-area-inset-bottom))' }}>
            <div className="flex justify-between text-sm mb-1.5">
              <span className="text-gray-500">{itemCount} item{itemCount !== 1 ? 's' : ''}</span>
              <span className="font-bold text-primary">{formatCurrency(subtotal, currency)}</span>
            </div>
            <div className="flex gap-2">
              <button
                onClick={() => setCartOpen(true)}
                className="flex-1 py-3 rounded-xl bg-white border-2 border-primary text-primary font-bold text-sm flex items-center justify-center gap-2 active:scale-[0.98]"
              >
                <ShoppingCart className="w-4 h-4" />
                View Cart
              </button>
              <button
                onClick={() => { if (!canAuthorizePayment) { alert('Only the cashier can authorize that payment has been received.'); return; } setShowPayment(true); }}
                disabled={cart.length === 0 && !activeTabSale}
                className="flex-1 py-3 rounded-xl bg-primary text-white font-bold text-sm active:scale-[0.98] disabled:opacity-50"
              >
                Pay {formatCurrency(amountDue, currency)}
              </button>
            </div>
          </div>
        )}

        {/* Mobile: cart slide-over sheet */}
        {cartOpen && (
          <>
            <div className="fixed inset-0 bg-black/40 z-40 lg:hidden" onClick={() => setCartOpen(false)} />
            <div className="fixed inset-y-0 right-0 z-50 w-full max-w-md bg-white flex flex-col lg:hidden shadow-2xl">
              <div className="p-3 border-b border-gray-200 flex items-center gap-2">
                <ShoppingCart className="w-5 h-5 text-primary" />
                <span className="font-bold text-sm">Cart</span>
                <span className="text-xs text-gray-500">({itemCount} items)</span>
                <div className="flex-1" />
                {cart.length > 0 && (
                  <button onClick={() => setCart([])} className="text-xs text-red-500 hover:text-red-700">Clear</button>
                )}
                <button onClick={() => setCartOpen(false)} className="p-1 rounded-lg hover:bg-gray-100">
                  <X className="w-5 h-5" />
                </button>
              </div>
              {paymentLegend}
              {cartItemsBlock}
              {cartFooterBlock(() => setCartOpen(false))}
            </div>
          </>
        )}

        {/* Variant Picker Modal */}
        {variantPicker && (
          <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50 p-4" onClick={() => setVariantPicker(null)}>
            <div className="bg-white rounded-2xl w-full max-w-sm shadow-2xl" onClick={e => e.stopPropagation()}>
              <div className="p-4 border-b border-gray-200 flex items-center justify-between">
                <h2 className="font-bold text-lg flex items-center gap-2">
                  <Palette className="w-5 h-5 text-violet-600" />
                  Select colour / size
                </h2>
                <button onClick={() => setVariantPicker(null)} className="p-1 rounded-lg hover:bg-gray-100">
                  <X className="w-5 h-5" />
                </button>
              </div>
              <div className="p-4 space-y-2 max-h-[60vh] overflow-y-auto">
                <p className="text-sm font-medium text-gray-700 mb-2">{variantPicker.name}</p>
                {variantPicker.variants && variantPicker.variants.length > 0 ? (
                  variantPicker.variants.map(v => {
                    const qty = Number(v.quantity) || 0;
                    const inCart = cart.find(c => c.product.id === variantPicker.id && c.variant?.id === v.id);
                    const disabled = qty <= 0;
                    const label = variantLabel(v);
                    return (
                      <button
                        key={v.id}
                        disabled={disabled}
                        onClick={() => addVariantToCart(variantPicker, v)}
                        className={`w-full p-3 rounded-xl border-2 flex items-center gap-3 text-left transition-all ${
                          inCart
                            ? 'border-primary bg-primary/5'
                            : disabled
                              ? 'border-gray-200 opacity-50 cursor-not-allowed'
                              : 'border-gray-200 hover:border-primary'
                        }`}
                      >
                        {v.image ? (
                          <img src={v.image} alt={label} className="w-10 h-10 rounded-lg object-cover bg-gray-50 border border-gray-100 shrink-0" />
                        ) : (
                          <div
                            className="w-10 h-10 rounded-lg shrink-0 border border-gray-200"
                            style={{ background: v.color || '#eee' }}
                          />
                        )}
                        <div className="flex-1 min-w-0">
                          <div className="font-semibold text-sm">
                            <span className="capitalize">{v.color || 'Any colour'}</span>
                            {v.size && <span className="ml-2 px-1.5 py-0.5 rounded bg-gray-100 text-xs font-medium">Size {v.size}</span>}
                          </div>
                          <div className="text-xs text-gray-500">
                            {formatCurrencyPair(v.unit_price, v.currency, settings.exchangeRate)}
                          </div>
                        </div>
                        <div className="text-right shrink-0">
                          <div className={`text-xs font-semibold ${disabled ? 'text-red-600' : 'text-green-600'}`}>
                            {disabled ? 'Out of stock' : `${qty} left`}
                          </div>
                          {inCart && <div className="text-xs font-bold text-primary">{inCart.quantity} in cart</div>}
                        </div>
                      </button>
                    );
                  })
                ) : (
                  <p className="text-sm text-gray-500">No variants available.</p>
                )}
              </div>
            </div>
          </div>
        )}

        {/* Payment Modal */}
        {showPayment && (
          <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50 p-4" onClick={() => !processing && setShowPayment(false)}>
            <div className="bg-white rounded-2xl w-full max-w-md shadow-2xl max-h-[90vh] flex flex-col" onClick={e => e.stopPropagation()}>
              <div className="p-4 border-b border-gray-200 flex items-center justify-between shrink-0">
                <h2 className="font-bold text-lg">Complete Payment</h2>
                {!processing && (
                  <button onClick={() => setShowPayment(false)} className="p-1 rounded-lg hover:bg-gray-100">
                    <X className="w-5 h-5" />
                  </button>
                )}
              </div>
              <div className="p-4 space-y-4 flex-1 overflow-y-auto">
                {/* Total */}
                <div className="text-center py-4 bg-gray-50 rounded-xl">
                  <div className="text-sm text-gray-500 mb-1">Amount to Pay</div>
                  <div className="text-3xl font-bold text-primary">{formatCurrency(amountDue, currency)}</div>
                  {existingTabTotal > 0 && <div className="text-xs text-amber-700 mt-1">Includes running tab: {formatCurrency(existingTabTotal, currency)} + new items: {formatCurrency(subtotal, currency)}</div>}
                </div>

                {/* Payment Method */}
                <div>
                  <label className="text-sm font-medium text-gray-700 mb-2 block">Payment Method</label>
                  <div className="grid grid-cols-2 gap-2">
                    {[
                      { value: 'cash' as const, label: 'Cash', icon: Banknote },
                      { value: 'card' as const, label: 'Card', icon: CreditCard },
                      { value: 'transfer' as const, label: 'Transfer', icon: ArrowRightLeft },
                      { value: 'credit' as const, label: 'Credit', icon: User },
                    ].map(m => (
                      <button
                        key={m.value}
                        onClick={() => setPaymentMethod(m.value)}
                        className={`p-3 rounded-xl border-2 flex items-center gap-2 text-sm font-medium transition-all ${
                          paymentMethod === m.value
                            ? 'border-primary bg-primary/5 text-primary'
                            : 'border-gray-200 hover:border-gray-300'
                        }`}
                      >
                        <m.icon className="w-4 h-4" />
                        {m.label}
                      </button>
                    ))}
                  </div>
                </div>

                {/* Cash tendering */}
                {paymentMethod === 'cash' && (
                  <div>
                    <label className="text-sm font-medium text-gray-700 mb-2 block">Amount Received</label>
                    <div className="flex gap-2">
                      <input
                        type="number"
                        inputMode="decimal"
                        min="0"
                        step="any"
                        value={amountPaid}
                        onChange={e => setAmountPaid(e.target.value)}
                        placeholder={formatCurrency(subtotal, currency)}
                        className="flex-1 px-3 py-2.5 rounded-xl border border-gray-300 focus:border-primary focus:ring-2 focus:ring-primary/20 outline-none text-lg font-semibold"
                        autoFocus
                      />
                      <button
                        type="button"
                        onClick={() => setAmountPaid(String(amountDue))}
                        className="px-3 rounded-xl border border-gray-300 text-sm font-medium hover:bg-gray-50"
                      >
                        Exact
                      </button>
                    </div>

                    {hasTender && changeDue >= 0 && (
                      <div className="mt-2 space-y-1">
                        <div className="flex justify-between rounded-xl bg-green-50 p-3 text-sm font-semibold text-green-800">
                          <span>Change to give</span>
                          <span>{formatCurrency(changeDue, currency)}</span>
                        </div>
                        <p className="text-xs text-gray-600 leading-relaxed px-1">
                          Customer paid <span className="font-semibold">{formatCurrency(paidAmount, currency)}</span> for
                          items totalling <span className="font-semibold">{formatCurrency(subtotal, currency)}</span>,
                          and is given <span className="font-semibold">{formatCurrency(changeDue, currency)}</span> change.
                        </p>
                      </div>
                    )}

                    {hasTender && changeDue < 0 && (
                      <div className="mt-2 flex justify-between rounded-xl bg-red-50 p-3 text-sm font-semibold text-red-700">
                        <span>Short by</span>
                        <span>{formatCurrency(Math.abs(changeDue), currency)}</span>
                      </div>
                    )}
                  </div>
                )}

                {/* Summary */}
                <div className="bg-gray-50 rounded-xl p-3 text-sm space-y-1">
                  <div className="flex justify-between"><span className="text-gray-500">Items</span><span>{itemCount}</span></div>
                  <div className="flex justify-between"><span className="text-gray-500">Currency</span><span>{currency}</span></div>
                  <div className="flex justify-between"><span className="text-gray-500">Payment</span><span className="capitalize">{paymentMethod}</span></div>
                  {existingTabTotal > 0 && (
                    <div className="flex justify-between"><span className="text-gray-500">Existing tab</span><span>{formatCurrency(existingTabTotal, currency)}</span></div>
                  )}
                  <div className="flex justify-between font-bold text-base pt-1 border-t border-gray-200">
                    <span>Total</span>
                    <span className="text-primary">{formatCurrency(amountDue, currency)}</span>
                  </div>
                </div>
              </div>
              <div className="p-4 border-t border-gray-200 shrink-0">
                {paymentMethod === 'cash' && cashShort && (
                  <p className="text-xs text-amber-600 text-center mb-2">
                    {hasTender ? 'Amount received is less than the total.' : 'Enter the amount received from the customer.'}
                  </p>
                )}
                <button
                  onClick={handlePay}
                  disabled={processing || cashShort}
                  className="w-full py-3 rounded-xl bg-green-600 text-white font-bold text-sm hover:bg-green-700 transition-colors disabled:opacity-50 flex items-center justify-center gap-2"
                >
                  {processing ? (
                    <span className="flex items-center gap-2">
                      <span className="w-4 h-4 border-2 border-white/30 border-t-white rounded-full animate-spin" />
                      Processing...
                    </span>
                  ) : (
                    <span className="flex items-center gap-2">
                      <CheckCircle2 className="w-5 h-5" />
                      Confirm Payment
                    </span>
                  )}
                </button>
              </div>
            </div>
          </div>
        )}

        {/* Receipt Modal */}
        {showReceipt && completedSale && (
          <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50 p-4">
            <div className="bg-white rounded-2xl w-full max-w-md shadow-2xl max-h-[90vh] flex flex-col">
              <div className="p-4 border-b border-gray-200 flex items-center justify-between shrink-0">
                <h2 className="font-bold text-lg flex items-center gap-2">
                  <CheckCircle2 className="w-5 h-5 text-green-600" />
                  Sale Complete
                </h2>
                <button onClick={() => { setShowReceipt(false); setCompletedSale(null); }} className="p-1 rounded-lg hover:bg-gray-100">
                  <X className="w-5 h-5" />
                </button>
              </div>

              <div className="flex-1 overflow-y-auto p-4">
                {/* Receipt Preview */}
                <div ref={receiptRef} className="bg-white text-xs text-gray-900 px-1">
                  <div className="text-center pb-2 border-b border-dashed border-gray-300">
                    <div className="text-2xl font-extrabold text-gray-900">Munuki Link Bar</div>
                    <div className="text-[11px] text-gray-700 mt-1 font-medium">Thank you for coming to Munuki Link Bar</div>
                    <div className="text-[10px] text-gray-500 mt-1">{settings.address || 'Munuki, Juba, South Sudan'}</div>
                    {settings.phone && <div className="text-[10px] text-gray-500">Tel: {settings.phone}</div>}
                    {settings.secondaryPhone && <div className="text-[10px] text-gray-500">Tel: {settings.secondaryPhone}</div>}
                  </div>

                  <div className="py-2 border-b border-dashed border-gray-300">
                    <div className="text-center font-bold tracking-[0.2em] text-[11px] text-gray-800 mb-2">SALES RECEIPT</div>
                    <div className="space-y-1 text-[11px]">
                      <div className="flex justify-between gap-4"><span className="text-gray-500">Invoice</span><span className="font-mono text-right">{completedSale.sale.invoice_number}</span></div>
                      <div className="flex justify-between gap-4"><span className="text-gray-500">Date</span><span className="text-right">{new Date(completedSale.sale.created_at).toLocaleDateString('en-GB')}</span></div>
                      <div className="flex justify-between gap-4"><span className="text-gray-500">Time</span><span className="text-right">{new Date(completedSale.sale.created_at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</span></div>
                      <div className="flex justify-between gap-4"><span className="text-gray-500">Cashier</span><span className="text-right">{user?.first_name} {user?.last_name}</span></div>
                      {(completedSale.sale as any).table_name && <div className="flex justify-between gap-4"><span className="text-gray-500">Table</span><span className="text-right">{(completedSale.sale as any).table_name}</span></div>}
                    </div>
                  </div>

                  <div className="py-2 border-b border-dashed border-gray-300">
                    <div className="grid grid-cols-[1fr_36px_72px_72px] gap-1 font-bold text-[10px] text-gray-700 mb-1">
                      <span>ITEM</span>
                      <span className="text-center">QTY</span>
                      <span className="text-right">PRICE</span>
                      <span className="text-right">AMOUNT</span>
                    </div>
                    {completedSale.items.map((item, i) => {
                      const price = cartItemConvertedPrice(item, completedSale.sale.currency, settings.exchangeRate);
                      return (
                        <div key={i} className="grid grid-cols-[1fr_36px_72px_72px] gap-1 py-1 text-[11px] border-b border-gray-100 last:border-b-0">
                          <span className="pr-1 leading-snug">
                            {item.product.name}
                            {item.variant && <span className="text-violet-700"> / {variantLabel(item.variant)}</span>}
                          </span>
                          <span className="text-center">{item.quantity}</span>
                          <span className="text-right font-mono tabular-nums">{price.toLocaleString('en-US', { maximumFractionDigits: 2 })}</span>
                          <span className="text-right font-mono tabular-nums font-medium">{(price * item.quantity).toLocaleString('en-US', { maximumFractionDigits: 2 })}</span>
                        </div>
                      );
                    })}
                  </div>

                  <div className="py-2 space-y-1 text-[11px]">
                    <div className="flex justify-between font-bold text-sm text-gray-900">
                      <span>TOTAL ({completedSale.sale.currency})</span>
                      <span className="font-mono tabular-nums">{Number(completedSale.sale.total).toLocaleString('en-US', { maximumFractionDigits: 2 })}</span>
                    </div>
                    <div className="flex justify-between text-gray-700">
                      <span>Payment Method</span>
                      <span className="capitalize font-medium">{completedSale.sale.payment_method}</span>
                    </div>
                    {completedSale.sale.payment_method === 'cash' && completedSale.sale.amount_paid != null && (
                      <>
                        <div className="flex justify-between text-gray-700">
                          <span>Cash Received</span>
                          <span className="font-mono tabular-nums">{Number(completedSale.sale.amount_paid).toLocaleString('en-US', { maximumFractionDigits: 2 })}</span>
                        </div>
                        <div className="flex justify-between text-gray-700">
                          <span>Change</span>
                          <span className="font-mono tabular-nums">{Number(completedSale.sale.change_due ?? 0).toLocaleString('en-US', { maximumFractionDigits: 2 })}</span>
                        </div>
                      </>
                    )}
                  </div>
                  {completedSale.sale.payment_method === 'transfer' && hasBankDetails({
                    bankName: settings.bankName,
                    bankAccountName: settings.bankAccountName,
                    bankAccountNumber: settings.bankAccountNumber,
                    whatsappNumber: settings.whatsappNumber,
                  }) && (
                    <div className="mt-3 border-t border-dashed border-gray-300 pt-2">
                      <div className="text-center font-bold text-[10px] tracking-widest text-gray-700">HOW TO PAY</div>
                      <ol className="mt-1.5 space-y-1 text-[10px] text-gray-700 list-decimal list-inside">
                        <li>
                          Transfer{' '}
                          <span className="font-semibold">
                            {formatTransferAmount(completedSale.sale.total, completedSale.sale.currency)}
                          </span>{' '}
                          to the account below.
                        </li>
                        {settings.bankName && <li>Bank: <span className="font-semibold">{settings.bankName}</span></li>}
                        {settings.bankAccountName && (
                          <li>Account name: <span className="font-semibold">{settings.bankAccountName}</span></li>
                        )}
                        {settings.bankAccountNumber && (
                          <li>Account number: <span className="font-semibold font-mono">{settings.bankAccountNumber}</span></li>
                        )}
                        <li>Take a photo or screenshot of the payment receipt.</li>
                        <li>
                          Send it to us on WhatsApp{' '}
                          {settings.whatsappNumber && <span className="font-semibold">({settings.whatsappNumber})</span>} to
                          confirm your order.
                        </li>
                        <li>Quote reference <span className="font-mono font-semibold">{completedSale.sale.invoice_number}</span>.</li>
                      </ol>
                      <div className="text-center text-[10px] text-gray-600 mt-1.5">
                        Your order is confirmed once we verify the receipt.
                      </div>
                    </div>
                  )}
                  <div className="border-t border-dashed border-gray-300 mt-3 pt-3 text-center">
                    <div className="text-[10px] font-semibold text-gray-700">Powered by Cyberville Bar POS</div>
                    <div className="text-[9px] text-gray-500 mt-1">Cyberville: 0922734334 | +211 928 000 601</div>
                    <div className="text-[9px] text-gray-400 mt-2">- - -  ✂  - - -</div>
                  </div>
                </div>
              </div>

              <div className="p-4 border-t border-gray-200 shrink-0">
                {escPosSupported() && (
                  <label className="flex items-center gap-2 text-[11px] text-gray-600 mb-2 cursor-pointer select-none">
                    <input
                      type="checkbox"
                      checked={autoCut}
                      onChange={(e) => void toggleAutoCut(e.target.checked)}
                      className="w-3.5 h-3.5 accent-primary"
                    />
                    <Scissors className="w-3.5 h-3.5" />
                    Cut the receipt automatically after printing
                    {cutNote && <span className="ml-auto text-[10px] text-gray-400">{cutNote}</span>}
                  </label>
                )}
                <div className="flex gap-2">
                  <button
                    onClick={printReceipt}
                    className="flex-1 py-2.5 rounded-xl bg-primary text-white font-medium text-sm hover:bg-primary/90 flex items-center justify-center gap-2"
                  >
                    <Printer className="w-4 h-4" />
                    Print Receipt
                  </button>
                  <button
                    onClick={() => { setShowReceipt(false); setCompletedSale(null); }}
                    className="flex-1 py-2.5 rounded-xl border border-gray-300 font-medium text-sm hover:bg-gray-50"
                  >
                    New Sale
                  </button>
                </div>
              </div>
            </div>
          </div>
        )}
      </div>
    </AuthGuard>
  );
}
