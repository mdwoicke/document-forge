// The lasso_pins table: one row per pinned loop, shared by everyone on the project. The column is called project_id on
// purpose: deleting a project clears every table that has one (db/repo.ts deleteProject).
import type { DatabaseSync } from 'node:sqlite';
import type { LassoAction, LassoAnswer } from '../../../shared/lasso.ts';

export interface PinRow {
  id: string; n: number; userId: string; userRole: string;
  action?: LassoAction; ids: string[]; text?: string; path: string; tab?: string; note?: string; forRole?: string; answer?: LassoAnswer; at: string;
}

export function ensureLassoTable(db: DatabaseSync): void {
  db.exec(`create table if not exists lasso_pins (
    id text primary key,
    project_id text not null references projects(id) on delete cascade,
    n integer not null,
    user_id text not null,
    user_role text not null,
    body text not null,
    created_at text not null)`);
  db.exec('create index if not exists lasso_pins_project on lasso_pins(project_id, n)');
}

type Raw = { id: string; n: number; user_id: string; user_role: string; body: string; created_at: string };
const read = (r: Raw): PinRow[] => {
  try { return [{ ...(JSON.parse(r.body) as Omit<PinRow, 'id' | 'n' | 'userId' | 'userRole' | 'at'>), id: r.id, n: r.n, userId: r.user_id, userRole: r.user_role, at: r.created_at }]; } catch { return []; } // an unreadable pin is left out
};

export function lassoStore(db: DatabaseSync, projectId: string) {
  return {
    list: (): PinRow[] => (db.prepare('select * from lasso_pins where project_id = ? order by n').all(projectId) as unknown as Raw[]).flatMap(read),
    get: (id: string): PinRow | undefined => { const r = db.prepare('select * from lasso_pins where project_id = ? and id = ?').get(projectId, id) as unknown as Raw | undefined; return r && read(r)[0]; },
    count: () => (db.prepare('select count(*) as c from lasso_pins where project_id = ?').get(projectId) as { c: number }).c,
    add(p: Omit<PinRow, 'n'>): PinRow {
      const { id, userId, userRole, at, ...body } = p;
      const n = ((db.prepare('select max(n) as n from lasso_pins where project_id = ?').get(projectId) as { n: number | null }).n ?? 0) + 1;
      db.prepare('insert into lasso_pins (id, project_id, n, user_id, user_role, body, created_at) values (?,?,?,?,?,?,?)').run(id, projectId, n, userId, userRole, JSON.stringify(body), at);
      return { ...p, n };
    },
    remove: (id: string): void => { db.prepare('delete from lasso_pins where project_id = ? and id = ?').run(projectId, id); },
  };
}
