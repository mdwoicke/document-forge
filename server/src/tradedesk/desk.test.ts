// The desk's rules on a small real project (tracelinks/fixture.ts): the odds, what crosses the line, why a card resists,
// the suggested trades, and the one line the planner reads from an applied trade.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  basisLabel, chanceWords, closure, crossing, ESTIMATE_LABEL, holdsBack, holdsOn, indexDesk, oddsModel, percentWords, positionOf, returning, sharedWith, snags, sprintsBy, suggestTrades, tradeProblem,
  type Desk, type DeskIndex, type DeskSprint, type OddsBasis,
} from '../../../shared/tradedesk.ts';
import type { QuestionData, User } from '../../../shared/types.ts';
import { loadGraph } from '../docs/graph.ts';
import { computePlan } from '../plan/planner.ts';
import { addRequirement, addStory, addTest, linksFixture, type LinksFixture } from '../tracelinks/fixture.ts';
import { basisFor, buildDesk, finishedSprints, planWith } from './desk.ts';
import { heldStories, tradeStore } from './store.ts';

let fx: LinksFixture;
beforeEach(() => { fx = linksFixture(); });
afterEach(() => fx.close());
const desk = (): Desk => buildDesk(fx.ctx, fx.pid);
const set = (...ids: string[]) => new Set(ids);
const commit = (kind: string, day: string) => {
  const q = fx.ctx.repo.node<QuestionData>(fx.pid, 'Q-01')!;
  fx.ctx.repo.updateNode<QuestionData>(fx.pid, 'Q-01', { data: { ...q.data, why: `The sponsor agreed the ${kind} on ${day}.` } }, 'x');
};
const calendar = (n: number, target = 10): DeskSprint[] => Array.from({ length: n }, (_, i) => ({ number: i + 1, end: `2027-01-${10 + i}`, target, goLive: `2027-02-${10 + i}` }));

describe('odds', () => {
  const estimate: OddsBasis = { kind: 'estimate', perSprint: 10, fill: 1 };
  it('gives the same answer every time', () => {
    for (const p of [30, 45, 50, 55]) expect(oddsModel(calendar(5), estimate, 5).of(p)).toBe(oddsModel(calendar(5), estimate, 5).of(p));
  });
  it('never falls when work leaves or a sprint is added', () => {
    let last = -1;
    for (let p = 80; p >= 0; p -= 2) { const o = oddsModel(calendar(5), estimate, 5).of(p); expect(o).toBeGreaterThanOrEqual(last); last = o; }
    last = -1;
    for (let n = 0; n <= 12; n++) { const o = oddsModel(calendar(12), estimate, n).of(60); expect(o).toBeGreaterThanOrEqual(last); last = o; }
  });
  it('is about even for work that exactly fills the sprints, and has no chance without a sprint', () => {
    const o = oddsModel(calendar(8), estimate, 8);
    expect(o.of(80)).toBeGreaterThan(0.44); expect(o.of(80)).toBeLessThan(0.56);
    expect(oddsModel(calendar(8), estimate, 0).of(1)).toBe(0);
    expect(o.of(0)).toBe(1);
  });
  it('knows the most work that still reaches a goal', () => {
    const o = oddsModel(calendar(6), estimate, 6);
    for (const goal of [0.5, 0.8, 0.9]) { expect(o.of(o.most(goal))).toBeGreaterThanOrEqual(goal); expect(o.of(o.most(goal) + 1)).toBeLessThan(goal); }
  });
  it('draws from finished sprints once there are three of them', () => {
    const plan = computePlan(loadGraph(fx.ctx, fx.pid));
    expect(basisFor([8, 8], plan).kind).toBe('estimate');
    const real = basisFor([4, 4, 4], plan);
    expect(real).toMatchObject({ kind: 'throughput', samples: [4, 4, 4] });
    expect(oddsModel(calendar(4), { kind: 'throughput', samples: [4, 4, 4], perSprint: 10 }, 4).of(16)).toBe(1);
    expect(oddsModel(calendar(4), { kind: 'throughput', samples: [4, 4, 4], perSprint: 10 }, 4).of(17)).toBe(0);
    expect(basisLabel(real)).not.toBe(ESTIMATE_LABEL);
  });
  it('says it is an estimate while no finished sprint is stored', () => {
    expect(finishedSprints(fx.ctx, fx.pid)).toEqual([]);
    expect(basisLabel(desk().basis)).toBe('Estimate: no finished sprints are recorded yet, so the spread is assumed.');
  });
  it('puts the odds in words and never claims certainty', () => {
    expect(chanceWords(0.2)).toBe('About 1 in 5');
    expect(chanceWords(0.56)).toBe('About 11 in 20'); expect(percentWords(0.56)).toMatch(/55%/);
    expect(percentWords(0.2)).toMatch(/20%/);
    expect(percentWords(0.523)).toMatch(/50%/);
    expect(percentWords(1)).not.toMatch(/100%/);
    expect(percentWords(0)).not.toMatch(/\b0%/);
  });
});

describe('the desk agrees with the plan', () => {
  it('counts the plan\'s own points, sprints and go-live', () => {
    const plan = computePlan(loadGraph(fx.ctx, fx.pid)); const d = desk();
    expect(d.plan).toMatchObject({ goLive: plan.release.goLive, sprintCount: plan.sprints.length, points: plan.totals.placedPoints });
    expect(d.calendar.slice(0, plan.sprints.length).map((s) => s.end)).toEqual(plan.sprints.map((s) => s.end));
    expect(d.calendar[plan.sprints.length - 1].goLive).toBe(plan.release.goLive);
  });
  it('opens on the plan\'s own go-live and says so when the sources commit to none', () => {
    const d = desk();
    expect(d.dates).toEqual([expect.objectContaining({ key: 'plan', basis: 'plan' })]);
    expect(d.openOn).toBe('plan');
    expect(d.notes[0]).toMatch(/^The sources commit to no go-live date/);
  });
  it('opens on a missed committed date, with odds below even', () => {
    commit('go-live will be', '1 February 2027');
    const plan = computePlan(loadGraph(fx.ctx, fx.pid)); const d = desk();
    const t = plan.targets.find((x) => x.kind === 'go-live')!;
    expect(t.met).toBe(false);
    const open = d.dates.find((x) => x.key === d.openOn)!;
    expect(open).toMatchObject({ basis: 'committed', date: t.date, met: false });
    expect(oddsModel(d.calendar, d.basis, sprintsBy(d.calendar, open.date)).of(indexDesk(d).points)).toBeLessThan(0.5);
  });
  it('gives a date the plan meets at least about even odds, and one sprint sooner less', () => {
    const d = desk(); const ix = indexDesk(d); const n = d.plan.sprintCount;
    expect(oddsModel(d.calendar, d.basis, n).of(ix.points)).toBeGreaterThanOrEqual(0.45);
    expect(oddsModel(d.calendar, d.basis, n - 1).of(ix.points)).toBeLessThan(0.5);
  });
  it('has a card for each live requirement with a story, and none for the rest', () => {
    expect(desk().cards.map((c) => c.id).sort()).toEqual(['REQ-001', 'REQ-003', 'REQ-005', 'REQ-006', 'REQ-010', 'REQ-011']);
  });
});

describe('crossing the line', () => {
  let ix: DeskIndex;
  beforeEach(() => { ix = indexDesk(desk()); });
  it('lets a card go that nothing depends on, with its story, points and tests', () => {
    expect(holdsOn(ix, set(), ['REQ-011'])).toEqual([]);
    expect(positionOf(ix, set('REQ-011'))).toMatchObject({ counts: { requirements: 1, stories: 1, points: 3, tests: 1, sections: 1 }, left: ix.points - 3 });
  });
  it('holds a card others depend on, says why, and names everything that has to go with it', () => {
    const holds = holdsOn(ix, set(), ['REQ-005']);
    expect(holds).toEqual([{ story: 'STO-005', on: 'STO-003', requirements: ['REQ-010'], sentence: 'STO-005 of REQ-010 depends on STO-003 of this requirement.' }]);
    expect([...closure(ix, set(), ['REQ-005'])].sort()).toEqual(['REQ-005', 'REQ-010']);
    // two steps away: STO-005 depends on STO-003, which depends on STO-002
    expect([...closure(ix, set(), ['REQ-003'])].sort()).toEqual(['REQ-003', 'REQ-005', 'REQ-010']);
    expect(snags(ix, closure(ix, set(), ['REQ-001']))).toEqual([]);
  });
  it('is free once what depends on it is already across', () => { expect(holdsOn(ix, set('REQ-010'), ['REQ-005'])).toEqual([]); });
  it('does not let a card come back without what it depends on', () => {
    const moved = set('REQ-005', 'REQ-010');
    expect(holdsBack(ix, moved, ['REQ-010'])[0].sentence).toBe('STO-005 would come back, but it depends on STO-003 of REQ-005, which is after go-live.');
    expect([...returning(ix, moved, ['REQ-010'])].sort()).toEqual(['REQ-005', 'REQ-010']);
    expect([...returning(ix, moved, ['REQ-005'])]).toEqual(['REQ-005']);
  });
  it('keeps a shared story before go-live until every requirement that needs it is across', () => {
    addRequirement(fx, 'REQ-020', 'The locker hub shall email the resident.', { priority: 'could' }); addRequirement(fx, 'REQ-021', 'The locker hub shall text the resident.', { priority: 'could' });
    addStory(fx, 'STO-020', 'Send a message', { points: 5, parent: 'FEA-01', reqs: ['REQ-020', 'REQ-021'] });
    addTest(fx, 'TC-0020', 'A message is sent', { reqs: ['REQ-020', 'REQ-021'], stories: ['STO-020'] });
    ix = indexDesk(desk());
    expect(crossing(ix, set('REQ-020')).size).toBe(0);
    expect(sharedWith(ix, set('REQ-020'), 'REQ-020')).toEqual({ stories: ['STO-020'], requirements: ['REQ-021'] });
    expect(tradeProblem(ix, ['REQ-020'])).toMatch(/^Nothing goes with this yet/);
    expect(positionOf(ix, set('REQ-020')).counts.tests).toBe(0);
    expect(positionOf(ix, set('REQ-020', 'REQ-021')).counts).toMatchObject({ stories: 1, points: 5, tests: 1 });
  });
  it('refuses a trade that leaves a dependency behind, is empty, or names an unknown card', () => {
    expect(tradeProblem(ix, ['REQ-005'])).toBe('STO-005 would stay before go-live, but it depends on STO-003, which would move. Move REQ-010 too.');
    expect(tradeProblem(ix, [])).toMatch(/Move at least one/);
    expect(tradeProblem(ix, ['REQ-777'])).toMatch(/not on the desk/);
    expect(tradeProblem(ix, ['REQ-005', 'REQ-010'])).toBeUndefined();
  });
});

describe('suggested trades', () => {
  /** Eight independent requirements more, so that there is a real choice. */
  const more = () => {
    const kinds = ['must', 'should', 'could', 'should', 'must', 'could', 'should', 'must'] as const;
    kinds.forEach((priority, i) => {
      const n = `03${i}`;
      addRequirement(fx, `REQ-${n}`, `The locker hub shall do thing ${i}.`, { priority });
      addStory(fx, `STO-${n}`, `Thing ${i}`, { points: [8, 3, 2, 3, 5, 3, 5, 8][i], parent: 'FEA-01', reqs: [`REQ-${n}`] });
      for (let t = 0; t < [6, 1, 3, 2, 0, 1, 4, 5][i]; t++) addTest(fx, `TC-1${i}${t}`, `Thing ${i} test ${t}`, { reqs: [`REQ-${n}`], stories: [`STO-${n}`] });
    });
  };
  it('offers three different trades that hold together and reach the goal', () => {
    more();
    const ix = indexDesk(desk()); const odds = oddsModel(ix.desk.calendar, ix.desk.basis, ix.desk.plan.sprintCount - 1);
    const s = suggestTrades(ix, odds, 0.8);
    expect(s.state).toBe('found');
    expect(s.trades.map((t) => t.kind)).toEqual(['fewest', 'priority', 'tests']);
    expect(new Set(s.trades.map((t) => t.moved.join())).size).toBe(3);
    for (const t of s.trades) {
      expect(snags(ix, new Set(t.moved)), t.kind).toEqual([]);
      expect(t.reaches && t.odds >= 0.8, t.kind).toBe(true);
      expect(t.odds).toBe(odds.of(positionOf(ix, new Set(t.moved)).left));
      expect(t.counts).toEqual(positionOf(ix, new Set(t.moved)).counts);
      expect(t.musts).toBe(t.moved.filter((id) => ix.cards.get(id)!.priority === 'must').length);
    }
    const by = Object.fromEntries(s.trades.map((t) => [t.kind, t]));
    expect(by.fewest.moved.length).toBeLessThanOrEqual(Math.min(by.priority.moved.length, by.tests.moved.length));
    expect(by.priority.musts).toBeLessThanOrEqual(Math.min(by.fewest.musts, by.tests.musts));
    expect(by.tests.counts.tests).toBeLessThanOrEqual(Math.min(by.fewest.counts.tests, by.priority.counts.tests));
    expect(suggestTrades(indexDesk(desk()), odds, 0.8)).toEqual(s);
  });
  it('says so when no trade can reach the date, and when none is needed', () => {
    const ix = indexDesk(desk());
    const never = suggestTrades(ix, oddsModel(ix.desk.calendar, ix.desk.basis, 0), 0.8);
    expect(never.state).toBe('none'); expect(never.message).toMatch(/^No trade reaches/);
    expect(never.trades.every((t) => !t.reaches)).toBe(true);
    expect(suggestTrades(ix, oddsModel(ix.desk.calendar, ix.desk.basis, ix.desk.calendar.length), 0.8)).toMatchObject({ state: 'already', trades: [] });
  });
});

describe('an applied trade in the planner', () => {
  const user = { id: 'u-1', displayName: 'Sample Author', role: 'author' } as User;
  const record = (ids: string[]) => {
    const g = loadGraph(fx.ctx, fx.pid); const store = tradeStore(fx.ctx.db, fx.pid);
    return store.add({ items: [], stories: ids.map((id) => ({ id, born: g.get(id)!.createdAt })), date: { date: '2027-03-01', basis: 'chosen', label: 'x' }, oddsBefore: 0.2, oddsAfter: 0.8, oddsBasis: 'estimate', counts: { requirements: 1, stories: ids.length, points: 3, tests: 1, sections: 0 } }, user);
  };
  const plan = () => computePlan(loadGraph(fx.ctx, fx.pid));
  const same = (p: ReturnType<typeof plan>) => JSON.parse(JSON.stringify(p));
  it('changes nothing until a trade is applied, and nothing is left after it is undone', () => {
    const before = same(plan()); const store = tradeStore(fx.ctx.db, fx.pid);
    const id = record(['STO-007']); expect(same(plan())).toEqual(before);
    store.agree(id, user); expect(same(plan())).toEqual(before);
    store.apply(id, user);
    const p = plan(); const lane = p.afterGoLive.find((s) => s.id === 'STO-007')!;
    expect(lane.reason).toMatch(/^Moved after go-live by the trade agreed on \d{1,2} \w+ \d{4}\.?$/);
    expect(p.totals.placedPoints).toBe(before.totals.placedPoints - 3);
    expect(p.release.milestones.find((m) => m.key === 'hypercare')!.description).toMatch(/moved after go-live by an agreed scope trade: STO-007\./);
    expect(p.release.milestones.find((m) => m.key === 'hypercare')!.description).not.toMatch(/old route/);
    store.undo(id, user); expect(same(plan())).toEqual(before);
  });
  it('does not hold a story made anew under the same number', () => {
    const store = tradeStore(fx.ctx.db, fx.pid); const id = record(['STO-007']); store.agree(id, user); store.apply(id, user);
    expect([...heldStories(fx.ctx.db, fx.pid, () => 'another time').keys()]).toEqual([]);
  });
  it('checks a draft against the planner without saving anything', () => {
    const g = loadGraph(fx.ctx, fx.pid); const before = same(plan());
    expect(planWith(g, ['STO-005', 'STO-007']).points).toBe(before.totals.placedPoints - 8);
    expect(same(plan())).toEqual(before);
  });
  it('is cleared with the project', () => {
    record(['STO-007']); fx.ctx.repo.deleteProject(fx.pid);
    expect(fx.ctx.db.prepare('select count(*) as n from scope_trades').get()).toEqual({ n: 0 });
  });
});
