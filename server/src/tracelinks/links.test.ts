// The shared links: one test per rule in shared/tracelinks.ts, on the invented project in fixture.ts.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Hole, LinkRequirement, LinkStory, LinkTest, TraceLinks } from '../../../shared/tracelinks.ts';
import { coverage } from '../graph/coverage.ts';
import { loadGraph } from '../docs/graph.ts';
import { traceStatus } from '../docs/renderers/testing-common.ts';
import { computePlan } from '../plan/planner.ts';
import { startHarness } from '../decisions/test-fixtures.ts';
import { buildLinks } from './links.ts';
import {
  addRealRun, addReferenceRun, addRequirement, addSampleRun, addSourceDoc, addStory, addTest, allTests, linkJira, linksFixture, retire, seedLinksProject, type LinksFixture,
} from './fixture.ts';

let fx: LinksFixture;
beforeEach(() => { fx = linksFixture(); });
afterEach(() => fx.close());

const links = () => buildLinks(fx.ctx, fx.pid);
const req = (l: TraceLinks, id: string): LinkRequirement => l.requirements.find((r) => r.id === id)!;
const story = (l: TraceLinks, id: string): LinkStory => l.stories.find((s) => s.id === id)!;
const test = (l: TraceLinks, id: string): LinkTest => l.tests.find((t) => t.id === id)!;
const holes = (l: TraceLinks, kind: Hole['kind']) => l.holes.filter((h) => h.kind === kind).map((h) => h.id);
const agreesWithCoverage = (l: TraceLinks) => {
  const c = coverage(fx.ctx.repo, fx.ctx.db, fx.pid).totals;
  expect(l.totals).toMatchObject({ requirements: c.requirements, withStories: c.withStories, withTests: c.withTests, outOfScope: c.outOfScope, separate: c.separate });
};

describe('links and totals', () => {
  it('gives the same totals as the coverage map', () => {
    const l = links();
    agreesWithCoverage(l);
    expect(l.totals).toEqual({ requirements: 7, outOfScope: 1, separate: 2, withStories: 6, withTests: 6, tested: 0, accepted: 0, stories: 7, storiesWithTests: 4, tests: 8 });
    expect(l.projectKey).toBe(fx.key);
  });

  it('links requirements, stories and tests in both directions', () => {
    const l = links();
    expect(req(l, 'REQ-001')).toMatchObject({ stories: ['STO-001'], tests: ['TC-0001', 'TC-0002'], uatTests: ['TC-0002'], sourceRef: 'BR-001', priority: 'must', capability: { id: 'CAP-1', number: '1', title: 'Collect a parcel' } });
    expect(story(l, 'STO-001')).toMatchObject({ requirements: ['REQ-001'], tests: ['TC-0001', 'TC-0002'], points: 5, level: 3 });
    expect(test(l, 'TC-0002')).toMatchObject({ uat: true, layer: 'manual', requirements: ['REQ-001'], stories: ['STO-001'] });
    for (const r of l.requirements) for (const s of r.stories) expect(story(l, s).requirements).toContain(r.id);
  });

  it('follows a requirement that derives a feature to the stories under it', () => {
    const l = links();
    expect(req(l, 'REQ-010').stories).toEqual(['STO-005']);
    expect(story(l, 'STO-005').requirements).toEqual(['REQ-010']);
  });

  it('keeps the feature-level requirement on a story that also has one of its own', () => {
    fx.ctx.repo.addEdge(fx.pid, 'REQ-001', 'STO-005', 'derives');
    const l = links();
    expect(req(l, 'REQ-010').stories).toEqual(['STO-005']);
    expect(story(l, 'STO-005').requirements).toEqual(['REQ-001', 'REQ-010']);
    agreesWithCoverage(l);
  });

  it('lists only the direct story for a requirement that derives a story and its feature, while the other stories still name it', () => {
    addStory(fx, 'STO-010', 'Export the openings', { parent: 'FEA-02' });
    fx.ctx.repo.addEdge(fx.pid, 'REQ-010', 'STO-005', 'derives');
    const l = links();
    expect(req(l, 'REQ-010').stories).toEqual(['STO-005']);
    expect(story(l, 'STO-010').requirements).toEqual(['REQ-010']);
    expect(holes(l, 'story-no-requirement')).toEqual(['STO-004']);
  });

  it('leaves sub-tasks out: a requirement on a sub-task shows the story above it, and the totals still agree', () => {
    fx.ctx.repo.addEdge(fx.pid, 'REQ-002', 'SUB-001', 'derives');
    addStory(fx, 'SUB-002', 'Loose sub-task', { level: 4 });
    addRequirement(fx, 'REQ-012', 'The locker hub shall beep.', { cap: '1' });
    fx.ctx.repo.addEdge(fx.pid, 'REQ-012', 'SUB-002', 'derives');
    const l = links();
    expect(l.stories.some((s) => s.id.startsWith('SUB'))).toBe(false);
    expect(req(l, 'REQ-002').stories).toEqual(['STO-001']);
    expect(story(l, 'STO-001').requirements).toEqual(['REQ-001', 'REQ-002']);
    expect(req(l, 'REQ-012').stories).toEqual([]);
    expect(holes(l, 'requirement-no-story')).toEqual([]); // coverage counts the loose sub-task, so this follows it
    agreesWithCoverage(l);
  });

  it('gives each cited sentence its document, version, section and text, once', () => {
    const [id] = addSourceDoc(fx, { docId: 'doc-notes', name: 'Notes.docx', docType: 'frd', version: 2, lines: [{ path: ['A', 'B'], text: 'Codes have six digits.' }] });
    fx.ctx.repo.updateNode(fx.pid, 'REQ-001', { citations: [{ sentenceId: 'doc-brd-v1:5' }, { sentenceId: id }, { sentenceId: id }, { sentenceId: 'gone:1' }] }, 'u');
    expect(req(links(), 'REQ-001').sources).toEqual([
      { sentenceId: 'doc-brd-v1:5', docId: 'doc-brd', docName: 'Juniper Row BRD.docx', version: 1, idx: 5, section: '2 Collection', text: 'The locker hub shall open a locker when the resident enters a valid code (OBJ-1).', primary: true },
      { sentenceId: id, docId: 'doc-notes', docName: 'Notes.docx', version: 2, idx: 0, section: 'A > B', text: 'Codes have six digits.', primary: false },
    ]);
  });

  it('adds Jira keys, what is unsettled, and why an item is stale', () => {
    linkJira(fx, 'STO-001', 'JR-7');
    linkJira(fx, 'TC-0001', 'JR-8');
    fx.ctx.repo.updateNode(fx.pid, 'REQ-005', { status: 'stale', staleReason: 'The BRD changed.' }, 'u');
    const l = links();
    expect(story(l, 'STO-001').jiraKey).toBe('JR-7');
    expect(test(l, 'TC-0001').jiraKey).toBe('JR-8');
    expect(story(l, 'STO-002').jiraKey).toBeUndefined();
    expect(req(l, 'REQ-011').unsettled).toBe('Q-01');
    expect(req(l, 'REQ-005')).toMatchObject({ status: 'stale', stale: 'The BRD changed.' });
    expect(req(l, 'REQ-001').stale).toBeUndefined();
  });
});

describe('holes', () => {
  it('finds each kind, and only there', () => {
    const l = links();
    expect(holes(l, 'requirement-no-story')).toEqual(['REQ-002']);
    expect(holes(l, 'requirement-no-test')).toEqual(['REQ-003']);
    expect(holes(l, 'story-no-test')).toEqual(['STO-002', 'STO-003', 'STO-004']);
    expect(holes(l, 'story-no-requirement')).toEqual(['STO-004']);
    expect(holes(l, 'test-no-requirement')).toEqual(['TC-0006']);
    expect(holes(l, 'requirement-no-source')).toEqual(['REQ-006']);
    expect(l.holes.every((h) => h.why.endsWith('.'))).toBe(true);
  });

  it('says when a story with no test of its own is covered through its requirement', () => {
    const l = links();
    const hole = (id: string) => l.holes.find((h) => h.kind === 'story-no-test' && h.id === id)!;
    expect(hole('STO-003')).toMatchObject({ coveredViaRequirement: true, why: 'No test of its own; its requirement is tested by TC-0004.' });
    expect(hole('STO-002').coveredViaRequirement).toBe(false);
    expect(hole('STO-004').coveredViaRequirement).toBe(false);
    expect(story(l, 'STO-001').coveredViaRequirement).toBe(false); // it has tests of its own
    // one untested requirement behind the story is enough to lose it
    fx.ctx.repo.addEdge(fx.pid, 'REQ-003', 'STO-003', 'derives');
    expect(story(links(), 'STO-003').coveredViaRequirement).toBe(false);
  });

  it("lists Won't-haves and the two groups but never as holes or in a total", () => {
    const l = links();
    expect(req(l, 'REQ-004')).toMatchObject({ outOfScope: true, trace: { key: 'out-of-scope' }, capability: { id: 'CAP-1' } });
    expect(req(l, 'REQ-007')).toMatchObject({ outOfScope: false, group: 'assumption' });
    expect(req(l, 'REQ-008')).toMatchObject({ outOfScope: false, group: 'third-party' });
    expect(l.holes.filter((h) => ['REQ-004', 'REQ-007', 'REQ-008'].includes(h.id))).toEqual([]);
  });

  it("shows the story and test of a Won't-have, uncounted", () => {
    addStory(fx, 'STO-011', 'Chill a locker', { reqs: ['REQ-004'] });
    addTest(fx, 'TC-0011', 'A locker stays cold', { reqs: ['REQ-004'] });
    const l = links();
    expect(req(l, 'REQ-004')).toMatchObject({ stories: ['STO-011'], tests: ['TC-0011'] });
    expect(l.totals).toMatchObject({ requirements: 7, withStories: 6, withTests: 6 });
    agreesWithCoverage(l);
  });

  it('leaves retired items out everywhere, and a story whose only requirement is retired becomes a hole', () => {
    expect(JSON.stringify(links())).not.toMatch(/REQ-009|STO-009|TC-0009/);
    retire(fx, 'REQ-005');
    const l = links();
    expect(req(l, 'REQ-005')).toBeUndefined();
    expect(holes(l, 'story-no-requirement')).toEqual(['STO-003', 'STO-004']);
    expect(holes(l, 'test-no-requirement')).toEqual(['TC-0004', 'TC-0006']);
    agreesWithCoverage(l);
  });
});

describe('evidence, tested and accepted', () => {
  const noProof = (l: TraceLinks) => {
    for (const r of l.requirements) {
      expect(r.tested, r.id).toBe('no-data');
      expect(r.accepted, r.id).toBe(r.uatTests.length ? 'no-data' : 'no-uat-test');
    }
    expect(l.totals).toMatchObject({ tested: 0, accepted: 0 });
    expect(l.tests.every((t) => t.status === undefined && t.ranAt === undefined)).toBe(true);
  };

  it('no results at all: none', () => {
    const l = links();
    expect(l.evidence).toBe('none');
    expect(l.referenceSetAside).toBe(0);
    noProof(l);
  });

  it('only the sample run: reference-only, and nothing counts as tested or accepted', () => {
    addSampleRun(fx, allTests('passed'));
    const l = links();
    expect(l.evidence).toBe('reference-only');
    expect(l.referenceSetAside).toBe(8);
    expect(test(l, 'TC-0001').referenceSetAside).toBe('passed');
    noProof(l);
    expect(req(l, 'REQ-001').trace.key).toBe('not-run');
  });

  it('only a reference validator run: reference-only too', () => {
    addReferenceRun(fx, { 'TC-0003': 'passed', 'TC-0007': 'failed' });
    const l = links();
    expect(l.evidence).toBe('reference-only');
    expect(l.referenceSetAside).toBe(2);
    expect(test(l, 'TC-0007').referenceSetAside).toBe('failed');
    noProof(l);
  });

  // Two existing rules differ here: the dashboard counts a posted result for a test with no script as real evidence, while
  // resultView (every document) gives it no status. `evidence` follows the dashboard, so the project has evidence, but this requirement has no real result of its own: no data.
  it('a reference run over every test: set aside for file and data tests, and no status for the tests with no script', () => {
    addReferenceRun(fx, allTests('passed'));
    const l = links();
    expect(l.tests.filter((t) => t.referenceSetAside === 'passed').map((t) => t.id)).toEqual(['TC-0003', 'TC-0004', 'TC-0007']);
    expect(l.tests.every((t) => t.status === undefined)).toBe(true);
    expect(l.evidence).toBe('real');
    expect(l.totals).toMatchObject({ tested: 0, accepted: 0 });
    expect(req(l, 'REQ-001')).toMatchObject({ tested: 'no-data', accepted: 'no-data' });
  });

  it('a real pass for every test of a requirement: tested and accepted', () => {
    addSampleRun(fx, allTests('failed'));
    addRealRun(fx, { 'TC-0001': 'passed', 'TC-0002': 'passed' });
    const l = links();
    expect(l.evidence).toBe('real');
    expect(req(l, 'REQ-001')).toMatchObject({ tested: 'yes', accepted: 'yes', trace: { key: 'passing' } });
    expect(test(l, 'TC-0001')).toMatchObject({ status: 'passed', ranAt: '2027-01-12T10:00:00.000Z', referenceSetAside: 'failed' });
    expect(l.totals).toMatchObject({ tested: 1, accepted: 1 });
    expect(l.referenceSetAside).toBe(6); // the two with a real result are not "only" reference
    // a real result elsewhere says nothing about the others: none of their own tests has run, so no data, never 'no'
    expect(req(l, 'REQ-002')).toMatchObject({ tested: 'no-data', accepted: 'no-uat-test' });
    expect(req(l, 'REQ-011')).toMatchObject({ tested: 'no-data', accepted: 'no-data' });
  });

  it('keeps the date of a real result that a later sample run follows', () => {
    addRealRun(fx, { 'TC-0001': 'passed' }, '2027-01-08T10:00:00.000Z');
    addSampleRun(fx, { 'TC-0001': 'failed' }, '2027-01-20T10:00:00.000Z');
    expect(test(links(), 'TC-0001')).toMatchObject({ status: 'passed', ranAt: '2027-01-08T10:00:00.000Z', referenceSetAside: 'failed' });
  });

  it('one test not run, or one failure, is not tested; a failed UAT test is not accepted', () => {
    addRealRun(fx, { 'TC-0001': 'passed' });
    // its UAT test has not run in a real run yet: no data on acceptance, not 'no'
    expect(req(links(), 'REQ-001')).toMatchObject({ tested: 'no', accepted: 'no-data', trace: { key: 'not-run' } });
    addRealRun(fx, { 'TC-0002': 'failed' }, '2027-01-13T10:00:00.000Z');
    expect(req(links(), 'REQ-001')).toMatchObject({ tested: 'no', accepted: 'no', trace: { key: 'failing' } });
  });

  it('a pass on an open blocking question is accepted but not tested', () => {
    addRealRun(fx, allTests('passed'));
    expect(req(links(), 'REQ-011')).toMatchObject({ tested: 'no', accepted: 'yes', trace: { key: 'unconfirmed' }, unsettled: 'Q-01' });
  });

  it('passes the trace status through unchanged', () => {
    addRealRun(fx, { 'TC-0001': 'passed', 'TC-0004': 'failed' });
    const g = loadGraph(fx.ctx, fx.pid);
    for (const r of buildLinks(fx.ctx, fx.pid, g).requirements) {
      const t = traceStatus(g, g.get(r.id)! as never);
      expect(r.trace, r.id).toEqual({ key: t.key, label: t.label, ...(t.why ? { why: t.why } : {}) });
    }
  });
});

describe('the fixture and the route', () => {
  it('gives a plan whose stories sit in sprints on fixed dates', () => {
    const plan = computePlan(loadGraph(fx.ctx, fx.pid));
    expect(plan.sprints.length).toBeGreaterThan(2);
    expect(plan.sprints[0].start).toBe('2027-01-04');
    expect(plan.unplaceable).toEqual([]);
    expect(plan.sprints.flatMap((s) => s.stories.map((x) => x.id)).sort()).toEqual(['STO-001', 'STO-002', 'STO-003', 'STO-004', 'STO-005', 'STO-006', 'STO-007']);
  });

  it('serves any signed-in role, refuses everyone else, and writes nothing', async () => {
    const h = await startHarness('tracelinks', ['tracelinks']);
    try {
      const p = seedLinksProject(h.ctx);
      const path = `/api/projects/${p.key}/trace-links`;
      const audits = () => h.ctx.repo.listAudit({ projectId: p.pid }).length;
      const before = audits();
      for (const as of ['admin', 'author', 'reviewer', 'viewer']) {
        const r = await h.call('GET', path, { as });
        expect(r.status, as).toBe(200);
        expect(r.json.totals.requirements).toBe(7);
      }
      expect((await h.call('GET', path)).status).toBe(401);
      expect((await h.call('GET', '/api/projects/NOPE/trace-links', { as: 'viewer' })).status).toBe(404);
      expect(audits()).toBe(before);
    } finally { await h.close(); }
  });
});
