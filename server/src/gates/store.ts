// Review gates' own tables: the lead time per review type, and what people decided about each flag. Suggestions are
// never stored. Who decided is kept for the audit trail only: readers get the role and the date, never the name.
import type { DatabaseSync } from 'node:sqlite';
import { GATE_TYPE_IDS, PLACEHOLDER_LEAD_DAYS, type GateType, type GateTypeId } from '../../../shared/gates.ts';
import type { Role, User } from '../../../shared/types.ts';
import { GATE_NAMES } from './rules.ts';

const ready = new WeakSet<DatabaseSync>();
export function ensureGateTables(db: DatabaseSync): void {
  if (ready.has(db)) return;
  db.exec(`
    create table if not exists gate_types (
      project_id text not null, id text not null, name text not null,
      lead_days integer not null, lead_confirmed integer not null default 0, lead_set_by_role text, lead_set_at text,
      enabled integer not null default 1,
      primary key (project_id, id)
    );
    create table if not exists gate_flags (
      project_id text not null, item_id text not null, type_id text not null,
      state text not null, reason text, text_hash text not null, origin text not null,
      decided_by text not null, decided_by_name text not null, decided_role text not null, decided_at text not null,
      primary key (project_id, item_id, type_id)
    );
  `);
  ready.add(db);
}

interface TypeRow { id: string; name: string; lead_days: number; lead_confirmed: number; lead_set_by_role: string | null; lead_set_at: string | null; enabled: number }

/** The six review types of a project, created with the placeholder lead time the first time they are read. */
export function gateTypes(db: DatabaseSync, projectId: string): GateType[] {
  ensureGateTables(db);
  const read = () => new Map((db.prepare('select * from gate_types where project_id = ?').all(projectId) as unknown as TypeRow[]).map((r) => [r.id, r]));
  let rows = read();
  if (GATE_TYPE_IDS.some((id) => !rows.has(id))) {
    const add = db.prepare('insert or ignore into gate_types (project_id, id, name, lead_days, lead_confirmed, enabled) values (?,?,?,?,0,1)');
    for (const id of GATE_TYPE_IDS) add.run(projectId, id, GATE_NAMES[id], PLACEHOLDER_LEAD_DAYS);
    rows = read();
  }
  return GATE_TYPE_IDS.map((id) => {
    const r = rows.get(id)!;
    return {
      id, name: r.name, leadDays: r.lead_days, leadConfirmed: !!r.lead_confirmed, enabled: !!r.enabled,
      ...(r.lead_set_by_role ? { leadSetByRole: r.lead_set_by_role as Role } : {}), ...(r.lead_set_at ? { leadSetAt: r.lead_set_at } : {}),
    };
  });
}

/** Saving a lead time confirms it, even when the number stays the same. */
export function saveLeadTime(db: DatabaseSync, projectId: string, id: GateTypeId, days: number, role: Role): void {
  db.prepare('update gate_types set lead_days = ?, lead_confirmed = 1, lead_set_by_role = ?, lead_set_at = ? where project_id = ? and id = ?')
    .run(days, role, new Date().toISOString(), projectId, id);
}
export function saveEnabled(db: DatabaseSync, projectId: string, id: GateTypeId, enabled: boolean): void {
  db.prepare('update gate_types set enabled = ? where project_id = ? and id = ?').run(enabled ? 1 : 0, projectId, id);
}

export interface Decision {
  itemId: string; typeId: GateTypeId; state: 'confirmed' | 'dismissed'; origin: 'rules' | 'person';
  reason?: string; textHash: string; role: Role; at: string;
}
interface FlagRow { item_id: string; type_id: string; state: string; reason: string | null; text_hash: string; origin: string; decided_role: string; decided_at: string }

export const flagKey = (itemId: string, typeId: string) => `${typeId}|${itemId}`;
export function decisions(db: DatabaseSync, projectId: string): Map<string, Decision> {
  ensureGateTables(db);
  const rows = db.prepare('select item_id, type_id, state, reason, text_hash, origin, decided_role, decided_at from gate_flags where project_id = ?').all(projectId) as unknown as FlagRow[];
  return new Map(rows.map((r) => [flagKey(r.item_id, r.type_id), {
    itemId: r.item_id, typeId: r.type_id as GateTypeId, state: r.state as Decision['state'], origin: r.origin as Decision['origin'],
    ...(r.reason ? { reason: r.reason } : {}), textHash: r.text_hash, role: r.decided_role as Role, at: r.decided_at,
  }]));
}

export function saveDecision(db: DatabaseSync, projectId: string, d: Omit<Decision, 'role' | 'at'>, user: User): void {
  db.prepare(`insert into gate_flags (project_id, item_id, type_id, state, reason, text_hash, origin, decided_by, decided_by_name, decided_role, decided_at)
    values (?,?,?,?,?,?,?,?,?,?,?)
    on conflict (project_id, item_id, type_id) do update set state = excluded.state, reason = excluded.reason, text_hash = excluded.text_hash,
      origin = excluded.origin, decided_by = excluded.decided_by, decided_by_name = excluded.decided_by_name, decided_role = excluded.decided_role, decided_at = excluded.decided_at`)
    .run(projectId, d.itemId, d.typeId, d.state, d.reason ?? null, d.textHash, d.origin, user.id, user.displayName, user.role, new Date().toISOString());
}
export function clearDecision(db: DatabaseSync, projectId: string, itemId: string, typeId: GateTypeId): void {
  db.prepare('delete from gate_flags where project_id = ? and item_id = ? and type_id = ?').run(projectId, itemId, typeId);
}
