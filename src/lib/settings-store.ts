import { create } from 'zustand';
import { persist, createJSONStorage } from 'zustand/middleware';
import { createIdbStorage } from '@/lib/idb-storage';
import { shopNow } from '@/lib/clock';
import { logSettingsChange } from '@/lib/audit';
import { isUnreachableWrite, upsertOn } from '@/lib/server-write';

export interface RoleConfig {
  id: string;
  name: string;
  color: string;
}

export interface StoreSettings {
  storeName: string;
  /** Full legal trading name, printed on receipts and payment instructions. */
  legalName: string;
  address: string;
  phone: string;
  secondaryPhone: string;
  email: string;
  licenseNumber: string;
  /** Bank customers transfer online-order payments to. */
  bankName: string;
  bankAccountName: string;
  bankAccountNumber: string;
  /** WhatsApp number customers send their payment receipt to. */
  whatsappNumber: string;
  logoBase64: string | null;
  tagline: string;
  currency: 'SSP' | 'USD' | 'both';
  exchangeRate: number;
  categories: string[];
  roles: RoleConfig[];
  tables: string[];
  updatedAt: number;
}

interface SettingsStore extends StoreSettings {
  updateSettings: (settings: Partial<StoreSettings>) => Promise<void>;
  setLogo: (base64: string) => Promise<void>;
  clearLogo: () => Promise<void>;
  addCategory: (name: string) => Promise<void>;
  removeCategory: (name: string) => Promise<void>;
  addRole: (role: RoleConfig) => Promise<void>;
  updateRole: (id: string, patch: Partial<RoleConfig>) => Promise<void>;
  removeRole: (id: string) => Promise<void>;
}

export type SyncableSettings = Omit<StoreSettings, 'updatedAt'>;

export const SETTINGS_KEY = 'app-settings';

/** Fields mirrored to the `settings` table in Supabase. */
export const SETTINGS_SYNC_FIELDS: (keyof SyncableSettings)[] = [
  'storeName',
  'legalName',
  'address',
  'phone',
  'secondaryPhone',
  'email',
  'licenseNumber',
  'bankName',
  'bankAccountName',
  'bankAccountNumber',
  'whatsappNumber',
  'tagline',
  'currency',
  'exchangeRate',
  'categories',
  'roles',
  'logoBase64',
  'tables',
];

export function settingsValue(s: StoreSettings): Record<string, unknown> {
  const value: Record<string, unknown> = {};
  for (const field of SETTINGS_SYNC_FIELDS) value[field] = s[field];
  return value;
}

/**
 * A refused change is not applied here either. One that could not be sent is,
 * and goes up when the internet is back.
 */
async function saveSettingsToServer(next: StoreSettings): Promise<void> {
  try {
  await upsertOn('settings', {
    key: SETTINGS_KEY,
    value: settingsValue(next),
    updated_at: new Date(next.updatedAt).toISOString(),
  }, 'key');
  } catch (e) {
    // Kept here and sent by the background sync, which sees it is newer.
    if (!isUnreachableWrite(e)) throw e;
  }
}

/** Always later than the last one, even if that was saved by a till whose clock ran ahead. */
const nextVersion = (previous: number) => Math.max(shopNow().getTime(), (previous || 0) + 1);

const defaultCategories = [
  'beer',
  'spirits',
  'wine',
  'soft_drinks',
  'water_juice',
  'snacks',
];

const LEGACY_CATEGORY_MAP: Record<string, string | null> = {
  clothing: 'snacks',
  bags: 'soft_drinks',
  jewellery: 'spirits',
  accessories: 'snacks',
  shoes: 'snacks',
  hand_bags: 'soft_drinks',
  clothes: 'snacks',
  other: null,
};

function normalizeCategories(categories: string[]): string[] {
  const out: string[] = [];
  for (const c of categories) {
    const mapped = LEGACY_CATEGORY_MAP[c] ?? c;
    if (mapped && !out.includes(mapped)) out.push(mapped);
  }
  return out;
}

const defaultRoles: RoleConfig[] = [
  { id: 'owner', name: 'Owner', color: 'info' },
  { id: 'manager', name: 'Manager', color: 'success' },
  { id: 'cashier', name: 'Cashier', color: 'info' },
  { id: 'attendant', name: 'Attendant', color: 'warning' },
];

const defaultTables = Array.from({ length: 30 }, (_, i) => `Table ${i + 1}`);

const defaultSettings: StoreSettings = {
  storeName: 'Munuki link Bar',
  legalName: 'Munuki link Bar',
  address: 'Munuki, Juba, South Sudan',
  phone: '',
  secondaryPhone: '',
  email: '',
  licenseNumber: '',
  bankName: '',
  bankAccountName: 'Munuki link Bar',
  bankAccountNumber: '',
  whatsappNumber: '',
  logoBase64: null,
  tagline: '',
  currency: 'both',
  exchangeRate: 2000,
  categories: defaultCategories,
  roles: defaultRoles,
  tables: defaultTables,
  updatedAt: 0,
};

export const useSettingsStore = create<SettingsStore>()(
  persist(
    (set, get) => ({
      ...defaultSettings,
      updateSettings: async (settings) => {
        const state = get();
        const changed = Object.fromEntries(
          Object.entries(settings).filter(([k, v]) => JSON.stringify(v) !== JSON.stringify((state as unknown as Record<string, unknown>)[k]))
        );
        const updatedAt = nextVersion(state.updatedAt);
        await saveSettingsToServer({ ...state, ...settings, updatedAt });
        if (Object.keys(changed).length > 0) {
          const oldSnapshot = Object.fromEntries(Object.keys(changed).map((k) => [k, (state as unknown as Record<string, unknown>)[k]]));
          logSettingsChange(oldSnapshot, changed);
        }
        set({ ...settings, updatedAt });
      },
      setLogo: async (base64) => {
        const state = get();
        const updatedAt = nextVersion(state.updatedAt);
        await saveSettingsToServer({ ...state, logoBase64: base64, updatedAt });
        logSettingsChange({ logoBase64: state.logoBase64 }, { logoBase64: base64 });
        set({ logoBase64: base64, updatedAt });
      },
      clearLogo: async () => {
        const state = get();
        const updatedAt = nextVersion(state.updatedAt);
        await saveSettingsToServer({ ...state, logoBase64: null, updatedAt });
        logSettingsChange({ logoBase64: state.logoBase64 }, { logoBase64: null });
        set({ logoBase64: null, updatedAt });
      },
      addCategory: async (name) => {
        const state = get();
        const slug = name.toLowerCase().trim();
        if (!slug || state.categories.includes(slug)) return;
        const categories = [...state.categories, slug];
        const updatedAt = nextVersion(state.updatedAt);
        await saveSettingsToServer({ ...state, categories, updatedAt });
        set({ categories, updatedAt });
      },
      removeCategory: async (name) => {
        const state = get();
        const categories = state.categories.filter((c) => c !== name);
        const updatedAt = nextVersion(state.updatedAt);
        await saveSettingsToServer({ ...state, categories, updatedAt });
        set({ categories, updatedAt });
      },
      addRole: async (role) => {
        const state = get();
        if (state.roles.some((r) => r.id === role.id)) return;
        const roles = [...state.roles, role];
        const updatedAt = nextVersion(state.updatedAt);
        await saveSettingsToServer({ ...state, roles, updatedAt });
        logSettingsChange({ roles: state.roles }, { roles });
        set({ roles, updatedAt });
      },
      updateRole: async (id, patch) => {
        const state = get();
        const roles = state.roles.map((r) => (r.id === id ? { ...r, ...patch } : r));
        const updatedAt = nextVersion(state.updatedAt);
        await saveSettingsToServer({ ...state, roles, updatedAt });
        logSettingsChange({ roles: state.roles }, { roles });
        set({ roles, updatedAt });
      },
      removeRole: async (id) => {
        const state = get();
        const roles = state.roles.filter((r) => r.id !== id);
        const updatedAt = nextVersion(state.updatedAt);
        await saveSettingsToServer({ ...state, roles, updatedAt });
        logSettingsChange({ roles: state.roles }, { roles });
        set({ roles, updatedAt });
      },
    }),
    {
      name: 'munuki-link-bar-pos-settings',
      storage: createJSONStorage(() => createIdbStorage()),
      merge: (persisted, current) => {
        const merged = { ...current, ...(persisted as Partial<StoreSettings>) };
        merged.categories = normalizeCategories(merged.categories || defaultCategories);
        merged.roles = (merged.roles || []).map((r) => {
          if (r.id === 'admin') return { ...r, id: 'owner', name: r.name === 'Admin' ? 'Owner' : r.name };
          if (r.id === 'general_manager' || r.id === 'store_manager') return { ...r, id: 'manager', name: r.name === 'General Manager' || r.name === 'Store Manager' ? 'Manager' : r.name };
          if (r.id === 'pharmacist') return { ...r, id: 'attendant', name: 'Attendant' };
          return r;
        });
        return merged;
      },
    }
  )
);
