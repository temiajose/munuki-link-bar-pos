'use client';

import { supabase } from '@/lib/supabase';
import { useSettingsStore, SETTINGS_KEY, SETTINGS_SYNC_FIELDS as SYNC_FIELDS, settingsValue, type StoreSettings } from '@/lib/settings-store';
import { useAuthStore } from '@/lib/auth';

const LAST_SYNC_LS = 'gp-settings-last-synced-at';

function getLastSyncedAt(): number {
  if (typeof window === 'undefined') return 0;
  const raw = window.localStorage.getItem(LAST_SYNC_LS);
  const n = raw ? Number(raw) : 0;
  return Number.isFinite(n) ? n : 0;
}

function setLastSyncedAt(ts: number) {
  if (typeof window === 'undefined') return;
  window.localStorage.setItem(LAST_SYNC_LS, String(ts));
}

/** Changed on this device while the server could not be reached. */
export function settingsUnsent(): boolean {
  const role = useAuthStore.getState().user?.role;
  return (role === 'owner' || role === 'manager') && (useSettingsStore.getState().updatedAt || 0) > getLastSyncedAt();
}

export async function syncSettings(): Promise<string | null> {
  try {
    const isAdmin = useAuthStore.getState().user?.role === 'owner' || useAuthStore.getState().user?.role === 'manager';
    const settings = useSettingsStore.getState();
    const localUpdatedAt = settings.updatedAt || 0;
    let lastSynced = getLastSyncedAt();

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const client = supabase as any;

    if (isAdmin && localUpdatedAt > lastSynced) {
      const { error } = await client
        .from('settings')
        .upsert(
          {
            key: SETTINGS_KEY,
            value: settingsValue(settings),
            updated_at: new Date(localUpdatedAt).toISOString(),
          },
          { onConflict: 'key' }
        );
      if (error) throw error;
      setLastSyncedAt(localUpdatedAt);
      lastSynced = localUpdatedAt;
    }

    const { data, error } = await client
      .from('settings')
      .select('value, updated_at')
      .eq('key', SETTINGS_KEY)
      .maybeSingle();
    if (error) throw error;

    if (data) {
      const remoteTs = new Date(data.updated_at).getTime();
      // Compare against the local settings version (not the lastSynced marker)
      // so devices with a stuck marker or clock skew still receive updates.
      const latestLocal = useSettingsStore.getState().updatedAt || 0;
      if (remoteTs > latestLocal) {
        const remote = (data.value || {}) as Record<string, unknown>;
        const patch: Partial<StoreSettings> = {};
        for (const field of SYNC_FIELDS) {
          const val = remote[field];
          if (val !== undefined) {
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            (patch as any)[field] = val as any;
          }
        }
        useSettingsStore.setState({ ...patch, updatedAt: remoteTs });
        setLastSyncedAt(remoteTs);
      }
    }

    return null;
  } catch (e) {
    return e instanceof Error ? e.message : String(e);
  }
}