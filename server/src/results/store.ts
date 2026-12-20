// SQLite storage for test runs and results (tables test_runs and test_results).
import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type { TestRunSummary, TestResult, ResultStatus } from '../../../shared/types.ts';

export function ensureResultTables(db: DatabaseSync): void {
  db.exec(`
    create table if not exists test_runs (
      id text primary key, project_id text not null, source text not null, format text not null, label text not null,
      ran_at text not null, total integer not null default 0, passed integer not null default 0, failed integer not null default 0,
      skipped integer not null default 0, blocked integer not null default 0, unmatched integer not null default 0
    );
    create table if not exists test_results (
      id text primary key, run_id text not null, test_id text, name text not null, status text not null,
      duration_ms integer not null default 0, message text, ran_at text not null
    );
    create index if not exists test_runs_project on test_runs(project_id, ran_at);
    create index if not exists test_results_run on test_results(run_id);
    create index if not exists test_results_test on test_results(test_id);
  `);
  // origin: 'system' (the system under test) or 'reference' (the generated project's reference validator).
  // Older databases have no column; every run in them was recorded as a system run.
  const cols = db.prepare('pragma table_info(test_runs)').all() as { name: string }[];
  if (!cols.some((c) => c.name === 'origin')) db.exec("alter table test_runs add column origin text not null default 'system'");
}

/** Where a run's results came from. Anything other than 'reference' is a system run. */
export type RunOrigin = NonNullable<TestRunSummary['origin']>;
export const runOrigin = (v: unknown): RunOrigin => (v === 'reference' ? 'reference' : 'system');

export interface NewResult { testId?: string; name: string; status: ResultStatus; durationMs: number; message?: string }

/** Insert a run and its results in one transaction; totals are computed here. */
export function insertRun(db: DatabaseSync, run: Omit<TestRunSummary, 'id' | 'total' | 'passed' | 'failed' | 'skipped' | 'blocked' | 'unmatched'>, results: NewResult[]): TestRunSummary {
  const summary: TestRunSummary = {
    ...run, origin: runOrigin(run.origin), id: randomUUID(), total: results.length,
    // A flaky test passed in the end, so it counts as passed here; the dashboard lists it as flaky.
    passed: results.filter((r) => r.status === 'passed' || r.status === 'flaky').length,
    failed: results.filter((r) => r.status === 'failed').length,
    skipped: results.filter((r) => r.status === 'skipped').length,
    blocked: results.filter((r) => r.status === 'blocked').length,
    unmatched: results.filter((r) => !r.testId).length,
  };
  db.exec('begin');
  try {
    db.prepare('insert into test_runs (id, project_id, source, format, label, ran_at, total, passed, failed, skipped, blocked, unmatched, origin) values (?,?,?,?,?,?,?,?,?,?,?,?,?)')
      .run(summary.id, summary.projectId, summary.source, summary.format, summary.label, summary.ranAt, summary.total, summary.passed, summary.failed, summary.skipped, summary.blocked, summary.unmatched, summary.origin!);
    const ins = db.prepare('insert into test_results (id, run_id, test_id, name, status, duration_ms, message, ran_at) values (?,?,?,?,?,?,?,?)');
    for (const r of results) ins.run(randomUUID(), summary.id, r.testId ?? null, r.name, r.status, Math.max(0, Math.round(r.durationMs || 0)), r.message ?? null, summary.ranAt);
    db.exec('commit');
  } catch (err) {
    db.exec('rollback');
    throw err;
  }
  return summary;
}

type Row = Record<string, unknown>;
function toRun(r: Row): TestRunSummary {
  return {
    id: String(r.id), projectId: String(r.project_id), source: r.source as TestRunSummary['source'], format: r.format as TestRunSummary['format'],
    label: String(r.label), ranAt: String(r.ran_at), total: Number(r.total), passed: Number(r.passed), failed: Number(r.failed),
    skipped: Number(r.skipped), blocked: Number(r.blocked), unmatched: Number(r.unmatched), origin: runOrigin(r.origin),
  };
}
function toResult(r: Row): TestResult {
  return {
    id: String(r.id), runId: String(r.run_id), testId: r.test_id ? String(r.test_id) : undefined, name: String(r.name),
    status: r.status as ResultStatus, durationMs: Number(r.duration_ms), message: r.message ? String(r.message) : undefined, ranAt: String(r.ran_at),
  };
}

/** Runs of a project, newest first. */
export function listRuns(db: DatabaseSync, projectId: string): TestRunSummary[] {
  return (db.prepare('select * from test_runs where project_id = ? order by ran_at desc, rowid desc').all(projectId) as Row[]).map(toRun);
}
export function getRun(db: DatabaseSync, projectId: string, runId: string): TestRunSummary | undefined {
  const r = db.prepare('select * from test_runs where project_id = ? and id = ?').get(projectId, runId) as Row | undefined;
  return r ? toRun(r) : undefined;
}
export function runResults(db: DatabaseSync, runId: string): TestResult[] {
  return (db.prepare('select * from test_results where run_id = ? order by rowid').all(runId) as Row[]).map(toResult);
}
export function getResult(db: DatabaseSync, projectId: string, resultId: string): (TestResult & { runLabel: string }) | undefined {
  const r = db.prepare('select r.*, t.label as run_label from test_results r join test_runs t on t.id = r.run_id where t.project_id = ? and r.id = ?').get(projectId, resultId) as Row | undefined;
  return r ? { ...toResult(r), runLabel: String(r.run_label) } : undefined;
}
/** Every result of a project with the origin of its run, oldest first. */
export function projectResultsWithOrigin(db: DatabaseSync, projectId: string): (TestResult & { origin: RunOrigin })[] {
  const rows = db.prepare('select r.*, t.origin as run_origin from test_results r join test_runs t on t.id = r.run_id where t.project_id = ? order by r.ran_at, r.rowid').all(projectId) as Row[];
  return rows.map((r) => ({ ...toResult(r), origin: runOrigin(r.run_origin) }));
}
/** Every result of a project, oldest first. `origin` limits it to system or reference runs. */
export function projectResults(db: DatabaseSync, projectId: string, origin?: RunOrigin): TestResult[] {
  return projectResultsWithOrigin(db, projectId).filter((r) => !origin || r.origin === origin).map(({ origin: _o, ...r }) => r);
}
/** History of one test case, newest first. */
export function testHistory(db: DatabaseSync, projectId: string, testId: string): (TestResult & { runLabel: string; source: string })[] {
  return (db.prepare('select r.*, t.label as run_label, t.source as run_source from test_results r join test_runs t on t.id = r.run_id where t.project_id = ? and r.test_id = ? order by r.ran_at desc, r.rowid desc').all(projectId, testId) as Row[])
    .map((r) => ({ ...toResult(r), runLabel: String(r.run_label), source: String(r.run_source) }));
}

/** Delete a run and its results (hard delete: a mis-loaded run). Returns the run as it was, or undefined. */
export function deleteRun(db: DatabaseSync, projectId: string, runId: string): TestRunSummary | undefined {
  const run = getRun(db, projectId, runId);
  if (!run) return undefined;
  db.exec('begin');
  try {
    db.prepare('delete from test_results where run_id = ?').run(run.id);
    db.prepare('delete from test_runs where project_id = ? and id = ?').run(projectId, run.id);
    db.exec('commit');
  } catch (err) {
    db.exec('rollback');
    throw err;
  }
  return run;
}
