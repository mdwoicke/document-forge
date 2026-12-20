import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { FakeRepo, fakeCtx } from '../automation/test-support/fake-repo.ts';
import { seedEligibilityGraph } from '../automation/test-support/seed-graph.ts';
import type { Project, ExitCriteria, TestData } from '../../../shared/types.ts';
import { recordManualResults, ingestReport } from './ingest.ts';
import { raiseDefect, updateDefect } from './defects.ts';
import { buildDashboard, resultEvidence, REFERENCE_RUN_NOTICE } from './dashboard.ts';

let dir: string; let repo: FakeRepo; let ctx: ReturnType<typeof fakeCtx>; let project: Project;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'forge-dash-'));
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
function setExit(patch: Partial<ExitCriteria>): void {
  repo.updateProject(project.id, { settings: { ...project.settings, exitCriteria: { ...project.settings.exitCriteria, ...patch } } });
}

/** Week 1 of the scripted history: half the tests run, one critical and one high defect raised. */
function week1(): void {
  day('2026-11-02', [[1, 'passed'], [2, 'passed'], [3, 'passed'], [4, 'passed'], [5, 'passed'], [6, 'passed']]);
  day('2026-11-04', [[7, 'failed'], [8, 'passed'], [9, 'passed'], [10, 'passed']]);
  raiseDefect(ctx, project, 'tester', { testId: 'TC-0007', severity: 'high', openedAt: '2026-11-04T17:00:00Z' });
  day('2026-11-06', [[11, 'failed'], [12, 'passed']]);
  raiseDefect(ctx, project, 'tester', { testId: 'TC-0011', openedAt: '2026-11-06T17:00:00Z' }); // TC-0011 priority critical
}
function weeks2and3(): void {
  day('2026-11-09', [[7, 'passed'], [13, 'passed'], [14, 'passed'], [15, 'passed'], [16, 'passed']]);
  day('2026-11-11', [[7, 'failed']]);
  day('2026-11-13', [[7, 'passed'], [17, 'passed'], [18, 'passed']]);
  updateDefect(ctx, project, 'tester', 'DEF-01', { state: 'closed', at: '2026-11-13T12:00:00Z' });
  day('2026-11-16', [[19, 'passed'], [20, 'passed'], [21, 'blocked', 'The download service is down in the test environment.']]);
  day('2026-11-18', [[11, 'passed']]);
  updateDefect(ctx, project, 'tester', 'DEF-02', { state: 'closed', at: '2026-11-18T12:00:00Z' });
  day('2026-11-20', [[22, 'passed'], [23, 'passed'], [24, 'passed']]);
}

describe('no data', () => {
  it('says there is no evidence when nothing has run', () => {
    const d = buildDashboard(ctx, project.id);
    expect(d.verdict).toMatchObject({ ready: false, sentence: 'Nothing has been executed yet, so there is no evidence to judge readiness.' });
    expect(d.totals).toEqual({ planned: 24, executed: 0, passed: 0, failed: 0, blocked: 0, notRun: 24, automated: 13 });
    expect(d.burnup).toEqual([]);
    expect(d.defects).toEqual([]);
    expect(d.runs).toEqual([]);
    expect(d.verdict.reasons.find((r) => r.label === 'Pass rate')!.evidence).toBe('No tests have been executed, so there is no pass rate.');
  });
  it('treats a report with only unmatched results as no evidence', () => {
    ingestReport(ctx, project, '<testsuite name="x"><testcase name="Unrelated check"/></testsuite>', { source: 'upload' });
    const d = buildDashboard(ctx, project.id);
    expect(d.verdict.sentence).toBe('Nothing has been executed yet, so there is no evidence to judge readiness.');
    expect(d.runs).toHaveLength(1);
  });
});

describe('scripted three-week history', () => {
  it('after week 1: not ready, naming the two biggest blockers', () => {
    week1();
    const d = buildDashboard(ctx, project.id);
    expect(d.totals).toMatchObject({ planned: 24, executed: 12, passed: 10, failed: 2, blocked: 0, notRun: 12 });
    expect(d.verdict.ready).toBe(false);
    // REQ-005 has a passing test and a failing one: a failing latest result is never covered.
    expect(d.verdict.sentence).toBe('Not yet: 1 critical defect is open and 2 must-have requirements have a failing test (REQ-005, REQ-007), plus 1 more with no passing test.');
    const reasons = Object.fromEntries(d.verdict.reasons.map((r) => [r.label, r]));
    expect(reasons['Tests executed']).toMatchObject({ ok: false, evidence: '12 of 24 planned tests executed (50%), target 95%.' });
    expect(reasons['Pass rate']).toMatchObject({ ok: false, evidence: '10 of 12 executed tests passed (83%), target 95%.', nodeIds: ['TC-0007', 'TC-0011'] });
    expect(reasons['Open critical defects']).toMatchObject({ ok: false, evidence: '1 critical defect open (DEF-02); the limit is 0.', nodeIds: ['DEF-02'] });
    expect(reasons['Open high defects']).toMatchObject({ ok: true, evidence: '1 high-severity defect open (DEF-01); the limit is 2.' });
    expect(reasons['Must-have coverage']).toMatchObject({ ok: false });
    expect(reasons['Must-have coverage'].evidence).toMatch(/^4 of 7 must-have requirements have a passing test, no failing one and nothing unsettled; REQ-005, REQ-007 have a failing test; REQ-009 has no passing test yet; \d+ tests on must-have requirements have not run \(/);
    expect(reasons['Must-have coverage'].nodeIds!.slice(0, 3)).toEqual(['REQ-005', 'REQ-007', 'REQ-009']);
    expect(reasons['Flaky tests']).toMatchObject({ ok: true });
  });

  it('names the capability furthest behind when execution is the top blocker', () => {
    week1();
    setExit({ requireAllMustHaveCovered: false, maxOpenCritical: 1 });
    const d = buildDashboard(ctx, project.id);
    expect(d.verdict.reasons.map((r) => r.label)).not.toContain('Must-have coverage');
    // Eligibility Load (capability 3) has six tests and none has run.
    expect(d.verdict.sentence).toBe('Not yet: only 0% of the tests for capability 3 (Eligibility Load) are executed and only 83% of executed tests pass.');
  });

  it('after week 3: ready to ship, with burn-up, defect trend, flaky, blocked and orphans', () => {
    week1(); weeks2and3();
    const d = buildDashboard(ctx, project.id);
    expect(d.totals).toEqual({ planned: 24, executed: 23, passed: 23, failed: 0, blocked: 1, notRun: 0, automated: 13 });
    expect(d.verdict).toMatchObject({ ready: true, sentence: 'Ready to ship: every exit criterion is met, with 1 test not run.' });
    expect(d.caveats).toEqual([{ key: 'not-run', text: '1 test has not run.', nodeIds: ['TC-0021'] }]);
    expect(d.verdict.reasons.every((r) => r.ok)).toBe(true);
    expect(d.verdict.reasons[0].evidence).toBe('23 of 24 planned tests executed (96%), target 95%.');

    // Burn-up: one point per day from the first run (2 Nov) to the last (20 Nov).
    expect(d.burnup).toHaveLength(19);
    expect(d.burnup[0]).toEqual({ date: '2026-11-02', planned: 24, executed: 6, passed: 6, target: 23 });
    expect(d.burnup.find((b) => b.date === '2026-11-03')).toMatchObject({ executed: 6, passed: 6 }); // no run that day: carried forward
    expect(d.burnup.find((b) => b.date === '2026-11-06')).toMatchObject({ executed: 12, passed: 10 });
    expect(d.burnup.find((b) => b.date === '2026-11-11')).toMatchObject({ executed: 16, passed: 14 }); // TC-0007 failed again
    expect(d.burnup.find((b) => b.date === '2026-11-16')).toMatchObject({ executed: 20, passed: 19 }); // TC-0021 blocked is not executed
    expect(d.burnup[18]).toEqual({ date: '2026-11-20', planned: 24, executed: 23, passed: 23, target: 23 });

    // Defect trend from the first defect to the last run.
    expect(d.defects[0]).toEqual({ date: '2026-11-04', opened: 1, closed: 0, open: 1 });
    expect(d.defects.find((x) => x.date === '2026-11-06')).toEqual({ date: '2026-11-06', opened: 1, closed: 0, open: 2 });
    expect(d.defects.find((x) => x.date === '2026-11-13')).toEqual({ date: '2026-11-13', opened: 0, closed: 1, open: 1 });
    expect(d.defects.find((x) => x.date === '2026-11-18')).toEqual({ date: '2026-11-18', opened: 0, closed: 1, open: 0 });
    expect(d.defects[d.defects.length - 1].date).toBe('2026-11-20');

    expect(d.flaky).toEqual([{ testId: 'TC-0007', title: 'Invalid Date of Birth is rejected', flips: 3, lastStatuses: ['failed', 'passed', 'failed', 'passed'] }]);
    expect(d.blocked).toEqual([{ testId: 'TC-0021', title: 'Operator downloads the rejection report', reason: 'The download service is down in the test environment.' }]);
    expect(d.orphans).toEqual({ requirementsWithoutTests: [], testsWithoutRequirement: ['TC-0024'] });
    expect(d.runs).toHaveLength(9);
    expect(d.runs[0].label).toBe('Run 2026-11-20');

    expect(d.byCapability).toEqual([
      { capability: '1', title: 'Receive Eligibility File', requirements: 3, withStories: 3, withTests: 3, executed: 5, passed: 5, failed: 0 },
      { capability: '2', title: 'Validate Eligibility Records', requirements: 5, withStories: 5, withTests: 5, executed: 11, passed: 11, failed: 0 },
      { capability: '3', title: 'Eligibility Load', requirements: 2, withStories: 2, withTests: 2, executed: 6, passed: 6, failed: 0 },
    ]);
    expect(d.byRequirement.find((r) => r.reqId === 'REQ-004')).toEqual({ reqId: 'REQ-004', title: 'Every record shall be 72 characters long and carry all required fields', priority: 'must', tests: 5, passed: 5, failed: 0, notRun: 0 });
    expect(d.byRequirement.find((r) => r.reqId === 'REQ-008')).toMatchObject({ tests: 2, passed: 1, notRun: 1 }); // TC-0021 is blocked
  });
});

describe('exit criteria edge cases', () => {
  it('does not round a miss up to look like a pass', () => {
    week1(); weeks2and3();
    setExit({ minExecutedPct: 96 });
    const d = buildDashboard(ctx, project.id);
    const r = d.verdict.reasons.find((x) => x.label === 'Tests executed')!;
    expect(r).toMatchObject({ ok: false, evidence: '23 of 24 planned tests executed (95.8%), target 96%.', nodeIds: ['TC-0021'] });
    expect(d.verdict.sentence).toBe('Not yet: only 92% of the tests for capability 2 (Validate Eligibility Records) are executed.');
  });
  it('honours limits above zero and counts only open defects', () => {
    week1(); weeks2and3();
    raiseDefect(ctx, project, 'tester', { testId: 'TC-0012', severity: 'critical', openedAt: '2026-11-20T10:00:00Z' });
    expect(buildDashboard(ctx, project.id).verdict.sentence).toBe('Not yet: 1 critical defect is open.');
    setExit({ maxOpenCritical: 1 });
    expect(buildDashboard(ctx, project.id).verdict.ready).toBe(true);
    setExit({ maxOpenCritical: 0 });
    updateDefect(ctx, project, 'tester', 'DEF-03', { state: 'fixed', at: '2026-11-20T12:00:00Z' });
    expect(buildDashboard(ctx, project.id).verdict.ready).toBe(true); // fixed is no longer open
  });
  it('a later skipped result does not undo an earlier pass, but a later failure does', () => {
    day('2026-11-02', [[1, 'passed']]);
    day('2026-11-03', [[1, 'skipped']]);
    expect(buildDashboard(ctx, project.id).totals).toMatchObject({ executed: 1, passed: 1 });
    day('2026-11-04', [[1, 'failed']]);
    expect(buildDashboard(ctx, project.id).totals).toMatchObject({ executed: 1, passed: 0, failed: 1 });
  });
  it('a test reported flaky once is listed, and too many flaky tests block readiness', () => {
    week1(); weeks2and3();
    const pw = JSON.parse(readFileSync(new URL('./fixtures/playwright-mixed.json', import.meta.url), 'utf8'));
    pw.stats.startTime = '2026-11-20T18:00:00.000Z';
    ingestReport(ctx, project, JSON.stringify(pw), { source: 'upload' }); // TC-0007 flaky, TC-0008 failed
    let d = buildDashboard(ctx, project.id);
    expect(d.flaky.map((f) => f.testId)).toEqual(['TC-0007']);
    expect(d.flaky[0].lastStatuses).toEqual(['failed', 'passed', 'failed', 'passed', 'flaky']);
    expect(d.totals.failed).toBe(1);
    setExit({ maxFlaky: 0 });
    d = buildDashboard(ctx, project.id);
    expect(d.verdict.reasons.find((r) => r.label === 'Flaky tests')).toMatchObject({ ok: false, evidence: '1 flaky test (TC-0007); the limit is 0.' });
    // TC-0008 (medium priority, must-have REQ-005) failed with no defect logged: it names the must-have first.
    expect(d.verdict.sentence).toBe('Not yet: 1 must-have requirement has a failing test (REQ-005) and 1 test is flaky against a limit of 0.');
    expect(d.caveats!.find((c) => c.key === 'untriaged')).toMatchObject({ text: '1 failed test has no defect logged. Each counts against the defect limit for its priority until a defect is raised or it passes.', nodeIds: ['TC-0008'] });
  });
  it('retired tests leave the plan and requirements with no tests are orphans', () => {
    for (const id of ['TC-0013', 'TC-0017', 'TC-0022']) repo.updateNode<TestData>(project.id, id, { status: 'retired' }, 'tester');
    day('2026-11-02', [[1, 'passed']]);
    const d = buildDashboard(ctx, project.id);
    expect(d.totals.planned).toBe(21);
    expect(d.orphans.requirementsWithoutTests).toEqual(['REQ-009']);
    expect(d.verdict.reasons.find((r) => r.label === 'Must-have coverage')!.evidence).toContain('REQ-009 has no test');
  });

  it('a must-have with a failing latest result is never ready, even when full coverage is not required', () => {
    week1(); weeks2and3();
    setExit({ requireAllMustHaveCovered: false });
    day('2026-11-21', [[8, 'failed']]);
    raiseDefect(ctx, project, 'tester', { testId: 'TC-0008', severity: 'low', openedAt: '2026-11-21T17:00:00Z' });
    const d = buildDashboard(ctx, project.id);
    expect(d.verdict.reasons.every((r) => r.ok)).toBe(true);
    expect(d.verdict).toMatchObject({ ready: false, sentence: 'Not yet: 1 must-have requirement has a failing test (REQ-005).' });
  });
});

describe('untriaged failures', () => {
  it('a failed test with no defect counts against the limit for its priority', () => {
    day('2026-11-02', [[1, 'passed'], [11, 'failed'], [8, 'failed']]); // TC-0011 critical, TC-0008 medium
    const d = buildDashboard(ctx, project.id);
    const crit = d.verdict.reasons.find((r) => r.label === 'Open critical defects')!;
    expect(crit).toMatchObject({ ok: false, evidence: '0 critical defects open; 1 failed test with critical priority has no defect logged (TC-0011) and counts as critical; the limit is 0.', nodeIds: ['TC-0011'] });
    expect(d.verdict.reasons.find((r) => r.label === 'Open high defects')).toMatchObject({ ok: true, evidence: '0 high-severity defects open; the limit is 2.' });
    expect(d.verdict.sentence).toBe('Not yet: 2 must-have requirements have a failing test (REQ-005, REQ-007), plus 4 more with no passing test and 2 failed tests have no defect logged.');
    // Raising the defect moves the failure from untriaged to a logged critical defect.
    raiseDefect(ctx, project, 'tester', { testId: 'TC-0011', openedAt: '2026-11-02T17:00:00Z' });
    const after = buildDashboard(ctx, project.id).verdict.reasons.find((r) => r.label === 'Open critical defects')!;
    expect(after.evidence).toBe('1 critical defect open (DEF-01); the limit is 0.');
  });
});

describe('reference validator runs', () => {
  const junit = (status: 'pass' | 'fail') => `<testsuite name="file"><testcase name="TC-0001 Valid daily file with 25 members is accepted">${status === 'fail' ? '<failure message="no"/>' : ''}</testcase></testsuite>`;
  it('are listed but leave the verdict untouched', () => {
    const run = ingestReport(ctx, project, junit('pass'), { source: 'post', origin: 'reference', ranAt: '2026-11-02T10:00:00Z' });
    expect(run.origin).toBe('reference');
    let d = buildDashboard(ctx, project.id);
    expect(d.totals).toMatchObject({ executed: 0, passed: 0 });
    expect(d.runs.map((r) => r.origin)).toEqual(['reference']);
    expect(d.verdict.sentence).toBe('Nothing has been executed against the system under test yet, so there is no evidence to judge readiness.');
    expect(d.caveats).toEqual([{ key: 'reference', text: '1 pass comes from the reference validator, not the system under test, so the verdict leaves it out.', nodeIds: ['TC-0001'] }]);
    // A system run counts as evidence; the reference pass no longer shows once the system has run the test.
    ingestReport(ctx, project, junit('pass'), { source: 'post', ranAt: '2026-11-03T10:00:00Z' });
    d = buildDashboard(ctx, project.id);
    expect(d.totals).toMatchObject({ executed: 1, passed: 1 });
    expect(d.runs.map((r) => r.origin)).toEqual(['system', 'reference']);
    expect(d.caveats!.map((c) => c.key)).toEqual(['not-run']);
  });
  it('API tests in a reference run called the real BASE_URL, so they stay system evidence', () => {
    const report = '<testsuite name="mixed"><testcase name="TC-0001 file test"/><testcase name="TC-0015 Acknowledgement is created"><failure message="500"/></testcase></testsuite>';
    ingestReport(ctx, project, report, { source: 'post', origin: 'reference', ranAt: '2026-11-02T10:00:00Z' });
    const d = buildDashboard(ctx, project.id);
    expect(d.totals).toMatchObject({ executed: 1, passed: 0, failed: 1 }); // TC-0015 (api layer) counts; TC-0001 (file layer) does not
    expect(d.caveats!.find((c) => c.key === 'reference')!.nodeIds).toEqual(['TC-0001']);
  });
  it('a later reference pass does not hide a system failure', () => {
    ingestReport(ctx, project, junit('fail'), { source: 'post', ranAt: '2026-11-02T10:00:00Z' });
    ingestReport(ctx, project, junit('pass'), { source: 'post', origin: 'reference', ranAt: '2026-11-03T10:00:00Z' });
    expect(buildDashboard(ctx, project.id).totals).toMatchObject({ executed: 1, passed: 0, failed: 1 });
  });
});

describe('the shipped reference run of the sample', () => {
  const junit = (status: 'pass' | 'fail') => `<testsuite name="file"><testcase name="TC-0001 Valid daily file with 25 members is accepted">${status === 'fail' ? '<failure message="no"/>' : ''}</testcase></testsuite>`;
  it('is shown, labelled as a reference run, and never ready; a real run wins over it', () => {
    ingestReport(ctx, project, junit('pass'), { source: 'sample', ranAt: '2026-11-02T10:00:00Z' });
    let d = buildDashboard(ctx, project.id);
    expect(d.evidence).toBe('sample');
    expect(d.notice).toBe(REFERENCE_RUN_NOTICE);
    expect(d.totals).toMatchObject({ executed: 1, passed: 1 });
    expect(d.verdict.ready).toBe(false);
    expect(d.verdict.sentence.startsWith('Reference run: ')).toBe(true);
    // a real run (ingest token or a tester) is counted without the qualifier, and the reference run is set aside
    ingestReport(ctx, project, junit('fail'), { source: 'post', ranAt: '2026-11-03T10:00:00Z' });
    d = buildDashboard(ctx, project.id);
    expect(d.evidence).toBe('real');
    expect(d.notice).toBeUndefined();
    expect(d.totals).toMatchObject({ executed: 1, passed: 0, failed: 1 });
    expect(d.verdict.sentence.startsWith('Reference run')).toBe(false);
    expect(d.caveats!.map((c) => c.key)).toContain('sample');
  });
  it('one rule for every reader: sample source, then validator origin for file and data tests, else real', () => {
    expect(resultEvidence({ source: 'sample', origin: 'system' }, 'api')).toBe('sample');
    expect(resultEvidence({ source: 'post', origin: 'reference' }, 'file')).toBe('validator');
    expect(resultEvidence({ source: 'post', origin: 'reference' }, 'api')).toBe('real');
    expect(resultEvidence({ source: 'manual', origin: 'system' }, 'manual')).toBe('real');
  });
});

describe('unconfirmed values', () => {
  it('passes that rest on a value still to be confirmed are named but do not block', () => {
    week1(); weeks2and3();
    const t = repo.node<TestData>(project.id, 'TC-0001')!;
    repo.updateNode<TestData>(project.id, 'TC-0001', { data: { ...t.data, expected: 'Accepted within [to be confirmed] seconds' } }, 'tester');
    const t2 = repo.node<TestData>(project.id, 'TC-0002')!;
    repo.updateNode<TestData>(project.id, 'TC-0002', { data: { ...t2.data, preconditions: ['The holiday calendar is loaded [holiday list to be confirmed]'] } }, 'tester');
    const t3 = repo.node<TestData>(project.id, 'TC-0003')!;
    repo.updateNode<TestData>(project.id, 'TC-0003', { data: { ...t3.data, expected: 'Rejected, as the plan is to be confirmed later' } }, 'tester'); // no brackets: not a marker
    const d = buildDashboard(ctx, project.id);
    expect(d.verdict.ready).toBe(true);
    expect(d.verdict.sentence).toBe('Ready to ship: every exit criterion is met, with 1 test not run and 2 passes resting on a value still to be confirmed.');
    expect(d.verdict.reasons.find((r) => r.label === 'Pass rate')!.evidence).toBe('23 of 23 executed tests passed (100%), target 95%. 2 of those passes rest on a value still marked "to be confirmed".');
    expect(d.caveats!.find((c) => c.key === 'unconfirmed')).toMatchObject({ nodeIds: ['TC-0001', 'TC-0002'] });
  });
});
