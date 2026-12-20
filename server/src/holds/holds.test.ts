// The shared core of questions holding stories: each figure equals the one its owner gives (long poles, trace links,
// Role home, the stage counts), the two lists stay apart, and a project with nothing in it is not an error.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { QuestionData } from '../../../shared/types.ts';
import type { QuestionHold, QuestionHolds } from '../../../shared/holds.ts';
import { startHarness, type Harness } from '../decisions/test-fixtures.ts';
import { loadGraph, stories, type Graph } from '../docs/graph.ts';
import { questionImpact } from '../docs/renderers/plain.ts';
import { questionState, signalFor } from '../docs/signals.ts';
import { homeData, questionRole, sameRole } from '../home/home.ts';
import { longPoles } from '../plan/longpoles.ts';
import { computePlan } from '../plan/planner.ts';
import { buildLinks } from '../tracelinks/links.ts';
import { addSourceDoc, type LinksFixture } from '../tracelinks/fixture.ts';
import { addQuestion, emptyFixture, FIXTURE_PERSON, holdsFixture, seedHoldsProject } from './fixture.ts';
import { buildHolds } from './holds.ts';

describe('holds on the fixture', () => {
  let fx: LinksFixture;
  let g: Graph;
  let h: QuestionHolds;
  const q = (id: string): QuestionHold => h.questions.find((x) => x.id === id)!;
  const ids = (id: string) => q(id).holds.map((s) => s.id);
  beforeAll(() => { fx = holdsFixture(); g = loadGraph(fx.ctx, fx.pid); h = buildHolds(fx.ctx, fx.pid); });
  afterAll(() => fx.close());

  it('lists every live question by id and leaves a retired one out', () => {
    expect(h.questions.map((x) => x.id)).toEqual(['Q-01', 'Q-02', 'Q-03', 'Q-04', 'Q-05', 'Q-06', 'Q-07', 'Q-09', 'Q-10', 'Q-11']);
    expect(Object.values(h.byStory).flat()).not.toContain('Q-08');
  });

  it('state and role are the ones of signals.ts and home.ts', () => {
    for (const x of h.questions) {
      const n = g.get<QuestionData>(x.id)!;
      expect(x.state, x.id).toBe(questionState(n));
      expect(x.role, x.id).toBe(questionRole(n));
    }
    expect(q('Q-02')).toMatchObject({ state: 'assumed', assumedNoValue: true });
    expect(q('Q-03').state).toBe('assumed');
    expect(q('Q-03')).not.toHaveProperty('assumedNoValue');
    expect(q('Q-06')).toMatchObject({ role: 'Privacy Officer', firstRole: 'Business Analyst' });
    expect(q('Q-07')).toMatchObject({ role: '', firstRole: '', requirements: [] });
  });

  it('holds what the planner holds: blocking questions that are open or only assumed', () => {
    expect(Object.fromEntries(h.questions.map((x) => [x.id, ids(x.id)]))).toEqual({
      'Q-01': ['STO-007'], 'Q-02': ['STO-001'], 'Q-03': ['STO-005'], 'Q-04': [], 'Q-05': [], 'Q-06': ['STO-002', 'STO-003'],
      'Q-07': [], 'Q-09': ['STO-010'], 'Q-10': ['STO-011', 'STO-012'], 'Q-11': ['STO-007', 'STO-014', 'STO-015'],
    });
    for (const s of stories(g)) expect(h.byStory[s.id] ?? [], s.id).toEqual((signalFor(g, s.id)?.questions ?? []).map((x) => x.id));
    for (const x of h.questions) expect(ids(x.id), x.id).toEqual(Object.keys(h.byStory).filter((s) => h.byStory[s].includes(x.id)).sort());
  });

  it('gives each held story its sprint in the plan, or null after go-live and when it is not placed', () => {
    const plan = computePlan(g);
    for (const s of h.questions.flatMap((x) => x.holds)) expect(s.sprint, s.id).toBe(plan.sprints.find((sp) => sp.stories.some((y) => y.id === s.id))?.number ?? null);
    expect(plan.afterGoLive.map((s) => s.id)).toContain('STO-010');
    expect(plan.unplaceable.map((s) => s.id)).toContain('STO-011');
    expect(q('Q-09').holds[0].sprint).toBeNull();
    expect(q('Q-10').holdsPlanned).toEqual(['STO-012']);
  });

  it('agrees with the long poles: stories, slack, latest safe date, and why a question is no pole', () => {
    const lp = longPoles(g, computePlan(g));
    const poles = lp.poles.filter((p) => p.kind === 'question');
    expect(poles.length).toBeGreaterThan(3);
    for (const p of poles) {
      expect(q(p.id).holdsPlanned, p.id).toEqual(p.stories.map((s) => s.id));
      expect(q(p.id).pole, p.id).toEqual({ slack: p.slack, firstSprint: p.firstSprint, latestSafe: p.latestSafe, dependents: p.dependents, points: p.points, sentence: p.sentence });
    }
    expect(h.questions.filter((x) => x.pole).map((x) => x.id).sort()).toEqual(poles.map((p) => p.id).sort());
    expect(h.questions.filter((x) => x.notOnPlan).map((x) => ({ id: x.id, reason: x.notOnPlan })))
      .toEqual(lp.notOnPlan.map(({ id, reason }) => ({ id, reason })));
    expect(q('Q-07').notOnPlan).toBe('No story rests on it');
    expect(q('Q-09').notOnPlan).toBe('Only behind stories after go-live');
  });

  it('related is the stories the trace links give its requirements, whether or not it blocks', () => {
    const links = buildLinks(fx.ctx, fx.pid);
    for (const x of h.questions) {
      const union = new Set(x.requirements.flatMap((r) => links.requirements.find((y) => y.id === r.id)!.stories));
      expect(new Set(x.related), x.id).toEqual(union);
    }
    expect(q('Q-05')).toMatchObject({ holds: [], related: ['STO-003'] });
    expect(q('Q-04')).toMatchObject({ holds: [], related: ['STO-002'] });
    // held through the feature, though the trace links list only the story the requirement derives itself
    expect(q('Q-11').related).toEqual(['STO-007', 'STO-014']);
  });

  it('totals equal the stage counts and Role home, and count a story held twice once', () => {
    const quality = fx.ctx.repo.stages(fx.pid).find((s) => s.stage === 'quality')!.counts;
    expect(h.totals).toEqual({ questions: 10, open: 7, assumed: 2, answered: 1, blockingUnanswered: 8, holding: 7, storiesHeld: 10, storiesHeldPlanned: 8 });
    expect(h.byStory['STO-007']).toEqual(['Q-01', 'Q-11']);
    expect(h.totals.open).toBe(quality.questionsOpen);
    expect(h.totals.questions).toBe(quality.questions);
    expect(h.totals.storiesHeld).toBe(Object.keys(h.byStory).length);
    const { candidates } = homeData(fx.ctx, fx.pid);
    for (const role of ['Site Operations Lead', 'Privacy Officer', 'Courier Manager']) {
      const home = candidates.filter((c) => c.roles.some((r) => sameRole(r, role)) && c.item.id.startsWith('Q-')).map((c) => c.item.id);
      expect(h.questions.filter((x) => x.state !== 'answered' && sameRole(x.role, role)).map((x) => x.id), role).toEqual(home);
    }
  });

  it('is not the wider rule the documents use: questionImpact counts other stories for some questions', () => {
    const impact = (id: string) => questionImpact(g, g.get<QuestionData>(id)!).stories.map((s) => s.id).sort();
    expect(impact('Q-01')).toEqual(ids('Q-01'));
    expect(impact('Q-03')).toEqual(['FEA-02']);            // the feature itself, where the planner holds STO-005
    expect(impact('Q-05')).toEqual(['STO-003']);           // does not block, so the planner holds nothing
    expect(impact('Q-04')).toEqual(['STO-002']);           // answered, so the planner holds nothing
    expect(impact('Q-11')).toEqual(['FEA-03', 'STO-007', 'STO-014']); // the feature and one of its two stories
  });

  it('names no person and writes nothing', () => {
    const rows = () => Number((fx.ctx.db.prepare('select total_changes() n').get() as { n: number }).n);
    const before = rows();
    const again = buildHolds(fx.ctx, fx.pid);
    expect(rows()).toBe(before);
    expect({ ...again, generatedAt: '' }).toEqual({ ...h, generatedAt: '' });
    expect(JSON.stringify(again)).not.toContain(FIXTURE_PERSON);
  });
});

describe('holds on a project with little in it', () => {
  it('nothing at all gives empty lists; a question alone has no story, no sprint and no error', () => {
    const fx = emptyFixture();
    try {
      expect(buildHolds(fx.ctx, fx.pid)).toMatchObject({ projectKey: 'EMPTY', questions: [], byStory: {}, totals: { questions: 0, holding: 0, storiesHeld: 0 } });
      addSourceDoc(fx, { docId: 'doc-1', name: 'Notes.docx', docType: 'brd', primary: true, lines: [{ path: ['1'], text: 'The kiosk shall close at night.' }] });
      addQuestion(fx, 'Q-01', 'When does the kiosk close?', { to: 'Site Operations Lead' });
      expect(buildHolds(fx.ctx, fx.pid).questions).toMatchObject([{ id: 'Q-01', state: 'open', holds: [], holdsPlanned: [], related: [], notOnPlan: 'No story rests on it' }]);
    } finally { fx.close(); }
  });
});

describe('GET /question-holds', () => {
  let srv: Harness;
  let path = '';
  beforeAll(async () => { srv = await startHarness('holds', ['holds']); path = `/api/projects/${seedHoldsProject(srv.ctx).key}/question-holds`; });
  afterAll(() => srv.close());

  it('answers any signed-in role, never a signed-out caller, and is not cached', async () => {
    for (const as of ['admin', 'author', 'reviewer', 'viewer']) {
      const r = await srv.call('GET', path, { as });
      expect(r.status, as).toBe(200);
      expect(r.json.totals.questions).toBe(10);
    }
    expect((await srv.call('GET', path)).status).toBe(401);
    expect((await srv.call('GET', '/api/projects/NOPE/question-holds', { as: 'viewer' })).status).toBe(404);
    const res = await fetch(srv.base + path, { headers: { Cookie: srv.jars.viewer } });
    expect(res.headers.get('cache-control')).toBe('no-store');
  });
});
