// What people decided about objectives and their links, and the last build status read from Jira. Rows exist only for
// what a person decided or added; everything else is worked out on each read. Names are stored beside the decision and
// in the audit log, and are never sent to the screen (report.ts sends the role and the date).
import type { DatabaseSync } from 'node:sqlite';
import type { Role, User } from '../../../shared/types.ts';

export function ensureObjectiveTables(db: DatabaseSync): void {
  db.exec(`create table if not exists objectives (
    project_id text not null, key text not null, source_ref text, text text not null, measure text, sentence_id text,
    state text not null, origin text not null, text_hash text not null, reason text,
    decided_role text, decided_by text, decided_by_name text, decided_at text not null,
    primary key (project_id, key))`);
  db.exec(`create table if not exists objective_links (
    project_id text not null, objective_key text not null, req_id text not null, state text not null, origin text not null, reason text,
    decided_role text, decided_by text, decided_by_name text, decided_at text not null,
    primary key (project_id, objective_key, req_id))`);
  db.exec(`create table if not exists objective_jira_status (
    project_id text not null, node_id text not null, jira_key text not null, status_name text, category text, read_at text not null,
    primary key (project_id, node_id))`);
}

export interface Decider { id: string; displayName: string; role: Role }
export const deciderOf = (u: User): Decider => ({ id: u.id, displayName: u.displayName, role: u.role });

export interface ObjectiveRow {
  key: string; sourceRef?: string; text: string; measure?: string; sentenceId?: string;
  state: 'suggested' | 'confirmed' | 'dismissed'; origin: 'document' | 'person'; textHash: string; reason?: string; role?: Role; at: string;
}
export interface LinkRow { key: string; reqId: string; state: 'confirmed' | 'dismissed' | 'removed'; origin: 'stated' | 'suggested' | 'person'; reason?: string; role?: Role; at: string }
/** category is absent when Jira answered without a status for the story's issue. */
export interface StatusRow { nodeId: string; jiraKey: string; statusName?: string; category?: 'new' | 'indeterminate' | 'done'; readAt: string }

type Raw = Record<string, string | null>;
const opt = <K extends string>(k: K, v: string | null): { [P in K]?: string } => (v ? { [k]: v } as { [P in K]?: string } : {});

export function objectiveRows(db: DatabaseSync, projectId: string): Map<string, ObjectiveRow> {
  const rows = db.prepare('select * from objectives where project_id = ? order by key').all(projectId) as Raw[];
  return new Map(rows.map((r) => [r.key!, {
    key: r.key!, ...opt('sourceRef', r.source_ref), text: r.text!, ...opt('measure', r.measure), ...opt('sentenceId', r.sentence_id),
    state: r.state as ObjectiveRow['state'], origin: r.origin as ObjectiveRow['origin'], textHash: r.text_hash!, ...opt('reason', r.reason),
    ...(r.decided_role ? { role: r.decided_role as Role } : {}), at: r.decided_at!,
  }]));
}

export function saveObjective(db: DatabaseSync, projectId: string, o: Omit<ObjectiveRow, 'role' | 'at'>, by: Decider, at: string): void {
  db.prepare(`insert or replace into objectives (project_id, key, source_ref, text, measure, sentence_id, state, origin, text_hash, reason, decided_role, decided_by, decided_by_name, decided_at)
    values (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
    .run(projectId, o.key, o.sourceRef ?? null, o.text, o.measure ?? null, o.sentenceId ?? null, o.state, o.origin, o.textHash, o.reason ?? null, by.role, by.id, by.displayName, at);
}

export function forgetObjective(db: DatabaseSync, projectId: string, key: string): void {
  db.prepare('delete from objectives where project_id = ? and key = ?').run(projectId, key);
}

export function linkRows(db: DatabaseSync, projectId: string): LinkRow[] {
  const rows = db.prepare('select * from objective_links where project_id = ? order by objective_key, req_id').all(projectId) as Raw[];
  return rows.map((r) => ({
    key: r.objective_key!, reqId: r.req_id!, state: r.state as LinkRow['state'], origin: r.origin as LinkRow['origin'], ...opt('reason', r.reason),
    ...(r.decided_role ? { role: r.decided_role as Role } : {}), at: r.decided_at!,
  }));
}

export function saveLink(db: DatabaseSync, projectId: string, l: Omit<LinkRow, 'role' | 'at'>, by: Decider, at: string): void {
  db.prepare(`insert or replace into objective_links (project_id, objective_key, req_id, state, origin, reason, decided_role, decided_by, decided_by_name, decided_at)
    values (?,?,?,?,?,?,?,?,?,?)`).run(projectId, l.key, l.reqId, l.state, l.origin, l.reason ?? null, by.role, by.id, by.displayName, at);
}

export function forgetLink(db: DatabaseSync, projectId: string, key: string, reqId: string): void {
  db.prepare('delete from objective_links where project_id = ? and objective_key = ? and req_id = ?').run(projectId, key, reqId);
}

export function statusRows(db: DatabaseSync, projectId: string): StatusRow[] {
  const rows = db.prepare('select * from objective_jira_status where project_id = ?').all(projectId) as Raw[];
  return rows.map((r) => ({ nodeId: r.node_id!, jiraKey: r.jira_key!, ...opt('statusName', r.status_name), ...(r.category ? { category: r.category as StatusRow['category'] } : {}), readAt: r.read_at! }));
}

/** A successful read replaces everything read before, so a status never outlives the read it came from. */
export function replaceStatuses(db: DatabaseSync, projectId: string, rows: StatusRow[]): void {
  db.prepare('delete from objective_jira_status where project_id = ?').run(projectId);
  const ins = db.prepare('insert into objective_jira_status (project_id, node_id, jira_key, status_name, category, read_at) values (?,?,?,?,?,?)');
  for (const r of rows) ins.run(projectId, r.nodeId, r.jiraKey, r.statusName ?? null, r.category ?? null, r.readAt);
}
