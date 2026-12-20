// The test wall (results/wall.ts): tile states under the evidence rule, grouping by capability, messages, the daily
// change line, and agreement with the dashboard's own figures.
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { FakeRepo, fakeCtx } from '../automation/test-support/fake-repo.ts';
import { seedEligibilityGraph } from '../automation/test-support/seed-graph.ts';
import type { Project } from '../../../shared/types.ts';
import type { TestWall, WallTile } from '../../../shared/wall.ts';
import { recordManualResults, ingestReport } from './ingest.ts';
import { buildDashboard } from './dashboard.ts';
import { buildWall, changeLine, oneLine, UNLINKED } from './wall.ts';

let dir: string; let repo: FakeRepo; let ctx: ReturnType<typeof fakeCtx>; let project: Project;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'forge-wall-'));
  repo = new FakeRepo();
  project = seedEligibilityGraph(repo);
  ctx = fakeCtx(repo, dir);
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

type S = 'passed' | 'failed' | 'blocked' | 'skipped';
const tc = (n: number) => `TC-${String(n).padStart(4, '0')}`;
function day(date: string, entries: [number, S, string?][]): void {
  recordManualResults(ctx, project, 'tester', { label: `Run ${date}`, ranAt: `${date}T16:00:00Z`, results: entries.map(([n, status, note]) => ({ testId: tc(n), status, note })) });
}
const junit = (status: 'pass' | 'fail', id = 'TC-0001') => `<testsuite name="x"><testcase name="${id} Valid daily file">${status === 'fail' ? '<failure message="boom"/>' : ''}</testcase></testsuite>`;
const tile = (w: TestWall, id: string): WallTile => w.groups.flatMap((g) => g.tiles).find((t) => t.testId === id)!;

describe('evidence none', () => {
  it('shows every test not run, says nothing has run, and keeps the dashboard verdict', () => {
    const w = buildWall(ctx, project.id);
    expect(w.evidence).toBe('none');
    expect(w.total).toBe(24);
    expect(w.counts['not-run']).toBe(24);
    expect(w.changeLine).toBe('Nothing has run yet.');
    expect(w.since).toBeUndefined();
    expect(w.latestRunId).toBeUndefined();
    expect(w.verdict).toEqual({ ready: false, sentence: buildDashboard(ctx, project.id).verdict.sentence });
  });
});

describe('tile states', () => {
  it('a real pass is green, a failure carries its message on one line, and the counts agree with the dashboard', () => {
    day('2026-11-02', [[1, 'passed'], [7, 'failed'], [21, 'blocked', 'The download service is down\nin the test environment.']]);
    recordManualResults(ctx, project, 'tester', { ranAt: '2026-11-02T17:00:00Z', results: [{ testId: 'TC-0011', status: 'failed', note: `Trailer count ${'is wrong '.repeat(30)}` }] });
    const w = buildWall(ctx, project.id);
    const d = buildDashboard(ctx, project.id);
    expect(w.evidence).toBe('real');
    expect(tile(w, 'TC-0001')).toMatchObject({ state: 'passed', lastRunAt: '2026-11-02T16:00:00.000Z' });
    expect(tile(w, 'TC-0001').rawStatus).toBeUndefined();
    expect(tile(w, 'TC-0001').message).toBeUndefined();
    expect(tile(w, 'TC-0007').state).toBe('failed');
    expect(tile(w, 'TC-0021')).toMatchObject({ state: 'blocked', message: 'The download service is down in the test environment.' });
    const long = tile(w, 'TC-0011').message!;
    expect(long.length).toBeLessThanOrEqual(140);
    expect(long.endsWith('…')).toBe(true);
    expect(long).not.toContain('\n');
    expect(tile(w, 'TC-0002').state).toBe('not-run');
    // the wall and the dashboard never disagree
    expect(w.counts.passed + w.counts.flaky).toBe(d.totals.passed);
    expect(w.counts.failed).toBe(d.totals.failed);
    expect(w.counts.blocked).toBe(d.totals.blocked);
    expect(w.counts['not-run'] + w.counts.skipped + w.counts.reference).toBe(d.totals.notRun);
    expect(w.verdict.sentence).toBe(d.verdict.sentence);
    expect(w.latestRunId).toBe(d.runs[0].id);
  });

  it('a pass from the reference validator is hatched, never green, until the system runs the test', () => {
    ingestReport(ctx, project, junit('pass'), { source: 'post', origin: 'reference', ranAt: '2026-11-02T10:00:00Z' });
    let w = buildWall(ctx, project.id);
    expect(tile(w, 'TC-0001')).toMatchObject({ state: 'reference', rawStatus: 'passed', lastRunAt: '2026-11-02T10:00:00.000Z' });
    expect(w.counts.passed).toBe(0);
    ingestReport(ctx, project, junit('fail'), { source: 'post', ranAt: '2026-11-03T10:00:00Z' });
    w = buildWall(ctx, project.id);
    expect(tile(w, 'TC-0001')).toMatchObject({ state: 'failed', message: 'boom' });
  });

  it('the shipped reference run of the sample draws every pass hatched; a real run wins over it', () => {
    ingestReport(ctx, project, junit('pass'), { source: 'sample', ranAt: '2026-11-02T10:00:00Z' });
    ingestReport(ctx, project, junit('fail', 'TC-0002'), { source: 'sample', ranAt: '2026-11-02T10:00:00Z' });
    let w = buildWall(ctx, project.id);
    expect(w.evidence).toBe('sample');
    expect(w.verdict.ready).toBe(false);
    expect(tile(w, 'TC-0001')).toMatchObject({ state: 'reference', rawStatus: 'passed' });
    expect(tile(w, 'TC-0002').state).toBe('failed');
    expect(w.counts.passed).toBe(0);
    day('2026-11-03', [[1, 'passed']]);
    w = buildWall(ctx, project.id);
    expect(w.evidence).toBe('real');
    expect(tile(w, 'TC-0001').state).toBe('passed');
    expect(tile(w, 'TC-0002').state).toBe('not-run');
  });

  it('a test that flips is flaky, not green', () => {
    day('2026-11-02', [[3, 'passed']]);
    day('2026-11-03', [[3, 'failed']]);
    day('2026-11-04', [[3, 'passed']]);
    const w = buildWall(ctx, project.id);
    expect(tile(w, 'TC-0003').state).toBe('flaky');
    expect(buildDashboard(ctx, project.id).flaky.map((f) => f.testId)).toContain('TC-0003');
  });
});

describe('grouping', () => {
  it('groups by capability in number order, tiles by priority then id, with the unlinked group last', () => {
    const w = buildWall(ctx, project.id);
    expect(w.groups.map((g) => g.key)).toEqual(['1 Receive Eligibility File', '2 Validate Eligibility Records', '3 Eligibility Load', UNLINKED]);
    expect(w.groups[3].title).toBe(UNLINKED);
    expect(w.groups[3].tiles.map((t) => t.testId)).toEqual(['TC-0024']);
    const first = w.groups[0].tiles;
    expect(first.map((t) => t.testId)).toEqual(['TC-0001', 'TC-0002', 'TC-0003', 'TC-0020', 'TC-0023']);
    expect(first.map((t) => t.priority)).toEqual(['high', 'high', 'medium', 'medium', 'low']);
    expect(tile(w, 'TC-0004')).toMatchObject({ storyIds: ['STO-002'], reqIds: ['REQ-004'] });
    expect(tile(w, 'TC-0024')).toMatchObject({ storyIds: [], reqIds: [] });
    expect(w.groups.reduce((s, g) => s + g.tiles.length, 0)).toBe(24);
    expect(w.groups[0].counts['not-run']).toBe(5);
  });
  it('a test verifying requirements in two capabilities goes in the first by number', () => {
    repo.addEdge(project.id, 'TC-0013', 'REQ-001', 'verifies'); // TC-0013 also verifies REQ-009 (capability 3)
    const w = buildWall(ctx, project.id);
    expect(w.groups[0].tiles.map((t) => t.testId)).toContain('TC-0013');
    expect(w.groups[2].tiles.map((t) => t.testId)).not.toContain('TC-0013');
  });
});

describe('the daily change line', () => {
  it('one day of results: no comparison yet', () => {
    day('2026-12-14', [[1, 'passed']]);
    const w = buildWall(ctx, project.id);
    expect(w.since).toBeUndefined();
    expect(w.changeLine).toBe('Every result so far is from 14 Dec.');
    expect(tile(w, 'TC-0001').changed).toBeUndefined();
  });

  it('compares with the state at the start of the results day before the latest one', () => {
    day('2026-12-12', [[1, 'passed'], [2, 'failed'], [3, 'passed'], [4, 'failed']]);
    day('2026-12-14', [[2, 'passed'], [5, 'passed']]);
    day('2026-12-15', [[3, 'failed'], [6, 'failed'], [7, 'blocked', 'No test data.']]);
    const w = buildWall(ctx, project.id);
    expect(w.since).toBe('2026-12-14T00:00:00.000Z');
    // TC-0002 failed -> passed; TC-0005 first run, passed; TC-0003 passed -> failed; TC-0006 first run, failed; TC-0007 first run, blocked
    expect(tile(w, 'TC-0002').changed).toEqual({ from: 'failed', at: '2026-12-14T16:00:00.000Z' });
    expect(tile(w, 'TC-0003').changed).toEqual({ from: 'passed', at: '2026-12-15T16:00:00.000Z' });
    expect(tile(w, 'TC-0005').changed?.from).toBe('not-run');
    expect(tile(w, 'TC-0001').changed).toBeUndefined();
    expect(tile(w, 'TC-0004').changed).toBeUndefined();
    expect(w.moved).toEqual({ passed: 2, failed: 2, newlyRun: 3, total: 5 });
    expect(w.changeLine).toBe('Since 14 Dec: 2 more passed, 2 newly failed and 3 run for the first time.');
  });

  it('says so when nothing changed', () => {
    day('2026-12-12', [[1, 'passed']]);
    day('2026-12-14', [[1, 'passed']]);
    day('2026-12-15', [[1, 'passed']]);
    const w = buildWall(ctx, project.id);
    expect(w.moved.total).toBe(0);
    expect(w.changeLine).toBe('No change since 14 Dec.');
  });

  it('two results days: everything since the first is new', () => {
    day('2026-12-14', [[1, 'passed']]);
    day('2026-12-15', [[2, 'failed']]);
    const w = buildWall(ctx, project.id);
    expect(w.since).toBe('2026-12-14T00:00:00.000Z');
    expect(w.changeLine).toBe('Since 14 Dec: 1 more passed, 1 newly failed and 2 run for the first time.');
  });

  it('passes against the reference only are never said to have passed', () => {
    expect(changeLine({ days: ['2026-12-14', '2026-12-15'], sinceDay: '2026-12-14', moved: { passed: 0, failed: 1, newlyRun: 4, total: 4 }, reference: 3, other: 0 }))
      .toBe('Since 14 Dec: 1 newly failed, 3 more passed against the reference only and 4 run for the first time.');
  });

  it('clips a message to one line', () => {
    expect(oneLine('  a\n b  ')).toBe('a b');
    expect(oneLine('')).toBeUndefined();
    expect(oneLine('word '.repeat(60))!.length).toBeLessThanOrEqual(140);
  });
});
