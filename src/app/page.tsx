'use client';

import { useState, useEffect, useCallback } from 'react';
import { useRouter } from 'next/navigation';
import { Delete, Loader2, AlertCircle, Store } from 'lucide-react';
import { useAuthStore, type AuthUser } from '@/lib/auth';
import { useSettingsStore } from '@/lib/settings-store';
import { DEFAULT_BRANCH } from '@/lib/branches';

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
    setReady(true);
  }, []);

  useEffect(() => {
    if (!hasHydrated || !isAuthenticated || !user) return;
    const roleHome: Record<string, string> = { attendant: '/pos', cashier: '/pos', manager: '/dashboard', owner: '/dashboard' };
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
          try {
            const res = await fetch('/api/auth/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ mode: 'pin', pin: newPin }) });
            const data = await res.json();
            if (data?.ok && data.user) {
              const authUser: AuthUser = { ...data.user, branch: data.user.branch || branch };
              try { localStorage.setItem('munuki-last-auth', JSON.stringify({ mode:'pin', pin:newPin, user: authUser })); } catch {}
              login(authUser, branch);
              const roleHome: Record<string, string> = { attendant: '/pos', cashier: '/pos', manager: '/dashboard', owner: '/dashboard' };
              router.push(roleHome[authUser.role] || '/dashboard');
            } else {
              setError(data?.error || 'Invalid PIN. Please try again.');
              setErrorNonce((n) => n + 1);
              setPin('');
            }
          } catch {
            try {
              const cached = JSON.parse(localStorage.getItem('munuki-last-auth') || 'null');
              if (cached?.mode === 'pin' && cached?.pin === newPin && cached?.user) {
                login(cached.user, branch);
                const roleHome: Record<string, string> = { attendant: '/pos', cashier: '/pos', manager: '/dashboard', owner: '/dashboard' };
                router.push(roleHome[cached.user.role] || '/dashboard');
                setLoading(false);
                return;
              }
            } catch {}
            setError('Login failed. Check connection and try again.');
            setErrorNonce((n) => n + 1);
            setPin('');
          }
          setLoading(false);
        }, 300);
      }
    }
  }, [pin, login, branch, router]);

  const handleDelete = useCallback(() => { setPin((p) => p.slice(0, -1)); setError(''); }, []);
  const handleClear = useCallback(() => { setPin(''); setError(''); }, []);

  const handlePasswordLogin = useCallback(async () => {
    if (!username.trim() || !password) return;
    setError('');
    setLoading(true);
    try {
      const res = await fetch('/api/auth/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ mode: 'password', username, password }) });
      const data = await res.json();
      if (data?.ok && data.user) {
        const authUser: AuthUser = { ...data.user, branch: data.user.branch || branch };
        login(authUser, branch);
        const roleHome: Record<string, string> = { attendant: '/pos', cashier: '/pos', manager: '/dashboard', owner: '/dashboard' };
        router.push(roleHome[authUser.role] || '/dashboard');
      } else {
        setError(data?.error || 'Invalid username or password.');
        setPassword('');
      }
    } catch {
      setError('Login failed. Check connection and try again.');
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
        <div
          className="absolute inset-0"
          style={{
            backgroundImage:
              'linear-gradient(rgba(160,95,40,0.05) 1px, transparent 1px), linear-gradient(90deg, rgba(160,95,40,0.05) 1px, transparent 1px)',
            backgroundSize: '56px 56px',
            maskImage: 'radial-gradient(ellipse 80% 70% at 50% 30%, black 40%, transparent 100%)',
            WebkitMaskImage: 'radial-gradient(ellipse 80% 70% at 50% 30%, black 40%, transparent 100%)',
          }}
        />
      </div>

      <div className="relative z-10 grid min-h-dvh lg:grid-cols-2">
        {/* Brand panel — desktop only */}
        <aside className="relative hidden overflow-hidden bg-[radial-gradient(circle_at_30%_15%,#12306b_0%,#04050c_65%)] px-12 text-white lg:flex lg:flex-col lg:items-center lg:justify-center">
          <div className="pointer-events-none absolute inset-0" aria-hidden="true">
            <div className="absolute -left-24 -top-24 h-72 w-72 rounded-full bg-[#2f6fd6]/25 blur-3xl" />
            <div className="absolute -bottom-16 -right-16 h-80 w-80 rounded-full bg-[#35c8f5]/20 blur-3xl" />
          </div>
          <div className="relative flex flex-col items-center text-center">
            <div className="flex h-40 w-40 items-center justify-center rounded-full bg-white p-3 shadow-[0_24px_60px_rgba(0,0,0,0.35)]">
              <img src="/cyberville/cyberville-logo.png" alt="Cyberville" className="h-full w-full object-contain" />
            </div>
            <h1 className="mt-6 text-2xl font-extrabold tracking-tight">Cyberville</h1>
            <p className="mt-2 text-sm text-white/60">Point of Sale Systems</p>
          </div>
          <p className="absolute bottom-8 text-xs text-white/40">Designed &amp; developed by Cyberville.tech</p>
        </aside>

        {/* Sign-in */}
        <main className="relative flex min-h-dvh items-center justify-center px-4 py-4 lg:min-h-0">
          <div className="w-full max-w-sm">
            <div className="bg-white/90 backdrop-blur border border-[#f3ddc6] rounded-2xl p-4 sm:p-5 shadow-[0_24px_60px_rgba(160,90,30,0.16)]">
              {/* Store mark */}
              <div className="relative mx-auto w-16 h-16 mb-3">
                <div
                  className="absolute inset-0 rounded-2xl"
                  style={{ background: 'conic-gradient(from 0deg, #f43f5e, #2f6fd6, #22b7ef, #2f6fd6, #f43f5e)' }}
                />
                <div className="absolute inset-1.5 rounded-xl bg-[#fffdf8] flex items-center justify-center overflow-hidden shadow-sm">
                  <img src="/cyberville/logo-mark.png" alt="Cyberville" className="w-11 h-11 object-contain" />
                </div>
              </div>

              <div className="text-center mb-3">
                <h2 className="text-lg font-bold text-[#3a2415]">Cyberville Bar POS</h2>
                <p className="text-[#9a6b45] text-xs mt-0.5">
                  {loading ? 'Verifying...' : mode === 'pin' ? 'Enter your 4-digit PIN to sign in' : 'Sign in with your admin username & password'}
                </p>
              </div>

              <div className="flex p-1 rounded-lg bg-[#fff1e0] border border-[#f3ddc6] mb-3">
                <button
                  onClick={() => { setMode('pin'); setError(''); setPin(''); }}
                  className={`flex-1 py-1 rounded-md text-xs font-medium transition-all ${mode === 'pin' ? 'bg-[#f43f5e] text-white shadow-md' : 'text-[#9a6b45] hover:text-[#5a3b22]'}`}
                >
                  PIN
                </button>
                <button
                  onClick={() => { setMode('password'); setError(''); }}
                  className={`flex-1 py-1 rounded-md text-xs font-medium transition-all ${mode === 'password' ? 'bg-[#f43f5e] text-white shadow-md' : 'text-[#9a6b45] hover:text-[#5a3b22]'}`}
                >
                  Username &amp; Password
                </button>
              </div>

              {mode === 'pin' ? (
                <>
                  <div key={errorNonce} className={`flex justify-center gap-2 mb-3 ${errorNonce > 0 ? 'cv-shake' : ''}`}>
                    {[0, 1, 2, 3].map((i) => (
                      <div key={i} className={`h-2.5 w-2.5 rounded-full transition-all duration-300 ${i < pin.length ? 'bg-[#f43f5e] shadow-[0_0_10px_rgba(244,63,94,0.5)]' : 'border-2 border-[#ecd7bf] bg-white/60'}`} />
                    ))}
                  </div>

                  {loading && (
                    <div className="flex items-center justify-center gap-2 mb-2 text-xs text-[#e11d48]">
                      <Loader2 className="w-4 h-4 animate-spin" />
                      Verifying…
                    </div>
                  )}

                  {error && (
                    <div className="flex items-center justify-center gap-1.5 text-red-600 text-sm mb-2">
                      <AlertCircle className="w-4 h-4" />
                      <span>{error}</span>
                    </div>
                  )}

                  <div className="grid grid-cols-3 gap-2 mb-3">
                    {digits.map((d, i) => {
                      if (d === '') return <div key={i} />;
                      if (d === 'del') {
                        return (
                          <button key={i} onClick={handleDelete} disabled={loading} className="h-11 rounded-xl bg-[#fff3e4] border border-[#f3ddc6] text-[#a1642c] flex items-center justify-center hover:bg-[#ffe8d0] active:scale-95 transition-all disabled:opacity-50">
                            <Delete className="w-5 h-5" />
                          </button>
                        );
                      }
                      return (
                        <button key={i} onClick={() => handleDigit(d)} disabled={loading || pin.length >= 4} className="h-11 rounded-xl bg-[#fffaf3] border border-[#f3ddc6] text-[#3a2415] text-base font-semibold hover:bg-[#fff0de] active:scale-95 transition-all disabled:opacity-50">
                          {d}
                        </button>
                      );
                    })}
                  </div>

                  {pin.length > 0 && (
                    <button onClick={handleClear} disabled={loading} className="w-full h-8 text-xs text-[#9a6b45] hover:text-[#5a3b22] transition-colors">Clear</button>
                  )}
                </>
              ) : (
                <div className="space-y-3 mb-2">
                  <div>
                    <label className="block text-[11px] text-[#9a6b45] mb-1">Username</label>
                    <input type="text" value={username} onChange={(e) => { setUsername(e.target.value); setError(''); }} className="w-full h-10 px-3 rounded-xl bg-[#fffaf3] border border-[#f3ddc6] text-[#3a2415] placeholder-[#c9a98a] text-sm focus:outline-none focus:ring-2 focus:ring-[#f6a873] focus:border-transparent" placeholder="admin" autoComplete="username" />
                  </div>
                  <div>
                    <label className="block text-[11px] text-[#9a6b45] mb-1">Password</label>
                    <input type="password" value={password} onChange={(e) => { setPassword(e.target.value); setError(''); }} className="w-full h-10 px-3 rounded-xl bg-[#fffaf3] border border-[#f3ddc6] text-[#3a2415] placeholder-[#c9a98a] text-sm focus:outline-none focus:ring-2 focus:ring-[#f6a873] focus:border-transparent" placeholder="••••••••" autoComplete="current-password" onKeyDown={(e) => { if (e.key === 'Enter') handlePasswordLogin(); }} />
                  </div>
                  {error && (
                    <div className="flex items-center justify-center gap-1.5 text-red-600 text-sm">
                      <AlertCircle className="w-4 h-4" />
                      <span>{error}</span>
                    </div>
                  )}
                  <button onClick={handlePasswordLogin} disabled={loading || !username.trim() || !password} className="w-full h-10 rounded-xl bg-[#2f6fd6] hover:bg-[#275fb8] text-white text-sm font-semibold transition-all disabled:opacity-50 disabled:cursor-not-allowed flex items-center justify-center gap-2">
                    {loading ? <Loader2 className="w-4 h-4 animate-spin" /> : 'Sign In'}
                  </button>
                </div>
              )}
            </div>

            <p className="mt-6 text-center text-[11px] text-[#b08968]">
              © {new Date().getFullYear()} Cyberville Bar POS
            </p>
          </div>
        </main>
      </div>
    </div>
  );
}
