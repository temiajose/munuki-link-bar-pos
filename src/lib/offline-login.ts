import type { AuthUser } from '@/lib/auth';

/**
 * Lets staff who have signed in on this device before do so again while the
 * internet is down. Only a slow salted hash of the PIN is kept; an earlier
 * version stored the PIN itself.
 */
const KEY = 'munuki-offline-logins';
interface Entry { salt: string; hash: string; user: AuthUser }

const hex = (b: ArrayBuffer | Uint8Array) => [...new Uint8Array(b as ArrayBuffer)].map((x) => x.toString(16).padStart(2, '0')).join('');

async function derive(pin: string, salt: string): Promise<string> {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(pin), 'PBKDF2', false, ['deriveBits']);
  return hex(await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt: new TextEncoder().encode(salt), iterations: 200_000 }, key, 256));
}

function read(): Entry[] {
  try { return JSON.parse(localStorage.getItem(KEY) || '[]'); } catch { return []; }
}

export async function rememberLogin(pin: string, user: AuthUser): Promise<void> {
  try {
    localStorage.removeItem('munuki-last-auth');
    const salt = hex(crypto.getRandomValues(new Uint8Array(16)));
    const entry = { salt, hash: await derive(pin, salt), user };
    localStorage.setItem(KEY, JSON.stringify([entry, ...read().filter((e) => e.user.staff_id !== user.staff_id)].slice(0, 20)));
  } catch { /* offline sign-in is a convenience */ }
}

export async function offlineLogin(pin: string): Promise<AuthUser | null> {
  for (const e of read()) {
    if (await derive(pin, e.salt) === e.hash) return e.user;
  }
  return null;
}
