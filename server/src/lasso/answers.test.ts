// The four answers against the small Juniper Row project (tracelinks/fixture.ts): real database, no model.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { FlowData } from '../../../shared/types.ts';
import { LASSO_GROUP_CAP, type LassoAnswer } from '../../../shared/lasso.ts';
import { ASK_MAX_LASSO_IDS } from '../../../shared/ask.ts';
import { aboutText } from '../ask/prompts.ts';
import { cleanAbout } from '../ask/validate.ts';
import { loadGraph } from '../docs/graph.ts';
import { putMove } from '../flows/moves.ts';
import { computePlan } from '../plan/planner.ts';
import { createProposal } from '../pipeline/proposals.ts';
import { addRealRun, addRequirement, addSampleRun, addTest, allTests, linksFixture, retire, type LinksFixture } from '../tracelinks/fixture.ts';
import { answerLasso, lassoRoles } from './answers.ts';

let fx: LinksFixture;
beforeEach(() => { fx = linksFixture(); });
afterEach(() => fx.close());
const ask = (action: LassoAnswer['action'], ...ids: string[]) => answerLasso(fx.ctx, fx.pid, action, ids);
const under = (a: LassoAnswer, title: string | RegExp) => a.groups.find((g) => (typeof title === 'string' ? g.title === title : title.test(g.title)))?.items.map((i) => i.id) ?? [];
const total = (a: LassoAnswer, label: string) => a.totals.find((t) => t.label === label)?.value;

function addFlow() {
  fx.ctx.repo.createNode<FlowData>(fx.pid, { id: 'FLW-01', kind: 'flow', stage: 'design', title: 'Collect', status: 'approved', data: {
    description: 'Collect', state: 'future', steps: [
      { id: 'S1', lane: 'Site Staff', laneType: 'people', label: 'Zebra xylophone', kind: 'start', change: 'new', next: [{ to: 'S2' }] },
      { id: 'S2', lane: 'Locker hub', laneType: 'system', label: 'Quartz marmalade', kind: 'end', change: 'new', next: [] },
    ] } as FlowData }, 'u-fixture');
  fx.ctx.repo.addEdge(fx.pid, 'REQ-001', 'FLW-01', 'derives');
  fx.ctx.repo.addEdge(fx.pid, 'REQ-011', 'FLW-01', 'derives');
}

describe('what tests cover this', () => {
  it('lists the tests and the items with none', () => {
    const a = ask('tests', 'REQ-001', 'REQ-003');
    expect(under(a, 'Test cases')).toEqual(['TC-0001', 'TC-0002']);
    expect(under(a, 'No test case')).toEqual(['REQ-003']);
    expect(a.headline).toBe('2 test cases cover 1 of the 2 selected items.');
    expect(a.notes.join(' ')).toMatch(/No test has a recorded result yet/);
  });
  it('shows real results, and leaves sample runs out', () => {
    addSampleRun(fx, allTests('passed'));
    const sample = ask('tests', 'REQ-001');
    expect(sample.totals.map((t) => t.label)).not.toContain('Passed');
    expect(sample.notes.join(' ')).toMatch(/sample or reference runs/);
    addRealRun(fx, { 'TC-0001': 'passed', 'TC-0002': 'failed' });
    const real = ask('tests', 'REQ-001');
    expect([total(real, 'Passed'), total(real, 'Failed')]).toEqual(['1', '1']);
    expect(real.groups[0].items[1]).toMatchObject({ id: 'TC-0002', tone: 'red' });
  });
  it('says when a story is only tested through its requirement, and expects no test for a will-not-have', () => {
    const a = ask('tests', 'STO-003');
    expect(under(a, 'Test cases')).toEqual(['TC-0004']);
    expect(a.notes.join(' ')).toMatch(/STO-003 has no test of its own/);
    const w = ask('tests', 'REQ-004');
    expect([under(w, 'No test case'), w.headline]).toEqual([[], 'No test case covers the selected item.']);
    expect(w.notes.join(' ')).toMatch(/will not have/);
  });
  it('reads a feature through its stories', () => expect(under(ask('tests', 'FEA-02'), 'Test cases')).toEqual(['TC-0007']));
  it('cuts a long list and keeps the full number', () => {
    for (let i = 20; i < 40; i++) addTest(fx, `TC-00${i}`, `Test ${i}`, { reqs: ['REQ-003'] });
    const g = ask('tests', 'REQ-003').groups[0];
    expect([g.items.length, g.total]).toEqual([LASSO_GROUP_CAP, 20]);
  });
});

describe('who owns it', () => {
  it('names the role an open question waits on, and says when nothing is recorded', () => {
    const a = ask('owners', 'REQ-011', 'REQ-001');
    expect(under(a, 'Site Operations Lead')).toContain('Q-01');
    expect(under(a, 'No owner is recorded')).toEqual(['REQ-001']);
    expect(ask('owners', 'REQ-001').headline).toBe('No owner is recorded for the selected item.');
  });
  it('gives a component and a risk their owner', () => {
    fx.ctx.repo.createNode(fx.pid, { id: 'CMP-01', kind: 'component', stage: 'design', title: 'Keypad', status: 'approved', data: { type: 'code', description: '', system: 'Hub', changeType: 'new', owner: 'Hardware Lead' } }, 'u');
    fx.ctx.repo.addEdge(fx.pid, 'REQ-001', 'CMP-01', 'derives');
    expect(under(ask('owners', 'REQ-001'), 'Hardware Lead')).toEqual(['CMP-01']);
  });
});

describe('what is still open here', () => {
  it('finds blocking questions, held stories and missing tests', () => {
    const a = ask('open', 'REQ-011', 'REQ-003');
    expect(under(a, 'Blocking questions')).toEqual(['Q-01']);
    expect(under(a, 'No test case')).toEqual(['REQ-003']);
    expect(under(a, 'Stories held up')).toEqual(['STO-007']);
    expect(a.headline).toBe('Still open: 1 question (1 blocking) and 1 item with no test.');
  });
  it('finds a conflict once, from either side', () => {
    fx.ctx.repo.addEdge(fx.pid, 'REQ-001', 'REQ-002', 'conflicts');
    expect(ask('open', 'REQ-001', 'REQ-002').groups.find((g) => g.title === 'Conflicts not settled')?.total).toBe(1);
  });
  it('finds an out-of-date item and a draft that waits', () => {
    fx.ctx.repo.updateNode(fx.pid, 'REQ-001', { status: 'stale', staleReason: 'The brief changed.' }, 'u');
    createProposal(fx.ctx, fx.pid, 'STO-001', { title: 'New', data: {}, citations: [], confidence: 'high', assumption: false });
    const a = ask('open', 'REQ-001', 'STO-001');
    expect([under(a, 'Out of date'), under(a, 'Waiting proposals')]).toEqual([['REQ-001'], ['STO-001']]);
    expect(a.headline).toBe('Still open: 1 out-of-date item and 1 waiting proposal.');
  });
  it('says so when nothing is open', () => expect(ask('open', 'REQ-001').headline).toBe('Nothing is recorded as open for the selected item.'));
});

describe('estimate it', () => {
  it('adds the points on the stories, in the sprints the plan has', () => {
    const plan = computePlan(loadGraph(fx.ctx, fx.pid));
    const a = ask('estimate', 'REQ-001', 'REQ-011', 'REQ-002');
    expect([total(a, 'Points'), total(a, 'Stories')]).toEqual(['8', '2']);
    for (const s of plan.sprints) expect(under(a, new RegExp(`^Sprint ${s.number}:`))).toEqual(s.stories.map((x) => x.id).filter((x) => ['STO-001', 'STO-007'].includes(x)).sort());
    expect(under(a, 'No story yet')).toEqual(['REQ-002']);
    expect(a.notes[0]).toMatch(/Nothing new is estimated/);
  });
  it('counts a story with no estimate as unknown, not as free', () => {
    fx.ctx.repo.updateNode(fx.pid, 'STO-001', { data: { ...(fx.ctx.repo.node(fx.pid, 'STO-001')!.data as object), estimate: undefined } }, 'u');
    const a = ask('estimate', 'REQ-001');
    expect(total(a, 'With no estimate')).toBe('1');
    expect(a.notes.join(' ')).toMatch(/real total is higher/);
  });
  it('counts a story once when two selected items share it', () => expect(total(ask('estimate', 'REQ-001', 'STO-001', 'SUB-001'), 'Points')).toBe('5'));
});

describe('steps of a flow, and what is gone', () => {
  it('reads a step through the whole flow when nothing is pinned on it, and says that is wider', () => {
    addFlow();
    const a = ask('tests', 'FLW-01/n_S2');
    expect(under(a, 'Test cases')).toEqual(['TC-0001', 'TC-0002', 'TC-0008']);
    expect(a.notes.join(' ')).toMatch(/whole flow FLW-01/);
  });
  it('reads a step through the items a person pinned on it', () => {
    addFlow();
    putMove(fx.ctx.db, fx.pid, { flowId: 'FLW-01', itemId: 'STO-007', stepId: 'S2', setAside: false, movedBy: 'x', movedAt: '2027-01-01T00:00:00Z' });
    const a = ask('estimate', 'FLW-01/n_S2');
    expect(total(a, 'Points')).toBe('3');
    expect(a.notes.join(' ')).toMatch(/1 placed by a person/);
  });
  it('names the lane that does a step by hand', () => { addFlow(); expect(under(ask('owners', 'FLW-01/n_S1'), 'Site Staff')).toEqual(['FLW-01/n_S1']); });
  it('leaves out items that are gone, and says which', () => {
    retire(fx, 'REQ-002');
    const a = ask('tests', 'REQ-001', 'REQ-002', 'FLW-09/n_x');
    expect(a.notes.at(-1)).toBe('REQ-002, FLW-09/n_x are no longer in this project, so they are left out.');
    expect(ask('open', 'REQ-999').headline).toMatch(/None of the selected items/);
  });
});

it('offers roles, once each and in order', () => {
  const roles = lassoRoles(loadGraph(fx.ctx, fx.pid));
  expect(roles).toContain('Site Operations Lead');
  expect(new Set(roles).size).toBe(roles.length);
});

describe('Ask Forge about a loop', () => {
  const ids = Array.from({ length: 60 }, (_, i) => `REQ-${100 + i}`);
  it('takes forty ids only when they come from a loop', () => {
    expect(cleanAbout({ ids })?.ids).toHaveLength(5);
    expect(cleanAbout({ ids, lasso: 'yes' })).toEqual({ ids: ids.slice(0, 5) });
    expect(cleanAbout({ ids, lasso: true })).toEqual({ ids: ids.slice(0, ASK_MAX_LASSO_IDS), lasso: true });
  });
  it('keeps what the model is told about forty items small', () => {
    ids.forEach((id) => addRequirement(fx, id, 'long words '.repeat(80)));
    const about = cleanAbout({ ids, lasso: true })!;
    expect(String(aboutText(about, (id) => fx.ctx.repo.node(fx.pid, id)?.title)).length).toBeLessThan(12_000);
  });
});
