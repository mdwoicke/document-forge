// The home_tiles table: one row per tile, owned by one person on one project. The column is called project_id on
// purpose: deleting a project clears every table that has one (db/repo.ts deleteProject), and the foreign key backs that up.
// A removed tile is kept for an hour so Undo can put it back where it was, with its name and size.
import type { DatabaseSync } from 'node:sqlite';
import type { AskRef } from '../../../shared/ask.ts';
import type { PinnableBlock, TileSize } from '../../../shared/hometiles.ts';
import type { Want } from './pick.ts';

export type TileSource = { kind: 'live'; recipeId: string; question: string; asked: string; want: Want } | { kind: 'snapshot'; question: string; want: Want };
export interface TileRow {
  id: string; projectId: string; userId: string; position: number;
  /** the person's own name for it */
  title: string | null;
  size: TileSize; source: TileSource; block: PinnableBlock; refs: AskRef[]; keys: string[];
  /** when the numbers in the stored copy were read */
  asOf: string;
}
const KEEP_REMOVED_MS = 60 * 60_000;

export function ensureTileTable(db: DatabaseSync): void {
  db.exec(`create table if not exists home_tiles (
    id text primary key,
    project_id text not null references projects(id) on delete cascade,
    user_id text not null,
    position integer not null,
    title text,
    size text not null,
    source text not null,
    block text not null,
    refs text not null,
    pin_keys text not null,
    as_of text not null,
    created_at text not null,
    removed_at text)`);
  db.exec('create index if not exists home_tiles_owner on home_tiles(project_id, user_id, position)');
}

type Raw = Record<string, string | number | null>;
const read = (r: Raw): TileRow | undefined => {
  try {
    return {
      id: r.id as string, projectId: r.project_id as string, userId: r.user_id as string, position: r.position as number, title: r.title as string | null, size: r.size as TileSize,
      source: JSON.parse(r.source as string), block: JSON.parse(r.block as string), refs: JSON.parse(r.refs as string), keys: JSON.parse(r.pin_keys as string), asOf: r.as_of as string,
    };
  } catch { return undefined; } // an unreadable tile is left out
};

/** One person's tiles on one project. Every read and write goes through here, so none can reach another person's. */
export function tileStore(db: DatabaseSync, projectId: string, userId: string) {
  const mine = 'project_id = ? and user_id = ?';
  const one = (id: string, removed = false) => {
    const r = db.prepare(`select * from home_tiles where id = ? and ${mine} and removed_at is ${removed ? 'not null' : 'null'}`).get(id, projectId, userId) as Raw | undefined;
    return r && read(r);
  };
  return {
    list: (): TileRow[] => (db.prepare(`select * from home_tiles where ${mine} and removed_at is null order by position, created_at`).all(projectId, userId) as Raw[]).map(read).filter((t): t is TileRow => !!t),
    get: (id: string) => one(id),
    getRemoved: (id: string) => one(id, true),
    add(t: Omit<TileRow, 'projectId' | 'userId' | 'position'>): void {
      const last = (db.prepare(`select max(position) as n from home_tiles where ${mine} and removed_at is null`).get(projectId, userId) as { n: number | null }).n;
      db.prepare('insert into home_tiles (id, project_id, user_id, position, title, size, source, block, refs, pin_keys, as_of, created_at) values (?,?,?,?,?,?,?,?,?,?,?,?)')
        .run(t.id, projectId, userId, (last ?? -1) + 1, t.title, t.size, JSON.stringify(t.source), JSON.stringify(t.block), JSON.stringify(t.refs), JSON.stringify(t.keys), t.asOf, new Date().toISOString());
    },
    edit(id: string, title: string | null, size: TileSize): void { db.prepare(`update home_tiles set title = ?, size = ? where id = ? and ${mine}`).run(title, size, id, projectId, userId); },
    keepCopy(id: string, block: PinnableBlock, refs: AskRef[], asOf: string): void { db.prepare(`update home_tiles set block = ?, refs = ?, as_of = ? where id = ? and ${mine}`).run(JSON.stringify(block), JSON.stringify(refs), asOf, id, projectId, userId); },
    order(ids: string[]): void { const up = db.prepare(`update home_tiles set position = ? where id = ? and ${mine}`); ids.forEach((id, i) => up.run(i, id, projectId, userId)); },
    remove(id: string): void {
      const now = Date.now();
      db.prepare(`delete from home_tiles where ${mine} and removed_at < ?`).run(projectId, userId, new Date(now - KEEP_REMOVED_MS).toISOString());
      db.prepare(`update home_tiles set removed_at = ? where id = ? and ${mine}`).run(new Date(now).toISOString(), id, projectId, userId);
    },
    restore(id: string): void { db.prepare(`update home_tiles set removed_at = null where id = ? and ${mine}`).run(id, projectId, userId); },
  };
}
export type TileStore = ReturnType<typeof tileStore>;
