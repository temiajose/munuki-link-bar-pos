'use client';

import { useState, useEffect, useCallback, useRef, useMemo } from 'react';
import { AuthGuard } from '@/components/auth-guard';
import { AppShell } from '@/components/layout/app-shell';
import { Card } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Select } from '@/components/ui/select';
import { Badge } from '@/components/ui/badge';
import { Modal } from '@/components/ui/modal';
import { EmptyState } from '@/components/ui/empty-state';
import { SyncNowButton } from '@/components/sync-now-button';
import { Package, Plus, Search, X, Edit2, Trash2, Eye, Upload, Download, ScanLine, PackagePlus, AlertTriangle, ImagePlus } from 'lucide-react';
import { BarcodeScanner } from '@/components/ui/barcode-scanner';
import * as XLSX from 'xlsx';
import { formatCurrency, formatCurrencyPair, type Currency } from '@/lib/utils';
import { useAuthStore } from '@/lib/auth';
import { normalizeBranch } from '@/lib/branches';
import { useSettingsStore } from '@/lib/settings-store';
import { useSync } from '@/lib/use-sync';
import { useRemoteRefresh } from '@/lib/use-remote-refresh';
import { getAllProducts, addProduct, updateProduct, deleteProduct } from '@/lib/offline-db';
import { seedLocalData } from '@/lib/seed-data';
import { variantLabel } from '@/lib/variants';
function ProductImage({ src, alt, className }: { src?: string | null; alt: string; width?: number; className?: string }) {
  if (!src) return null;
  return <img src={src} alt={alt} className={className} />;
}
import type { Product, ProductVariant } from '@/types/database';

const defaultCategoryLabels: Record<string, string> = {
  hand_bags: 'Hand Bags', jewellery: 'Jewelry', clothes: 'Clothes', shoes: 'Shoes',
};

const SIZE_PRESETS = ['One Size', 'XS', 'S', 'M', 'L', 'XL', 'XXL', '2XL', '3XL'];

/** Empty input -> 0, and anything unparseable -> 0, so a blank field never poisons a price. */
const toNumber = (value: string | number | null | undefined): number => {
  const n = typeof value === 'number' ? value : Number(String(value ?? '').trim());
  return Number.isFinite(n) ? n : 0;
};

const text = (value: string | null | undefined): string => (value ?? '').trim();

const currencyOptions = [
  { value: 'SSP', label: 'SSP (South Sudanese Pound)' },
  { value: 'USD', label: 'USD (US Dollar)' },
];

const emptyProduct: Partial<Product> = {
  name: '', generic_name: '', category: 'clothes', sku: '', product_code: '', unit_price: 0, cost_price: 0,
  currency: 'SSP', quantity_in_stock: 0, reorder_level: 0,
  batch_number: '', manufacturer: '', is_active: true,
};

export default function InventoryPage() {
  const { user, activeBranch, dashboardBranch } = useAuthStore();
  const isOwner = user?.role === 'owner';
  const canManage = isOwner || user?.role === 'manager';
  const branch = isOwner ? (dashboardBranch === 'all' ? activeBranch : dashboardBranch) : normalizeBranch(activeBranch);
  const settings = useSettingsStore();
  const { refreshCount } = useSync();

  const categories = [
    { value: 'all', label: 'All Categories' },
    ...settings.categories.map(c => ({ value: c, label: defaultCategoryLabels[c] || c.charAt(0).toUpperCase() + c.slice(1) })),
  ];
  const [search, setSearch] = useState('');
  const [category, setCategory] = useState('all');
  const [showAddModal, setShowAddModal] = useState(false);
  const [showEditModal, setShowEditModal] = useState(false);
  const [showDetailModal, setShowDetailModal] = useState(false);
  const [selectedProduct, setSelectedProduct] = useState<Product | null>(null);
  const [editProduct, setEditProduct] = useState<Partial<Product>>(emptyProduct);
  const [addCurrency, setAddCurrency] = useState<Currency>('SSP');
  const [editCurrency, setEditCurrency] = useState<Currency>('SSP');
  const [newCatInput, setNewCatInput] = useState('');
  const [showNewCat, setShowNewCat] = useState(false);
  const [products, setProducts] = useState<Product[]>([]);
  const [loading, setLoading] = useState(true);
  const [importing, setImporting] = useState(false);
  const [importResult, setImportResult] = useState<{ success: number; errors: string[] } | null>(null);
  const [showScanner, setShowScanner] = useState(false);
  const [showRestockModal, setShowRestockModal] = useState(false);
  const [restockProduct, setRestockProduct] = useState<Product | null>(null);
  const [restockQty, setRestockQty] = useState(10);
  const [restockVariantId, setRestockVariantId] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [addImages, setAddImages] = useState<string[]>([]);
  const [editImages, setEditImages] = useState<string[]>([]);
  const [feedImages, setFeedImages] = useState(false);
  const [variants, setVariants] = useState<ProductVariant[]>([]);
  const [feedVariantImage, setFeedVariantImage] = useState<number | null>(null);
  const [notice, setNotice] = useState<{ kind: 'info' | 'warn'; text: string } | null>(null);
  const [showLowOnly, setShowLowOnly] = useState(false);
  const [showStockAlert, setShowStockAlert] = useState(true);

  const totalVariantQty = variants.reduce((sum, v) => sum + (Number(v.quantity) || 0), 0);
  const firstVariantPrice = variants.length > 0 ? Number(variants[0].unit_price) || 0 : null;

  /**
   * The database keeps `sku` NOT NULL UNIQUE, so a blank SKU cannot be stored twice.
   * Rather than forcing the field, fall back to a generated serial and leave the
   * box empty for the user.
   */
  const uniqueSku = (candidate: string, ignoreId?: string, extraTaken?: Set<string>): string => {
    const taken = new Set(
      products
        .filter(p => p.id !== ignoreId)
        .map(p => (p.sku || '').trim().toLowerCase())
        .filter(Boolean)
    );
    if (extraTaken) for (const t of extraTaken) taken.add(t);
    const base = candidate.trim() || 'AK';
    if (!taken.has(base.toLowerCase())) return base;
    let n = 2;
    while (taken.has(`${base}-${n}`.toLowerCase())) n++;
    return `${base}-${n}`;
  };

  const resetFeedImages = () => {
    setAddImages([]);
    setEditImages([]);
    setVariants([]);
    setFeedImages(false);
  };

  const openAddModal = () => {
    resetFeedImages();
    setAddCurrency('SSP');
    setShowAddModal(true);
  };

  const onPickImages = async (e: React.ChangeEvent<HTMLInputElement>) => {
    e.target.value = '';
    setNotice({ kind: 'warn', text: 'Photo upload is disabled for this deployment.' });
  };

  const removeImage = (target: 'add' | 'edit', idx: number) => {
    const setter = target === 'add' ? setAddImages : setEditImages;
    setter(prev => prev.filter((_, i) => i !== idx));
  };

  // The product-level selector is the only currency control for variants, so
  // changing it re-stamps every variant row. A row left holding the old
  // currency made the POS ring a USD price up as SSP (the variant is the
  // authoritative price at the till).
  const changeCurrency = (target: 'add' | 'edit', next: Currency) => {
    if (target === 'add') {
      setAddCurrency(next);
    } else {
      setEditCurrency(next);
      setEditProduct(prev => ({ ...prev, currency: next }));
    }
    setVariants(prev => prev.map(v => ({ ...v, currency: next })));
  };

  const addVariantRow = () => {
    const currency = showEditModal ? (editCurrency as Currency) : (addCurrency as Currency);
    setVariants(prev => [
      ...prev,
      {
        id: `v-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        color: '',
        size: null,
        currency,
        unit_price: 0,
        cost_price: showEditModal ? (editProduct.cost_price || 0) : Number((document.querySelector('#cost') as HTMLInputElement)?.value) || 0,
        quantity: 0,
        image: null,
      },
    ]);
  };

  const setVariantAt = (idx: number, patch: Partial<ProductVariant>) => {
    setVariants(prev => prev.map((v, i) => (i === idx ? { ...v, ...patch } : v)));
  };

  const onPickVariantImage = async (_idx: number, e: React.ChangeEvent<HTMLInputElement>) => {
    e.target.value = '';
    setNotice({ kind: 'warn', text: 'Photo upload is disabled for this deployment.' });
  };

  const removeVariantAt = (idx: number) => {
    setVariants(prev => prev.filter((_, i) => i !== idx));
  };

  const imagesAndVariants = (target: 'add' | 'edit') => {
    const list = target === 'add' ? addImages : editImages;
    const currency = target === 'add' ? addCurrency : editCurrency;
    return (
      <>
        <div className="w-full">
          <label className="block text-sm font-medium text-foreground mb-1">Product Images</label>
          <div className="flex flex-wrap gap-3">
            {list.length === 0 && (
              <div className="w-20 h-20 rounded-lg bg-muted flex items-center justify-center text-muted-foreground text-xs">No images</div>
            )}
            {list.map((src, idx) => (
              <div key={`${src}-${idx}`} className="relative w-20 h-20">
                <ProductImage src={src} alt={`img-${idx + 1}`} width={128} className="w-full h-full rounded-lg object-cover bg-muted" />
                <button
                  type="button"
                  onClick={() => removeImage(target, idx)}
                  className="absolute -top-2 -right-2 w-5 h-5 rounded-full bg-red-600 text-white text-xs flex items-center justify-center"
                  title="Remove image"
                >
                  ×
                </button>
              </div>
            ))}
          </div>
          <div className="mt-2 flex flex-col gap-2">
            <input type="file" accept="image/*" multiple onChange={onPickImages} className="text-sm" />
            {feedImages && <span className="text-xs text-blue-600">Uploading images…</span>}
          </div>
        </div>

        <div className="w-full rounded-lg border border-border p-3">
          <div className="flex items-start justify-between gap-2 mb-2">
            <div>
              <label className="text-sm font-semibold text-foreground">Colours, Sizes &amp; Quantities</label>
              <p className="text-xs text-muted-foreground">Every field is optional — add a row and fill in only what you need.</p>
            </div>
            <button
              type="button"
              onClick={addVariantRow}
              className="shrink-0 inline-flex items-center gap-1 px-2.5 py-1.5 rounded-md bg-primary text-white text-xs font-medium hover:bg-primary/90"
            >
              <Plus className="w-3.5 h-3.5" /> Add row
            </button>
          </div>
          <datalist id={`${target}-size-presets`}>
            {SIZE_PRESETS.map(s => <option key={s} value={s} />)}
          </datalist>
          {variants.length === 0 && (
            <p className="text-xs text-muted-foreground mb-1">
              No variants yet — add rows to track each colour and size&apos;s own price, cost and quantity, or leave empty for a single-price product.
            </p>
          )}
          {variants.map((v, idx) => (
            <div key={v.id} className="rounded-lg border border-border bg-muted/20 p-2.5 mb-2 last:mb-0">
              <div className="flex items-start gap-2.5">
                <label className="relative w-14 h-14 sm:w-16 sm:h-16 shrink-0 rounded-lg overflow-hidden bg-white cursor-pointer border border-border flex items-center justify-center" title="Upload a photo of this variant">
                  {v.image ? (
                    <>
                      <ProductImage src={v.image} alt={v.color || v.size || 'variant photo'} width={128} className="w-full h-full object-cover" />
                      <span className="absolute bottom-0 inset-x-0 bg-black/60 text-white text-[8px] py-0.5 text-center">Change</span>
                    </>
                  ) : (
                    <span className="flex flex-col items-center text-muted-foreground">
                      <ImagePlus className="w-5 h-5" />
                      <span className="text-[8px]">Photo</span>
                    </span>
                  )}
                  {feedVariantImage === idx && (
                    <span className="absolute inset-0 bg-black/40 flex items-center justify-center text-white text-[9px]">…</span>
                  )}
                  <input type="file" accept="image/*" className="hidden" onChange={e => onPickVariantImage(idx, e)} />
                </label>

                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 flex-1 min-w-0">
                  <div className="col-span-2 sm:col-span-1">
                    <Input label="Colour" value={v.color} onChange={e => setVariantAt(idx, { color: e.target.value })} placeholder="e.g. Black" />
                  </div>
                  <div className="col-span-2 sm:col-span-1">
                    <label className="block text-sm font-medium text-foreground mb-1" htmlFor={`${target}-v${idx}-size`}>Size</label>
                    <input
                      id={`${target}-v${idx}-size`}
                      list={`${target}-size-presets`}
                      value={v.size ?? ''}
                      onChange={e => setVariantAt(idx, { size: e.target.value.trim() || null })}
                      placeholder="e.g. M"
                      className="flex h-10 w-full rounded-lg border border-border bg-white px-3 py-2 text-sm placeholder:text-muted-foreground focus:outline-none focus:ring-2 focus:ring-primary focus:border-transparent"
                    />
                  </div>
                  <Input label={`Price (${currency})`} type="number" step="0.01" min="0" inputMode="decimal" value={v.unit_price || 0} onChange={e => setVariantAt(idx, { unit_price: toNumber(e.target.value) })} />
                  <Input label={`Cost (${currency})`} type="number" step="0.01" min="0" inputMode="decimal" value={v.cost_price || 0} onChange={e => setVariantAt(idx, { cost_price: toNumber(e.target.value) })} />
                  <Input label="Qty left" type="number" inputMode="numeric" value={v.quantity || 0} onChange={e => setVariantAt(idx, { quantity: toNumber(e.target.value) })} />
                  <div className="flex items-center justify-end sm:justify-start">
                    <button type="button" onClick={() => removeVariantAt(idx)} className="inline-flex items-center gap-1.5 px-2.5 py-2 rounded-lg text-xs font-medium text-muted-foreground hover:bg-red-50 hover:text-danger transition-colors" title="Remove variant">
                      <X className="w-4 h-4" /> Remove
                    </button>
                  </div>
                </div>
              </div>
            </div>
          ))}
          {variants.length > 0 && (
            <div className="text-xs text-muted-foreground">
              {variants.length} variant{variants.length === 1 ? '' : 's'} ·{' '}
              <span className="font-semibold text-foreground">{totalVariantQty}</span> units total.{' '}
              Product price will be set to <span className="font-semibold">{formatCurrency(firstVariantPrice ?? 0, (variants[0]?.currency ?? currency) as Currency)}</span> (first variant).
            </div>
          )}
        </div>
      </>
    );
  };

  const loadProducts = useCallback(async () => {
    await seedLocalData();
    const data = await getAllProducts(branch);
    setProducts(data);
    setLoading(false);
  }, [branch]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    loadProducts();
  }, [loadProducts]);

  // Live refresh when another device adds/edits products in realtime.
  useRemoteRefresh(['products'], loadProducts);

  const filtered = products.filter((p) => {
    // Fields are optional now, so a saved product can legitimately be blank or null.
    const needle = search.trim().toLowerCase();
    const haystack = [p.name, p.sku, p.generic_name, p.barcode, p.product_code]
      .map(v => (v ?? '').toString().toLowerCase());
    const matchSearch = !needle || haystack.some(v => v.includes(needle));
    const matchCategory = category === 'all' || p.category === category;
    const matchStock = !showLowOnly || p.quantity_in_stock <= p.reorder_level;
    return matchSearch && matchCategory && matchStock;
  });

  const outOfStockProducts = useMemo(
    () => products.filter((p) => p.is_active && toNumber(p.quantity_in_stock) <= 0),
    [products]
  );
  const lowStockProducts = useMemo(
    () => products.filter((p) => p.is_active && toNumber(p.quantity_in_stock) > 0 && toNumber(p.quantity_in_stock) <= toNumber(p.reorder_level)),
    [products]
  );
  const attentionCount = lowStockProducts.length + outOfStockProducts.length;

  useEffect(() => {
    if (attentionCount > 0) {
      document.title = `Inventory (${attentionCount}) — Munuki link Bar POS`;
    } else {
      document.title = 'Inventory — Munuki link Bar POS';
    }
    return () => { document.title = 'Munuki link Bar POS'; };
  }, [attentionCount]);

  const openEdit = (product: Product) => {
    setEditProduct({ ...product });
    setEditCurrency(product.currency);
    setEditImages(product.images && product.images.length > 0
      ? product.images
      : product.image_url ? [product.image_url] : []);
    setVariants(product.variants && product.variants.length > 0 ? product.variants : []);
    setFeedImages(false);
    setShowEditModal(true);
  };

  const saveEdit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editProduct.id) return;
    const images = editImages.length > 0
      ? editImages
      : editProduct.image_url ? [editProduct.image_url] : [];
    const effectiveVariants = variants.length > 0 ? variants.map(v => ({ ...v, currency: editCurrency })) : null;
    const totalQty = effectiveVariants
      ? effectiveVariants.reduce((sum, v) => sum + (Number(v.quantity) || 0), 0)
      : editProduct.quantity_in_stock;
    const unitPrice = effectiveVariants
      ? Number(effectiveVariants[0].unit_price) || 0
      : editProduct.unit_price;
    const name = text(editProduct.name);
    await updateProduct(editProduct.id, {
      ...editProduct,
      name: name || editProduct.name || 'Untitled product',
      generic_name: editProduct.generic_name ?? '',
      manufacturer: editProduct.manufacturer ?? '',
      batch_number: editProduct.batch_number ?? '',
      sku: uniqueSku(editProduct.sku ?? '', editProduct.id),
      unit_price: toNumber(unitPrice),
      cost_price: toNumber(editProduct.cost_price),
      quantity_in_stock: toNumber(totalQty),
      reorder_level: toNumber(editProduct.reorder_level),
      // The product card shows one price, so it has to speak the same
      // currency as the variant it is mirroring.
      currency: (effectiveVariants?.[0]?.currency ?? editCurrency) as Currency,
      image_url: images[0] ?? null,
      images: images.length > 0 ? images : null,
      variants: effectiveVariants,
    });
    await refreshCount();
    setShowEditModal(false);
    setNotice(null);
    resetFeedImages();
    await loadProducts();
  };

  const handleAdd = async (e: React.FormEvent) => {
    e.preventDefault();
    const effectiveVariants = variants.length > 0 ? variants.map(v => ({ ...v, currency: addCurrency })) : null;
    const form = e.target as HTMLFormElement;
    const readValue = (id: string) => (form.querySelector(`#${id}`) as HTMLInputElement)?.value ?? '';
    const unitPrice = effectiveVariants
      ? Number(effectiveVariants[0].unit_price) || 0
      : toNumber(readValue('price'));
    const totalQty = effectiveVariants
      ? effectiveVariants.reduce((sum, v) => sum + (Number(v.quantity) || 0), 0)
      : toNumber(readValue('quantity'));
    const images = addImages;
    const name = text(readValue('name'));
    const data: Omit<Product, 'id' | 'created_at' | 'updated_at'> = {
      name: name || 'Untitled product',
      generic_name: text(readValue('generic')),
      category: (form.querySelector('#category') as HTMLSelectElement)?.value || 'clothes',
      sku: uniqueSku(text(readValue('sku'))),
      product_code: text(readValue('product_code')),
      barcode: text(readValue('barcode')) || null,
      unit_price: toNumber(unitPrice),
      cost_price: toNumber(readValue('cost')),
      currency: (effectiveVariants?.[0]?.currency ?? addCurrency) as Currency,
      quantity_in_stock: toNumber(totalQty),
      reorder_level: toNumber(readValue('reorder')),
      expiry_date: '2030-12-31',
      alert_days: 0,
      batch_number: text(readValue('batch')),
      manufacturer: text(readValue('manufacturer')),
      description: (form.querySelector('#desc') as HTMLTextAreaElement)?.value?.trim() || null,
      image_url: images[0] ?? null,
      images: images.length > 0 ? images : null,
      variants: effectiveVariants,
      is_active: true,
      supplier_id: null,
    };
    await addProduct({ ...data, branch } as any);
    await refreshCount();
    setShowAddModal(false);
    setNotice(null);
    resetFeedImages();
    await loadProducts();
  };

  const handleDelete = async (id: string) => {
    if (!confirm('Delete this product?')) return;
    await deleteProduct(id);
    await refreshCount();
    await loadProducts();
  };

  const openRestock = (product: Product) => {
    setRestockProduct(product);
    setRestockQty(product.reorder_level > 0 ? product.reorder_level : 10);
    setRestockVariantId(product.variants && product.variants.length > 0 ? product.variants[0].id : null);
    setShowRestockModal(true);
  };

  const handleRestock = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!restockProduct) return;
    const qty = toNumber(restockQty);
    if (qty <= 0) {
      setNotice({ kind: 'warn', text: 'Enter how many units to add.' });
      return;
    }
    const variants = restockProduct.variants ?? [];
    if (variants.length > 0) {
      const target = restockVariantId && variants.some(v => v.id === restockVariantId)
        ? restockVariantId
        : variants[0].id;
      const newVariants = variants.map(v =>
        v.id === target ? { ...v, quantity: (Number(v.quantity) || 0) + qty } : v
      );
      const newTotal = newVariants.reduce((s, v) => s + (Number(v.quantity) || 0), 0);
      await updateProduct(restockProduct.id, { variants: newVariants, quantity_in_stock: newTotal });
    } else {
      await updateProduct(restockProduct.id, {
        quantity_in_stock: toNumber(restockProduct.quantity_in_stock) + qty,
      });
    }
    await refreshCount();
    setShowRestockModal(false);
    setRestockProduct(null);
    await loadProducts();
  };

  const downloadTemplate = () => {
    const headers = ['name', 'generic_name', 'category', 'sku', 'product_code', 'manufacturer', 'currency', 'unit_price', 'cost_price', 'quantity_in_stock', 'reorder_level', 'batch_number'];
    const exampleRow = ['Drape Maxi Dress', 'Maxi', 'clothes', 'DRP-MAXI', 'AK-001', 'Munuki link Bar Atelier', 'SSP', 285000, 190000, 12, 5, ''];
    const ws = XLSX.utils.aoa_to_sheet([headers, exampleRow]);
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, 'Products');
    XLSX.writeFile(wb, 'munuki-link-bar-pos-import-template.xlsx');
  };

  const handleImport = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setImporting(true);
    setImportResult(null);

    try {
      const data = await file.arrayBuffer();
      const workbook = XLSX.read(data);
      const sheet = workbook.Sheets[workbook.SheetNames[0]];
      const rows: Record<string, unknown>[] = XLSX.utils.sheet_to_json(sheet);

      let success = 0;
      const errors: string[] = [];
      // Skus generated in this batch are not in `products` yet, so track them
      // locally to keep the UNIQUE constraint satisfied within one import.
      const batchSkus = new Set<string>();

      for (let i = 0; i < rows.length; i++) {
        const row = rows[i];
        try {
          const serialKey = Object.keys(row).find((k) => {
            const kk = k.toLowerCase().trim();
            return kk === 'serial number' || kk === 'serial_number' || kk === 'sku';
          });
          const serialValue = serialKey ? String(row[serialKey] || '') : '';
          // Nothing is mandatory: rows without a name or serial are still imported,
          // with the serial generated so the database's UNIQUE constraint holds.
          if (row.name === undefined && !serialValue) {
            errors.push(`Row ${i + 2}: skipped (entirely empty)`);
            continue;
          }
          const cat = String(row.category || 'other').toLowerCase();
          const validCategories = categories.filter(c => c.value !== 'all').map(c => c.value);
          const currency = String(row.currency || 'SSP').toUpperCase();
          const cur: Currency = currency === 'USD' ? 'USD' : 'SSP';
          const rowName = text(String(row.name ?? ''));
          const rowSku = uniqueSku(text(serialValue), undefined, batchSkus);
          batchSkus.add(rowSku.toLowerCase());

          const productData: Omit<Product, 'id' | 'created_at' | 'updated_at'> = {
            name: rowName || 'Untitled product',
            generic_name: text(String(row.generic_name ?? '')) || rowName,
            category: validCategories.includes(cat) ? cat : validCategories[0] || 'clothes',
            sku: rowSku,
            product_code: text(String(row.product_code ?? row.code ?? '')),
            barcode: row.barcode ? String(row.barcode) : null,
            unit_price: toNumber(row.unit_price as string | number),
            cost_price: toNumber(row.cost_price as string | number),
            currency: cur,
            quantity_in_stock: toNumber(row.quantity_in_stock as string | number),
            reorder_level: toNumber(row.reorder_level as string | number),
            expiry_date: '2030-12-31',
            alert_days: 0,
            batch_number: text(String(row.batch_number ?? '')),
            manufacturer: text(String(row.manufacturer ?? '')),
            description: row.description ? String(row.description) : null,
            image_url: null,
            is_active: true,
            supplier_id: null,
          };
          await addProduct(productData);
          success++;
        } catch {
          errors.push(`Row ${i + 2}: Failed to import`);
        }
      }

      setImportResult({ success, errors });
      await refreshCount();
      await loadProducts();
    } catch {
      setImportResult({ success: 0, errors: ['Failed to read file. Make sure it is a valid Excel or CSV file.'] });
    } finally {
      setImporting(false);
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  };

  return (
    <AuthGuard>
      <AppShell>
      <div className="space-y-6">
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
          <div>
            <div className="flex items-center gap-3">
              <h1 className="text-2xl font-bold">Inventory</h1>
              {attentionCount > 0 && (
                <button
                  onClick={() => { setShowLowOnly(true); setShowStockAlert(true); }}
                  className="inline-flex items-center gap-1.5 rounded-full bg-red-100 text-red-700 border border-red-200 px-3 py-1 text-sm font-bold hover:bg-red-200 transition-colors"
                  title={`${attentionCount} item(s) need attention`}
                >
                  <AlertTriangle className="w-4 h-4" /> {attentionCount}
                </button>
              )}
            </div>
            <p className="text-sm text-muted-foreground">{products.length} products in stock</p>
          </div>
          <div className="grid grid-cols-2 sm:flex sm:items-center sm:gap-2 sm:flex-wrap gap-2">
            <div className="col-span-2 sm:col-span-1 sm:contents">
              <SyncNowButton label="Sync Inventory" />
            </div>
            <Button variant="outline" onClick={downloadTemplate} className="min-h-[44px]"><Download className="w-4 h-4 sm:mr-2" /> Template</Button>
            <Button variant="outline" onClick={() => fileInputRef.current?.click()} disabled={importing} className="min-h-[44px]"><Upload className="w-4 h-4 sm:mr-2" /> {importing ? 'Importing...' : 'Import Excel'}</Button>
            <input ref={fileInputRef} type="file" accept=".xlsx,.xls,.csv" className="hidden" onChange={handleImport} />
            <Button onClick={openAddModal} className="col-span-2 min-h-[44px]">
              <Plus className="w-4 h-4 sm:mr-2" /> Add Product
            </Button>
          </div>
        </div>

        {showStockAlert && attentionCount > 0 && (
          <div className="rounded-xl border border-red-200 bg-red-50 overflow-hidden">
            <div className="flex items-start justify-between gap-4 p-4">
              <div className="flex items-start gap-3">
                <AlertTriangle className="w-5 h-5 text-red-600 mt-0.5 shrink-0" />
                <div>
                  <p className="font-semibold text-red-800">
                    {attentionCount} item{attentionCount === 1 ? '' : 's'} need attention
                  </p>
                  <p className="text-sm text-red-700">
                    {outOfStockProducts.length > 0 && (
                      <span className="font-medium">{outOfStockProducts.length} out of stock · </span>
                    )}
                    {lowStockProducts.length} running low
                  </p>
                </div>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                <Button variant="outline" size="sm" onClick={() => { setShowLowOnly(true); }} className="bg-white">
                  View low stock
                </Button>
                <button onClick={() => setShowStockAlert(false)} className="p-1.5 rounded-lg text-red-500 hover:bg-red-100" title="Dismiss">
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>
            <div className="max-h-56 overflow-y-auto overflow-x-auto border-t border-red-200">
              <table className="w-full text-sm">
                <tbody>
                  {[...outOfStockProducts, ...lowStockProducts].map((p) => (
                    <tr key={p.id} className="border-b border-red-100 last:border-0 bg-white/50">
                      <td className="p-2.5 pl-3 sm:pl-9">
                        <div className="flex items-center gap-2 min-w-0">
                          <span className="font-medium break-words">{p.name || 'Untitled product'}</span>
                          {toNumber(p.quantity_in_stock) <= 0 ? (
                            <Badge variant="danger">Out of stock</Badge>
                          ) : (
                            <Badge variant="warning">Low</Badge>
                          )}
                        </div>
                        {p.sku && <p className="text-xs text-muted-foreground">SKU: {p.sku}</p>}
                      </td>
                      <td className="p-2.5 text-right whitespace-nowrap">
                        <span className={`font-bold ${toNumber(p.quantity_in_stock) <= 0 ? 'text-red-600' : 'text-orange-600'}`}>
                          {toNumber(p.quantity_in_stock)} left
                        </span>
                        <span className="text-xs text-muted-foreground"> / reorder {toNumber(p.reorder_level)}</span>
                      </td>
                      <td className="p-2.5 text-right">
                        <button
                          onClick={() => openRestock(p)}
                          className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg bg-emerald-600 text-white text-xs font-semibold hover:bg-emerald-700 transition-colors min-h-[40px]"
                        >
                          <PackagePlus className="w-4 h-4" /> Restock
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {importResult && (
          <div className={`p-4 rounded-lg border ${importResult.errors.length === 0 ? 'bg-green-50 border-green-200' : 'bg-yellow-50 border-yellow-200'}`}>
            <p className="font-medium text-sm">
              {importResult.success > 0 && `Successfully imported ${importResult.success} product(s).`}
              {importResult.errors.length > 0 && ` ${importResult.errors.length} row(s) had errors.`}
            </p>
            {importResult.errors.length > 0 && (
              <ul className="mt-2 text-xs text-red-600 space-y-1">
                {importResult.errors.map((err, i) => <li key={i}>{err}</li>)}
              </ul>
            )}
            <button onClick={() => setImportResult(null)} className="mt-2 text-xs text-muted-foreground hover:underline">Dismiss</button>
          </div>
        )}

        {notice && (
          <div className={`p-4 rounded-lg border ${notice.kind === 'warn' ? 'bg-yellow-50 border-yellow-200' : 'bg-blue-50 border-blue-200'}`}>
            <p className="font-medium text-sm">{notice.text}</p>
            <button onClick={() => setNotice(null)} className="mt-2 text-xs text-muted-foreground hover:underline">Dismiss</button>
          </div>
        )}

        <div className="space-y-3">
          <div className="relative w-full">
            <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-muted-foreground" />
            <input
              type="text"
              placeholder="Search by name, serial number, barcode, or generic name..."
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              className="w-full pl-10 pr-12 py-2.5 rounded-lg border border-border bg-white text-sm focus:outline-none focus:ring-2 focus:ring-primary"
            />
            {search && (
              <button
                onClick={() => setSearch('')}
                className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 rounded-md text-muted-foreground hover:bg-muted"
                title="Clear search"
              >
                <X className="w-4 h-4" />
              </button>
            )}
          </div>
          <div className="flex flex-col sm:flex-row gap-3">
            <Button variant="outline" onClick={() => setShowScanner(true)} className="sm:w-auto"><ScanLine className="w-4 h-4 mr-2" /> Scan</Button>
            <Select options={categories} value={category} onChange={(e) => setCategory(e.target.value)} className="w-full sm:max-w-xs" />
            <Button
              variant={showLowOnly ? 'danger' : 'outline'}
              onClick={() => setShowLowOnly((v) => !v)}
              className="sm:w-auto"
            >
              <AlertTriangle className={`w-4 h-4 mr-2 ${showLowOnly ? '' : 'text-red-600'}`} />
              {showLowOnly ? 'Showing low stock only' : 'Low stock only'}
              {attentionCount > 0 && (
                <span className={`ml-1 inline-flex h-5 min-w-[1.25rem] items-center justify-center rounded-full px-1.5 text-[11px] font-bold ${showLowOnly ? 'bg-white text-red-700' : 'bg-red-600 text-white'}`}>
                  {attentionCount}
                </span>
              )}
            </Button>
          </div>
        </div>

        <Card>
          {/* Mobile: cards. A 7-column table cannot be read on a phone without
              horizontal scrolling, so phones get a stacked list instead. */}
          <div className="md:hidden divide-y divide-border">
            {filtered.map((product) => {
              const isLow = toNumber(product.quantity_in_stock) <= toNumber(product.reorder_level);
              return (
                <div key={product.id} className="p-3 space-y-2.5">
                  <div className="flex items-start gap-3">
                    {product.image_url ? (
                      <ProductImage src={product.image_url} alt={product.name || 'Product'} width={128} className="w-12 h-12 rounded-md object-cover bg-muted shrink-0" />
                    ) : (
                      <div className="w-12 h-12 rounded-md bg-muted flex items-center justify-center text-muted-foreground shrink-0">
                        <Package className="w-5 h-5" />
                      </div>
                    )}
                    <div className="min-w-0 flex-1">
                      <p className="font-medium break-words">{product.name || <span className="text-muted-foreground italic">Untitled product</span>}</p>
                      <p className="text-xs text-muted-foreground break-words">{product.manufacturer || product.generic_name || '—'}</p>
                    </div>
                    <Badge variant={isLow ? 'danger' : 'success'}>{toNumber(product.quantity_in_stock)}</Badge>
                  </div>
                  <div className="flex items-center justify-between gap-2 text-sm">
                    <span className="font-medium">{formatCurrencyPair(product.unit_price, product.currency, settings.exchangeRate)}</span>
                    <span className="text-xs text-muted-foreground font-mono truncate">{product.sku || '—'}</span>
                  </div>
                  <div className="flex items-center gap-1.5">
                    <button onClick={() => { setSelectedProduct(product); setShowDetailModal(true); }} className="flex-1 inline-flex items-center justify-center gap-1.5 px-3 py-2.5 rounded-lg border border-border text-xs font-semibold hover:bg-muted min-h-[44px]">
                      <Eye className="w-4 h-4" /> Details
                    </button>
                    <button onClick={() => openRestock(product)} className="flex-1 inline-flex items-center justify-center gap-1.5 px-3 py-2.5 rounded-lg bg-emerald-50 text-emerald-700 border border-emerald-200 text-xs font-semibold hover:bg-emerald-100 min-h-[44px]">
                      <PackagePlus className="w-4 h-4" /> Restock
                    </button>
                    <button onClick={() => openEdit(product)} aria-label="Edit" className="flex-1 inline-flex items-center justify-center gap-1.5 px-3 py-2.5 rounded-lg border border-border text-xs font-semibold hover:bg-muted min-h-[44px]">
                      <Edit2 className="w-4 h-4" /> Edit
                    </button>
                    {canManage && (
                      <button onClick={() => handleDelete(product.id)} aria-label="Delete" className="px-3 py-2.5 rounded-lg border border-red-200 text-red-600 hover:bg-red-50 min-h-[44px]">
                        <Trash2 className="w-4 h-4" />
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
            {filtered.length === 0 && !loading && (
              <EmptyState icon={<Package className="w-8 h-8 text-muted-foreground" />} title="No products found" description="Add your first product to get started" action={<Button onClick={openAddModal}>Add Product</Button>} />
            )}
          </div>

          <div className="hidden md:block overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-border bg-muted/50">
                  <th className="text-left p-3 font-medium">Product</th>
                  <th className="text-left p-3 font-medium hidden lg:table-cell">Style / Type</th>
                  <th className="text-left p-3 font-medium hidden lg:table-cell">Product Code</th>
                  <th className="text-left p-3 font-medium">SKU</th>
                  <th className="text-left p-3 font-medium hidden sm:table-cell">Category</th>
                  <th className="text-right p-3 font-medium">Price</th>
                  <th className="text-right p-3 font-medium">Stock</th>
                  <th className="text-right p-3 font-medium">Actions</th>
                </tr>
              </thead>
              <tbody>
                {filtered.map((product) => {
                  const isLow = toNumber(product.quantity_in_stock) <= toNumber(product.reorder_level);
                  return (
                    <tr key={product.id} className="border-b border-border hover:bg-muted/30">
                      <td className="p-3">
                        <div className="flex items-center gap-3">
                          {product.image_url ? (
                            <ProductImage src={product.image_url} alt={product.name || 'Product'} width={64} className="w-10 h-10 rounded-md object-cover bg-muted" />
                          ) : (
                            <div className="w-10 h-10 rounded-md bg-muted flex items-center justify-center text-muted-foreground">
                              <Package className="w-4 h-4" />
                            </div>
                          )}
                          <div className="min-w-0">
                            <p className="font-medium break-words">{product.name || <span className="text-muted-foreground italic">Untitled product</span>}</p>
                            <p className="text-xs text-muted-foreground break-words">{product.manufacturer}</p>
                          </div>
                        </div>
                      </td>
                      <td className="p-3 text-muted-foreground text-sm hidden lg:table-cell">{product.generic_name || '—'}</td>
                      <td className="p-3 text-muted-foreground font-mono text-xs hidden lg:table-cell">{product.product_code || '—'}</td>
                      <td className="p-3 text-muted-foreground font-mono text-xs">{product.sku || '—'}</td>
                      <td className="p-3 hidden sm:table-cell"><Badge variant="info">{product.category}</Badge></td>
                      <td className="p-3 text-right whitespace-nowrap">
                        <span className="font-medium">{formatCurrencyPair(product.unit_price, product.currency, settings.exchangeRate)}</span>
                      </td>
                      <td className="p-3 text-right">
                        <Badge variant={isLow ? 'danger' : 'success'}>{toNumber(product.quantity_in_stock)}</Badge>
                      </td>
                      <td className="p-3 text-right whitespace-nowrap">
                        <div className="flex items-center justify-end gap-1">
                          <button onClick={() => { setSelectedProduct(product); setShowDetailModal(true); }} title="Details" className="p-2 rounded hover:bg-muted"><Eye className="w-4 h-4" /></button>
                          <button onClick={() => openRestock(product)} className="inline-flex items-center gap-1.5 px-2 sm:px-3 py-2 rounded-lg bg-emerald-50 text-emerald-700 border border-emerald-200 text-xs font-semibold hover:bg-emerald-100" title="Restock"><PackagePlus className="w-4 h-4" /><span className="hidden sm:inline">Restock</span></button>
                          <button onClick={() => openEdit(product)} title="Edit" className="p-2 rounded hover:bg-muted"><Edit2 className="w-4 h-4" /></button>
                          {canManage && <button onClick={() => handleDelete(product.id)} title="Delete" className="p-2 rounded hover:bg-red-50 text-danger"><Trash2 className="w-4 h-4" /></button>}
                        </div>
                      </td>
                    </tr>
                  );
                })}
                {filtered.length === 0 && !loading && (
                  <tr><td colSpan={8}>
                    <EmptyState icon={<Package className="w-8 h-8 text-muted-foreground" />} title="No products found" description="Add your first product to get started" action={<Button onClick={openAddModal}>Add Product</Button>} />
                  </td></tr>
                )}
              </tbody>
            </table>
          </div>
        </Card>

        {/* Add Modal */}
        <Modal open={showAddModal} onClose={() => setShowAddModal(false)} title="Add New Product" size="lg">
          <form className="space-y-4" onSubmit={handleAdd}>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <Input label="Product Name" id="name" placeholder="e.g. Amoxicillin 500mg" />
              <Input label="Style / Type" id="generic" placeholder="e.g. Maxi / Midi" />
              <Input label="SKU" id="sku" placeholder="Auto if left empty" />
              <Input label="Product Code" id="product_code" placeholder="e.g. PC-001" />
              <Input label="Barcode" id="barcode" placeholder="Optional barcode" />
              <div>
                <label className="block text-sm font-medium text-foreground mb-1">Category</label>
                <div className="flex gap-2">
                  <select id="category" className="flex-1 h-10 rounded-lg border border-border bg-white px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-primary">
                    {categories.filter(c => c.value !== 'all').map(c => <option key={c.value} value={c.value}>{c.label}</option>)}
                  </select>
                  <button type="button" onClick={() => setShowNewCat(!showNewCat)} className="px-3 h-10 rounded-lg border border-border bg-white text-sm font-medium hover:bg-gray-50 whitespace-nowrap">+ New</button>
                </div>
                {showNewCat && (
                  <div className="flex gap-2 mt-2">
                    <input type="text" value={newCatInput} onChange={e => setNewCatInput(e.target.value)} placeholder="Category name..." className="flex-1 h-9 rounded-lg border border-border bg-white px-3 text-sm focus:outline-none focus:ring-2 focus:ring-primary" onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); if (newCatInput.trim()) { settings.addCategory(newCatInput.trim()); setNewCatInput(''); setShowNewCat(false); } } }} />
                    <button type="button" onClick={() => { if (newCatInput.trim()) { settings.addCategory(newCatInput.trim()); setNewCatInput(''); setShowNewCat(false); } }} className="px-3 h-9 rounded-lg bg-primary text-white text-sm font-medium hover:bg-primary/90">Add</button>
                  </div>
                )}
              </div>
              <Input label="Brand / Label" id="manufacturer" placeholder="e.g. Munuki link Bar Atelier" />
              <Select label="Currency" id="currency" options={currencyOptions} value={addCurrency} onChange={(e) => changeCurrency('add', e.target.value as Currency)} />
              <div />
              <Input label={`Unit Price (${addCurrency})`} id="price" type="number" step="0.01" min="0" inputMode="decimal" placeholder="0" />
              <Input label={`Cost Price (${addCurrency})`} id="cost" type="number" step="0.01" min="0" inputMode="decimal" placeholder="0" />
              <Input label="Quantity" id="quantity" type="number" inputMode="numeric" placeholder="0" />
              <Input label="Reorder Level" id="reorder" type="number" inputMode="numeric" placeholder="0" />
              <Input label="Batch Number" id="batch" placeholder="e.g. BCH-001" />
            </div>
            <p className="text-xs text-muted-foreground">
              Everything is optional — anything you leave blank is saved as empty or 0.
            </p>
            <div className="w-full">
              <label className="block text-sm font-medium text-foreground mb-1">Description</label>
              <textarea id="desc" placeholder="Optional product description" className="w-full rounded-lg border border-border p-3 text-sm h-20 focus:outline-none focus:ring-2 focus:ring-primary" />
            </div>
            {imagesAndVariants('add')}
            <div className="flex justify-end gap-3">
              <Button variant="ghost" type="button" onClick={() => setShowAddModal(false)}>Cancel</Button>
              <Button type="submit">Save Product</Button>
            </div>
          </form>
        </Modal>

        {/* Edit Modal */}
        <Modal open={showEditModal} onClose={() => setShowEditModal(false)} title={`Edit — ${editProduct.name || 'Untitled product'}`} size="lg">
          <form className="space-y-4" onSubmit={saveEdit}>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <Input label="Product Name" id="ename" value={editProduct.name || ''} onChange={e => setEditProduct({ ...editProduct, name: e.target.value })} />
              <Input label="Style / Type" id="egeneric" value={editProduct.generic_name || ''} onChange={e => setEditProduct({ ...editProduct, generic_name: e.target.value })} />
              <Input label="SKU" id="esku" value={editProduct.sku || ''} onChange={e => setEditProduct({ ...editProduct, sku: e.target.value })} />
              <Input label="Product Code" id="eproduct_code" value={editProduct.product_code || ''} onChange={e => setEditProduct({ ...editProduct, product_code: e.target.value })} />
              <Input label="Brand / Label" id="emanufacturer" value={editProduct.manufacturer || ''} onChange={e => setEditProduct({ ...editProduct, manufacturer: e.target.value })} />
              <div>
                <label className="block text-sm font-medium text-foreground mb-1">Category</label>
                <div className="flex gap-2">
                  <select value={editProduct.category || ''} onChange={e => setEditProduct({ ...editProduct, category: e.target.value })} className="flex-1 h-10 rounded-lg border border-border bg-white px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-primary">
                    {categories.filter(c => c.value !== 'all').map(c => <option key={c.value} value={c.value}>{c.label}</option>)}
                  </select>
                  <button type="button" onClick={() => setShowNewCat(!showNewCat)} className="px-3 h-10 rounded-lg border border-border bg-white text-sm font-medium hover:bg-gray-50 whitespace-nowrap">+ New</button>
                </div>
                {showNewCat && (
                  <div className="flex gap-2 mt-2">
                    <input type="text" value={newCatInput} onChange={e => setNewCatInput(e.target.value)} placeholder="Category name..." className="flex-1 h-9 rounded-lg border border-border bg-white px-3 text-sm focus:outline-none focus:ring-2 focus:ring-primary" onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); if (newCatInput.trim()) { settings.addCategory(newCatInput.trim()); setNewCatInput(''); setShowNewCat(false); } } }} />
                    <button type="button" onClick={() => { if (newCatInput.trim()) { settings.addCategory(newCatInput.trim()); setNewCatInput(''); setShowNewCat(false); } }} className="px-3 h-9 rounded-lg bg-primary text-white text-sm font-medium hover:bg-primary/90">Add</button>
                  </div>
                )}
              </div>
              <Select label="Currency" id="ecurrency" options={currencyOptions} value={editCurrency} onChange={e => changeCurrency('edit', e.target.value as Currency)} />
              <Input label={`Unit Price (${editCurrency})`} id="eprice" type="number" step="0.01" min="0" inputMode="decimal" value={editProduct.unit_price || 0} onChange={e => setEditProduct({ ...editProduct, unit_price: toNumber(e.target.value) })} />
              <Input label={`Cost Price (${editCurrency})`} id="ecost" type="number" step="0.01" min="0" inputMode="decimal" value={editProduct.cost_price || 0} onChange={e => setEditProduct({ ...editProduct, cost_price: toNumber(e.target.value) })} />
              <Input label="Quantity" id="equantity" type="number" inputMode="numeric" value={editProduct.quantity_in_stock || 0} onChange={e => setEditProduct({ ...editProduct, quantity_in_stock: toNumber(e.target.value) })} />
              <Input label="Reorder Level" id="ereorder" type="number" inputMode="numeric" value={editProduct.reorder_level || 0} onChange={e => setEditProduct({ ...editProduct, reorder_level: toNumber(e.target.value) })} />
              <Input label="Batch Number" id="ebatch" value={editProduct.batch_number || ''} onChange={e => setEditProduct({ ...editProduct, batch_number: e.target.value })} />
              <Input label="Barcode" id="ebarcode" value={editProduct.barcode || ''} onChange={e => setEditProduct({ ...editProduct, barcode: e.target.value || null })} placeholder="Optional barcode" />
            </div>
            {variants.length > 0 && (
              <p className="text-xs text-muted-foreground">
                Variants set below — unit price &amp; quantity above are auto-derived from the first variant and the total.
              </p>
            )}
            {imagesAndVariants('edit')}
            <div className="flex justify-end gap-3">
              <Button variant="ghost" type="button" onClick={() => setShowEditModal(false)}>Cancel</Button>
              <Button type="submit">Save Changes</Button>
            </div>
          </form>
        </Modal>

        {/* Restock Modal */}
        <Modal open={showRestockModal} onClose={() => setShowRestockModal(false)} title="Restock Product" size="md">
          {restockProduct && (
            <form className="space-y-4" onSubmit={handleRestock}>
              <div>
                <p className="font-semibold break-words">{restockProduct.name || 'Untitled product'}</p>
                <p className="text-sm text-muted-foreground">{restockProduct.sku && `SKU: ${restockProduct.sku} · `}Current stock: {toNumber(restockProduct.quantity_in_stock)} units</p>
              </div>
              {restockProduct.variants && restockProduct.variants.length > 0 && (
                <div>
                  <label className="block text-sm font-medium text-foreground mb-2">Restock which colour / size?</label>
                  <div className="space-y-2">
                    {restockProduct.variants.map(v => {
                      const selected = restockVariantId === v.id;
                      const qty = Number(v.quantity) || 0;
                      return (
                        <label
                          key={v.id}
                          className={`flex items-center gap-3 rounded-lg border px-3 py-2 cursor-pointer text-sm transition-colors ${
                            selected ? 'border-primary bg-primary/5' : 'border-border hover:border-primary/40'
                          }`}
                        >
                          <input
                            type="radio"
                            name="restock_variant"
                            checked={selected}
                            onChange={() => setRestockVariantId(v.id)}
                            className="accent-primary"
                          />
                          <span className="flex items-center gap-2 flex-1 font-medium">
                            {v.color && (
                              <span
                                className="w-4 h-4 rounded-full border border-muted inline-block shrink-0"
                                style={{ background: v.color || '#eee' }}
                              />
                            )}
                            <span className="capitalize">{v.color}</span>
                            {v.size && <span className="px-1.5 py-0.5 rounded bg-muted text-xs">Size {v.size}</span>}
                          </span>
                          <span className="text-xs text-muted-foreground">{qty} left</span>
                        </label>
                      );
                    })}
                  </div>
                </div>
              )}
              <Input label="Quantity to add" id="restock_qty" type="number" min={1} inputMode="numeric" value={restockQty} onChange={e => setRestockQty(toNumber(e.target.value))} autoFocus />
              <div className="rounded-lg bg-muted p-3 text-sm">
                {restockProduct.variants && restockProduct.variants.length > 0 && restockVariantId ? (
                  (() => {
                    const target = restockProduct.variants!.find(v => v.id === restockVariantId);
                    const targetQty = target ? Number(target.quantity) || 0 : 0;
                    return (
                      <>
                        <span className="font-bold">{variantLabel(target)}</span> will go from{' '}
                        <span className="font-bold">{targetQty}</span> to{' '}
                        <span className="font-bold">{targetQty + (restockQty || 0)}</span> units.
                      </>
                    );
                  })()
                ) : (
                  <>
                  New stock will be <span className="font-bold">{toNumber(restockProduct.quantity_in_stock) + (restockQty || 0)}</span> units.
                  </>
                )}
              </div>
              <div className="flex justify-end gap-3">
                <Button variant="ghost" type="button" onClick={() => setShowRestockModal(false)}>Cancel</Button>
                <Button type="submit"><PackagePlus className="w-4 h-4 mr-2" /> Add Stock</Button>
              </div>
            </form>
          )}
        </Modal>

        {/* Detail Modal */}
        <Modal open={showDetailModal} onClose={() => setShowDetailModal(false)} title="Product Details" size="md">
          {selectedProduct && (
            <div className="space-y-4">
              <div className="grid grid-cols-2 gap-4 text-sm">
                <div className="col-span-2 sm:col-span-1"><p className="text-muted-foreground">Name</p><p className="font-medium break-words">{selectedProduct.name || <span className="text-muted-foreground italic">Untitled product</span>}</p></div>
                <div><p className="text-muted-foreground">Generic</p><p className="font-medium break-words">{selectedProduct.generic_name || '—'}</p></div>
                <div><p className="text-muted-foreground">SKU</p><p className="font-medium font-mono break-all">{selectedProduct.sku || '—'}</p></div>
                <div><p className="text-muted-foreground">Product Code</p><p className="font-medium font-mono break-all">{selectedProduct.product_code || '—'}</p></div>
                <div><p className="text-muted-foreground">Category</p><Badge variant="info">{selectedProduct.category}</Badge></div>
                <div><p className="text-muted-foreground">Unit Price</p><p className="font-medium">{formatCurrencyPair(selectedProduct.unit_price, selectedProduct.currency, settings.exchangeRate)}</p></div>
                <div><p className="text-muted-foreground">Cost Price</p><p className="font-medium">{formatCurrencyPair(selectedProduct.cost_price, selectedProduct.currency, settings.exchangeRate)}</p></div>
                <div><p className="text-muted-foreground">Stock</p><Badge variant={toNumber(selectedProduct.quantity_in_stock) <= toNumber(selectedProduct.reorder_level) ? 'danger' : 'success'}>{toNumber(selectedProduct.quantity_in_stock)} units</Badge></div>
                <div><p className="text-muted-foreground">Reorder Level</p><p className="font-medium">{toNumber(selectedProduct.reorder_level)}</p></div>
                <div><p className="text-muted-foreground">Batch</p><p className="font-medium font-mono break-all">{selectedProduct.batch_number || '—'}</p></div>
                <div><p className="text-muted-foreground">Manufacturer</p><p className="font-medium break-words">{selectedProduct.manufacturer || '—'}</p></div>
              </div>
              {selectedProduct.variants && selectedProduct.variants.length > 0 && (
                <div>
                  <p className="text-sm font-medium text-foreground mb-2">Variants Available ({selectedProduct.variants.length})</p>
                  <div className="space-y-2">
                    {selectedProduct.variants.map((v) => (
                      <div key={v.id} className="flex items-center gap-3 rounded-lg border border-border bg-muted/30 px-3 py-2 text-sm">
                        {v.image && <ProductImage src={v.image} alt={v.color} width={64} className="w-8 h-8 rounded-md object-cover bg-muted shrink-0" />}
                        <span className="font-medium flex-1">
                          <span className="capitalize">{v.color || '—'}</span>
                          {v.size && <span className="ml-2 px-1.5 py-0.5 rounded bg-muted text-xs">Size {v.size}</span>}
                        </span>
                        <span className="text-muted-foreground">{formatCurrencyPair(v.unit_price, v.currency, settings.exchangeRate)}</span>
                        <span className="text-xs text-muted-foreground">cost {formatCurrencyPair(v.cost_price, v.currency, settings.exchangeRate)}</span>
                        <Badge variant={v.quantity <= 0 ? 'danger' : v.quantity <= selectedProduct.reorder_level ? 'warning' : 'success'}>
                          {v.quantity <= 0 ? 'Out of stock' : `${v.quantity} left`}
                        </Badge>
                      </div>
                    ))}
                  </div>
                </div>
              )}
              <div className="flex justify-end gap-3 pt-2">
                <Button variant="ghost" onClick={() => setShowDetailModal(false)}>Close</Button>
                <Button onClick={() => { setShowDetailModal(false); openEdit(selectedProduct); }}>Edit Product</Button>
              </div>
            </div>
          )}
        </Modal>

        <BarcodeScanner
          isOpen={showScanner}
          onClose={() => setShowScanner(false)}
          onScan={(barcode) => setSearch(barcode)}
        />
      </div>
    </AppShell>
    </AuthGuard>
  );
}
