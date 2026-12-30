'use client';

import { useState, useEffect, useCallback, useRef } from 'react';
import { runSync, checkConnection, type SyncResult } from '@/lib/sync-engine';
import { subscribeRealtime } from '@/lib/realtime';
import { useAppStore } from '@/lib/store';

let inFlight: Promise<SyncResult | null> | null = null;
let instances = 0;
let driverActive = false;

export function useSync() {
  const [syncing, setSyncing] = useState(false);
  const [lastSyncError, setLastSyncError] = useState<string | null>(null);
  const { setIsOnline, setPendingSync } = useAppStore();
  const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const refreshCount = useCallback(async () => {
    // Online-only: no outbox queue to count.
    setPendingSync(0);
  }, [setPendingSync]);

  const syncNow = useCallback(async (): Promise<SyncResult | null> => {
    if (inFlight) return inFlight;
    setSyncing(true);
    inFlight = (async () => {
      try {
        const online = await checkConnection();
        setIsOnline(online);
        if (online) {
          const result = await runSync();
          setLastSyncError(result.error);
          if (result.pulled > 0) {
            if (typeof window !== 'undefined') {
              window.dispatchEvent(new CustomEvent('pos-data-changed', {
                detail: {
                  tables: ['sales', 'sale_items', 'products', 'expenses', 'staff', 'payroll', 'budgets', 'purchases', 'purchase_items', 'customers', 'suppliers', 'settings', 'auditLogs'],
                },
              }));
            }
          }
          return result;
        }
        setLastSyncError('No internet connection.');
        return { pushed: 0, pulled: 0, error: 'No internet connection.', online: false, failures: [] } as SyncResult;
      } finally {
        inFlight = null;
        setSyncing(false);
        await refreshCount();
      }
    })();
    return inFlight;
  }, [setIsOnline, refreshCount]);

  useEffect(() => {
    instances += 1;
    const isDriver = !driverActive && instances === 1;
    if (isDriver) driverActive = true;

    let cancelled = false;

    if (isDriver) {
      const initial = async () => {
        if (!cancelled) await refreshCount();
        if (!cancelled) await syncNow();
        if (!cancelled) void subscribeRealtime();
      };
      initial();
    } else {
      refreshCount();
    }

    const onMutation = () => {
      refreshCount();
      // Writes go to the server immediately now; just refresh the view.
      if (debounceRef.current) clearTimeout(debounceRef.current);
      debounceRef.current = setTimeout(() => { syncNow(); }, 1500);
    };

    const onOnline = () => { syncNow(); };
    const onOffline = () => { setIsOnline(false); };

    const onFocus = () => { void syncNow(); };
    const onVisible = () => { if (document.visibilityState === 'visible') void syncNow(); };

    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    window.addEventListener('mutation-queued', onMutation);
    window.addEventListener('visibilitychange', onVisible);
    window.addEventListener('focus', onFocus);

    const interval = isDriver ? setInterval(() => { syncNow(); }, 30000) : null;

    return () => {
      cancelled = true;
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
      window.removeEventListener('mutation-queued', onMutation);
      window.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('focus', onFocus);
      if (interval) clearInterval(interval);
      if (debounceRef.current) clearTimeout(debounceRef.current);
      if (isDriver) driverActive = false;
      instances -= 1;
    };
  }, [syncNow, refreshCount, setIsOnline]);

  return { pendingCount: 0, failedCount: 0, syncing, syncNow, refreshCount, lastSyncError };
}
