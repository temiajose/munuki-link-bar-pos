'use client';

import { Sidebar } from './sidebar';
import { Header } from './header';
import { SyncStatus } from '@/components/sync-status';
import { PinWarning } from '@/components/pin-warning';
import { ServerErrorBanner } from '@/components/ui/server-error-banner';

export function AppShell({ children }: { children: React.ReactNode }) {
  return (
    <div className="min-h-screen bg-background">
      <Sidebar />
      <div className="lg:ml-64">
        <Header />
        <SyncStatus />
        <PinWarning />
        <main className="p-4 sm:p-6 max-w-7xl mx-auto">
          <ServerErrorBanner />
          {children}
        </main>
      </div>
    </div>
  );
}
