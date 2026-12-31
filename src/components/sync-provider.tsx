'use client';

import { useEffect } from 'react';
import { syncOnce } from '@/lib/use-sync';
import { useAuthStore } from '@/lib/auth';

const EVERY_MS = 10_000;

/** The one place that keeps this device in step with the server. */
export function SyncProvider() {
  const signedIn = useAuthStore((s) => s.isAuthenticated);
  useEffect(() => {
    if (!signedIn) return;
    const tick = () => { if (document.visibilityState === 'visible') void syncOnce(); };
    tick();
    // Browsers may clear a site's storage when a device runs low. Unsent sales live there.
    void navigator.storage?.persist?.().catch(() => false);
    // Fetched ahead so Excel exports work with no internet.
    const warm = setTimeout(() => void import('exceljs').catch(() => undefined), 4000);
    const timer = setInterval(tick, EVERY_MS);
    window.addEventListener('online', tick);
    document.addEventListener('visibilitychange', tick);
    return () => {
      clearInterval(timer);
      clearTimeout(warm);
      window.removeEventListener('online', tick);
      document.removeEventListener('visibilitychange', tick);
    };
  }, [signedIn]);
  return null;
}
