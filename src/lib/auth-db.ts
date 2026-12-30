import Dexie, { type Table } from 'dexie';
import { db } from '@/lib/db';
import { supabase } from '@/lib/supabase';

import { normalizeBranch, type BranchId } from '@/lib/branches';
import { readAllPages } from '@/lib/remote-read';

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
  /** munuki | custom | both */
  branch?: BranchId | 'both';
}

export class AuthDB extends Dexie {
  staffPins!: Table<StaffPin>;

  constructor() {
    super('Munuki link BarPosAuth');
    this.version(1).stores({
      staffPins: 'id, staff_id, pin, role',
    });
    this.version(2).stores({
      staffPins: 'id, staff_id, pin, role, username',
    });
    this.version(3).stores({
      staffPins: 'id, staff_id, pin, role, username, branch',
    });
  }
}

export const authDb = new AuthDB();

const WEAK_PINS = new Set([
  '0000', '1111', '2222', '3333', '4444', '5555', '6666', '7777', '8888', '9999',
  '1234', '2345', '3456', '4567', '5678', '6789', '7890', '8901',
  '1122', '2233', '3344', '4455', '5566', '6677', '7788', '8899',
  '1221', '2332', '3443', '4554', '5665', '6776', '7887', '8998',
]);

export function generatePin(): string {
  for (let attempt = 0; attempt < 100; attempt++) {
    const pin = Array.from({ length: 4 }, () => Math.floor(Math.random() * 10)).join('');
    if (WEAK_PINS.has(pin)) continue;
    const digits = pin.split('').map(Number);
    if (digits[0] === digits[1] && digits[1] === digits[2] && digits[2] === digits[3]) continue;
    return pin;
  }
  return String(1000 + Math.floor(Math.random() * 9000));
}

const STAFF_PIN_MAP: Record<string, string> = {
  'a0000000-0000-0000-0000-000000000001': '1948',
  'a0000000-0000-0000-0000-000000000002': '5184',
  'a0000000-0000-0000-0000-000000000004': '2741',
};

function getDefaultPin(staffId: string): string {
  return STAFF_PIN_MAP[staffId] || generatePin();
}

export async function seedAuthDb() {
  await syncStaffPinsFromServer();

  const staffList = await db.staff.toArray();

  for (const s of staffList) {
    if (!s.is_active) continue;
    const existing = await authDb.staffPins.where('staff_id').equals(s.id).first();
    if (existing) {
      const patch: Partial<StaffPin> = {};
      if (existing.first_name !== s.first_name) patch.first_name = s.first_name;
      if (existing.last_name !== s.last_name) patch.last_name = s.last_name;
      if (existing.role !== s.role) patch.role = s.role;
      const sBranch = ((s as any).branch || existing.branch || 'munuki') as StaffPin['branch'];
      if (existing.branch !== sBranch) patch.branch = sBranch;
      if (Object.keys(patch).length > 0) await authDb.staffPins.update(existing.id, patch);
      if (!existing.username && s.role === 'owner') {
        await authDb.staffPins.update(existing.id, { username: 'admin', password: 'admin123' });
      }
      if (STAFF_PIN_MAP[s.id] && existing.pin !== STAFF_PIN_MAP[s.id]) {
        const pin = STAFF_PIN_MAP[s.id];
        await authDb.staffPins.update(existing.id, { pin, is_active: true });
        await pushStaffPin(s.id, pin, (s as any).branch || 'munuki');
      }
    } else if (STAFF_PIN_MAP[s.id]) {
      const pin = STAFF_PIN_MAP[s.id];
      const staffPin: StaffPin = {
        id: `auth-${s.id}`,
        staff_id: s.id,
        first_name: s.first_name,
        last_name: s.last_name,
        role: s.role,
        pin,
        branch: (s as any).branch || 'munuki',
        ...(s.role === 'owner' ? { username: 'admin', password: 'admin123' } : {}),
      };
      await authDb.staffPins.add(staffPin);
      await pushStaffPin(s.id, pin, (s as any).branch || 'munuki');
    }
  }

  const admin = await authDb.staffPins.where('role').equals('owner').first();
  if (admin && !admin.username) {
    await authDb.staffPins.update(admin.id, { username: 'admin', password: 'admin123' });
  }
  // Ensure owner display name/PIN stay correct for this deployment.
  const ownerPin = await authDb.staffPins.where('staff_id').equals('a0000000-0000-0000-0000-000000000001').first();
  if (ownerPin) {
    const patch: Partial<StaffPin> = {};
    if (ownerPin.first_name !== 'Dr') patch.first_name = 'Dr';
    if (ownerPin.last_name !== 'Kwajok') patch.last_name = 'Kwajok';
    if (ownerPin.pin !== '1948') patch.pin = '1948';
    if (Object.keys(patch).length > 0) await authDb.staffPins.update(ownerPin.id, patch);
  }
  const ownerStaff = await db.staff.get('a0000000-0000-0000-0000-000000000001');
  if (ownerStaff && (ownerStaff.first_name !== 'Dr' || ownerStaff.last_name !== 'Kwajok')) {
    await db.staff.update(ownerStaff.id, { first_name: 'Dr', last_name: 'Kwajok' } as any);
  }
}

async function pushStaffPin(staffId: string, pin: string, branch?: BranchId | 'both') {
  try {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const payload: any = { pin, is_active: true };
    if (branch) payload.branch = branch;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const { data: existing } = await (supabase.from('staff_pins') as any)
      .select('id')
      .eq('staff_id', staffId)
      .maybeSingle();
    if (existing) {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      await (supabase.from('staff_pins') as any).update(payload).eq('id', (existing as Record<string, unknown>).id);
    } else {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      await (supabase.from('staff_pins') as any).insert({ staff_id: staffId, ...payload });
    }
  } catch { /* no table or request failed */ }
}

async function syncStaffPinsFromServer() {
  try {
    // PostgREST caps one response at 1000 rows; staff_pins is small today but
    // this is the credential list, so it must never be read half-way.
    const { data: rows } = await readAllPages<Record<string, unknown>>((from, to) =>
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      (supabase.from('staff_pins') as any).select('*').order('id', { ascending: true }).range(from, to),
    );
    if (!rows || rows.length === 0) return;
    const staffList = await db.staff.toArray();
    const staffMap = new Map(staffList.map((s) => [s.id, s]));
    for (const row of rows as Record<string, unknown>[]) {
      const staffId = row.staff_id as string;
      const pin = row.pin as string;
      const staff = staffMap.get(staffId);
      if (!staff) continue;
      const rowBranch = ((row.branch as StaffPin['branch']) || (staff as any).branch || 'munuki') as StaffPin['branch'];
      const existing = await authDb.staffPins.where('staff_id').equals(staffId).first();
      if (existing) {
        const patch: Partial<StaffPin> = {};
        if (existing.first_name !== staff.first_name) patch.first_name = staff.first_name;
        if (existing.last_name !== staff.last_name) patch.last_name = staff.last_name;
        if (existing.role !== staff.role) patch.role = staff.role;
        if (existing.pin !== pin) patch.pin = pin;
        if (existing.branch !== rowBranch) patch.branch = rowBranch;
        if (Object.keys(patch).length > 0) await authDb.staffPins.update(existing.id, patch);
      } else {
        await authDb.staffPins.add({
          id: `auth-${staffId}`,
          staff_id: staffId,
          first_name: staff.first_name,
          last_name: staff.last_name,
          role: staff.role,
          pin,
          branch: rowBranch,
        });
      }
    }
  } catch { /* no table or request failed */ }
}

export async function verifyPin(pin: string, branch?: BranchId): Promise<StaffPin | null> {
  const matches = await authDb.staffPins.where('pin').equals(pin).toArray();
  const active = matches.filter((s) => s.is_active !== false);
  if (active.length === 0) return null;
  if (!branch) return active[0] || null;
  const found = active.find((s) => {
    // The owner signs in to every branch regardless of their assignment.
    if (s.role === 'owner') return true;
    const b = s.branch || 'munuki';
    return b === 'both' || b === branch;
  });
  return found || null;
}

export async function verifyCredentials(username: string, password: string, branch?: BranchId): Promise<StaffPin | null> {
  const clean = username.trim().toLowerCase();
  if (!clean || !password) return null;
  const matches = await authDb.staffPins.where('username').equals(clean).toArray();
  const staff = matches.find((s) => s.password && s.password === password && s.is_active !== false) || null;
  if (!staff) return null;
  if (!branch) return staff;
  // The owner signs in to every branch regardless of their assignment.
  if (staff.role === 'owner') return staff;
  const b = staff.branch || 'munuki';
  if (b === 'both' || b === branch) return staff;
  return null;
}

export async function getAdminCredentials(): Promise<{ username: string } | null> {
  const admin = await authDb.staffPins.where('role').equals('owner').first();
  if (!admin || !admin.username) return null;
  return { username: admin.username };
}

export async function setAdminCredentials(username: string, password: string): Promise<boolean> {
  const clean = username.trim().toLowerCase();
  if (!clean) return false;
  const admin = await authDb.staffPins.where('role').equals('owner').first();
  if (!admin) return false;
  await authDb.staffPins.update(admin.id, { username: clean, ...(password ? { password } : {}) });
  return true;
}

export async function getStaffPin(staffId: string): Promise<StaffPin | null> {
  const existing = await authDb.staffPins.where('staff_id').equals(staffId).first();
  return existing || null;
}

// Create or update a staff member's sign-in PIN (set by the owner from HR).
export async function setStaffPin(opts: {
  staff_id: string;
  first_name: string;
  last_name: string;
  role: string;
  pin: string;
  branch?: BranchId | 'both';
}): Promise<void> {
  const pin = opts.pin.trim();
  if (!/^\d{4}$/.test(pin)) throw new Error('PIN must be exactly 4 digits.');
  const existing = await authDb.staffPins.where('staff_id').equals(opts.staff_id).first();
  const branch = opts.branch || existing?.branch || 'munuki';
  if (existing) {
    await authDb.staffPins.update(existing.id, {
      first_name: opts.first_name,
      last_name: opts.last_name,
      role: opts.role,
      pin,
      branch,
      is_active: true,
    });
  } else {
    await authDb.staffPins.add({
      id: `auth-${opts.staff_id}`,
      staff_id: opts.staff_id,
      first_name: opts.first_name,
      last_name: opts.last_name,
      role: opts.role,
      pin,
      branch,
      is_active: true,
    });
  }
  await pushStaffPin(opts.staff_id, pin);
}

// Revoke a staff member's sign-in PIN (used when their staff record is deleted).
export async function deactivateStaffPin(staffId: string): Promise<void> {
  const existing = await authDb.staffPins.where('staff_id').equals(staffId).first();
  if (existing) {
    await authDb.staffPins.update(existing.id, { is_active: false });
  } else {
    await authDb.staffPins.add({
      id: `auth-${staffId}`,
      staff_id: staffId,
      first_name: '',
      last_name: '',
      role: 'attendant',
      pin: '0000',
      is_active: false,
    });
  }
  try {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    await (supabase.from('staff_pins') as any).update({ is_active: false }).eq('staff_id', staffId);
  } catch { /* no table or request failed */ }
}
