'use client';

import { useEffect, useState } from 'react';
import { AlertTriangle, X } from 'lucide-react';
import { SERVER_WRITE_ERROR_EVENT } from '@/lib/server-write';

/**
 * Shows the reason a write was refused. Online-first means a change that the
 * server did not accept must not look saved, so every page gets the same
 * visible answer instead of a silent local-only write.
 */
export function ServerErrorBanner() {
  const [message, setMessage] = useState<string | null>(null);

  useEffect(() => {
    const onError = (event: Event) => {
      const detail = (event as CustomEvent<{ message?: string }>).detail;
      setMessage(detail?.message || 'The change could not be saved.');
    };
    window.addEventListener(SERVER_WRITE_ERROR_EVENT, onError);
    return () => window.removeEventListener(SERVER_WRITE_ERROR_EVENT, onError);
  }, []);

  if (!message) return null;

  return (
    <div className="no-print mb-4 flex items-start gap-3 rounded-lg border border-red-200 bg-red-50 p-4">
      <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0 text-red-600" />
      <div className="flex-1">
        <p className="text-sm font-medium text-red-800">Could not save to the server</p>
        <p className="text-xs text-red-700">{message} Nothing was changed on this device.</p>
      </div>
      <button
        type="button"
        onClick={() => setMessage(null)}
        className="rounded p-1 text-red-600 hover:bg-red-100"
        aria-label="Dismiss"
      >
        <X className="h-4 w-4" />
      </button>
    </div>
  );
}
