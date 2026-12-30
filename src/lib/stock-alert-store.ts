'use client';

import { create } from 'zustand';
import { db } from '@/lib/db';
import { getActiveBranch } from '@/lib/auth';
import { normalizeBranch } from '@/lib/branches';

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
      const branch = normalizeBranch(getActiveBranch());
      const products = await db.products.where('branch').equals(branch).toArray();
      const active = products.filter((p) => p.is_active);
      const outCount = active.filter((p) => p.quantity_in_stock <= 0).length;
      const lowCount = active.filter(
        (p) => p.quantity_in_stock > 0 && p.quantity_in_stock <= p.reorder_level
      ).length;
      set({ count: outCount + lowCount, outCount, lowCount });
    } catch {
      // IndexedDB not available yet — sidebar will retry on the next event.
    }
  },
}));