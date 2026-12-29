// The requirement river against the Traceability figures, in every state a project passes through. The river works out
// who is in each stream; countsOf() is what the screen prints. If the two ever differ, the links disagree with
// themselves, and that is the finding: do not change the river to make this pass.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { StageState } from '../../../shared/types.ts';
import type { HoleKind } from '../../../shared/tracelinks.ts';
import { HOLE_TITLE, countsOf, stageReady } from '../../../shared/tracematrix.ts';
import { riverOf, type River, type RiverNodeId } from '../../../shared/river.ts';
import { buildLinks } from '../tracelinks/links.ts';
import { LIVE_TESTS, addRealRun, addReferenceRun, addRequirement, addSampleRun, addStory, addTest, allTests, linksFixture, retire, type LinksFixture } from '../tracelinks/fixture.ts';

let fx: LinksFixture;
beforeEach(() => { fx = linksFixture(); });
afterEach(() => fx.close());

const stage = (id: string, state: StageState) => ({ stage: id, state });
const noTests = () => { for (const id of LIVE_TESTS) retire(fx, id); };
const noBacklog = () => { for (const n of fx.ctx.repo.nodes(fx.pid)) if (n.kind === 'backlog' && n.status !== 'retired') retire(fx, n.id); };

interface State { name: string; make: () => void; stages?: { stage: string; state: StageState }[]; also?: (r: River) => void }
const n = (r: River, id: RiverNodeId) => r.nodes.find((x) => x.id === id)?.count ?? 0;
const STATES: State[] = [
  { name: 'only requirements', make: () => { noTests(); noBacklog(); }, stages: [stage('understand', 'approved'), stage('backlog', 'ready'), stage('tests', 'locked')],
    also: (r) => {
      expect(r.stations.map((s) => s.pending)).toEqual([undefined, undefined, 'The backlog has not been generated yet', 'The test cases have not been generated yet', 'The test cases have not been generated yet']);
      expect(r.nodes.map((x) => x.id)).toEqual(['source.cited', 'source.none', 'req.all']);
    } },
  { name: 'a backlog and no tests', make: noTests, also: (r) => { expect(r.stations.filter((s) => s.pending).map((s) => s.id)).toEqual(['tests', 'results']); expect(n(r, 'story.none')).toBeGreaterThan(0); } },
  { name: 'tests and no backlog', make: noBacklog, also: (r) => { expect(r.stations.filter((s) => s.pending).map((s) => s.id)).toEqual(['stories']); expect(r.links.map((l) => l.id)).toContain('req.all>test.with'); } },
  { name: 'a backlog and tests with no run', make: () => undefined, also: (r) => expect(r.counts.tested).toBeNull() },
  { name: 'a sample run only', make: () => { addSampleRun(fx, allTests('passed')); }, also: (r) => expect([r.counts.evidence, r.counts.tested]).toEqual(['reference-only', null]) },
  { name: 'a reference run only', make: () => { addReferenceRun(fx, allTests('passed')); }, also: (r) => expect(r.counts.tested).toBeNull() },
  { name: 'a real run with passes and failures', make: () => { addRealRun(fx, { 'TC-0001': 'passed', 'TC-0002': 'passed', 'TC-0003': 'failed', 'TC-0004': 'passed' }); },
    also: (r) => { for (const id of ['result.tested', 'result.not-yet', 'result.no-data'] as const) expect(n(r, id), id).toBeGreaterThan(0); } },
  { name: 'every test passed', make: () => { addRealRun(fx, allTests('passed')); } },
  { name: 'every test failed', make: () => { addRealRun(fx, allTests('failed')); }, also: (r) => expect([r.counts.tested, n(r, 'result.tested')]).toEqual([0, 0]) },
  { name: 'one requirement retired', make: () => { addRealRun(fx, allTests('passed')); retire(fx, 'REQ-001'); }, also: (r) => expect(r.nodes.flatMap((x) => x.ids)).not.toContain('REQ-001') },
  { name: "one more Won't have", make: () => { addRequirement(fx, 'REQ-020', 'The locker hub shall play a chime.', { priority: 'wont' }); addTest(fx, 'TC-0100', 'Chime plays', { reqs: ['REQ-020'] }); addStory(fx, 'STO-020', 'Play a chime', { reqs: ['REQ-020'] }); },
    also: (r) => expect(r.nodes.flatMap((x) => x.ids)).not.toContain('REQ-020') },
  { name: 'a requirement whose only backlog link is a stray sub-task', make: () => { addRequirement(fx, 'REQ-021', 'The locker hub shall dim its screen.'); addStory(fx, 'SUB-009', 'Dim the screen', { level: 4, reqs: ['REQ-021'] }); } },
  { name: 'stages that ran and made nothing', make: () => { noTests(); noBacklog(); }, stages: [stage('backlog', 'awaiting-approval'), stage('tests', 'awaiting-approval')],
    also: (r) => expect([n(r, 'story.none'), n(r, 'test.none'), r.stations[4].nodes.length]).toEqual([r.total, r.total, 0]) },
];

describe.each(STATES)('the river with $name', ({ make, stages = [], also }) => {
  const build = () => {
    make();
    const links = buildLinks(fx.ctx, fx.pid);
    const ready = stageReady(links, stages);
    return { links, ready, river: riverOf(links, ready), counts: countsOf(links, ready) };
  };

  it('has the totals of the Traceability screen', () => {
    const { river: r, counts: c, ready } = build();
    expect(r.counts).toEqual(c);
    expect(r.total).toBeGreaterThan(0);
    expect(r.total).toBe(c.requirements);
    expect(n(r, 'req.all')).toBe(c.requirements);
    expect(r.leftOut).toBe(c.outOfScope + c.separate);
    expect(n(r, 'source.none')).toBe(c.holes['requirement-no-source']);
    if (ready.backlog) { expect(n(r, 'story.with')).toBe(c.withStories); expect(n(r, 'story.none')).toBe(c.holes['requirement-no-story']); }
    if (ready.tests) {
      expect(n(r, 'test.with')).toBe(c.withTests);
      expect(n(r, 'test.none')).toBe(c.holes['requirement-no-test']);
      expect(n(r, 'test.none')).toBe(c.testedNoTest);
      expect(n(r, 'result.tested')).toBe(c.tested ?? 0);
      expect(n(r, 'result.not-yet')).toBe(c.testedNotYet);
      expect(n(r, 'result.no-data')).toBe(c.testedNoData);
      if (c.tested === null) expect(n(r, 'result.no-data')).toBe(n(r, 'test.with'));
    }
    for (const a of r.asides) { expect(a.count, a.hole).toBe(c.holes[a.hole]); expect(a.ids).toHaveLength(a.count); expect(a.label).toBe(HOLE_TITLE[a.hole]); }
    also?.(r);
  });

  it('puts every requirement in one stream of each station, and loses none between stations', () => {
    const { river: r } = build();
    const node = new Map(r.nodes.map((x) => [x.id, x]));
    const drawn = r.stations.filter((s) => !s.pending);
    for (const s of r.stations) {
      const ids = s.nodes.flatMap((id) => node.get(id)!.ids);
      expect(new Set(ids).size, s.id).toBe(ids.length);
      // only what has a test can have a result, so the last station holds the stream that reached it
      if (!s.pending) expect(ids.length, s.id).toBe(s.id === 'results' ? n(r, 'test.with') : r.total);
      else expect(s.nodes).toEqual([]);
    }
    for (const x of r.nodes) {
      expect(x.ids).toHaveLength(x.count);
      const sum = (side: 'from' | 'to') => r.links.filter((l) => l[side] === x.id).reduce((t, l) => t + l.count, 0);
      if (x.station !== drawn[0].id) expect(sum('to'), `into ${x.id}`).toBe(x.count);
      if (x.station !== drawn.at(-1)!.id) expect(sum('from'), `out of ${x.id}`).toBe(x.id === 'test.none' ? 0 : x.count);
    }
    for (const l of r.links) { expect(l.count).toBeGreaterThan(0); expect(l.ids).toHaveLength(l.count); }
  });
});

describe('the river itself', () => {
  const river = () => { const l = buildLinks(fx.ctx, fx.pid); return riverOf(l, stageReady(l, [])); };
  it('draws a requirement with a test and no story as a gap that skips the stories', () => {
    const l = river().links.find((x) => x.id === 'story.none>test.with')!;
    expect(l.tone).toBe('gap');
    expect(l.ids).toEqual(['REQ-002']);
  });
  it('counts a citation whose sentence is gone as a source, as the hole does', () => {
    addRequirement(fx, 'REQ-022', 'The locker hub shall list its lockers.', { cites: ['doc-gone-v1:0'] });
    const r = river();
    expect(r.nodes.find((x) => x.id === 'source.cited')!.ids).toContain('REQ-022');
    expect(r.nodes.find((x) => x.id === 'source.none')!.ids).not.toContain('REQ-022');
  });
  it('lists ids in number order', () => {
    addRequirement(fx, 'REQ-1000', 'The locker hub shall number its lockers.');
    addRequirement(fx, 'REQ-200', 'The locker hub shall name its lockers.');
    expect(river().nodes.find((x) => x.id === 'req.all')!.ids.slice(-2)).toEqual(['REQ-200', 'REQ-1000']);
  });
  it('has only the counted station when nothing is counted', () => {
    const l = buildLinks(fx.ctx, fx.pid);
    const none = { ...l, requirements: l.requirements.filter((r) => r.outOfScope || r.group), holes: [] as { kind: HoleKind; id: string; title: string; why: string }[] };
    const r = riverOf(none, { requirements: true, backlog: true, tests: true });
    expect([r.total, r.nodes.map((x) => x.id), r.links]).toEqual([0, ['req.all'], []]);
    expect(r.leftOut).toBe(none.requirements.length);
  });
});
