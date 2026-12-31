'use client';

import { useState } from 'react';
import { ShieldAlert } from 'lucide-react';
import { useAuthStore } from '@/lib/auth';
import { setStaffAccess } from '@/lib/auth-db';

/** Stays until the PIN that was published with the source code is replaced. */
export function PinWarning() {
  const user = useAuthStore((s) => s.user);
  const [pin, setPin] = useState('');
  const [message, setMessage] = useState<string | null>(null);
  if (!user?.must_change_pin) return null;

  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    const problem = await setStaffAccess({ pin });
    if (problem) { setMessage(problem); return; }
    useAuthStore.setState({ user: { ...user, must_change_pin: false } });
  };

  return (
    <form onSubmit={save} className="no-print flex flex-wrap items-center gap-3 bg-red-700 px-4 py-3 text-sm text-white">
      <ShieldAlert className="h-5 w-5 shrink-0" />
      <label htmlFor="new-pin" className="font-medium">Your PIN is not private. Choose a new one now:</label>
      <input id="new-pin" type="password" inputMode="numeric" autoComplete="new-password" pattern="[0-9]{4}" maxLength={4} required value={pin}
        onChange={(e) => setPin(e.target.value.replace(/\D/g, ''))} placeholder="4 digits" className="h-10 w-28 rounded-lg bg-white px-3 text-black" />
      <button type="submit" className="h-10 rounded-lg bg-white px-4 font-semibold text-red-800">Save new PIN</button>
      {message && <span role="alert">{message}</span>}
    </form>
  );
}
