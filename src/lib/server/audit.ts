import { randomUUID } from 'node:crypto';
import { getSql } from '@/lib/neon';
import type { Session } from './session';

/** Never the reason a sale fails: a log that cannot be written is reported and dropped. */
export async function audit(
  s: Session,
  action: string,
  entity: string,
  id: string | null,
  name: string,
  description: string,
): Promise<void> {
  try {
    await getSql().query(
      `INSERT INTO audit_logs (id, staff_id, staff_name, staff_role, action, entity_type, entity_id, entity_name, description)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
      [randomUUID(), s.staff_id, s.name, s.role, action, entity, id, name, description],
    );
  } catch (e) {
    console.error('audit log not written', e);
  }
}
