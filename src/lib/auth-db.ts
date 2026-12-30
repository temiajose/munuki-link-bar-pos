/* Online-only auth helpers (no IndexedDB). */
import { supabase } from '@/lib/supabase';

export interface StaffPin {
  id: string;
  staff_id: string;
  first_name: string;
  last_name: string;
  role: string;
  pin: string;
  username?: string;
  password?: string;
  is_active?: boolean;
  branch?: string;
}

export async function seedAuthDb() { return; }

export async function getStaffPin(staffId: string): Promise<any> {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const { data } = await (supabase.from('staff_pins') as any).select('*').eq('staff_id', staffId).maybeSingle();
  return data || null;
}

export async function setStaffPin(input: any, maybePin?: string): Promise<void> {
  const payload = typeof input === 'string'
    ? { staff_id: input, pin: maybePin, is_active: true, branch: 'munuki' }
    : { ...input, is_active: true, branch: input.branch || 'munuki' };
  if (!payload?.staff_id) return;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const { data } = await (supabase.from('staff_pins') as any).select('id').eq('staff_id', payload.staff_id).maybeSingle();
  if (data?.id) {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    await (supabase.from('staff_pins') as any).update(payload).eq('id', data.id);
  } else {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    await (supabase.from('staff_pins') as any).upsert({ id: `auth-${payload.staff_id}`, ...payload }, { onConflict: 'id' });
  }
}

export async function deactivateStaffPin(staffId: string): Promise<void> {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  await (supabase.from('staff_pins') as any).update({ is_active: false }).eq('staff_id', staffId);
}

export async function getAdminCredentials(): Promise<{ username: string; password: string } | null> {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const { data } = await (supabase.from('staff_pins') as any).select('username,password').eq('role', 'owner').eq('is_active', true).limit(1).maybeSingle();
  if (!data?.username) return null;
  return { username: data.username, password: data.password || '' };
}

export async function setAdminCredentials(username: string, password: string): Promise<boolean> {
  try {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const { data } = await (supabase.from('staff_pins') as any).select('id').eq('role', 'owner').limit(1).maybeSingle();
    if (data?.id) {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      await (supabase.from('staff_pins') as any).update({ username, password }).eq('id', data.id);
      return true;
    }
    return false;
  } catch { return false; }
}

export async function verifyPin(pin: string): Promise<any> {
  const res = await fetch('/api/auth/login', { method:'POST', headers:{'content-type':'application/json'}, body: JSON.stringify({ mode:'pin', pin }) });
  const data = await res.json();
  return data?.ok ? data.user : null;
}
export async function verifyCredentials(username: string, password: string): Promise<any> {
  const res = await fetch('/api/auth/login', { method:'POST', headers:{'content-type':'application/json'}, body: JSON.stringify({ mode:'password', username, password }) });
  const data = await res.json();
  return data?.ok ? data.user : null;
}
