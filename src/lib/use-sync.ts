'use client';
import { useEffect, useState, useCallback } from 'react';
import { flushOutbox, getAllProducts, getOpenTabs, getAllExpenses } from '@/lib/offline-db';

export function useSync() {
  const [syncing, setSyncing] = useState(false);
  const [lastSyncError, setLastSyncError] = useState<string | null>(null);

  const syncNow = useCallback(async () => {
    setSyncing(true);
    setLastSyncError(null);
    try {
      const flushed = await flushOutbox();
      // Pre-cache key data for offline use
      await Promise.allSettled([getAllProducts(), getOpenTabs(), getAllExpenses()]);
      return { online: typeof navigator === 'undefined' ? true : navigator.onLine, error: null as string | null, flushed };
    } catch (e: any) {
      const msg = e?.message || 'Sync failed';
      setLastSyncError(msg);
      return { online: false, error: msg, flushed: 0 };
    } finally {
      setSyncing(false);
    }
  }, []);

  useEffect(() => {
    void syncNow();
    const onOnline = () => { void syncNow(); };
    window.addEventListener('online', onOnline);
    const t = setInterval(() => { void syncNow(); }, 15000);
    return () => { window.removeEventListener('online', onOnline); clearInterval(t); };
  }, [syncNow]);

  return { syncing, syncNow, lastSyncError, refreshCount: syncNow };
}
