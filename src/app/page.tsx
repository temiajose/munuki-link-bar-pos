'use client';

import { useState, useEffect, useCallback } from 'react';
import { useRouter } from 'next/navigation';
import { Delete, Loader2, AlertCircle, Store } from 'lucide-react';
import { useAuthStore, type AuthUser } from '@/lib/auth';
import { seedAuthDb, verifyPin, verifyCredentials } from '@/lib/auth-db';
import { useSettingsStore } from '@/lib/settings-store';
import { DEFAULT_BRANCH, branchLabel } from '@/lib/branches';

export default function PinLoginPage() {
  const router = useRouter();
  const settings = useSettingsStore();
  const [pin, setPin] = useState('');
  const [error, setError] = useState('');
  const [errorNonce, setErrorNonce] = useState(0);
  const [loading, setLoading] = useState(false);
  const [ready, setReady] = useState(false);
  const [mode, setMode] = useState<'pin' | 'password'>('pin');
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const branch = DEFAULT_BRANCH;
  const { login, isAuthenticated, user, hasHydrated } = useAuthStore();

  useEffect(() => {
    seedAuthDb().then(() => setReady(true));
  }, []);

  useEffect(() => {
    if (!hasHydrated || !isAuthenticated || !user) return;
    const roleHome: Record<string, string> = { attendant: '/pos', manager: '/dashboard', owner: '/dashboard' };
    router.replace(roleHome[user.role] || '/dashboard');
  }, [hasHydrated, isAuthenticated, user, router]);

  const handleDigit = useCallback((digit: string) => {
    if (pin.length < 4) {
      const newPin = pin + digit;
      setPin(newPin);
      setError('');

      if (newPin.length === 4) {
        setLoading(true);
        setTimeout(async () => {
          const staff = await verifyPin(newPin, branch);
          if (staff) {
            const authUser: AuthUser = {
              id: staff.id,
              staff_id: staff.staff_id,
              first_name: staff.first_name,
              last_name: staff.last_name,
              role: staff.role,
              pin: staff.pin,
              branch: staff.branch,
            };
            login(authUser, branch);
            const roleHome: Record<string, string> = { attendant: '/pos', manager: '/dashboard', owner: '/dashboard' };
            router.push(roleHome[authUser.role] || '/dashboard');
          } else {
            setError('Invalid PIN. Please try again.');
            setErrorNonce((n) => n + 1);
            setPin('');
          }
          setLoading(false);
        }, 300);
      }
    }
  }, [pin, login, branch, router]);

  const handleDelete = useCallback(() => {
    setPin((p) => p.slice(0, -1));
    setError('');
  }, []);

  const handleClear = useCallback(() => {
    setPin('');
    setError('');
  }, []);

  const handlePasswordLogin = useCallback(async () => {
    if (!username.trim() || !password) return;
    setError('');
    setLoading(true);
    const staff = await verifyCredentials(username, password, branch);
    if (staff) {
      const authUser: AuthUser = {
        id: staff.id,
        staff_id: staff.staff_id,
        first_name: staff.first_name,
        last_name: staff.last_name,
        role: staff.role,
        pin: staff.pin,
        branch: staff.branch,
      };
      login(authUser, branch);
      const roleHome: Record<string, string> = { attendant: '/pos', manager: '/dashboard', owner: '/dashboard' };
      router.push(roleHome[authUser.role] || '/dashboard');
    } else {
      setError('Invalid username or password.');
      setPassword('');
    }
    setLoading(false);
  }, [username, password, login, router, branch]);

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (mode !== 'pin') return;
      if (e.key >= '0' && e.key <= '9') handleDigit(e.key);
      else if (e.key === 'Backspace') handleDelete();
      else if (e.key === 'Escape') handleClear();
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [handleDigit, handleDelete, handleClear, mode]);

  const digits = ['1', '2', '3', '4', '5', '6', '7', '8', '9', '', '0', 'del'];

  if (!ready) {
    return (
      <div className="min-h-screen bg-[#fffdf8] flex items-center justify-center">
        <Loader2 className="w-8 h-8 text-[#2f6fd6] animate-spin" />
      </div>
    );
  }

  return (
    <div className="relative min-h-dvh bg-[linear-gradient(165deg,#fffdf8_0%,#fdf3e6_50%,#f9ead9_100%)] text-[#3a2415] overflow-hidden">
      <div className="pointer-events-none absolute inset-0" aria-hidden="true">
        <div className="absolute top-[-140px] right-[-10%] w-[640px] h-[380px] rounded-full bg-[radial-gradient(circle,rgba(244,63,94,0.10),transparent_60%)]" />
        <div className="absolute top-[22%] left-[-15%] w-[560px] h-[420px] rounded-full bg-[radial-gradient(circle,rgba(255,176,94,0.16),transparent_60%)]" />
        <div className="absolute bottom-[-180px] left-[15%] w-[620px] h-[380px] rounded-full bg-[radial-gradient(circle,rgba(47,111,214,0.08),transparent_60%)]" />
      </div>

      <div className="relative z-10 flex min-h-dvh items-center justify-center px-4 py-6">
        <div className="w-full max-w-sm">
          <div className="text-center mb-6">
            <div className="mx-auto mb-4 flex h-20 w-20 items-center justify-center rounded-2xl bg-[#2f6fd6] text-white shadow-lg">
              <Store className="h-10 w-10" />
            </div>
            <h1 className="text-2xl font-extrabold tracking-tight text-[#3a2415]">{settings.storeName || 'Munuki link Bar'}</h1>
            <p className="mt-1 text-sm text-[#9a6b45]">{branchLabel(branch)} · Point of Sale</p>
          </div>

          <div className="bg-white/90 backdrop-blur border border-[#f3ddc6] rounded-2xl p-4 sm:p-5 shadow-[0_24px_60px_rgba(160,90,30,0.16)]">
            <div className="text-center mb-3">
              <p className="text-[#9a6b45] text-xs">
                {loading
                  ? 'Verifying...'
                  : mode === 'pin'
                    ? 'Enter your 4-digit PIN to sign in'
                    : 'Sign in with your admin username & password'}
              </p>
            </div>

            <div className="flex p-1 rounded-lg bg-[#fff1e0] border border-[#f3ddc6] mb-3">
              <button
                onClick={() => { setMode('pin'); setError(''); setPin(''); }}
                className={`flex-1 py-1 rounded-md text-xs font-medium transition-all ${
                  mode === 'pin' ? 'bg-[#f43f5e] text-white shadow-md' : 'text-[#9a6b45] hover:text-[#5a3b22]'
                }`}
              >
                PIN Login
              </button>
              <button
                onClick={() => { setMode('password'); setError(''); }}
                className={`flex-1 py-1 rounded-md text-xs font-medium transition-all ${
                  mode === 'password' ? 'bg-[#f43f5e] text-white shadow-md' : 'text-[#9a6b45] hover:text-[#5a3b22]'
                }`}
              >
                Password Login
              </button>
            </div>

            {mode === 'pin' ? (
              <>
                <div className="flex justify-center gap-2.5 mb-3">
                  {[0, 1, 2, 3].map((i) => (
                    <div
                      key={i}
                      className={`w-10 h-10 rounded-xl border-2 flex items-center justify-center transition-all duration-150 ${
                        pin.length > i ? 'border-[#f43f5e] bg-[#fff0f2]' : 'border-[#efdbc5] bg-[#fffaf3]'
                      }`}
                    >
                      {pin.length > i ? (
                        <div className="w-2.5 h-2.5 rounded-full bg-[#e11d48]" />
                      ) : (
                        <div className="w-2 h-2 rounded-full bg-[#ecd8c1]" />
                      )}
                    </div>
                  ))}
                </div>

                {error && (
                  <div key={`err-${errorNonce}`} className="flex items-center justify-center gap-1.5 text-red-600 text-sm mb-2 animate-shake">
                    <AlertCircle className="w-4 h-4" />
                    <span>{error}</span>
                  </div>
                )}

                <div className="grid grid-cols-3 gap-2 mb-3">
                  {digits.map((d, i) => {
                    if (d === '') return <div key={i} />;
                    if (d === 'del') {
                      return (
                        <button
                          key={i}
                          onClick={handleDelete}
                          disabled={loading}
                          className="h-11 rounded-xl bg-[#fff3e4] border border-[#f3ddc6] text-[#a1642c] flex items-center justify-center hover:bg-[#ffe8d0] active:scale-95 transition-all disabled:opacity-50"
                        >
                          <Delete className="w-5 h-5" />
                        </button>
                      );
                    }
                    return (
                      <button
                        key={i}
                        onClick={() => handleDigit(d)}
                        disabled={loading || pin.length >= 4}
                        className="h-11 rounded-xl bg-[#fffaf3] border border-[#f3ddc6] text-[#3a2415] text-base font-semibold hover:bg-[#fff0de] active:scale-95 transition-all disabled:opacity-50"
                      >
                        {d}
                      </button>
                    );
                  })}
                </div>
              </>
            ) : (
              <div className="space-y-3 mb-2">
                <div>
                  <label className="block text-[11px] text-[#9a6b45] mb-1">Username</label>
                  <input
                    type="text"
                    value={username}
                    onChange={(e) => { setUsername(e.target.value); setError(''); }}
                    className="w-full h-10 px-3 rounded-xl bg-[#fffaf3] border border-[#f3ddc6] text-[#3a2415] placeholder-[#c9a98a] text-sm focus:outline-none focus:ring-2 focus:ring-[#f6a873] focus:border-transparent"
                    placeholder="admin"
                    autoComplete="username"
                    onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); const p = document.getElementById('admin-password') as HTMLInputElement | null; p?.focus(); } }}
                  />
                </div>
                <div>
                  <label className="block text-[11px] text-[#9a6b45] mb-1">Password</label>
                  <input
                    id="admin-password"
                    type="password"
                    value={password}
                    onChange={(e) => { setPassword(e.target.value); setError(''); }}
                    className="w-full h-10 px-3 rounded-xl bg-[#fffaf3] border border-[#f3ddc6] text-[#3a2415] placeholder-[#c9a98a] text-sm focus:outline-none focus:ring-2 focus:ring-[#f6a873] focus:border-transparent"
                    placeholder="••••••••"
                    autoComplete="current-password"
                    onKeyDown={(e) => { if (e.key === 'Enter') handlePasswordLogin(); }}
                  />
                </div>

                {error && (
                  <div key={`err-${errorNonce}`} className="flex items-center justify-center gap-1.5 text-red-600 text-sm animate-shake">
                    <AlertCircle className="w-4 h-4" />
                    <span>{error}</span>
                  </div>
                )}

                <button
                  onClick={handlePasswordLogin}
                  disabled={loading || !username.trim() || !password}
                  className="w-full h-10 rounded-xl bg-[#2f6fd6] hover:bg-[#275fb8] text-white text-sm font-semibold transition-all disabled:opacity-50 disabled:cursor-not-allowed flex items-center justify-center gap-2"
                >
                  {loading ? <Loader2 className="w-4 h-4 animate-spin" /> : 'Sign In'}
                </button>
              </div>
            )}

            {mode === 'pin' && pin.length > 0 && (
              <button
                onClick={handleClear}
                disabled={loading}
                className="w-full h-8 text-xs text-[#9a6b45] hover:text-[#5a3b22] transition-colors"
              >
                Clear
              </button>
            )}
          </div>

          <p className="mt-6 text-center text-[11px] text-[#b08968]">
            © {new Date().getFullYear()} {settings.storeName || 'Munuki link Bar'}
          </p>
        </div>
      </div>
    </div>
  );
}
