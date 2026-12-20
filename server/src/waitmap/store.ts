// This area's own tables: decisions on links and links people added, acknowledgements, and the due dates read from Jira
// (baselines are in baseline.ts). A row exists only for what a person did. Who did it is kept for the audit trail only:
// readers get the role and the date, never the name.
import type { DatabaseSync } from 'node:sqlite';
import type { Role, User } from '../../../shared/types.ts';
import { ensureObjectiveTables } from '../objectives/store.ts';

const ready = new WeakSet<DatabaseSync>();
export function ensureWaitMapTables(db: DatabaseSync): void {
  if (ready.has(db)) return;
  ensureObjectiveTables(db); // the status read from Jira is kept there
  db.exec(`
    create table if not exists waitmap_links (
      project_id text not null, link_id text not null, state text not null, origin text not null,
      waiting_id text not null, on_kind text not null, on_id text not null, on_label text, on_party text, on_date text,
      reason text, evidence_hash text, date_reason text, date_was text, date_role text, date_at text,
      decided_by text not null, decided_by_name text not null, decided_role text not null, decided_at text not null,
      primary key (project_id, link_id)
    );
    create table if not exists waitmap_baselines (
      id text primary key, project_id text not null, saved_at text not null, saved_by text not null, saved_by_name text not null,
      saved_role text not null, note text, snapshot text not null
    );
    create index if not exists waitmap_baselines_project on waitmap_baselines(project_id);
    create table if not exists waitmap_acks (
      project_id text not null, alert_key text not null, fingerprint text not null, acked_at text not null,
      acked_by text not null, acked_by_name text not null, acked_role text not null, note text,
      primary key (project_id, alert_key, fingerprint)
    );
    create table if not exists waitmap_jira_due (
      project_id text not null, node_id text not null, jira_key text not null, due_date text, read_at text not null,
      primary key (project_id, node_id)
    );
  `);
  ready.add(db);
}

type Raw = Record<string, string | null>;
const rows = (db: DatabaseSync, sql: string, ...args: string[]): Raw[] => { ensureWaitMapTables(db); return db.prepare(sql).all(...args) as Raw[]; };

// ---------- links ----------
export interface LinkRow {
  linkId: string; state: 'confirmed' | 'dismissed'; origin: 'rules' | 'person'; waiting: string;
  onKind: 'story' | 'party' | 'delivery' | 'question'; onId: string; onLabel?: string; onParty?: string; onDate?: string;
  reason?: string; evidenceHash?: string; dateReason?: string; dateWas?: string; dateRole?: string; dateAt?: string; role: Role; at: string;
}
/** Never reads the columns that name who decided. */
export function linkRows(db: DatabaseSync, projectId: string): LinkRow[] {
  const text = (k: string, v: string | null) => (v ? { [k]: v } : {});
  return rows(db, `select link_id, state, origin, waiting_id, on_kind, on_id, on_label, on_party, on_date, reason, evidence_hash, date_reason, date_was, date_role, date_at, decided_role, decided_at
    from waitmap_links where project_id = ? order by rowid`, projectId).map((r) => ({
    linkId: r.link_id!, state: r.state as LinkRow['state'], origin: r.origin as LinkRow['origin'], waiting: r.waiting_id!, onKind: r.on_kind as LinkRow['onKind'], onId: r.on_id!,
    ...text('onLabel', r.on_label), ...text('onParty', r.on_party), ...text('onDate', r.on_date), ...text('reason', r.reason), ...text('evidenceHash', r.evidence_hash),
    ...text('dateReason', r.date_reason), ...text('dateWas', r.date_was), ...text('dateRole', r.date_role), ...text('dateAt', r.date_at), role: r.decided_role as Role, at: r.decided_at!,
  }));
}
export function saveLink(db: DatabaseSync, projectId: string, l: Omit<LinkRow, 'role' | 'at' | 'dateReason' | 'dateWas' | 'dateRole' | 'dateAt'>, by: User, at = new Date().toISOString()): void {
  ensureWaitMapTables(db);
  db.prepare(`insert or replace into waitmap_links (project_id, link_id, state, origin, waiting_id, on_kind, on_id, on_label, on_party, on_date, reason, evidence_hash, decided_by, decided_by_name, decided_role, decided_at)
    values (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
    .run(projectId, l.linkId, l.state, l.origin, l.waiting, l.onKind, l.onId, l.onLabel ?? null, l.onParty ?? null, l.onDate ?? null, l.reason ?? null, l.evidenceHash ?? null, by.id, by.displayName, by.role, at);
}
export function forgetLink(db: DatabaseSync, projectId: string, linkId: string): void {
  db.prepare('delete from waitmap_links where project_id = ? and link_id = ?').run(projectId, linkId);
}
/** One delivery has one date, however many stories wait on it. */
export function saveDeliveryDate(db: DatabaseSync, projectId: string, deliveryId: string, date: string, was: string, reason: string, by: User, at = new Date().toISOString()): void {
  db.prepare("update waitmap_links set on_date = ?, date_was = ?, date_reason = ?, date_role = ?, date_at = ? where project_id = ? and on_id = ? and origin = 'person'")
    .run(date, was, reason, by.role, at, projectId, deliveryId);
}

// ---------- acknowledgements ----------
export interface AckRow { key: string; fingerprint: string; at: string; role: Role; note?: string }
export function ackRows(db: DatabaseSync, projectId: string): AckRow[] {
  return rows(db, 'select alert_key, fingerprint, acked_at, acked_role, note from waitmap_acks where project_id = ? order by acked_at, rowid', projectId)
    .map((r) => ({ key: r.alert_key!, fingerprint: r.fingerprint!, at: r.acked_at!, role: r.acked_role as Role, ...(r.note ? { note: r.note } : {}) }));
}
export function saveAck(db: DatabaseSync, projectId: string, a: { key: string; fingerprint: string; note?: string }, by: User, at = new Date().toISOString()): void {
  ensureWaitMapTables(db);
  db.prepare('insert or replace into waitmap_acks (project_id, alert_key, fingerprint, acked_at, acked_by, acked_by_name, acked_role, note) values (?,?,?,?,?,?,?,?)')
    .run(projectId, a.key, a.fingerprint, at, by.id, by.displayName, by.role, a.note ?? null);
}

// ---------- due dates read from Jira ----------
export interface DueRow { nodeId: string; jiraKey: string; due?: string; readAt: string }
export function dueRows(db: DatabaseSync, projectId: string): DueRow[] {
  return rows(db, 'select node_id, jira_key, due_date, read_at from waitmap_jira_due where project_id = ?', projectId)
    .map((r) => ({ nodeId: r.node_id!, jiraKey: r.jira_key!, ...(r.due_date ? { due: r.due_date } : {}), readAt: r.read_at! }));
}
/** A read replaces everything read before, as the status table does, so a date never outlives the read it came from. */
export function replaceDue(db: DatabaseSync, projectId: string, list: DueRow[]): void {
  ensureWaitMapTables(db);
  db.prepare('delete from waitmap_jira_due where project_id = ?').run(projectId);
  const ins = db.prepare('insert into waitmap_jira_due (project_id, node_id, jira_key, due_date, read_at) values (?,?,?,?,?)');
  for (const r of list) ins.run(projectId, r.nodeId, r.jiraKey, r.due ?? null, r.readAt);
}
