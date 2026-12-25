// The map as it was last built, one per project, so opening a project or the page twice does not work it out twice. An
// entry is used only while nothing the map is made of has changed: that is told by a stamp read with a few small queries.
// When in doubt a thing is in the stamp: building once too often costs a second, an old map costs trust. In memory only.
import type { DatabaseSync } from 'node:sqlite';
import type { Ctx } from '../context.ts';
import type { AlertSummary, WaitMap } from '../../../shared/waitmap.ts';
import { localToday } from '../gates/dates.ts';
import { buildWaitMap, NOTHING_COMPARED, summaryOf } from './model.ts';
import { ensureWaitMapTables } from './store.ts';

const cache = new WeakMap<DatabaseSync, Map<string, { stamp: string; map: WaitMap }>>();
const entries = (db: DatabaseSync) => cache.get(db) ?? cache.set(db, new Map()).get(db)!;
/** For the tests: how many times a map was built because no entry could be used. */
export const cacheStats = { builds: 0 };

/** Each with the project id as its only value. Deleting and adding within one count shows in the times or the row numbers. */
const PARTS = [
  'select name, updated_at, settings from projects where id = ?',
  "select count(*), sum(rev), max(updated_at), max(created_at), sum(status = 'retired'), sum(rowid) from nodes where project_id = ?",
  'select count(*), max(created_at), sum(rowid), sum(length(note)) from edges where project_id = ?',
  'select count(*), sum(rowid) from citations where project_id = ?',
  "select group_concat(id || ' ' || name || ' ' || is_primary || ' ' || current_version, '|') from source_docs where project_id = ?",
  'select count(*), max(v.uploaded_at), sum(v.rowid), sum(v.sentence_count) from source_doc_versions v join source_docs d on d.id = v.doc_id where d.project_id = ?',
  "select group_concat(node_id || ' ' || jira_key, '|') from jira_links where project_id = ?",
  'select count(*), max(read_at), sum(rowid) from objective_jira_status where project_id = ?',
  // links added by hand are told as such
  "select count(*), max(rowid) from audit where project_id = ? and action = 'edge.add'",
  // names that are kept out: people in the documents
  'select count(*), max(read_at) from stakeholder_capture_read where project_id = ?',
  // and names people typed for a role, or left out (the seal's tag is new each time a record is saved)
  "select count(*), max(updated_at), group_concat(tag, '|') from stakeholder_edits where project_id = ?",
  'select count(*), sum(length(m.entries)) from intake_scrub_memory m join source_docs d on d.id = m.doc_id where d.project_id = ?',
  // this area's own tables
  'select count(*), max(decided_at), max(date_at), sum(rowid) from waitmap_links where project_id = ?',
  'select count(*), max(saved_at), sum(rowid), sum(length(snapshot)) from waitmap_baselines where project_id = ?',
  'select count(*), max(acked_at), sum(rowid) from waitmap_acks where project_id = ?',
  'select count(*), max(read_at), sum(rowid) from waitmap_jira_due where project_id = ?',
];

function stampOf(db: DatabaseSync, projectId: string, now: Date): string {
  ensureWaitMapTables(db);
  // a table another area has not made yet is a part of its own: the stamp changes when it appears
  const read = (sql: string, ...args: string[]) => { try { return JSON.stringify(db.prepare(sql).get(...args)); } catch { return 'no table'; } };
  return [localToday(now), read("select group_concat(id || ' ' || display_name, '|') from users"), ...PARTS.map((sql) => read(sql, projectId))].join('\n');
}

/** The same answer as buildWaitMap(), from memory when nothing changed. Shared between callers: never change it. */
export function currentWaitMap(ctx: Ctx, projectId: string, now: Date): WaitMap {
  const hit = entries(ctx.db).get(projectId);
  if (hit && hit.stamp === stampOf(ctx.db, projectId, now)) return { ...hit.map, generatedAt: now.toISOString() };
  cacheStats.builds++;
  const map = buildWaitMap(ctx, projectId, now);
  keepWaitMap(ctx, projectId, map, now);
  return map;
}

/** The alerts of the same map. Before a baseline exists nothing is compared, so nothing is built either. */
export function currentAlerts(ctx: Ctx, projectId: string, now: Date): AlertSummary {
  ensureWaitMapTables(ctx.db);
  if (!ctx.db.prepare('select 1 from waitmap_baselines where project_id = ? limit 1').get(projectId)) return NOTHING_COMPARED();
  return summaryOf(currentWaitMap(ctx, projectId, now));
}

/** Every write of this area calls it. */
export const forgetWaitMap = (db: DatabaseSync, projectId: string): void => { entries(db).delete(projectId); };
/** Also for a write, which answers with the map it just built. The stamp is read after building: nothing else can run in
 *  between, and the first build of all can make an empty table of another area. */
export function keepWaitMap(ctx: Ctx, projectId: string, map: WaitMap, now: Date): void {
  entries(ctx.db).set(projectId, { stamp: stampOf(ctx.db, projectId, now), map });
}
