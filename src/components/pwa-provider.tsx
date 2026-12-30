'use client';

import { useEffect } from "react";

export function PWAProvider({ children }: { children: React.ReactNode }) {
  useEffect(() => {
    if (!('serviceWorker' in navigator)) return;
    // Online-only: remove any previously installed service worker and its caches.
    navigator.serviceWorker.getRegistrations().then((regs) => {
      regs.forEach((reg) => { void reg.unregister(); });
    }).catch(() => {});
    if ('caches' in window) {
      caches.keys().then((keys) => Promise.all(keys.map((k) => caches.delete(k)))).catch(() => {});
    }
  }, []);

  return <>{children}</>;
}
