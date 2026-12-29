// Project rewind: the eleven stage states as of an earlier time, by replaying the audit trail through the same moves the
// pipeline makes (pipeline/engine.ts, pipeline/ripple.ts, docs/refresh.ts, routes/intake.ts). Pure.
// The stages table holds only today's state. Where the replay ends somewhere else than that table, something moved the
// stage without a trace, so the stage is "unknown" from its last recorded move on.
import type { StageId, StageState } from '../../../shared/types.ts';
import type { RewindStage, RewindStageState } from '../../../shared/rewind.ts';
import { STAGES } from '../db/defaults.ts';
import { descendants, successors } from '../pipeline/common.ts';

export interface AuditRow { at: string; userId: string; userName: string; action: string; target?: string; detail?: string }
export interface RunRow { id: string; stage: StageId; status: string; startedAt: string; endedAt?: string }
export interface StageNow { stage: StageId; state: StageState }

const MODEL = new Set<StageId>(['understand', 'quality', 'design', 'backlog', 'tests', 'documents']);
const IDS = STAGES.map((s) => s.stage);
const isStage = (s: string | undefined): s is StageId => !!s && (IDS as string[]).includes(s);
export const NO_MODEL = 'No model step for this stage.';

interface Cell { state: RewindStageState; by?: string; at?: string; moved: string }
type Board = Map<StageId, Cell>;

/** Runs that ended without a finish or failure in the trail: the server stopped, and the run was closed later. */
export function brokenRuns(audit: AuditRow[], runs: RunRow[]): RunRow[] {
  const failed = new Map<StageId, number>();
  for (const a of audit) if (a.action === 'stage.run.failed' && isStage(a.target)) failed.set(a.target, (failed.get(a.target) ?? 0) + 1);
  return runs.filter((r) => r.status === 'failed' && r.endedAt).filter((r) => { const n = failed.get(r.stage) ?? 0; if (n) failed.set(r.stage, n - 1); return !n; });
}

function apply(b: Board, a: AuditRow): void {
  const get = (s: StageId) => b.get(s)!.state;
  const set = (s: StageId, state: RewindStageState, extra: Partial<Cell> = {}) => { b.set(s, { ...b.get(s)!, by: undefined, at: undefined, ...extra, state, moved: a.at }); };
  const t = a.target;
  if (a.action === 'intake.upload' || a.action === 'intake.version') {
    if (['locked', 'ready', 'error'].includes(get('intake'))) set('intake', 'awaiting-approval');
  } else if (a.action === 'documents.redraft-mark') {
    if (['approved', 'awaiting-approval', 'error'].includes(get('documents'))) set('documents', 'stale');
  } else if (a.action === 'ripple.approve') {
    const m = /stages: ([^.]*)\./.exec(a.detail ?? '');
    const list = m ? m[1].split(',').map((s) => s.trim()).filter((s) => s !== 'none') : undefined;
    for (const s of IDS) {
      if (s === 'intake' || !(list ? list.includes(s) : MODEL.has(s))) continue;
      if (['approved', 'awaiting-approval', 'error', 'unknown'].includes(get(s))) set(s, list ? 'stale' : 'unknown');
    }
  } else if (isStage(t)) {
    if (a.action === 'stage.run.start') set(t, 'running');
    else if (a.action === 'stage.run.failed') set(t, 'error');
    else if (a.action === 'stage.run') {
      if (!MODEL.has(t)) { if (get(t) === 'locked') set(t, 'ready'); return; }
      set(t, 'awaiting-approval');
      for (const d of descendants(t)) if (['approved', 'awaiting-approval'].includes(get(d))) set(d, 'stale');
    } else if (a.action === 'stage.approve') {
      set(t, 'approved', { by: a.userId, at: a.at });
      for (const s of successors(t)) if (get(s) === 'locked') set(s, 'ready');
    } else if (a.action === 'stage.reopen') {
      set(t, MODEL.has(t) || t === 'intake' ? 'awaiting-approval' : 'ready');
      for (const d of descendants(t)) if (get(d) === 'approved') set(d, 'stale');
    }
  }
}

/** Replay up to and including `at` (everything, without it). */
export function replay(audit: AuditRow[], broken: RunRow[], created: string, at?: string): Board {
  const b: Board = new Map(STAGES.map((s) => [s.stage, { state: s.stage === 'intake' ? 'ready' : 'locked', moved: created } as Cell]));
  const closed: AuditRow[] = broken.map((r) => ({ at: r.endedAt!, userId: '', userName: '', action: 'stage.run.failed', target: r.stage }));
  const rows = closed.length ? [...audit, ...closed].sort((x, y) => (x.at < y.at ? -1 : x.at > y.at ? 1 : 0)) : audit;
  for (const a of rows) { if (at !== undefined && a.at > at) break; apply(b, a); }
  return b;
}

export function stagesAt(audit: AuditRow[], runs: RunRow[], today: StageNow[], created: string, at: string, name: (id: string) => string): RewindStage[] {
  const broken = brokenRuns(audit, runs);
  const then = replay(audit, broken, created, at);
  const end = replay(audit, broken, created);
  return STAGES.map((s) => {
    const c = then.get(s.stage)!; const last = end.get(s.stage)!;
    const now = today.find((x) => x.stage === s.stage)?.state;
    const lost = now !== undefined && last.state !== now && at >= last.moved && !(last.moved === created && at === created);
    const out: RewindStage = { stage: s.stage, n: s.n, label: s.label, state: lost ? 'unknown' : c.state };
    if (out.state === 'approved') { if (c.by) out.approvedBy = name(c.by); if (c.at) out.approvedAt = c.at; }
    return out;
  });
}
