// A person's placement of an impact pin item: on a step, on the whole flow, or set aside. Kept in a side table made
// on first use; a move whose step or item is gone is ignored when pins are read (the suggestion shows again).
import type { DatabaseSync } from 'node:sqlite';

export interface PinMove {
  flowId: string;
  itemId: string;
  /** null: the whole flow (or set aside). */
  stepId: string | null;
  setAside: boolean;
  movedBy: string;
  movedAt: string;
}

export function ensureMovesTable(db: DatabaseSync): void {
  db.exec(`create table if not exists flow_pin_moves (
    project_id text not null, flow_id text not null, item_id text not null, step_id text, set_aside integer not null default 0,
    moved_by text not null, moved_at text not null,
    primary key (project_id, flow_id, item_id))`);
}

interface Row { flow_id: string; item_id: string; step_id: string | null; set_aside: number; moved_by: string; moved_at: string }

const fromRow = (r: Row): PinMove => ({ flowId: r.flow_id, itemId: r.item_id, stepId: r.step_id, setAside: !!r.set_aside, movedBy: r.moved_by, movedAt: r.moved_at });

/** Every move of a project (or of one flow). Reads nothing and creates nothing when the table does not exist yet. */
export function listMoves(db: DatabaseSync, projectId: string, flowId?: string): PinMove[] {
  const has = db.prepare(`select name from sqlite_master where type='table' and name='flow_pin_moves'`).get();
  if (!has) return [];
  const rows = (flowId
    ? db.prepare('select * from flow_pin_moves where project_id = ? and flow_id = ? order by flow_id, item_id').all(projectId, flowId)
    : db.prepare('select * from flow_pin_moves where project_id = ? order by flow_id, item_id').all(projectId)) as unknown as Row[];
  return rows.map(fromRow);
}

export function putMove(db: DatabaseSync, projectId: string, m: PinMove): void {
  ensureMovesTable(db);
  db.prepare(`insert into flow_pin_moves (project_id, flow_id, item_id, step_id, set_aside, moved_by, moved_at) values (?, ?, ?, ?, ?, ?, ?)
    on conflict(project_id, flow_id, item_id) do update set step_id = excluded.step_id, set_aside = excluded.set_aside, moved_by = excluded.moved_by, moved_at = excluded.moved_at`)
    .run(projectId, m.flowId, m.itemId, m.setAside ? null : m.stepId, m.setAside ? 1 : 0, m.movedBy, m.movedAt);
}

/** Remove a move; true when there was one. */
export function deleteMove(db: DatabaseSync, projectId: string, flowId: string, itemId: string): boolean {
  ensureMovesTable(db);
  return Number(db.prepare('delete from flow_pin_moves where project_id = ? and flow_id = ? and item_id = ?').run(projectId, flowId, itemId).changes) > 0;
}
