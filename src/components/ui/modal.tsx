'use client';

import { cn } from '@/lib/utils';
import { X } from 'lucide-react';
import { useEffect, type ReactNode } from 'react';

interface ModalProps {
  open: boolean;
  onClose: () => void;
  title: string;
  children: ReactNode;
  size?: 'sm' | 'md' | 'lg';
}

export function Modal({ open, onClose, title, children, size = 'md' }: ModalProps) {
  useEffect(() => {
    if (open) {
      document.body.style.overflow = 'hidden';
      return () => { document.body.style.overflow = ''; };
    }
  }, [open]);

  if (!open) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center sm:p-4">
      <div className="absolute inset-0 bg-black/50" onClick={onClose} />
      <div
        className={cn(
          // Mobile: a bottom sheet that uses the full width and respects the
          // home indicator. Desktop: the original centred card.
          'relative bg-card w-full rounded-t-2xl sm:rounded-xl sm:shadow-2xl max-h-[92vh] sm:max-h-[90vh] overflow-y-auto',
          {
            'sm:max-w-sm': size === 'sm',
            'sm:max-w-lg': size === 'md',
            'sm:max-w-3xl': size === 'lg',
          }
        )}
      >
        <div className="flex items-start sm:items-center justify-between p-4 pb-2 sm:pb-4 border-b border-border sticky top-0 bg-card z-10">
          <div className="min-w-0">
            <div className="mx-auto mb-2 h-1 w-10 rounded-full bg-border sm:hidden" />
            <h2 className="text-lg font-semibold break-words">{title}</h2>
          </div>
          <button onClick={onClose} className="p-2 -mr-1 -mt-1 rounded-lg hover:bg-muted shrink-0" aria-label="Close">
            <X className="w-5 h-5" />
          </button>
        </div>
        <div className="p-4 pt-3 sm:p-4 pb-[max(1rem,env(safe-area-inset-bottom))]">{children}</div>
      </div>
    </div>
  );
}
