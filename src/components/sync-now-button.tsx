'use client';

import { useState } from 'react';
import { RefreshCw, Check, AlertCircle } from 'lucide-react';
import { useSync } from '@/lib/use-sync';
import { cn } from '@/lib/utils';

interface Props {
  className?: string;
  /** "button" = full labelled button (POS). "icon" = icon-only (Dashboard). */
  variant?: 'button' | 'icon';
  label?: string;
  [key: string]: unknown;
}

export function SyncNowButton({ className, variant = 'button' }: Props) {
  const { syncNow, syncing, lastSyncError } = useSync();
  const [flash, setFlash] = useState<'synced' | 'error' | null>(null);

  const handleClick = async () => {
    const result = await syncNow();
    if (result?.error) {
      setFlash('error');
    } else if (result?.online) {
      setFlash('synced');
    } else {
      setFlash('error');
    }
    setTimeout(() => setFlash(null), 2500);
  };

  const icon = flash === 'synced' ? (
    <Check className="w-4 h-4" />
  ) : flash === 'error' ? (
    <AlertCircle className="w-4 h-4" />
  ) : (
    <RefreshCw className={cn('w-4 h-4', syncing && 'animate-spin')} />
  );

  const label = syncing
    ? 'Refreshing...'
    : flash === 'synced'
      ? 'Synced'
      : flash === 'error'
        ? 'Sync failed'
        : 'Sync';

  const title = syncing
    ? 'Refreshing data from server'
    : lastSyncError
      ? `Last error: ${lastSyncError}`
      : 'Refresh data from server';

  if (variant === 'icon') {
    return (
      <button
        onClick={handleClick}
        disabled={syncing}
        title={title}
        className={cn(
          'p-2 rounded-lg hover:bg-muted transition-colors disabled:opacity-50',
          flash === 'synced' && 'text-success',
          flash === 'error' && 'text-warning',
          className,
        )}
      >
        {icon}
      </button>
    );
  }

  return (
    <button
      onClick={handleClick}
      disabled={syncing}
      title={title}
      className={cn(
        'inline-flex items-center gap-2 px-3 py-2 rounded-lg border text-sm font-medium transition-colors disabled:opacity-50',
        flash === 'synced'
          ? 'border-success/30 text-success bg-success/5'
          : flash === 'error'
            ? 'border-warning/30 text-warning bg-warning/5'
            : 'border-border text-muted-foreground hover:bg-muted',
        className,
      )}
    >
      {icon}
      {label}
    </button>
  );
}
