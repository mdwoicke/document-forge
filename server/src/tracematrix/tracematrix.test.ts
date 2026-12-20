// The rules behind the matrix and the review package: which holes are real, what changed since a package, what goes in
// each file, and what the audit extract leaves out. The project is the invented one in tracelinks/fixture.ts.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { DocModel, StageStatus } from '../../../shared/types.ts';
import { HOLE_KINDS, countsOf, deltaOf, evidenceLine, holeWhy, countedLine, pendingReason, readableSource, realHoles, stageReady, stampText, standText, testedAs, type HoleRef, type TraceCounts } from '../../../shared/tracematrix.ts';
import { loadGraph } from '../docs/graph.ts';
import { buildLinks } from '../tracelinks/links.ts';
import { addRealRun, addRequirement, addSampleRun, addTest, allTests, linksFixture, retire, type LinksFixture } from '../tracelinks/fixture.ts';
import { actionWords } from './audit-words.ts';
import { auditCsv, auditExtract, csvCell, reviewModel, workbookModel, type PackageInput } from './package.ts';
import { ensurePackageTable, insertPackage, listPackages, nextSeq, packageId } from './store.ts';

let fx: LinksFixture;
beforeEach(() => { fx = linksFixture(); });
afterEach(() => fx.close());

const READY = { requirements: true, backlog: true, tests: true };
const links = () => buildLinks(fx.ctx, fx.pid);
const stage = (id: string, state: StageStatus['state']) => ({ stage: id, state });

describe('holes that are real yet', () => {
  it('counts every kind from the links, and an item can be in two', () => {
    const l = links();
    const c = countsOf(l, stageReady(l, []));
    expect(c.holes).toEqual(Object.fromEntries(HOLE_KINDS.map((k) => [k, l.holes.filter((h) => h.kind === k).length])));
    expect(c.holes['requirement-no-story']).toBe(1);
    expect(realHoles(l, READY).filter((h) => h.id === 'STO-004').map((h) => h.kind).sort()).toEqual(['story-no-requirement', 'story-no-test']);
  });
  it('does not call a missing story a hole before the backlog has been generated', () => {
    const l = { ...links(), stories: [], tests: [] };
    const ready = stageReady(l, [stage('understand', 'approved'), stage('backlog', 'ready'), stage('tests', 'locked')]);
    expect(ready).toEqual({ requirements: true, backlog: false, tests: false });
    expect(pendingReason('requirement-no-story', ready)).toBe('The backlog has not been generated yet');
    expect(pendingReason('requirement-no-test', ready)).toBe('The test cases have not been generated yet');
    expect([...new Set(realHoles(l, ready).map((h) => h.kind))]).toEqual(['requirement-no-source']);
  });
  it('does count them when the stage ran and made nothing, and while a stage with items runs again', () => {
    const l = links();
    expect(stageReady({ ...l, stories: [] }, [stage('backlog', 'awaiting-approval')]).backlog).toBe(true);
    expect(stageReady(l, [stage('backlog', 'running')]).backlog).toBe(true);
  });
  it('never says an unrun test has tested a requirement', () => {
    for (const h of links().holes) expect(holeWhy(h)).not.toMatch(/tested by/);
    expect(holeWhy({ why: 'No test of its own; its requirement is tested by TC-1.' })).toBe('No test of its own; its requirement is covered by TC-1.');
  });
});

describe('figures with no data', () => {
  it('are null, never 0, until there is a real run', () => {
    expect(countsOf(links(), READY)).toMatchObject({ evidence: 'none', tested: null, accepted: null });
    addSampleRun(fx, allTests('passed'));
    expect(countsOf(links(), READY)).toMatchObject({ evidence: 'reference-only', tested: null, accepted: null });
    addRealRun(fx, allTests('passed'));
    const l = links();
    expect(countsOf(l, READY)).toMatchObject({ evidence: 'real', tested: l.totals.tested, accepted: l.totals.accepted });
    expect(l.totals.tested).toBeGreaterThan(0);
  });
  it('stay no data for every other requirement after one unrelated real pass', () => {
    addRequirement(fx, 'REQ-020', 'The locker hub shall play a chime.');
    addTest(fx, 'TC-0100', 'Chime plays', { reqs: ['REQ-020'] });
    addRealRun(fx, { 'TC-0100': 'passed' });
    const l = links();
    for (const r of l.requirements.filter((x) => x.id !== 'REQ-020')) {
      expect(testedAs(r), r.id).toBe(r.tests.length ? 'no-data' : 'no-test');
      expect(['no-data', 'no-uat-test'], r.id).toContain(r.accepted);
    }
    const c = countsOf(l, READY);
    expect(c).toMatchObject({ accepted: null, acceptedNotYet: 0 });
    expect(c.testedNoData).toBeGreaterThan(0);
    expect(standText(c, 'accepted')).toBe('No data');
    for (const w of ['tested', 'accepted'] as const) expect(standText(c, w)).not.toMatch(/\b0\b/);
    const t = textOf(reviewModel(input(), loadGraph(fx.ctx, fx.pid)));
    expect(t).toContain(`"Requirements tested","${standText(c, 'tested')}"`);
    expect(t).not.toMatch(/"Requirements (tested|accepted)","0/);
  });
  it('split every counted requirement into tested, not yet, no data and no test', () => {
    addRealRun(fx, { 'TC-0001': 'failed' });
    const c = countsOf(links(), READY);
    expect(c.tested! + c.testedNotYet! + c.testedNoData! + c.testedNoTest!).toBe(c.requirements);
    expect((c.accepted ?? 0) + c.acceptedNotYet! + c.acceptedNoData! + c.acceptedNoTest!).toBe(c.requirements);
    expect(c.testedNotYet).toBeGreaterThan(0);
    expect(c.tested).toBe(0);
    expect(standText(c, 'tested')).toMatch(/^\d+ not yet, \d+ no data/);
  });
  it('read an older package that kept only the first number', () => {
    const { testedNotYet: _a, testedNoData: _b, testedNoTest: _c, acceptedNotYet: _d, acceptedNoData: _e, acceptedNoTest: _f, ...rest } = countsOf(links(), READY);
    const old = (tested: number | null): TraceCounts => ({ ...rest, tested, accepted: tested });
    expect([old(null), old(0), old(8)].map((c) => standText(c, 'tested'))).toEqual(['No data', 'Not recorded', '8 tested']);
    const d = deltaOf({ id: 'TP-001', builtAt: 'x', counts: old(0), holes: [] }, links(), READY);
    expect(textOf(reviewModel(input({ delta: d }), loadGraph(fx.ctx, fx.pid)))).toContain('"Requirements tested","Not recorded","No data"');
  });
});

describe('plain words', () => {
  it('say how many are left out of the counts', () => {
    expect(countedLine({ requirements: 105, outOfScope: 7, separate: 10 })).toBe("105 counted. 17 more are listed separately: 10 assumptions or obligations on other parties and 7 Won't haves.");
    expect(countedLine({ requirements: 3, outOfScope: 1, separate: 0 })).toBe("3 counted. 1 more is listed separately: 1 Won't have.");
    expect(countedLine({ requirements: 3, outOfScope: 0, separate: 0 })).toBe('3 counted. None are left out.');
  });
  it('show the requirement text of a table row, and leave prose and other rows whole', () => {
    expect(readableSource('Req ID: BR-001; Requirement: The hub shall open; then close.; Priority: Must')).toBe('The hub shall open; then close.');
    for (const s of ['Lockers are free: use them; Anyone may.', 'No.: OBJ-1; Objective: Faster pickup.; Measure: Under 2 minutes.']) expect(readableSource(s)).toBe(s);
  });
  it('name an audit action, and spell out one that is not listed', () => {
    expect(actionWords('objectives.link-remove')).toBe('Removed a requirement from an objective');
    expect(actionWords('share.pack-create')).toBe('Share pack create');
  });
});

describe('changes since a package', () => {
  const snapshot = () => { const l = links(); return { id: 'TP-001', builtAt: '2027-01-05T09:00:00.000Z', counts: countsOf(l, READY), holes: realHoles(l, READY) as HoleRef[] }; };
  it('lists holes opened and closed, and how each closed', () => {
    const before = snapshot();
    expect(deltaOf(before, links(), READY)).toMatchObject({ opened: [], closed: [], notes: [] });
    addTest(fx, 'TC-0100', 'Data is encrypted', { reqs: ['REQ-003'], stories: ['STO-002'] });
    addRequirement(fx, 'REQ-020', 'The locker hub shall play a chime.');
    retire(fx, 'STO-004');
    const d = deltaOf(before, links(), READY);
    expect(d.opened).toEqual(expect.arrayContaining([{ kind: 'requirement-no-story', id: 'REQ-020' }, { kind: 'requirement-no-test', id: 'REQ-020' }]));
    expect(d.closed).toEqual(expect.arrayContaining([
      { kind: 'requirement-no-test', id: 'REQ-003', how: 'filled' }, { kind: 'story-no-test', id: 'STO-004', how: 'removed' }, { kind: 'story-no-requirement', id: 'STO-004', how: 'removed' },
    ]));
    expect(d.after.requirements).toBe(d.before.requirements + 1);
  });
  it('says when an item left the counts rather than being filled', () => {
    const before = snapshot();
    const n = fx.ctx.repo.node<{ priority: string }>(fx.pid, 'REQ-003')!;
    fx.ctx.repo.updateNode(fx.pid, 'REQ-003', { data: { ...n.data, priority: 'wont' } }, 'u-fixture');
    expect(deltaOf(before, links(), READY).closed).toContainEqual({ kind: 'requirement-no-test', id: 'REQ-003', how: 'left-out' });
  });
  it('explains holes that are new only because a stage has run since', () => {
    const l = links();
    const none = { requirements: true, backlog: false, tests: false };
    const first = { id: 'TP-001', builtAt: 'x', counts: countsOf(l, none), holes: realHoles(l, none) };
    expect(deltaOf(first, l, READY).notes.join(' ')).toMatch(/backlog was generated after.*test cases were generated after/);
    // and nothing is called closed when it can only not be judged now
    expect(deltaOf(snapshot(), l, none).closed).toEqual([]);
  });
});

describe('the package record', () => {
  it('numbers packages per project and compares each with the one before', () => {
    ensurePackageTable(fx.ctx.db); ensurePackageTable(fx.ctx.db);
    const c = countsOf(links(), READY);
    const add = (holes: HoleRef[]) => insertPackage(fx.ctx.db, { seq: nextSeq(fx.ctx.db, fx.pid), projectId: fx.pid, builtAt: 'x', by: { id: 'u', name: 'N', role: 'author' }, counts: c, holes, manifestSha: 'f'.repeat(64) });
    add([{ kind: 'story-no-test', id: 'STO-004' }]);
    add([{ kind: 'story-no-requirement', id: 'STO-004' }, { kind: 'story-no-test', id: 'STO-002' }]);
    const [second, first] = listPackages(fx.ctx.db, fx.pid);
    expect(first).toMatchObject({ id: 'TP-001', holeCount: 1 });
    expect(first.change).toBeUndefined();
    expect(second.change).toEqual({ since: 'TP-001', opened: 2, closed: 1 });
    expect(packageId(nextSeq(fx.ctx.db, fx.pid))).toBe('TP-003');
    expect(nextSeq(fx.ctx.db, 'another')).toBe(1);
  });
});

const textOf = (m: DocModel) => JSON.stringify(m.blocks);
const sheets = (m: DocModel) => Object.fromEntries(m.blocks.flatMap((b) => (b.t === 'table' ? [[b.sheet, b]] : [])));
function input(over: Partial<PackageInput> = {}): PackageInput {
  const l = links();
  return {
    id: 'TP-001', seq: 1, builtAt: '2027-01-12T15:08:00.000Z', by: { name: 'Avery Example', role: 'author' }, project: { id: fx.pid, key: fx.key, name: 'Juniper Row Lockers' },
    links: l, ready: READY, counts: countsOf(l, READY), docs: [{ name: 'Juniper Row BRD.docx', version: 1, current: true, sha256: 'a'.repeat(64), uploadedAt: '2026-12-01T09:00:00.000Z', primary: true }],
    stages: [{ stage: 'intake', n: 1, label: 'Intake', state: 'approved', counts: {}, approvedBy: 'Avery Example', approvedAt: '2026-12-02T09:00:00.000Z' }, { stage: 'plan', n: 8, label: 'Plan', state: 'ready', counts: {} }], ...over,
  };
}

describe('the files', () => {
  it('put every counted requirement in Matrix and every other one in Left out', () => {
    const i = input();
    const s = sheets(workbookModel(i, loadGraph(fx.ctx, fx.pid)));
    expect(Object.keys(s)).toEqual(['Matrix', 'Stories', 'Holes', 'Left out', 'Approvals', 'Definitions']);
    expect(s.Matrix.rows).toHaveLength(i.links.totals.requirements);
    expect(s['Left out'].rows.map((r: { cells: string[] }) => r.cells[0])).toEqual(['REQ-004', 'REQ-007', 'REQ-008']);
    expect(s.Stories.rows).toHaveLength(i.links.totals.stories);
    expect(s.Holes.rows).toHaveLength(i.links.holes.length);
    const row = s.Matrix.rows.find((r: { cells: string[] }) => r.cells[0] === 'REQ-001')!.cells;
    expect(row.join('|')).toContain('Juniper Row BRD.docx, version 1, 2 Collection|The locker hub shall open a locker when the resident enters a valid code (OBJ-1).|The locker hub shall open a locker when the resident enters a valid code (OBJ-1).|STO-001|TC-0001, TC-0002');
    expect(row).toContain('No data');
  });
  it('say a sample result is not counted, beside the test it belongs to', () => {
    addSampleRun(fx, { 'TC-0001': 'passed' });
    expect(textOf(workbookModel(input(), loadGraph(fx.ctx, fx.pid)))).toContain('TC-0001: not run (a sample or reference result, passed, is not counted)');
  });
  it('state who, when, the evidence, the definitions, approvals and source hashes in the review', () => {
    const t = textOf(reviewModel(input(), loadGraph(fx.ctx, fx.pid)));
    for (const s of ['12 Jan 2027, 15:08 UTC', 'Avery Example (role: author)', evidenceLine('none'), 'This is the first package.', 'Requirement counted', 'testedNoData', 'No approval step', 'a'.repeat(64), '"Requirements tested","No data"']) expect(t).toContain(s);
    expect(t).not.toContain('\u2014');
  });
  it('say a hole is not known yet when its stage has not run', () => {
    const ready = { requirements: true, backlog: false, tests: false };
    const i = input({ ready, counts: countsOf(links(), ready) });
    expect(textOf(reviewModel(i, loadGraph(fx.ctx, fx.pid)))).toContain('Requirements with no story: not known yet');
    expect(textOf(reviewModel(i, loadGraph(fx.ctx, fx.pid)))).toContain('"Requirements with a story","Not known yet"');
    expect(textOf(workbookModel(i, loadGraph(fx.ctx, fx.pid)))).toContain('The backlog has not been generated yet.');
  });
  it('write dates the same everywhere', () => { expect(stampText('2026-12-19T05:08:59Z')).toBe('19 Dec 2026, 05:08 UTC'); });
});

describe('the audit extract', () => {
  it('hides what a non-admin may not see, and is never cut short', () => {
    const add = (action: string, detail: string, projectId = fx.pid) => fx.ctx.repo.audit({ userId: 'u-1', userName: 'Avery Example', projectId, action, detail });
    add('ingest.fail', 'Refused from 10.20.30.40');
    add('node.edit', 'Seen from 10.20.30.40');
    add('node.edit', 'Another project', 'p-other');
    for (let i = 0; i < 1100; i++) add('node.edit', `Edit ${i}`);
    const out = auditExtract(fx.ctx, fx.pid);
    expect(out.length).toBeGreaterThanOrEqual(1101);
    const csv = auditCsv(out);
    expect(csv).not.toContain('10.20.30.40');
    expect(csv).not.toContain('ingest.fail');
    expect(csv).not.toContain('Another project');
    expect(csv).toContain('(address hidden)');
    expect(csv).toContain('Edit 1099');
    expect(csv).toContain('What happened,Action code');
    expect(csv).toContain('Edited an item,node.edit');
  });
  it('quotes cells and disarms formulas', () => {
    expect(csvCell('a "b", c')).toBe('"a ""b"", c"');
    expect(csvCell('=1+1')).toBe("'=1+1");
    expect(csvCell('@x')).toBe("'@x");
    expect(csvCell(undefined)).toBe('');
  });
});
