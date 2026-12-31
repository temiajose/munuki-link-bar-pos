'use client';

import { useAppStore } from '@/lib/store';
import { SHOP_TIME_ZONE, shopNow } from '@/lib/clock';
import { useSync } from '@/lib/use-sync';
import { Menu, Wifi, WifiOff, RefreshCw, AlertTriangle } from 'lucide-react';
import { useEffect, useState } from 'react';

export function Header() {
  const { toggleSidebar } = useAppStore();
  const { syncing, syncNow, lastSyncError, online: isOnline } = useSync();
  const [currentTime, setCurrentTime] = useState('');

  useEffect(() => {
    const update = () => {
      setCurrentTime(
        shopNow().toLocaleString('en-GB', {
          timeZone: SHOP_TIME_ZONE,
          weekday: 'short',
          year: 'numeric',
          month: 'short',
          day: 'numeric',
          hour: '2-digit',
          minute: '2-digit',
        })
      );
    };
    update();
    const interval = setInterval(update, 60000);
    return () => clearInterval(interval);
  }, []);

  return (
    <header className="h-16 border-b border-border bg-card flex items-center px-4 gap-4 sticky top-0 z-30">
      <button
        onClick={toggleSidebar}
        className="lg:hidden p-2 rounded-lg hover:bg-muted"
      >
        <Menu className="w-5 h-5" />
      </button>

      <div className="flex-1" />

      <span className="text-xs text-muted-foreground hidden sm:block">
        {currentTime}
      </span>

      <span className="hidden md:flex items-center gap-1.5 text-[11px] text-muted-foreground/70">
        <span className="w-1 h-1 rounded-full bg-primary" />
        <span className="font-semibold">Munuki link Bar</span>
      </span>

      {lastSyncError && (
        <button
          onClick={() => syncNow()}
          disabled={syncing}
          title={lastSyncError}
          className="flex items-center gap-1.5 text-xs text-warning bg-warning/10 px-3 py-1.5 rounded-full hover:bg-warning/20 transition-colors disabled:opacity-50"
        >
          <AlertTriangle className="w-3 h-3" />
          Sync error
        </button>
      )}

      <button
        onClick={() => syncNow()}
        disabled={syncing}
        className="flex items-center gap-1.5 text-xs text-muted-foreground bg-muted px-3 py-1.5 rounded-full hover:bg-muted/80 transition-colors disabled:opacity-50"
        title="Refresh data from server"
      >
        <RefreshCw className={`w-3 h-3 ${syncing ? 'animate-spin' : ''}`} />
        {syncing ? 'Refreshing...' : 'Refresh'}
      </button>

      <div className="flex items-center gap-1.5">
        {isOnline ? (
          <Wifi className="w-4 h-4 text-success" />
        ) : (
          <WifiOff className="w-4 h-4 text-danger" />
        )}
        <span className={`text-xs hidden sm:block ${isOnline ? 'text-success' : 'text-danger font-medium'}`}>
          {isOnline ? 'Online' : 'No connection'}
        </span>
      </div>
    </header>
  );
}
