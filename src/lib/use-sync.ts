'use client';
import { useCallback, useState, useSyncExternalStore } from 'react';
import { callApi } from '@/lib/supabase';
import { emitChange, flushOutbox, getSyncState, noteAnswer, onSyncState, setNeedsLogin } from '@/lib/offline-db';
import { settingsUnsent, syncSettings } from '@/lib/settings-sync';
import { useAuthStore } from '@/lib/auth';

let seen: Record<string, string> | null = null;

/**
 * Sends what is waiting, then asks the server which tables moved since last
 * time and has only those pages reload. One caller polls (SyncProvider); every
 * screen that used this hook used to run its own 15-second loop.
 */
export async function syncOnce(): Promise<string | null> {
  if (!useAuthStore.getState().isAuthenticated) return null;
  await flushOutbox();
  const { data, error, status } = await callApi('/api/pulse');
  noteAnswer(status);
  if (error) return status === 401 ? 'Sign in again to upload saved entries.' : error.message;
  // Staff who changed over while offline: the server still has the last one.
  setNeedsLogin(data.staff_id !== useAuthStore.getState().user?.staff_id);
  const before = seen;
  seen = data.tables as Record<string, string>;
  const moved = before ? Object.keys(seen).filter((t) => seen![t] !== before[t]) : [];
  if (!before || moved.includes('settings') || settingsUnsent()) await syncSettings();
  // Lines and stock movements follow their sale.
  if (moved.length) emitChange(moved.includes('sales') ? [...moved, 'sale_items'] : moved);
  return null;
}

const serverState = getSyncState();

export function useSync() {
  const state = useSyncExternalStore(onSyncState, getSyncState, () => serverState);
  const [syncing, setSyncing] = useState(false);
  const [lastSyncError, setLastSyncError] = useState<string | null>(null);

  const syncNow = useCallback(async () => {
    setSyncing(true);
    const error = await syncOnce();
    if (!error) emitChange(['products', 'sales', 'sale_items', 'expenses', 'settings']);
    setLastSyncError(error);
    setSyncing(false);
    return { online: getSyncState().online, error };
  }, []);

  return { ...state, syncing, syncNow, lastSyncError, refreshCount: flushOutbox };
}
