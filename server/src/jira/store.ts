// Local tables of the Jira area. jira_links is owned by core (SPEC section 5); it is created here only
// if core has not created it yet, with the same columns. Missing columns are added, never dropped.
import type { DatabaseSync } from 'node:sqlite';

const TABLES: Record<string, { create: string; columns: Record<string, string> }> = {
  jira_links: {
    create: 'create table if not exists jira_links (project_id text not null, node_id text not null, jira_key text not null, jira_id text, pushed_hash text)',
    columns: { project_id: 'text', node_id: 'text', jira_key: 'text', jira_id: 'text', pushed_hash: 'text' },
  },
  jira_dry_runs: {
    create: 'create table if not exists jira_dry_runs (id text primary key, project_id text not null, created_at text not null, created_by text, expires_at text, plan_hash text, confirm_token text, used_at text, data text)',
    columns: { id: 'text', project_id: 'text', created_at: 'text', created_by: 'text', expires_at: 'text', plan_hash: 'text', confirm_token: 'text', used_at: 'text', data: 'text' },
  },
  jira_pushes: {
    create: 'create table if not exists jira_pushes (id text primary key, project_id text not null, dry_run_id text, pushed_at text not null, pushed_by text, data text, undo text, rolled_back integer default 0)',
    columns: { id: 'text', project_id: 'text', dry_run_id: 'text', pushed_at: 'text', pushed_by: 'text', data: 'text', undo: 'text', rolled_back: 'integer' },
  },
  // A person's choice of Jira parent for an item that has more than one parent in the backlog. Used by
  // the export and the push only; the backlog graph itself is never changed.
  jira_parent_choices: {
    create: 'create table if not exists jira_parent_choices (project_id text not null, child_id text not null, parent_id text not null, chosen_by text, chosen_at text, primary key (project_id, child_id))',
    columns: { project_id: 'text', child_id: 'text', parent_id: 'text', chosen_by: 'text', chosen_at: 'text' },
  },
};

const ensured = new WeakSet<DatabaseSync>();
/** Notes about columns that had to be added to tables created by another area. */
export const schemaNotes: string[] = [];

export function ensureTables(db: DatabaseSync): void {
  if (ensured.has(db)) return;
  for (const [name, t] of Object.entries(TABLES)) {
    db.exec(t.create);
    const have = new Set((db.prepare(`pragma table_info(${name})`).all() as { name: string }[]).map((c) => c.name));
    for (const [col, type] of Object.entries(t.columns)) {
      if (!have.has(col)) {
        db.exec(`alter table ${name} add column ${col} ${type}`);
        schemaNotes.push(`${name}.${col} was missing and has been added.`);
      }
    }
  }
  db.exec('create index if not exists jira_links_project on jira_links(project_id, node_id)');
  ensured.add(db);
}

export interface LinkRow { nodeId: string; jiraKey: string; jiraId?: string; pushedHash?: string }

export function getLinks(db: DatabaseSync, projectId: string): Map<string, LinkRow> {
  ensureTables(db);
  const rows = db.prepare('select node_id, jira_key, jira_id, pushed_hash from jira_links where project_id = ?').all(projectId) as { node_id: string; jira_key: string; jira_id: string | null; pushed_hash: string | null }[];
  return new Map(rows.map((r) => [r.node_id, { nodeId: r.node_id, jiraKey: r.jira_key, jiraId: r.jira_id ?? undefined, pushedHash: r.pushed_hash ?? undefined }]));
}

/** Delete-then-insert, because the core-created table may have no unique key on (project_id, node_id). */
export function saveLink(db: DatabaseSync, projectId: string, l: LinkRow): void {
  ensureTables(db);
  db.prepare('delete from jira_links where project_id = ? and node_id = ?').run(projectId, l.nodeId);
  db.prepare('insert into jira_links (project_id, node_id, jira_key, jira_id, pushed_hash) values (?, ?, ?, ?, ?)').run(projectId, l.nodeId, l.jiraKey, l.jiraId ?? null, l.pushedHash ?? null);
}

export function removeLink(db: DatabaseSync, projectId: string, nodeId: string): void {
  ensureTables(db);
  db.prepare('delete from jira_links where project_id = ? and node_id = ?').run(projectId, nodeId);
}

export interface DryRunRecord<T> { id: string; projectId: string; createdAt: string; createdBy: string; expiresAt: string; planHash: string; confirmToken: string; usedAt?: string; data: T }

export function saveDryRun<T>(db: DatabaseSync, r: DryRunRecord<T>): void {
  ensureTables(db);
  db.prepare('insert into jira_dry_runs (id, project_id, created_at, created_by, expires_at, plan_hash, confirm_token, used_at, data) values (?, ?, ?, ?, ?, ?, ?, ?, ?)')
    .run(r.id, r.projectId, r.createdAt, r.createdBy, r.expiresAt, r.planHash, r.confirmToken, r.usedAt ?? null, JSON.stringify(r.data));
}

export function getDryRun<T>(db: DatabaseSync, id: string): DryRunRecord<T> | undefined {
  ensureTables(db);
  const r = db.prepare('select * from jira_dry_runs where id = ?').get(id) as Record<string, string | null> | undefined;
  if (!r) return undefined;
  return { id: r.id!, projectId: r.project_id!, createdAt: r.created_at!, createdBy: r.created_by ?? '', expiresAt: r.expires_at ?? '', planHash: r.plan_hash ?? '', confirmToken: r.confirm_token ?? '', usedAt: r.used_at ?? undefined, data: JSON.parse(r.data ?? '{}') as T };
}

/** Marks a dry run used; returns false if it was already used (protects against a double push). */
export function claimDryRun(db: DatabaseSync, id: string, at: string): boolean {
  const res = db.prepare('update jira_dry_runs set used_at = ? where id = ? and used_at is null').run(at, id);
  return Number(res.changes) === 1;
}

export interface PushRecord<D, U> { id: string; projectId: string; dryRunId: string; pushedAt: string; pushedBy: string; data: D; undo: U; rolledBack: boolean }

export function savePush<D, U>(db: DatabaseSync, p: PushRecord<D, U>): void {
  ensureTables(db);
  db.prepare('delete from jira_pushes where id = ?').run(p.id);
  db.prepare('insert into jira_pushes (id, project_id, dry_run_id, pushed_at, pushed_by, data, undo, rolled_back) values (?, ?, ?, ?, ?, ?, ?, ?)')
    .run(p.id, p.projectId, p.dryRunId, p.pushedAt, p.pushedBy, JSON.stringify(p.data), JSON.stringify(p.undo), p.rolledBack ? 1 : 0);
}

export function listPushes<D, U>(db: DatabaseSync, projectId: string): PushRecord<D, U>[] {
  ensureTables(db);
  const rows = db.prepare('select * from jira_pushes where project_id = ? order by pushed_at desc, rowid desc').all(projectId) as Record<string, string | number | null>[];
  return rows.map((r) => ({
    id: String(r.id), projectId: String(r.project_id), dryRunId: String(r.dry_run_id ?? ''), pushedAt: String(r.pushed_at), pushedBy: String(r.pushed_by ?? ''),
    data: JSON.parse(String(r.data ?? '{}')) as D, undo: JSON.parse(String(r.undo ?? '{}')) as U, rolledBack: Number(r.rolled_back ?? 0) === 1,
  }));
}

export interface ParentChoice { childId: string; parentId: string; chosenBy: string; chosenAt: string }

export function getParentChoices(db: DatabaseSync, projectId: string): Map<string, ParentChoice> {
  ensureTables(db);
  const rows = db.prepare('select child_id, parent_id, chosen_by, chosen_at from jira_parent_choices where project_id = ?').all(projectId) as { child_id: string; parent_id: string; chosen_by: string | null; chosen_at: string | null }[];
  return new Map(rows.map((r) => [r.child_id, { childId: r.child_id, parentId: r.parent_id, chosenBy: r.chosen_by ?? '', chosenAt: r.chosen_at ?? '' }]));
}

/** parentId null clears the choice, so the default (the parent linked first) applies again. */
export function setParentChoice(db: DatabaseSync, projectId: string, childId: string, parentId: string | null, by: string, at: string): void {
  ensureTables(db);
  db.prepare('delete from jira_parent_choices where project_id = ? and child_id = ?').run(projectId, childId);
  if (parentId) db.prepare('insert into jira_parent_choices (project_id, child_id, parent_id, chosen_by, chosen_at) values (?, ?, ?, ?, ?)').run(projectId, childId, parentId, by, at);
}
