'use client';

import { usePathname, useRouter } from 'next/navigation';
import Link from 'next/link';
import { useAppStore } from '@/lib/store';
import { useAuthStore } from '@/lib/auth';
import { branchLabel } from '@/lib/branches';
import { cn } from '@/lib/utils';
import {
  LayoutDashboard, Package, ShoppingCart, CreditCard,
  Users, BarChart3, Settings, X, LogOut, ScanLine, FileText, Receipt, BookUser
} from 'lucide-react';

import { useSettingsStore } from '@/lib/settings-store';
import { useStockAlertStore } from '@/lib/stock-alert-store';
import { useEffect } from 'react';

interface NavItem {
  href: string;
  label: string;
  icon: typeof LayoutDashboard;
  roles: string[];
}

const ALL_ROLES = ['owner', 'manager', 'attendant', 'cashier'];
const MANAGEMENT_ROLES = ['owner', 'manager'];

const navItems: NavItem[] = [
  { href: '/dashboard', label: 'Dashboard', icon: LayoutDashboard, roles: MANAGEMENT_ROLES },
  { href: '/pos', label: 'POS', icon: ScanLine, roles: ALL_ROLES },
  { href: '/inventory', label: 'Inventory', icon: Package, roles: MANAGEMENT_ROLES },
  { href: '/sales', label: 'Sales', icon: ShoppingCart, roles: MANAGEMENT_ROLES },
  { href: '/credit', label: 'Credit Book', icon: BookUser, roles: MANAGEMENT_ROLES },
  { href: '/expenses', label: 'Expenses', icon: CreditCard, roles: ALL_ROLES },
  { href: '/hr', label: 'HR & Payroll', icon: Users, roles: MANAGEMENT_ROLES },
  { href: '/reports', label: 'Reports', icon: BarChart3, roles: MANAGEMENT_ROLES },
  { href: '/daily-close', label: 'Daily Close', icon: Receipt, roles: ALL_ROLES },
  { href: '/settings', label: 'Settings', icon: Settings, roles: ['owner'] },
  { href: '/audit-log', label: 'Audit Log', icon: FileText, roles: ['owner'] },
];

const roleBadge: Record<string, string> = {
  owner: 'bg-amber-100 text-amber-800',
  manager: 'bg-emerald-100 text-emerald-700',
  attendant: 'bg-yellow-100 text-yellow-700',
  cashier: 'bg-blue-100 text-blue-700',
};

const roleLabel: Record<string, string> = {
  owner: 'Owner',
  manager: 'Manager',
  attendant: 'Attendant',
  cashier: 'Cashier',
};

export function Sidebar() {
  const pathname = usePathname();
  const router = useRouter();
  const { sidebarOpen, toggleSidebar } = useAppStore();
  const { user, logout, activeBranch, setActiveBranch } = useAuthStore();
  const isOwner = user?.role === 'owner';
  const settings = useSettingsStore();
  const { count: stockAlertCount, refresh: refreshStockAlerts } = useStockAlertStore();

  useEffect(() => {
    refreshStockAlerts();
    const onData = () => refreshStockAlerts();
    window.addEventListener('pos-data-changed', onData);
    window.addEventListener('mutation-queued', onData);
    window.addEventListener('storage', onData);
    const onVisible = () => {
      if (document.visibilityState === 'visible') refreshStockAlerts();
    };
    document.addEventListener('visibilitychange', onVisible);
    const interval = setInterval(onData, 60000);
    return () => {
      window.removeEventListener('pos-data-changed', onData);
      window.removeEventListener('mutation-queued', onData);
      window.removeEventListener('storage', onData);
      document.removeEventListener('visibilitychange', onVisible);
      clearInterval(interval);
    };
  }, [refreshStockAlerts]);

  const visibleItems = user ? navItems.filter(item => item.roles.includes(user.role)) : [];

  const handleLogout = () => {
    logout();
    router.push('/');
  };

  return (
    <>
      {sidebarOpen && (
        <div
          className="fixed inset-0 bg-black/40 z-40 lg:hidden"
          onClick={toggleSidebar}
        />
      )}

      <aside
        className={cn(
          'fixed top-0 left-0 z-50 h-full w-64 bg-sidebar text-sidebar-foreground flex flex-col transition-transform duration-300 ease-in-out',
          'lg:translate-x-0',
          sidebarOpen ? 'translate-x-0' : '-translate-x-full'
        )}
      >
        <div className="flex items-center gap-3 px-5 h-16 border-b border-[#eadcc4]">
          <div className="w-9 h-9 rounded-lg bg-[#2f6fd6] flex items-center justify-center text-white font-bold text-sm">
            ML
          </div>
          <div className="flex-1">
            <h1 className="font-bold text-sm leading-tight text-[#3a2415]">{settings.storeName || 'Munuki link Bar'}</h1>
            <p className="text-[10px] text-[#9a7b5a]">{branchLabel(activeBranch)}</p>
          </div>
          <button onClick={toggleSidebar} className="lg:hidden">
            <X className="w-5 h-5" />
          </button>
        </div>

        <nav className="flex-1 overflow-y-auto py-4 px-3 space-y-1">
          {visibleItems.map((item) => {
            const isActive = pathname === item.href;
            return (
              <Link
                key={item.href}
                href={item.href}
                onClick={() => window.innerWidth < 1024 && toggleSidebar()}
                className={cn(
                  'flex items-center gap-3 px-3 py-2.5 rounded-lg text-sm font-medium transition-colors',
                  isActive
                    ? 'bg-accent text-white shadow-sm'
                    : 'text-[#8a6a4a] hover:bg-[#f4e7d2] hover:text-[#3a2415]'
                )}
              >
                <item.icon className="w-5 h-5 shrink-0" />
                <span className="flex-1">{item.label}</span>
                {item.href === '/inventory' && stockAlertCount > 0 && (
                  <span
                    className="inline-flex h-5 min-w-[1.25rem] items-center justify-center rounded-full bg-red-600 text-white text-[11px] font-bold px-1.5"
                    title={`${stockAlertCount} item(s) need attention`}
                  >
                    {stockAlertCount}
                  </span>
                )}
              </Link>
            );
          })}
        </nav>

        <div className="px-3 py-3 border-t border-[#eadcc4]">
          {user && (
            <div className="flex items-center gap-3 px-2 mb-2">
              <div className="w-8 h-8 rounded-full bg-[#f0e3cd] flex items-center justify-center text-xs font-bold text-[#5a4632]">
                {user.first_name?.[0]}{user.last_name?.[0]}
              </div>
              <div className="flex-1 text-xs min-w-0">
                <p className="font-medium truncate text-[#3a2415]">{user.first_name} {user.last_name}</p>
                <span className={cn('inline-flex items-center rounded-full px-2 py-0.5 text-[10px] font-medium mt-0.5', roleBadge[user.role])}>
                  {roleLabel[user.role] || user.role.replace('_', ' ')}
                </span>
              </div>
            </div>
          )}
          <button
            onClick={handleLogout}
            className="w-full flex items-center gap-3 px-3 py-2.5 rounded-lg text-sm font-medium text-[#8a6a4a] hover:bg-red-100 hover:text-red-700 transition-colors"
          >
            <LogOut className="w-5 h-5 shrink-0" />
            Logout
          </button>
        </div>
      </aside>
    </>
  );
}