// Project rewind: everything one project's rewind is worked out from, read in one go and kept in memory while nothing
// has changed, so that playing the timeline does not read thousands of kept revisions again at every stop. Read-only.
import type { DatabaseSync } from 'node:sqlite';
import type { Ctx } from '../context.ts';
import type { Project, SourceDocType, StageId, StageState } from '../../../shared/types.ts';
import { displayNames, nameOf } from '../routes/present.ts';
import { buildLives, type EdgeEvent, type EdgeRow, type Item, type Life } from './asof.ts';
import { buildMoments } from './moments.ts';
import type { AuditRow, RunRow, StageNow } from './stages.ts';
import type { RewindMoment } from '../../../shared/rewind.ts';

export const RECORDING_KEY = 'rewind.recording-since';
type Row = Record<string, any>;

export interface DocRow { id: string; name?: string; docType?: SourceDocType; goneAt?: string; versions: { version: number; at: string; by?: string }[] }
export interface TestRunRow { id: string; label: string; at: string; ranAt: string; total: number; passed: number; failed: number }
export interface Book {
  project: Project; stamp: string; recordingSince: string;
  lives: Life[]; edges: EdgeRow[]; edgeEvents: EdgeEvent[];
  audit: AuditRow[]; runs: RunRow[]; stages: StageNow[]; docs: DocRow[]; testRuns: TestRunRow[];
  /** Test runs that were brought in and deleted again, by when they went. */
  goneRuns: number;
  name: (id: string) => string;
  moments: RewindMoment[];
}

const parse = <T,>(s: string, or: T): T => { try { return JSON.parse(s) as T; } catch { return or; } };

/** A cheap fingerprint of every table the book is read from. */
function stampOf(db: DatabaseSync, id: string): string {
  const one = (sql: string, ...a: string[]) => Object.values((db.prepare(sql).get(...a) ?? {}) as Row).join(',');
  return [
    one('select count(*), sum(rev), max(updated_at), max(created_at) from nodes where project_id = ?', id),
    one('select count(*), max(rowid) from node_history where project_id = ?', id),
    one('select max(seq) from node_tombstones where project_id = ?', id), one('select max(seq) from edge_history where project_id = ?', id),
    one('select count(*), max(rowid) from edges where project_id = ?', id), one('select count(*), max(rowid) from audit where project_id = ?', id),
    one('select count(*), max(rowid) from test_runs where project_id = ?', id), one("select group_concat(stage || state || coalesce(approved_at, '')) from stages where project_id = ?", id),
    one('select count(*), sum(current_version), group_concat(name || doc_type) from source_docs where project_id = ?', id), one("select group_concat(id || status) from runs where project_id = ?", id),
    one('select count(*), group_concat(display_name) from users'),
  ].join('|');
}

function read(ctx: Ctx, project: Project, stamp: string): Book {
  const { db } = ctx; const id = project.id;
  const all = (sql: string, ...a: string[]) => db.prepare(sql).all(...a) as Row[];
  const names = displayNames(db);
  const name = (x: string) => (x === 'system' ? 'the system' : nameOf(names, x) ?? x);
  const lives = buildLives(
    ctx.repo.nodes<Record<string, unknown>>(id) as Item[],
    all('select id, rev, at, by, snapshot from node_history where project_id = ?', id).map((r) => ({ id: r.id, rev: r.rev, at: r.at, by: r.by, item: parse<Item>(r.snapshot, {} as Item) })),
    all('select id, snapshot, revisions, created_at, deleted_at from node_tombstones where project_id = ? order by seq', id)
      .map((r) => ({ id: r.id, createdAt: r.created_at, deletedAt: r.deleted_at, item: parse<Item>(r.snapshot, {} as Item), revisions: parse(r.revisions, []) })),
  );
  const audit = all('select at, user_id, user_name, action, target, detail from audit where project_id = ? order by at, rowid', id)
    .map((r): AuditRow => ({ at: r.at, userId: r.user_id ?? '', userName: r.user_name ?? '', action: r.action, ...(r.target ? { target: r.target } : {}), ...(r.detail ? { detail: r.detail } : {}) }));
  const runs = all('select id, stage, status, started_at, data from runs where project_id = ? order by started_at', id)
    .map((r): RunRow => { const d = parse<Row>(r.data, {}); return { id: r.id, stage: r.stage as StageId, status: r.status, startedAt: r.started_at, ...(d.endedAt ? { endedAt: d.endedAt } : {}) }; });

  // Documents and test runs count from when they came into the project (the trail), not from the date written on them:
  // the sample's uploads are dated before its creation, and a test run may be weeks old when it is brought in.
  const came = new Map<string, string>(); const wentDoc = new Map<string, string>();
  for (const a of audit) {
    if (a.action === 'intake.upload' && a.target) came.set(`${a.target}:1`, a.at);
    else if (a.action === 'intake.version' && a.target) came.set(`${a.target}:${/\(version (\d+)/.exec(a.detail ?? '')?.[1] ?? ''}`, a.at);
    else if (a.action === 'intake.doc-delete' && a.target) wentDoc.set(a.target, a.at);
    else if (a.action.startsWith('results.') && a.target) came.set(a.target, came.get(a.target) ?? a.at);
  }
  const noEarlier = (t: string) => (t < project.createdAt ? project.createdAt : t);
  const docs = new Map<string, DocRow>(all('select id, name, doc_type from source_docs where project_id = ? order by created_at, rowid', id).map((d) => [d.id as string, { id: d.id, name: d.name, docType: d.doc_type, versions: [] }]));
  for (const v of all('select v.doc_id, v.version, v.uploaded_at, v.uploaded_by from source_doc_versions v join source_docs d on d.id = v.doc_id where d.project_id = ? order by v.version', id)) {
    docs.get(v.doc_id)!.versions.push({ version: v.version, at: came.get(`${v.doc_id}:${v.version}`) ?? noEarlier(v.uploaded_at), by: name(v.uploaded_by) });
  }
  for (const [docId, at] of wentDoc) {
    if (docs.has(docId)) continue;
    const versions = [...came].filter(([k]) => k.startsWith(`${docId}:`)).map(([k, t]) => ({ version: Number(k.slice(docId.length + 1)) || 1, at: t }));
    docs.set(docId, { id: docId, goneAt: at, versions });
  }
  const testRuns = all('select id, label, ran_at, total, passed, failed from test_runs where project_id = ? order by ran_at, rowid', id)
    .map((r): TestRunRow => ({ id: r.id, label: r.label, at: came.get(r.id) ?? noEarlier(r.ran_at), ranAt: r.ran_at, total: r.total, passed: r.passed, failed: r.failed }));

  const book = {
    project, stamp, recordingSince: ctx.repo.getSetting(RECORDING_KEY, new Date().toISOString()), lives, audit, runs, docs: [...docs.values()], testRuns, name,
    edges: all('select id, from_id, to_id, type, created_at from edges where project_id = ?', id).map((e): EdgeRow => ({ id: e.id, from: e.from_id, to: e.to_id, type: e.type, createdAt: e.created_at })),
    edgeEvents: all('select edge_id, from_id, to_id, type, op, created_at, at from edge_history where project_id = ? order by seq', id).map((e): EdgeEvent => ({ id: e.edge_id, from: e.from_id, to: e.to_id, type: e.type, op: e.op, createdAt: e.created_at, at: e.at })),
    stages: all('select stage, state from stages where project_id = ?', id).map((s): StageNow => ({ stage: s.stage as StageId, state: s.state as StageState })),
    goneRuns: audit.filter((a) => a.action === 'results.run-delete').length,
  };
  const moments = buildMoments({ project: { name: project.name, createdAt: project.createdAt, createdBy: project.createdBy, sample: project.sample }, audit, runs, lives, name, now: new Date().toISOString() });
  return { ...book, moments };
}

/** One book per project, for the last few projects looked at. */
export function makeLibrary(ctx: Ctx, keep = 3): (p: Project) => Book {
  const shelf = new Map<string, Book>();
  return (p) => {
    const stamp = `${stampOf(ctx.db, p.id)}|${p.name}`;
    let b = shelf.get(p.id);
    if (!b || b.stamp !== stamp) b = read(ctx, p, stamp);
    shelf.delete(p.id); shelf.set(p.id, b); // newest last
    if (shelf.size > keep) shelf.delete(shelf.keys().next().value!);
    return b;
  };
}
