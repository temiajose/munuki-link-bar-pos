'use client';

import { useState, useEffect, useCallback, useRef, useMemo } from 'react';
import { useRouter } from 'next/navigation';
import { AuthGuard } from '@/components/auth-guard';
import { useAuthStore, staffIdFromSession } from '@/lib/auth';
import { normalizeBranch } from '@/lib/branches';
import { useSettingsStore } from '@/lib/settings-store';
import { useRemoteRefresh } from '@/lib/use-remote-refresh';
import { SyncNowButton } from '@/components/sync-now-button';
import {
  getAllProducts,
  getAllExpenses,
  addExpense,
  deleteExpense,
  getOpenTabs,
  getSaleItemsBySale,
  saveSale,
  saleAction,
  balanceLine,
  type SaleLine,
  type Settlement,
} from '@/lib/offline-db';
import { formatCurrency, formatCurrencyPair, convertCurrency, generateId, type Currency } from '@/lib/utils';
import { escPosSupported, preparePaperCut, readAutoCutPreference, writeAutoCutPreference } from '@/lib/escpos';
import { lineName, printReceipt, receiptHtml, type ReceiptInput } from '@/lib/receipt';
import { formatTime, shopNow } from '@/lib/clock';
import { SyncStatus } from '@/components/sync-status';
import { variantLabel } from '@/lib/variants';
import { todayKey } from '@/lib/report-range';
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
  const [completedSale, setCompletedSale] = useState<{ sale: Sale; items: SaleItem[]; queued: boolean } | null>(null);
  const [customerName, setCustomerName] = useState('');
  const [processing, setProcessing] = useState(false);
  const [variantPicker, setVariantPicker] = useState<Product | null>(null);
  const [posTab, setPosTab] = useState<'tables' | 'products' | 'expenses'>('tables');
  const [todayExpenses, setTodayExpenses] = useState<Expense[]>([]);
  const [selectedTable, setSelectedTable] = useState<string | null>(null);
  const [openTabs, setOpenTabs] = useState<Sale[]>([]);
  const [activeTabSale, setActiveTabSale] = useState<Sale | null>(null);
  const [activeTabItems, setActiveTabItems] = useState<SaleItem[]>([]);
  const canAuthorizePayment = true;
  const tables = settings.tables && settings.tables.length > 0 ? settings.tables : Array.from({ length: 30 }, (_, i) => `Table ${i + 1}`);
  const [autoCut, setAutoCut] = useState(readAutoCutPreference);
  const [cutNote, setCutNote] = useState('');
  const autoCutRef = useRef(autoCut);
  const searchRef = useRef<HTMLInputElement>(null);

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
    setOpenTabs(tabs);
    // Kept on this device so a tab can still be itemised if the internet drops.
    if (navigator.onLine) for (const t of tabs) void getSaleItemsBySale(t.id);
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

  // Tabs are priced in SSP. Paying one in dollars converts each line, exactly as
  // the server does; the SSP figure used to be shown with a dollar sign.
  // The saved lines are the source of truth - a stale sale.total from an older
  // version must never replace or deduct from what was actually ordered.
  const tabCurrency: Currency = activeTabSale?.currency ?? 'SSP';
  const existingTabTotal = !activeTabSale ? 0
    : activeTabItems.length > 0
      ? activeTabItems.reduce((sum, i) => sum + convertCurrency(Number(i.unit_price) * Number(i.quantity), tabCurrency, currency, settings.exchangeRate), 0)
      : convertCurrency(Number(activeTabSale.total || 0), tabCurrency, currency, settings.exchangeRate);
  const amountDue = subtotal + existingTabTotal;
  const itemCount = useMemo(() => cart.reduce((sum, item) => sum + item.quantity, 0), [cart]);

  // Cash tendering: the attendant types what the customer handed over and the
  // change is worked out live. Rounded to cents so a dollar figure cannot show
  // a floating-point tail. `cashShort` covers both "nothing entered yet" and
  // "less than the total", which is what gates the Confirm button.
  const paidAmount = Number(amountPaid);
  const hasTender = paymentMethod === 'cash' && amountPaid.trim() !== '' && !Number.isNaN(paidAmount);
  const changeDue = hasTender ? Math.round((paidAmount - amountDue) * 100) / 100 : 0;
  const cashShort = paymentMethod === 'cash' && (!hasTender || paidAmount < amountDue);

  const cartLines = (to: Currency): SaleLine[] => {
    const base = shopNow().getTime();
    return cart.map((item, idx) => ({
      id: generateId(),
      product_id: item.product.id,
      variant_id: item.variant?.id ?? null,
      product_name: item.product.name,
      variant_label: item.variant ? variantLabel(item.variant) || null : null,
      quantity: item.quantity,
      unit_price: cartItemConvertedPrice(item, to, settings.exchangeRate),
      // Distinct increasing timestamps keep the printed lines in entry order.
      created_at: new Date(base + idx).toISOString(),
    }));
  };

  const newSale = (prefix: string, in_: Currency): Sale => ({
    id: generateId(),
    branch,
    invoice_number: `${prefix}-${shopNow().getTime().toString(36).toUpperCase()}`,
    customer_id: null,
    user_id: staffId || '',
    staff_name: user ? `${user.first_name} ${user.last_name}`.trim() : null,
    subtotal: 0,
    discount: 0,
    tax: 0,
    total: 0,
    currency: in_,
    payment_method: 'cash',
    status: 'open',
    notes: null,
    created_at: shopNow().toISOString(),
    table_name: selectedTable,
  });

  const handlePay = async () => {
    if ((cart.length === 0 && !activeTabSale) || processing || cashShort) return;
    if (activeTabSale && user?.role !== 'owner' && activeTabSale.user_id && activeTabSale.user_id !== staffId) {
      alert('Only the waiter/waitress who opened this tab (or the owner) can close it.');
      return;
    }
    if (paymentMethod === 'credit' && !customerName.trim()) return;
    setProcessing(true);
    try {
      const settle: Settlement = {
        id: generateId(),
        payment_method: paymentMethod,
        currency,
        exchange_rate: settings.exchangeRate,
        amount_paid: hasTender ? paidAmount : null,
        customer_name: paymentMethod === 'credit' ? customerName.trim() : null,
        paid_at: shopNow().toISOString(),
      };
      const saved = activeTabSale
        ? await saveSale(activeTabSale, cartLines(tabCurrency), settle)
        : await saveSale(newSale('POS', currency), cartLines(currency), settle);
      setCompletedSale(saved);
      setCart([]);
      setActiveTabSale(null);
      setActiveTabItems([]);
      setSelectedTable(null);
      setAmountPaid('');
      setCustomerName('');
      setPaymentMethod('cash');
      setCurrency('SSP');
      setShowPayment(false);
      setCartOpen(false);
      setShowReceipt(true);
      void loadOpenTabs();
    } catch (err) {
      // Refused, so nothing was saved: the cart stays for a second try.
      alert(err instanceof Error ? err.message : 'The sale could not be saved. Try again.');
      void loadOpenTabs();
    } finally {
      setProcessing(false);
    }
  };

  const receiptInput = (sale: Sale, items: SaleItem[], kind: ReceiptInput['kind'] = 'receipt'): ReceiptInput => ({
    sale, items, settings, kind, productName: (id) => products.find((p) => p.id === id)?.name,
  });

  const print = async (input: ReceiptInput) => {
    const problem = await printReceipt(input, autoCutRef.current);
    if (problem) alert(problem);
  };

  const removeTabItem = async (item: SaleItem) => {
    const reason = prompt(`Remove ${item.quantity} × ${lineName(item)} from this tab? Write the reason:`);
    if (!reason?.trim() || !selectedTable) return;
    try {
      await saleAction({ op: 'void_item', item_id: item.id, reason: reason.trim() });
      await loadTab(selectedTable);
    } catch (err) {
      alert(err instanceof Error ? err.message : 'The item could not be removed.');
    }
  };

  const moveTab = async () => {
    if (!activeTabSale) return;
    const to = prompt(`Move ${selectedTable} to which table?`)?.trim();
    const table = to && tables.find((t) => t.toLowerCase() === to.toLowerCase() || t.toLowerCase() === `table ${to.toLowerCase()}`);
    if (!to) return;
    if (!table) { alert(`There is no table called "${to}".`); return; }
    try {
      await saleAction({ op: 'move_table', sale_id: activeTabSale.id, table_name: table });
      await loadTab(table);
    } catch (err) {
      alert(err instanceof Error ? err.message : 'The tab could not be moved.');
    }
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
    try {
    await addExpense({ branch, 
      category: (form.querySelector('#pcategory') as HTMLSelectElement).value,
      description,
      amount,
      currency: (form.querySelector('#pcurrency') as HTMLSelectElement).value as Currency,
      date: (form.querySelector('#pdate') as HTMLInputElement).value,
      user_id: staffId || '',
      receipt_url: null,
    });
    } catch (err) {
      alert(err instanceof Error ? err.message : 'The expense could not be saved.');
      return;
    }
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
    try {
      await deleteExpense(id);
    } catch (err) {
      alert(err instanceof Error ? err.message : 'The expense could not be deleted.');
    }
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
                    {e.category} · {e.created_at ? formatTime(e.created_at) : ''}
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

  const loadTab = async (tableName: string) => {
    setSelectedTable(tableName);
    const freshTabs = await getOpenTabs(branch);
    setOpenTabs(freshTabs);
    const existing = freshTabs.find((t) => t.table_name === tableName) ?? null;
    let items = existing ? await getSaleItemsBySale(existing.id) : [];
    // A tab from an older version may have a total but no lines. Turn that
    // money into its first line before anything else is added or paid, so the
    // tab, its total and its receipt all agree.
    if (existing && items.length === 0 && Number(existing.total) > 0) {
      const saved = await saveSale(existing, [balanceLine(existing)]);
      items = saved.items;
      setActiveTabSale(saved.sale);
    } else {
      setActiveTabSale(existing);
    }
    setActiveTabItems(items);
  };

  const openTable = async (tableName: string) => {
    // Items picked before choosing a table go onto that table. Items meant for
    // another table must not, and used to vanish without a word.
    if (selectedTable && selectedTable !== tableName && cart.length > 0) {
      if (!confirm(`${itemCount} item(s) for ${selectedTable} are not saved yet. Leave them out?`)) return;
      setCart([]);
    }
    setSearch('');
    setCategory('all');
    await loadTab(tableName);
  };

  const runTab = async () => {
    if (cart.length === 0 || !selectedTable || processing) return;
    setProcessing(true);
    try {
      await saveSale(activeTabSale ?? newSale('TAB', 'SSP'), cartLines(tabCurrency));
      setCart([]);
      await loadTab(selectedTable);
    } catch (err) {
      alert(err instanceof Error ? err.message : 'The tab could not be saved. Try again.');
      await loadTab(selectedTable);
    } finally {
      setProcessing(false);
    }
  };

  const canVoid = user?.role === 'owner' || user?.role === 'manager';
  const tabItemsBlock = activeTabSale && (
    <div className="border-b border-gray-200 bg-amber-50 px-3 py-2 shrink-0 max-h-[40%] overflow-y-auto">
      <div className="flex items-center justify-between gap-2 mb-1">
        <span className="text-xs font-bold text-amber-900">On the tab</span>
        <div className="flex gap-1">
          <button onClick={() => void moveTab()} className="text-xs font-medium text-amber-900 underline px-2 py-1.5">Move table</button>
          <button
            onClick={() => void print(receiptInput(activeTabSale, activeTabItems, 'bill'))}
            className="flex items-center gap-1 text-xs font-medium rounded-lg bg-white border border-amber-300 text-amber-900 px-2 py-1.5"
          >
            <Printer className="w-3.5 h-3.5" /> Print bill
          </button>
        </div>
      </div>
      {activeTabItems.length === 0 && <p className="text-xs text-amber-900">The items on this tab were not saved, only its total.</p>}
      {activeTabItems.map((i) => (
        <div key={i.id} className="flex items-center gap-2 py-1 text-sm text-gray-900">
          <span className="w-8 shrink-0 tabular-nums">{i.quantity} ×</span>
          <span className="flex-1 min-w-0 break-words">{i.product_name || products.find((p) => p.id === i.product_id)?.name || 'Item'}</span>
          <span className="tabular-nums">{formatCurrency(i.total, tabCurrency)}</span>
          {canVoid && (
            <button onClick={() => void removeTabItem(i)} className="p-1.5 text-red-600" title="Remove from tab" aria-label={`Remove ${i.product_name || 'item'} from tab`}>
              <Trash2 className="w-3.5 h-3.5" />
            </button>
          )}
        </div>
      ))}
    </div>
  );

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
          Pay {amountDue > 0 ? formatCurrency(amountDue, currency) : ''}
        </button>
      </div>
    </div>
  );

  return (
    <AuthGuard>
      <div className="h-dvh flex flex-col bg-gray-50 overflow-hidden">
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
        <SyncStatus />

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
                    const tab = openTabs.find((x) => x.table_name === t && x.status === 'open');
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
                          {occupied ? `Running tab: ${formatCurrency(Number(tab?.total || 0), (tab?.currency || 'SSP'))}` : 'No open tab'}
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
                {activeTabSale && <span className="text-xs text-amber-700">(running tab {formatCurrency(Number(activeTabSale.total || 0), (activeTabSale.currency || 'SSP'))})</span>}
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
            {tabItemsBlock}
            {cartItemsBlock}
            {cartFooterBlock()}
          </div>
        </div>

        {/* Mobile: cart bottom bar */}
        {(cart.length > 0 || activeTabSale) && (
          <div className="lg:hidden border-t border-gray-200 bg-white px-3 pt-2 pb-2 shrink-0" style={{ paddingBottom: 'calc(0.5rem + env(safe-area-inset-bottom))' }}>
            <div className="flex justify-between text-sm mb-1.5">
              <span className="text-gray-500">{itemCount} new item{itemCount !== 1 ? 's' : ''}{activeTabSale ? ' + tab' : ''}</span>
              <span className="font-bold text-primary">{formatCurrency(amountDue, currency)}</span>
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
              {tabItemsBlock}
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
                        placeholder={formatCurrency(amountDue, currency)}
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
                          items totalling <span className="font-semibold">{formatCurrency(amountDue, currency)}</span>,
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

                {paymentMethod === 'credit' && (
                  <div>
                    <label htmlFor="credit-name" className="text-sm font-medium text-gray-700 mb-2 block">Customer taking credit</label>
                    <input
                      id="credit-name"
                      value={customerName}
                      onChange={(e) => setCustomerName(e.target.value)}
                      placeholder="Full name, and phone if you have it"
                      className="w-full px-3 py-2.5 rounded-xl border border-gray-300 focus:border-primary focus:ring-2 focus:ring-primary/20 outline-none"
                      autoFocus
                    />
                    <p className="text-xs text-gray-600 mt-1">This goes into the credit book until it is paid.</p>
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
                  disabled={processing || cashShort || (paymentMethod === 'credit' && !customerName.trim())}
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
                {completedSale.queued && (
                  <p className="mb-3 rounded-lg bg-amber-100 p-3 text-sm text-amber-900">
                    Saved on this device. It uploads by itself when the internet is back, so do not ring it up again.
                  </p>
                )}
                {/* The page that prints, so the two cannot differ. */}
                <iframe
                  title="Receipt"
                  srcDoc={receiptHtml(receiptInput(completedSale.sale, completedSale.items))}
                  className="mx-auto block w-[290px] bg-white"
                  onLoad={(e) => {
                    const doc = e.currentTarget.contentDocument;
                    if (doc) e.currentTarget.style.height = `${doc.documentElement.scrollHeight + 8}px`;
                  }}
                />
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
                    onClick={() => void print(receiptInput(completedSale.sale, completedSale.items))}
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
