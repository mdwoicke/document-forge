// The side table of document changes (shared/docchange.ts). A record holds only what cannot be read back from the
// project: which document version it is about, the route worked out when it was made, who made it and when, and
// whether a person closed it. Every step state is computed live (changes/plan.ts); nothing here can drift.
// No names: the creator is kept as a user id and shown by display name at read time.
import { randomBytes } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type { ChangeRoute } from '../../../shared/docchange.ts';
import type { StageId } from '../../../shared/types.ts';

export interface ChangeRecord {
  id: string;
  projectId: string;
  docId: string;
  version: number;
  isNewVersion: boolean;
  route: ChangeRoute[];
  stages: StageId[];
  createdAt: string;
  createdBy: string; // user id
  closedAt?: string;
  closedAs?: 'done' | 'dismissed';
  closeReason?: string;
}

const ready = new WeakSet<DatabaseSync>();
export function ensureChangeTable(db: DatabaseSync): void {
  if (ready.has(db)) return;
  db.exec(`create table if not exists doc_changes (
    id text primary key, project_id text not null, doc_id text not null, version integer not null, new_version integer not null,
    route text not null, stages text not null, created_at text not null, created_by text not null,
    closed_at text, closed_as text, close_reason text)`);
  db.exec('create index if not exists doc_changes_project on doc_changes(project_id, created_at)');
  ready.add(db);
}

interface Row {
  id: string; project_id: string; doc_id: string; version: number; new_version: number; route: string; stages: string;
  created_at: string; created_by: string; closed_at: string | null; closed_as: string | null; close_reason: string | null;
}
function fromRow(r: Row): ChangeRecord {
  const c: ChangeRecord = {
    id: r.id, projectId: r.project_id, docId: r.doc_id, version: Number(r.version), isNewVersion: !!r.new_version,
    route: JSON.parse(r.route) as ChangeRoute[], stages: JSON.parse(r.stages) as StageId[], createdAt: r.created_at, createdBy: r.created_by,
  };
  if (r.closed_at) c.closedAt = r.closed_at;
  if (r.closed_as) c.closedAs = r.closed_as as 'done' | 'dismissed';
  if (r.close_reason) c.closeReason = r.close_reason;
  return c;
}

export function addChange(db: DatabaseSync, c: Omit<ChangeRecord, 'id'>): ChangeRecord {
  ensureChangeTable(db);
  const id = `chg_${randomBytes(6).toString('hex')}`;
  db.prepare('insert into doc_changes (id, project_id, doc_id, version, new_version, route, stages, created_at, created_by) values (?, ?, ?, ?, ?, ?, ?, ?, ?)')
    .run(id, c.projectId, c.docId, c.version, c.isNewVersion ? 1 : 0, JSON.stringify(c.route), JSON.stringify(c.stages), c.createdAt, c.createdBy);
  return { ...c, id };
}

export function listChanges(db: DatabaseSync, projectId: string): ChangeRecord[] {
  ensureChangeTable(db);
  return (db.prepare('select * from doc_changes where project_id = ? order by created_at desc, rowid desc').all(projectId) as unknown as Row[]).map(fromRow);
}

export function getChange(db: DatabaseSync, projectId: string, id: string): ChangeRecord | undefined {
  ensureChangeTable(db);
  const r = db.prepare('select * from doc_changes where project_id = ? and id = ?').get(projectId, id) as unknown as Row | undefined;
  return r ? fromRow(r) : undefined;
}

/** An open change about the same document version, so asking twice does not make two. */
export function openChangeFor(db: DatabaseSync, projectId: string, docId: string, version: number): ChangeRecord | undefined {
  ensureChangeTable(db);
  const r = db.prepare('select * from doc_changes where project_id = ? and doc_id = ? and version = ? and closed_at is null order by created_at desc limit 1').get(projectId, docId, version) as unknown as Row | undefined;
  return r ? fromRow(r) : undefined;
}

export function closeChange(db: DatabaseSync, projectId: string, id: string, as: 'done' | 'dismissed', reason: string | undefined, at: string): void {
  ensureChangeTable(db);
  db.prepare('update doc_changes set closed_at = ?, closed_as = ?, close_reason = ? where project_id = ? and id = ?').run(at, as, reason ?? null, projectId, id);
}
