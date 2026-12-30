import type { Product, ProductVariant } from '@/types/database';

type RawVariant = Partial<ProductVariant> & {
  id?: string;
  color?: string;
  size?: string | null;
  currency?: string;
  unit_price?: number | string;
  cost_price?: number | string;
  quantity?: number | string;
  image?: string | null;
};

function num(value: unknown, fallback: number): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
}

function text(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

/**
 * Variants live inside products.variants JSONB, so rows written before sizes
 * existed have no `size` and no `cost_price`. Normalize them to the full shape
 * and fall back to the product-level cost so per-variant profit stays correct.
 */
export function normalizeVariant(raw: RawVariant, fallbackCost: number, fallbackCurrency: 'SSP' | 'USD' = 'SSP'): ProductVariant {
  return {
    id: text(raw.id) || `v-${Math.random().toString(36).slice(2, 10)}`,
    color: text(raw.color),
    size: text(raw.size) || null,
    currency: raw.currency === 'USD' ? 'USD' : raw.currency === 'SSP' ? 'SSP' : fallbackCurrency,
    unit_price: num(raw.unit_price, 0),
    cost_price: num(raw.cost_price, fallbackCost),
    quantity: num(raw.quantity, 0),
    image: text(raw.image) || null,
  };
}

export function normalizeProductVariants(product: Product): ProductVariant[] {
  if (!Array.isArray(product.variants)) return [];
  const fallbackCost = num(product.cost_price, 0);
  const fallbackCurrency = product.currency === 'USD' ? 'USD' : 'SSP';
  return product.variants.map((raw) => normalizeVariant(raw, fallbackCost, fallbackCurrency));
}

export function normalizeProduct(product: Product): Product {
  if (!Array.isArray(product.variants)) return product;
  return { ...product, variants: normalizeProductVariants(product) };
}

/** "Black / M" — skips whichever half is empty so colour-only and size-only rows both read well. */
export function variantLabel(variant: { color?: string | null; size?: string | null } | null | undefined): string {
  if (!variant) return '';
  return [text(variant.color), text(variant.size)].filter(Boolean).join(' / ');
}

export function variantCost(
  product: Pick<Product, 'cost_price' | 'variants'> | undefined,
  variantId: string | null | undefined,
): number {
  if (!product) return 0;
  if (variantId && Array.isArray(product.variants)) {
    const match = product.variants.find((v) => v.id === variantId);
    if (match) return num((match as RawVariant).cost_price, num(product.cost_price, 0));
  }
  return num(product.cost_price, 0);
}
