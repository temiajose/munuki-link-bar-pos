'use client';

import { useEffect, useRef } from 'react';

const ALL_TABLES =
  'suppliers,products,customers,sales,sale_items,purchases,purchase_items,expenses,staff,payroll,budgets,auditLogs,settings';

export function useRemoteRefresh(tables: readonly string[] | 'any', reload: () => void | Promise<void>) {
  const reloadRef = useRef(reload);
  reloadRef.current = reload;
  const key = tables === 'any' ? ALL_TABLES : tables.slice().sort().join(',');

  useEffect(() => {
    const handler = (e: Event) => {
      const detail = (e as CustomEvent<{ tables: string[] }>).detail;
      if (!detail || !Array.isArray(detail.tables)) return;
      const interested = key === ALL_TABLES ? true : detail.tables.some((t) => key.split(',').includes(t));
      if (interested) {
        void reloadRef.current();
      }
    };
    window.addEventListener('pos-data-changed', handler);
    return () => window.removeEventListener('pos-data-changed', handler);
  }, [key]);
}