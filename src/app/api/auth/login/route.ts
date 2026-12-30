import { NextRequest, NextResponse } from 'next/server';
import { getSql, ensureSchema } from '@/lib/neon';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const DEFAULT_OWNER_ID = 'a0000000-0000-0000-0000-000000000001';
const DEFAULT_STAFF = [
  { id: 'a0000000-0000-0000-0000-000000000001', first_name: 'Dr', last_name: 'Kwajok', role: 'owner', phone: '', email: '', salary: 0, is_active: true, branch: 'munuki' },
  { id: 'a0000000-0000-0000-0000-000000000002', first_name: 'Yom', last_name: '', role: 'attendant', phone: '', email: '', salary: 0, is_active: true, branch: 'munuki' },
  { id: 'a0000000-0000-0000-0000-000000000004', first_name: 'Achot', last_name: '', role: 'attendant', phone: '', email: '', salary: 0, is_active: true, branch: 'munuki' },
];

const DEFAULT_PINS = [
  { id: 'b0000000-0000-0000-0000-000000000001', staff_id: DEFAULT_OWNER_ID, pin: '1948', first_name: 'Dr', last_name: 'Kwajok', role: 'owner', username: 'admin', password: 'admin123', is_active: true, branch: 'munuki' },
  { id: 'b0000000-0000-0000-0000-000000000002', staff_id: 'a0000000-0000-0000-0000-000000000002', pin: '5184', first_name: 'Yom', last_name: '', role: 'attendant', username: null, password: null, is_active: true, branch: 'munuki' },
  { id: 'b0000000-0000-0000-0000-000000000004', staff_id: 'a0000000-0000-0000-0000-000000000004', pin: '2741', first_name: 'Achot', last_name: '', role: 'attendant', username: null, password: null, is_active: true, branch: 'munuki' },
];

async function seedDefaults() {
  const sql = getSql();
  for (const s of DEFAULT_STAFF) {
    await sql.query(
      `INSERT INTO staff (id, first_name, last_name, role, phone, email, salary, is_active, branch)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)
       ON CONFLICT (id) DO UPDATE SET first_name=EXCLUDED.first_name, last_name=EXCLUDED.last_name, role=EXCLUDED.role, is_active=true, branch='munuki'`,
      [s.id, s.first_name, s.last_name, s.role, s.phone, s.email, s.salary, s.is_active, s.branch]
    );
  }
  for (const p of DEFAULT_PINS) {
    const existing = await sql.query(`SELECT id FROM staff_pins WHERE staff_id = $1 LIMIT 1`, [p.staff_id]) as any[];
    if (existing[0]?.id) {
      await sql.query(
        `UPDATE staff_pins SET pin=$1, first_name=$2, last_name=$3, role=$4, username=$5, password=$6, is_active=true, branch='munuki' WHERE staff_id=$7`,
        [p.pin, p.first_name, p.last_name, p.role, p.username, p.password, p.staff_id]
      );
    } else {
      await sql.query(
        `INSERT INTO staff_pins (id, staff_id, pin, first_name, last_name, role, username, password, is_active, branch)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
        [p.id, p.staff_id, p.pin, p.first_name, p.last_name, p.role, p.username, p.password, p.is_active, p.branch]
      );
    }
  }
}

export async function POST(req: NextRequest) {
  try {
    await ensureSchema();
    await seedDefaults();
    const body = await req.json();
    const { mode, pin, username, password } = body as any;
    const sql = getSql();

    if (mode === 'pin') {
      const rows = await sql.query(
        `SELECT staff_id as id, staff_id, first_name, last_name, role, pin, username, password, branch, is_active
         FROM staff_pins WHERE pin = $1 AND is_active = true LIMIT 1`,
        [String(pin || '')]
      ) as any[];
      const user = rows[0];
      if (!user) return NextResponse.json({ ok: false, error: 'Invalid PIN' }, { status: 401 });
      return NextResponse.json({ ok: true, user: { id: user.staff_id, staff_id: user.staff_id, first_name: user.first_name, last_name: user.last_name, role: user.role, pin: user.pin, branch: user.branch || 'munuki' } });
    }

    if (mode === 'password') {
      const rows = await sql.query(
        `SELECT staff_id as id, staff_id, first_name, last_name, role, pin, username, password, branch, is_active
         FROM staff_pins WHERE lower(username) = lower($1) AND is_active = true LIMIT 1`,
        [String(username || '')]
      ) as any[];
      const user = rows[0];
      if (!user || String(user.password || '') !== String(password || '')) {
        return NextResponse.json({ ok: false, error: 'Invalid credentials' }, { status: 401 });
      }
      return NextResponse.json({ ok: true, user: { id: user.staff_id, staff_id: user.staff_id, first_name: user.first_name, last_name: user.last_name, role: user.role, pin: user.pin, branch: user.branch || 'munuki' } });
    }

    return NextResponse.json({ ok: false, error: 'Invalid mode' }, { status: 400 });
  } catch (e: any) {
    return NextResponse.json({ ok: false, error: e?.message || String(e) }, { status: 500 });
  }
}
