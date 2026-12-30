'use client';

import { create } from 'zustand';
import { getAllProducts } from '@/lib/offline-db';

interface StockAlertState {
  count: number;
  outCount: number;
  lowCount: number;
  refresh: () => Promise<void>;
}

export const useStockAlertStore = create<StockAlertState>((set) => ({
  count: 0,
  outCount: 0,
  lowCount: 0,
  refresh: async () => {
    try {
      const products = await getAllProducts();
      const active = products.filter((p) => p.is_active !== false);
      const outCount = active.filter((p) => Number(p.quantity_in_stock || 0) <= 0).length;
      const lowCount = active.filter(
        (p) => Number(p.quantity_in_stock || 0) > 0 && Number(p.quantity_in_stock || 0) <= Number(p.reorder_level || 0)
      ).length;
      set({ count: outCount + lowCount, outCount, lowCount });
    } catch {
      // ignore
    }
  },
}));
