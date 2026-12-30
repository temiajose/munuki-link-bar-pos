'use client';

import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import { logLogin, logLogout } from '@/lib/audit';
import { DEFAULT_BRANCH, normalizeBranch, type BranchId } from '@/lib/branches';

export interface AuthUser {
  id: string;
  /**
   * The `staff.id` UUID. This — not `id` — is what belongs in `sales.user_id`,
   * `expenses.user_id` and `audit_logs.staff_id`, because those are UUID
   * columns that reference `staff(id)`. `id` is the local sign-in row key
   * (`auth-<uuid>`) and is not a valid UUID, so pushing it to Supabase fails
   * with `22P02 invalid input syntax for type uuid` and the row never syncs.
   */
  staff_id: string;
  first_name: string;
  last_name: string;
  role: string;
  pin: string;
  /** Branch assignment for this staff member: a branch id, or both = every branch. */
  branch?: BranchId | 'both';
}

/**
 * The sign-in row id is `auth-<staff uuid>`, so the real staff UUID can always
 * be recovered from a session persisted by an older build. Anything that is not
 * a UUID cannot be written to a UUID column, so it is dropped rather than sent.
 */
export function staffIdFromSession(id?: string | null): string {
  if (!id) return '';
  const stripped = id.startsWith('auth-') ? id.slice('auth-'.length) : id;
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(stripped) ? stripped : '';
}

interface AuthState {
  user: AuthUser | null;
  isAuthenticated: boolean;
  hasHydrated: boolean;
  /** The branch the current session is operating in. */
  activeBranch: BranchId;
  /** Admin-selected dashboard view branch; 'all' shows combined summary. */
  dashboardBranch: BranchId | 'all';
  login: (user: AuthUser, branch: BranchId) => void;
  logout: () => void;
  setActiveBranch: (branch: BranchId) => void;
  setDashboardBranch: (branch: BranchId | 'all') => void;
  setHasHydrated: (value: boolean) => void;
}

export const useAuthStore = create<AuthState>()(
  persist(
    (set) => ({
      user: null,
      isAuthenticated: false,
      hasHydrated: false,
      activeBranch: DEFAULT_BRANCH,
      dashboardBranch: DEFAULT_BRANCH,
      login: (user, branch) => {
        logLogin(user.first_name, user.last_name, user.role);
        set({ user, isAuthenticated: true, activeBranch: normalizeBranch(branch), dashboardBranch: normalizeBranch(branch) });
      },
      logout: () => {
        const current = useAuthStore.getState().user;
        if (current) logLogout(current.first_name, current.last_name, current.role);
        set({ user: null, isAuthenticated: false });
      },
      setActiveBranch: (branch) => set({ activeBranch: normalizeBranch(branch) }),
      setDashboardBranch: (branch) => set({ dashboardBranch: branch === 'all' ? 'all' : normalizeBranch(branch) }),
      setHasHydrated: (value) => set({ hasHydrated: value }),
    }),
    {
      name: 'munuki-link-bar-pos-auth',
      // Only the session fields are persisted, never the hydration flag.
      partialize: (state) => ({
        user: state.user,
        isAuthenticated: state.isAuthenticated,
        activeBranch: state.activeBranch,
        dashboardBranch: state.dashboardBranch,
      }),
      // Sessions persisted before `staff_id` existed only carry the local
      // `auth-<uuid>` key, so recover the staff UUID on rehydrate. Without this
      // an already-signed-in device keeps writing a non-UUID into `sales.user_id`
      // and its writes would use an invalid user id.
      merge: (persisted, current) => {
        const state = { ...current, ...(persisted as Partial<AuthState>) };
        if (state.user) {
          state.user = { ...state.user, staff_id: state.user.staff_id || staffIdFromSession(state.user.id) };
        }
        state.activeBranch = normalizeBranch(state.activeBranch);
        state.dashboardBranch = state.dashboardBranch === 'all' ? 'all' : normalizeBranch(state.dashboardBranch);
        return state;
      },
      onRehydrateStorage: () => (state) => {
        state?.setHasHydrated(true);
      },
    }
  )
);

export function getActiveBranch(): BranchId {
  return normalizeBranch(useAuthStore.getState().activeBranch);
}