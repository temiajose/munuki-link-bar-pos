'use client';

import { useState } from 'react';
import { AlertTriangle, CloudUpload, WifiOff } from 'lucide-react';
import { useSync } from '@/lib/use-sync';
import { discardRefused, retryRefused } from '@/lib/offline-db';
import { useAuthStore } from '@/lib/auth';

/** Says plainly what has not reached the server yet. Shows nothing when all is well. */
export function SyncStatus() {
  const { pending, refused, needsLogin, online } = useSync();
  const role = useAuthStore((s) => s.user?.role);
  const manager = role === 'owner' || role === 'manager';
  const [open, setOpen] = useState(false);

  if (!pending && !refused.length && online && !needsLogin) return null;
  const waiting = pending ? `${pending} ${pending === 1 ? 'entry' : 'entries'} saved on this device` : '';
  return (
    <div className="no-print shrink-0 text-sm" role="status">
      {(pending > 0 || !online || needsLogin) && (
        <div className="flex items-center gap-2 bg-amber-100 px-4 py-2 text-amber-900">
          {online ? <CloudUpload className="h-4 w-4 shrink-0" /> : <WifiOff className="h-4 w-4 shrink-0" />}
          <span>
            {needsLogin
              ? `Log out and sign in again${waiting ? ` to upload ${waiting}` : ' to see the latest figures'}.`
              : online
                ? `Uploading ${waiting}.`
                : `No internet. You can keep selling${waiting ? `; ${waiting} will upload by itself` : ''}.`}
          </span>
        </div>
      )}
      {refused.length > 0 && (
        <div className="bg-red-100 px-4 py-2 text-red-900">
          <button type="button" className="flex min-h-[28px] items-center gap-2 font-medium" onClick={() => setOpen((o) => !o)}>
            <AlertTriangle className="h-4 w-4 shrink-0" />
            {refused.length} {refused.length === 1 ? 'entry was' : 'entries were'} not accepted. {open ? 'Hide' : 'Review'}
          </button>
          {open && refused.map((r) => (
            <div key={r.id} className="mt-2 flex flex-wrap items-center gap-3 rounded-lg bg-white p-3">
              <div className="min-w-0 flex-1">
                <p className="font-medium">
                  {r.payload?.label || r.payload?.sale?.invoice_number || r.table}
                  {r.payload?.sale?.table_name ? `, ${r.payload.sale.table_name}` : ''}
                  {r.payload?.items?.length ? `: ${r.payload.items.map((i: { quantity: number; product_name: string }) => `${i.quantity} × ${i.product_name}`).join(', ')}` : ''}
                </p>
                <p className="text-xs">{r.error}</p>
              </div>
              <button type="button" className="rounded-lg border border-red-300 px-3 py-2 font-medium" onClick={() => void retryRefused(r.id)}>Send again</button>
              {manager && (
                <button type="button" className="rounded-lg px-3 py-2 underline"
                  onClick={() => { if (confirm('Discard this entry for good? It will not be in your sales.')) void discardRefused(r.id); }}>
                  Discard
                </button>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
