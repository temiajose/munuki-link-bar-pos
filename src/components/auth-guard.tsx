'use client';

import { useAuthStore } from '@/lib/auth';
import { useRouter, usePathname } from 'next/navigation';
import { useEffect } from 'react';

const roleHome: Record<string, string> = {
  attendant: '/pos',
  cashier: '/pos',
  manager: '/dashboard',
  owner: '/dashboard',
};

/**
 * Pages an attendant is allowed to keep open. Everything else bounces them back
 * to the till. End-of-day close is on the list so the attendant on shift can
 * close the drawer without waiting for a manager.
 */
const ATTENDANT_PATHS = ['/pos', '/expenses', '/daily-close'];

const IDLE_MS = 1 * 60 * 1000;

export function AuthGuard({ children, allowedRoles }: { children: React.ReactNode; allowedRoles?: string[] }) {
  const { isAuthenticated, user, hasHydrated, logout } = useAuthStore();
  const router = useRouter();
  const pathname = usePathname();

  useEffect(() => {
    if (!hasHydrated || !isAuthenticated) return;
    let timer: ReturnType<typeof setTimeout>;
    const reset = () => {
      clearTimeout(timer);
      timer = setTimeout(() => {
        if (typeof navigator !== 'undefined' && !navigator.onLine) { reset(); return; }
        logout();
        router.replace('/');
      }, IDLE_MS);
    };
    const events = ['mousemove', 'mousedown', 'keydown', 'touchstart', 'scroll', 'click'];
    events.forEach((ev) => window.addEventListener(ev, reset, { passive: true }));
    reset();
    return () => {
      clearTimeout(timer);
      events.forEach((ev) => window.removeEventListener(ev, reset));
    };
  }, [hasHydrated, isAuthenticated, logout, router]);

  useEffect(() => {
    if (!hasHydrated) return;
    if (!isAuthenticated) {
      router.replace('/');
      return;
    }
    if (allowedRoles && user && !allowedRoles.includes(user.role)) {
      router.replace(roleHome[user.role] || '/dashboard');
      return;
    }
    if (user && (user.role === 'attendant' || user.role === 'cashier') && !ATTENDANT_PATHS.includes(pathname)) {
      router.replace('/pos');
    }
  }, [hasHydrated, isAuthenticated, user, router, allowedRoles, pathname]);

  if (!hasHydrated) return null;
  if (!isAuthenticated) return null;
  if (allowedRoles && user && !allowedRoles.includes(user.role)) return null;
  if (user && (user.role === 'attendant' || user.role === 'cashier') && !ATTENDANT_PATHS.includes(pathname)) return null;

  return <>{children}</>;
}