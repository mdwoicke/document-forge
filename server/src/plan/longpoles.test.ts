// The long pole simulator on the planner's fixture: a question on the critical path, a question with slack, a dated
// delivery, questions with nothing to simulate, the ranking, and that nothing is saved.
import { describe, it, expect } from 'vitest';
import type { QuestionData, RequirementData, BacklogData, RiskData } from '../../../shared/types.ts';
import { whatIf } from '../../../shared/depgraph.ts';
import { eligibilityFixture } from '../docs/fixture.ts';
import { loadGraph } from '../docs/graph.ts';
import { computePlan } from './planner.ts';
import { dependencyView } from './dependencies.ts';
import { longPoles, shortDate } from './longpoles.ts';

type Fx = ReturnType<typeof eligibilityFixture>;

/** A new story (points, no dependencies) resting on a new blocking question through its own requirement. */
function addQuestionStory(f: Fx, n: number, points: number, deps: string[] = []) {
  const { repo, project } = f;
  repo.createNode<RequirementData>(project.id, { id: `REQ-09${n}`, kind: 'requirement', stage: 'quality', title: `Requirement ${n}`, data: { statement: `The intake service shall do thing ${n}.`, type: 'functional', priority: 'must' } as RequirementData }, 'x');
  repo.createNode<BacklogData>(project.id, { id: `STO-01${n}`, kind: 'backlog', stage: 'quality', title: `Extra story ${n}`, data: { level: 3, description: 'More work.', acceptance: [], estimate: { points, reasoning: 'x' } } as BacklogData }, 'x');
  repo.createNode<QuestionData>(project.id, { id: `Q-1${n}`, kind: 'question', stage: 'quality', title: `Question ${n}?`, data: { question: `Question ${n}?`, addressedTo: 'Business Analyst', why: 'x', blocking: true } }, 'x');
  repo.addEdge(project.id, 'FEA-01', `STO-01${n}`, 'parent');
  repo.addEdge(project.id, `REQ-09${n}`, `STO-01${n}`, 'derives');
  repo.addEdge(project.id, `REQ-09${n}`, `Q-1${n}`, 'raises');
  for (const d of deps) repo.addEdge(project.id, `STO-01${n}`, d, 'depends-on');
}

function build(f: Fx) {
  const g = loadGraph(f.ctx, f.project.id);
  const plan = computePlan(g);
  return { g, plan, lp: longPoles(g, plan) };
}

describe('long poles', () => {
  it('a question on the critical path has no slack and slips go-live one sprint per sprint late', () => {
    const { lp, plan } = build(eligibilityFixture());
    const q = lp.poles.find((p) => p.id === 'Q-01')!;
    expect(q).toMatchObject({ kind: 'question', state: 'open', owner: 'Enrollment Operations Lead', slack: 0, firstSprint: 3, points: 3 });
    expect(q.stories.map((s) => s.id)).toEqual(['STO-003']);
    expect(lp.plan.lastSprint).toBe(plan.sprints.length);
    expect(lp.plan.goLive).toBe(plan.release.goLive);
    expect(q.latestSafe).toEqual({ bySprint: 3, date: plan.sprints[2].start });
    // one point per sprint start over the extended range, the first sprint first
    expect(q.curve.map((c) => c.bySprint)).toEqual(lp.plan.sprints.map((s) => s.number));
    expect(q.curve.map((c) => c.date)).toEqual(lp.plan.sprints.map((s) => s.start));
    for (const c of q.curve) expect(c.slip).toBe(Math.max(0, c.bySprint - 3));
    expect(q.curve[3].goLive > lp.plan.goLive).toBe(true);
    expect(q.sentence).toBe(`Answer by ${shortDate(plan.sprints[2].start)} (sprint 3) or go-live moves; each sprint later costs one sprint.`);
  });

  it('moves what depends on the waiting stories, exactly as the Dependencies what-if does', () => {
    const f = eligibilityFixture();
    const { g, plan, lp } = build(f);
    const q = lp.poles.find((p) => p.id === 'Q-01')!;
    // STO-006 waits on STO-003, so it moves with it
    expect(q.dependents).toBe(1);
    const view = dependencyView(g, plan);
    const r = whatIf(view.nodes, view.edges, { 'STO-003': 2 }, (n) => view.sprints[n - 1]?.capacity);
    const p = q.curve.find((c) => c.bySprint === 5)!;
    expect(p.lastSprint).toBe(r.after.lastSprint);
    expect(p.moved).toBe(r.moved.length);
    expect(p.slip).toBe(r.after.lastSprint - view.analysis.lastSprint);
    expect(p.goLive).toBe(view.goLiveBySprint[r.after.lastSprint]);
    // and every point of the curve, with the overloaded sprints worded as "S7 +5 points"
    for (const c of q.curve) {
      const w = whatIf(view.nodes, view.edges, c.bySprint > 3 ? { 'STO-003': c.bySprint - 3 } : {}, (n) => view.sprints[n - 1]?.capacity);
      expect(c.slip).toBe(w.after.lastSprint - view.analysis.lastSprint);
      expect(c.moved).toBe(w.moved.length);
      expect(c.overloaded).toEqual(w.overloaded.map((o) => `S${o.sprint} +${o.over} points`));
    }
  });

  it('a question behind a story with room has slack until the last sprint', () => {
    const f = eligibilityFixture();
    addQuestionStory(f, 1, 2);
    const { lp, plan } = build(f);
    const q = lp.poles.find((p) => p.id === 'Q-11')!;
    const sprint = q.firstSprint;
    expect(sprint).toBeLessThan(plan.sprints.length);
    expect(q.slack).toBe(plan.sprints.length - sprint);
    expect(q.latestSafe.bySprint).toBe(plan.sprints.length);
    expect(q.dependents).toBe(0);
    expect(q.curve.find((c) => c.bySprint === plan.sprints.length + 1)!.slip).toBe(1);
    expect(q.sentence).toMatch(new RegExp(`^Answer by .* \\(sprint ${plan.sprints.length}\\) to keep go-live: ${q.slack} sprints? of slack\\.`));
  });

  it('lists a dated delivery from another party as a pole of its own', () => {
    const f = eligibilityFixture();
    f.repo.createNode<RiskData>(f.project.id, { id: 'RSK-09', kind: 'risk', stage: 'quality', title: 'Carrier test file', data: { raidType: 'dependency', description: 'The carrier delivers the test file on 1 March 2027.', probability: 'medium', impact: 'high', mitigation: 'Chase the carrier.', owner: 'Carrier Integration Lead' } as RiskData }, 'x');
    f.repo.addEdge(f.project.id, 'REQ-007', 'RSK-09', 'raises');
    const { lp, plan } = build(f);
    const d = lp.poles.find((p) => p.kind === 'delivery')!;
    expect(d).toBeTruthy();
    expect(d.plannedDate).toBe('2027-03-01');
    expect(d.id).toMatch(/^[A-Z]+-09$/);
    expect(d.text).toBe('Carrier test file');
    expect(d.stories.map((s) => s.id)).toContain('STO-005');
    const planned = plan.sprints.find((s) => s.stories.some((x) => x.id === 'STO-005'))!;
    expect(planned.start >= '2027-03-01').toBe(true);
    expect(d.firstSprint).toBe(planned.number);
    expect(d.sentence).toMatch(/^Needs to arrive by /);
    expect(d.curve.at(-1)!.slip).toBeGreaterThan(0);
  });

  it('puts blocking questions with nothing to simulate under "Not on the plan", so the list is complete', () => {
    const f = eligibilityFixture();
    // behind nothing
    f.repo.createNode<QuestionData>(f.project.id, { id: 'Q-20', kind: 'question', stage: 'quality', title: 'Orphan?', data: { question: 'Orphan?', addressedTo: 'Business Analyst', why: 'x', blocking: true } }, 'x');
    // behind a story that runs after go-live only
    f.repo.updateNode(f.project.id, 'STO-006', { title: 'Track acknowledgements for six months after go-live' }, 'x');
    f.repo.createNode<QuestionData>(f.project.id, { id: 'Q-21', kind: 'question', stage: 'quality', title: 'Ack?', data: { question: 'Which calendar?', addressedTo: 'Business Analyst', why: 'x', blocking: true } }, 'x');
    f.repo.addEdge(f.project.id, 'REQ-002', 'Q-21', 'raises');
    // answered and non-blocking questions are left out altogether
    const { g, lp } = build(f);
    expect(lp.notOnPlan).toEqual([
      { id: 'Q-20', text: 'Orphan?', reason: 'No story rests on it' },
      { id: 'Q-21', text: 'Which calendar?', reason: 'Only behind stories after go-live' },
    ]);
    const blocking = g.kind<QuestionData>('question').filter((q) => q.data.blocking && !q.data.answer).map((q) => q.id).sort();
    expect([...lp.poles.filter((p) => p.kind === 'question').map((p) => p.id), ...lp.notOnPlan.map((x) => x.id)].sort()).toEqual(blocking);
  });

  it('ranks least slack first, then most points waiting, then id', () => {
    const f = eligibilityFixture();
    addQuestionStory(f, 1, 2); // slack
    addQuestionStory(f, 2, 5, ['STO-005']); // waits on STO-005 and ends in the last sprint: no slack, more points than Q-01
    const { lp } = build(f);
    const ids = lp.poles.map((p) => p.id);
    expect(lp.poles.map((p) => p.slack)).toEqual([...lp.poles.map((p) => p.slack)].sort((a, b) => a - b));
    expect(ids.indexOf('Q-11')).toBe(ids.length - 1);
    const zero = lp.poles.filter((p) => p.slack === 0);
    for (let i = 1; i < zero.length; i++) expect(zero[i - 1].points).toBeGreaterThanOrEqual(zero[i].points);
    expect(zero.map((p) => p.id)).toContain('Q-01');
    expect(zero.map((p) => p.id)).toContain('Q-12');
  });

  it('saves nothing: the plan and the graph are the same after the call', () => {
    const f = eligibilityFixture();
    const before = JSON.stringify({ nodes: f.repo.nodeList, edges: f.repo.edgeList, audit: f.repo.auditLog });
    const planBefore = computePlan(loadGraph(f.ctx, f.project.id));
    build(f);
    expect(JSON.stringify({ nodes: f.repo.nodeList, edges: f.repo.edgeList, audit: f.repo.auditLog })).toBe(before);
    expect(computePlan(loadGraph(f.ctx, f.project.id))).toEqual(planBefore);
  });

  it('copes with a project that has no stories', () => {
    const f = eligibilityFixture();
    const lp = longPoles(loadGraph(f.ctx, f.empty.id));
    expect(lp.poles).toEqual([]);
    expect(lp.plan.lastSprint).toBe(0);
  });
});
