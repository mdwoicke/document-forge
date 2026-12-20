// The test wall (shared/wall.ts): one tile per test case, grouped by capability, coloured by its latest state, with the
// dashboard's own verdict and a daily change line. Pure maths over the graph and stored results; no model calls.
//
// Evidence rule: the current state of every tile is read from buildDashboard (testStatus, its flaky list, its
// 'reference' caveat and its evidence mode), so the wall and the Test progress screen can never disagree. The state as
// of `since` is worked out from the same evidence, cut at that moment, with the dashboard's own helpers.
import type { Ctx } from '../context.ts';
import type { GraphNode, RequirementData, ResultStatus, TestData, CapabilityData } from '../../../shared/types.ts';
import type { TestWall, TileState, WallGroup, WallTile } from '../../../shared/wall.ts';
import { buildDashboard, flakiness, latest, perRun, selectEvidence, type Point } from './dashboard.ts';
import { ensureResultTables } from './store.ts';
import { buildGraph, capabilityOf } from '../docs/graph.ts';

export const UNLINKED = 'Not linked to a capability';
export const TILE_STATES: TileState[] = ['passed', 'failed', 'blocked', 'flaky', 'skipped', 'not-run', 'reference'];
const PASSING: ResultStatus[] = ['passed', 'flaky'];
const EXECUTED: ResultStatus[] = ['passed', 'failed', 'flaky'];
const PRIORITY: Record<WallTile['priority'], number> = { critical: 0, high: 1, medium: 2, low: 3 };
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const naturalId = (a: string, b: string) => a.localeCompare(b, 'en', { numeric: true });

export const emptyCounts = (): Record<TileState, number> => ({ passed: 0, failed: 0, blocked: 0, flaky: 0, skipped: 0, 'not-run': 0, reference: 0 });
/** "14 Dec" for a UTC calendar day (YYYY-MM-DD). */
export const dayLabel = (d: string) => `${Number(d.slice(8, 10))} ${MONTHS[Number(d.slice(5, 7)) - 1]}`;
/** One line, clipped near 140 characters at a word boundary. */
export function oneLine(text: string | undefined, max = 140): string | undefined {
  const t = (text ?? '').replace(/\s+/g, ' ').trim();
  if (!t) return undefined;
  if (t.length <= max) return t;
  const cut = t.slice(0, max - 1);
  const sp = cut.lastIndexOf(' ');
  return `${(sp > max * 0.6 ? cut.slice(0, sp) : cut).replace(/[\s,;:.-]+$/, '')}…`;
}

/**
 * A tile's state from a test's latest statuses, by the dashboard's rules:
 * - in a 'sample' project every pass is the shipped reference run: 'reference' (hatched, never green);
 * - a test with no executed result from the system but a passing reference validator result is 'reference'
 *   (the dashboard's 'reference' caveat); a blocked test stays blocked, since a person said so;
 * - a pass on a test the dashboard lists as flaky is 'flaky'.
 */
export function tileState(raw: ResultStatus | undefined, opts: { mode: 'real' | 'sample' | 'none'; referenceOnly: boolean; flaky: boolean }): TileState {
  if (raw === 'blocked' || raw === 'failed') return raw;
  if (opts.referenceOnly && !EXECUTED.includes(raw as ResultStatus)) return 'reference';
  if (!raw) return 'not-run';
  if (PASSING.includes(raw) && opts.mode === 'sample') return 'reference';
  if (raw === 'flaky' || (raw === 'passed' && opts.flaky)) return 'flaky';
  return raw;
}

export function buildWall(ctx: Ctx, projectId: string, now = new Date()): TestWall {
  ensureResultTables(ctx.db);
  const repo = ctx.repo;
  const project = repo.getProject(projectId);
  if (!project) throw new Error(`Project ${projectId} was not found.`);
  const dash = buildDashboard(ctx, projectId);
  // A light graph for the capability roll-up (no sources or results needed).
  const g = buildGraph({ project, nodes: repo.nodes(projectId), edges: repo.edges(projectId) });
  const tests = g.kind<TestData>('test');
  const testById = new Map(tests.map((t) => [t.id, t]));
  const planned = new Set(tests.map((t) => t.id));

  // ---- the same evidence the dashboard used, as points per run
  const evidence = selectEvidence(ctx.db, projectId, (id) => (testById.has(id) ? { layer: testById.get(id)!.data.layer } : undefined));
  const points = perRun(evidence.results, planned);
  const refPoints = perRun(evidence.validator, planned);
  const referenceOnly = new Set(dash.caveats?.find((c) => c.key === 'reference')?.nodeIds ?? []);
  const flakyNow = new Set(dash.flaky.map((f) => f.testId));
  const mode = dash.evidence ?? evidence.mode;

  // ---- since: the start of the latest results day before the most recent results day (UTC calendar days)
  const days = [...new Set([...evidence.results, ...evidence.validator].filter((r) => r.testId && planned.has(r.testId)).map((r) => r.ranAt.slice(0, 10)))].sort();
  const sinceDay = days.length >= 2 ? days[days.length - 2] : undefined;
  const since = sinceDay ? `${sinceDay}T00:00:00.000Z` : undefined;
  const before = (pts: Point[] | undefined) => (since && pts ? pts.filter((p) => p.ranAt < since) : undefined);
  const stateThen = (id: string): TileState => {
    const sys = before(points.get(id));
    const ref = before(refPoints.get(id));
    const raw = latest(sys)?.status;
    const refOnly = !EXECUTED.includes(raw as ResultStatus) && PASSING.includes(latest(ref)?.status as ResultStatus);
    return tileState(raw, { mode, referenceOnly: refOnly, flaky: !!flakiness(sys) });
  };

  // ---- tiles
  const moved = { passed: 0, failed: 0, newlyRun: 0, total: 0 };
  let movedReference = 0; let movedOther = 0;
  const groups = new Map<string, WallGroup & { order: string }>();
  for (const t of tests) {
    const raw = dash.testStatus?.[t.id];
    const isRefOnly = referenceOnly.has(t.id) && raw !== 'blocked';
    const state = tileState(raw, { mode, referenceOnly: isRefOnly, flaky: flakyNow.has(t.id) });
    const sysLatest = latest(points.get(t.id));
    const refLatest = latest(refPoints.get(t.id));
    const shown = state === 'reference' && isRefOnly ? refLatest : sysLatest;
    const reqs = g.out<RequirementData>(t.id, 'verifies').filter((n) => n.kind === 'requirement');
    const tile: WallTile = {
      testId: t.id, title: t.title, state,
      ...(state === 'reference' && shown ? { rawStatus: shown.status } : {}),
      priority: t.data.priority ?? 'medium',
      ...(shown ? { lastRunAt: shown.ranAt } : {}),
      ...((state === 'failed' || state === 'blocked') && oneLine(sysLatest?.message) ? { message: oneLine(sysLatest?.message) } : {}),
      storyIds: g.out(t.id, 'tests').filter((n) => n.kind === 'backlog').map((n) => n.id),
      reqIds: reqs.map((r) => r.id),
    };
    if (since) {
      const from = stateThen(t.id);
      if (from !== state) {
        tile.changed = { from, at: shown?.ranAt ?? since };
        moved.total++;
        let counted = false;
        if (state === 'passed') { moved.passed++; counted = true; }
        if (state === 'failed') { moved.failed++; counted = true; }
        if (state === 'reference' && from !== 'reference') { movedReference++; counted = true; }
        if (from === 'not-run') { moved.newlyRun++; counted = true; }
        if (!counted) movedOther++;
      }
    }

    // group: the first capability by number among the test's requirements
    const caps = reqs.map((r) => capabilityOf(g, r)).filter((c): c is GraphNode => !!c) as GraphNode<CapabilityData>[];
    const cap = caps.sort((a, b) => naturalId(a.data?.number ?? a.id, b.data?.number ?? b.id))[0];
    const key = cap ? `${cap.data?.number ?? cap.id} ${cap.title}` : UNLINKED;
    if (!groups.has(key)) groups.set(key, { key, title: cap ? cap.title : UNLINKED, tiles: [], counts: emptyCounts(), order: cap ? (cap.data?.number ?? cap.id) : '￿' });
    const grp = groups.get(key)!;
    grp.tiles.push(tile);
    grp.counts[state]++;
  }

  const ordered = [...groups.values()].sort((a, b) => naturalId(a.order, b.order));
  const counts = emptyCounts();
  for (const grp of ordered) {
    grp.tiles.sort((a, b) => PRIORITY[a.priority] - PRIORITY[b.priority] || naturalId(a.testId, b.testId));
    for (const s of TILE_STATES) counts[s] += grp.counts[s];
  }

  return {
    evidence: mode,
    verdict: { ready: dash.verdict.ready, sentence: dash.verdict.sentence },
    groups: ordered.map(({ order: _o, ...grp }) => grp),
    counts, total: tests.length,
    ...(since ? { since } : {}),
    moved,
    changeLine: changeLine({ days, sinceDay, moved, reference: movedReference, other: movedOther }),
    at: now.toISOString(),
    ...(dash.runs[0] ? { latestRunId: dash.runs[0].id } : {}),
  };
}

const n = (k: number, one: string, many = `${one}s`) => `${k} ${k === 1 ? one : many}`;
const joinWords = (parts: string[]) => (parts.length <= 1 ? parts.join('') : `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}`);

/**
 * The daily change line. moved.passed and moved.failed count tiles that are passed or failed now and were not at
 * `since`, including tests run for the first time; moved.newlyRun counts tests that had no result at `since`.
 * Passes against the reference only are said apart, never as "passed".
 */
export function changeLine(x: { days: string[]; sinceDay?: string; moved: TestWall['moved']; reference: number; other: number }): string {
  if (!x.days.length) return 'Nothing has run yet.';
  if (!x.sinceDay) return `Every result so far is from ${dayLabel(x.days[0])}.`;
  const when = dayLabel(x.sinceDay);
  if (!x.moved.total) return `No change since ${when}.`;
  const parts: string[] = [];
  if (x.moved.passed) parts.push(`${x.moved.passed} more passed`);
  if (x.moved.failed) parts.push(`${x.moved.failed} newly failed`);
  if (x.reference) parts.push(`${x.reference} more passed against the reference only`);
  if (x.moved.newlyRun) parts.push(`${x.moved.newlyRun} run for the first time`);
  if (x.other) parts.push(n(x.other, 'other change'));
  return `Since ${when}: ${joinWords(parts)}.`;
}
