// Testing documents: test strategy, test plan, RTM and UAT plan.
import { describe, it, expect } from 'vitest';
import type { DocBlock, GraphNode, RequirementData, TestData, Stakeholder } from '../../../../shared/types.ts';
import { eligibilityFixture } from '../fixture.ts';
import { loadGraph, type Graph } from '../graph.ts';
import { renderFromGraph } from '../registry.ts';
import { resultView, isReferenceResult, isStatedAssumption, people, personLabel, nameText, isVerified, isRequirementVerified, automationOf, automationLabel, runFiguresText, flakyTestIds } from './testing-common.ts';
import { branchSupport } from './uat-plan.ts';
import { traceStatus, parentRefs, figureConflicts } from './rtm.ts';

const { ctx, project } = eligibilityFixture();
const fresh = (): Graph => loadGraph(ctx, project.id);
const text = (blocks: DocBlock[]) => blocks.map((b) => (b.t === 'table' ? [b.columns.join(' '), ...b.rows.map((r) => r.cells.join(' '))].join('\n') : b.t === 'list' ? b.items.map((i) => i.text).join('\n') : b.t === 'mermaid' ? b.code : b.text)).join('\n');
const test = (g: Graph, id: string) => g.get<TestData>(id)!;
const withTest = (g: Graph, id: string, data: Partial<TestData>) => { const t = test(g, id); t.data = { ...t.data, ...data }; return t; };

function stake(role: string, extra: Partial<Stakeholder> = {}): Stakeholder {
  return { id: role, role, nameStatus: 'withheld', mentions: [], ...extra } as unknown as Stakeholder;
}

describe('test results shown truthfully', () => {
  it('labels a shipped sample result as a reference run and does not count it as a clean pass', () => {
    const g = fresh();
    const t = withTest(g, 'TC-0001', { layer: 'file', expected: 'The file is accepted.' });
    g.results.set(t.id, { testId: t.id, status: 'passed', ranAt: '2026-01-01', runs: 1, runSource: 'sample', runOrigin: 'system' });
    const v = resultView(g, t);
    expect(v.reference).toBe(true);
    expect(v.status).toBeUndefined();
    expect(v.verified).toBe(false);
    expect(v.label).toBe('Not run (reference result: passed)');
  });

  it('never shows a script result as a run for a manual test or one whose script cannot run yet', () => {
    const g = fresh();
    const t = withTest(g, 'TC-0002', { layer: 'manual', automation: 'manual', expected: 'Rejected.' });
    g.results.set(t.id, { testId: t.id, status: 'passed', ranAt: '2026-01-01', runs: 1, runSource: 'ci', runOrigin: 'system' });
    expect(resultView(g, t).label).toBe('Not run (manual test; script result ignored: passed)');
    g.results.set(t.id, { testId: t.id, status: 'passed', ranAt: '2026-01-01', runs: 1, runSource: 'manual', runOrigin: 'system' });
    expect(resultView(g, t).label).toBe('Passed');
    expect(isVerified(g, t)).toBe(true);
  });

  it('applies the dashboard rule: a reference-validator run is reference only for file and data tests', () => {
    const g = fresh();
    expect(isReferenceResult(withTest(g, 'TC-0001', { layer: 'file' }), { runOrigin: 'reference' })).toBe(true);
    expect(isReferenceResult(withTest(g, 'TC-0002', { layer: 'api' }), { runOrigin: 'reference' })).toBe(false);
    expect(isReferenceResult(withTest(g, 'TC-0002', { layer: 'api' }), { runOrigin: 'system', runSource: 'ci' })).toBe(false);
  });

  it('marks a pass whose expected value is still [to be confirmed]', () => {
    const g = fresh();
    const t = withTest(g, 'TC-0002', { layer: 'manual', automation: 'manual', expected: 'Rejected with code [value to be confirmed].' });
    g.results.set(t.id, { testId: t.id, status: 'passed', ranAt: '2026-01-01', runs: 1, runSource: 'manual', runOrigin: 'system' });
    expect(resultView(g, t).label).toBe('Passed (expected value unconfirmed)');
    expect(isVerified(g, t)).toBe(false);
    g.results.delete(t.id);
    expect(resultView(g, t).label).toBe('Not run (expected value unconfirmed)');
  });
});

describe('test plan', () => {
  const m = renderFromGraph(fresh(), 'test-plan');
  const tables = m.blocks.filter((b): b is Extract<DocBlock, { t: 'table' }> => b.t === 'table');

  it('gives Excel one sheet of test cases and one sheet of steps, not a sheet per test', () => {
    const cases = tables.find((b) => b.sheet === 'Test cases')!;
    expect(cases.wide).toBe(true);
    expect(cases.columns).toEqual(expect.arrayContaining(['ID', 'Title', 'Requirement', 'Story', 'Priority', 'Type', 'Layer', 'Automation', 'Latest result']));
    expect(tables.filter((b) => b.sheet === 'Steps')).toHaveLength(1);
    expect(tables.length).toBeLessThanOrEqual(5);
  });

  it('keeps preconditions and test data inside each test block and labels layers properly', () => {
    const all = text(m.blocks);
    expect(all).toMatch(/Preconditions:/);
    expect(all).toMatch(/Test data:/);
    expect(all).not.toMatch(/\b(?:Ui|Api)\b/);
  });
});

describe('RTM', () => {
  it('reflects results in the status: failing beats not run, and an unconfirmed value is not a clean pass', () => {
    const g = fresh();
    const r = g.get<RequirementData>('REQ-003')!;
    const ts = g.in<TestData>(r.id, 'verifies').filter((x) => x.kind === 'test');
    expect(ts.length).toBeGreaterThan(0);
    expect(traceStatus(g, r, ts, []).key).toBe('not-run');
    // a failed reference result does not count as a run, but is never hidden
    const scripted = ts.find((t) => automationOf(g, t) !== 'manual');
    const manual = ts.find((t) => automationOf(g, t) === 'manual');
    if (scripted) {
      g.results.set(scripted.id, { testId: scripted.id, status: 'failed', ranAt: '2026-01-01', runs: 1, runSource: 'sample', runOrigin: 'system' });
      expect(traceStatus(g, r, ts, []).label).toContain(`reference result failed: ${scripted.id}`);
    }
    // a manual test never shows a reference result
    if (manual) {
      g.results.set(manual.id, { testId: manual.id, status: 'failed', ranAt: '2026-01-01', runs: 1, runSource: 'sample', runOrigin: 'system' });
      expect(resultView(g, manual).label).not.toContain('reference');
    }
    for (const t of ts) g.results.set(t.id, { testId: t.id, status: 'passed', ranAt: '2026-01-01', runs: 1, runSource: 'manual', runOrigin: 'system' });
    expect(isRequirementVerified(g, r)).toBe(traceStatus(g, r).key === 'passing');
    g.results.set(ts[0].id, { testId: ts[0].id, status: 'failed', ranAt: '2026-01-01', runs: 1, runSource: 'manual', runOrigin: 'system' });
    r.data = { ...r.data, quality: { ...(r.data?.quality ?? {}), overall: 20 } as never };
    expect(traceStatus(g, r, ts, []).key).toBe('failing'); // failing comes before not testable
    r.data = { ...r.data, quality: { ...(r.data?.quality ?? {}), overall: 90 } as never };
    g.results.set(ts[0].id, { testId: ts[0].id, status: 'passed', ranAt: '2026-01-01', runs: 1, runSource: 'manual', runOrigin: 'system' });
    ts[0].data = { ...ts[0].data, expected: 'Code [to be confirmed]' };
    expect(traceStatus(g, r, ts, []).key).toBe('unconfirmed');
  });

  it('reads the parent business requirement from a "Traces to" column of the cited source row', () => {
    const g = fresh();
    const r = g.get<RequirementData>('REQ-003')!;
    r.data = { ...r.data, sourceRef: 'FR-101' };
    r.citations = [{ sentenceId: 'v1:9', quote: '' } as never];
    g.sources = { ...g.sources, sentence: () => ({ id: 'v1:9', text: '', table: { headers: ['FR ID', 'Requirement', 'Traces To'], cells: ['FR-101', 'Read the log', 'PDR-002, PDR-013'] } }) as never };
    expect(parentRefs(g, r)).toEqual(['PDR-002', 'PDR-013']);
  });

  it('flags a figure a detailed requirement states differently from its business requirement', () => {
    const g = fresh();
    const child = { ...g.get<RequirementData>('REQ-003')!, data: { statement: 'The extract shall be produced on the 10th calendar day after quarter end.' } } as GraphNode<RequirementData>;
    const parent = { ...g.get<RequirementData>('REQ-002')!, id: 'REQ-P', data: { statement: 'The extract shall be delivered by the 15th calendar day after quarter end.' } } as GraphNode<RequirementData>;
    const other = { ...parent, id: 'REQ-Q', data: { statement: 'Changes shall be sent within 15 minutes of approval.' } } as GraphNode<RequirementData>;
    expect(figureConflicts(child, [parent, other])).toEqual([{ parent: 'REQ-P', text: '10 versus 15 (calendar day after quarter end)' }]);
  });

  it('does not list a stated assumption as a plain Must, and does not dump source ids after the summary', () => {
    const g = fresh();
    const r = g.get<RequirementData>('REQ-003')!;
    r.data = { ...r.data, priority: 'must', statement: 'It is assumed that the partner sends one file a week.' };
    expect(isStatedAssumption(r)).toBe(true);
    const m = renderFromGraph(g, 'rtm');
    expect(text(m.blocks)).toMatch(/Must \(stated as an assumption\)/);
    const summary = m.blocks.find((b) => b.id.endsWith(':summary'))!;
    expect(summary.t === 'p' && (summary.refs ?? []).length).toBeFalsy();
  });
});

describe('UAT plan', () => {
  it('writes business scenarios from the flows, not copies of system test steps', () => {
    const g = fresh();
    const m = renderFromGraph(g, 'uat-plan');
    const all = text(m.blocks);
    expect(all).toMatch(/Business story:/);
    expect(all).toMatch(/Business outcome to confirm:/);
    expect(all).toMatch(/Run by:/);
    expect(all).toMatch(/Data needed:/);
    expect(all).not.toMatch(/Expected: /);
  });

  it('has sign-off by internal owners only; outside parties are informed', () => {
    const g = fresh();
    g.stakeholders = () => ({ stakeholders: [
      stake('Enrollment Operations Manager', { name: 'Ann Lee', nameStatus: 'named', mentions: [{ sentence: { text: 'Responsibility: Signs off user acceptance testing' } }] as never }),
      stake('Clearinghouse Account Manager', { mentions: [{ sentence: { text: 'External. Responsibility: signs off the file format' } }] as never }),
    ] }) as never;
    const ps = people(g);
    expect(ps.find((p) => /Clearinghouse/.test(p.role))!.external).toBe(true);
    expect(personLabel(ps[0])).toBe('Enrollment Operations Manager (Ann Lee)');
    expect(nameText(ps[1])).toBe('Named in the source documents; to be confirmed');
    const m = renderFromGraph(g, 'uat-plan');
    const signoff = m.blocks.find((b): b is Extract<DocBlock, { t: 'table' }> => b.t === 'table' && b.id.endsWith(':signoff'))!;
    expect(signoff.rows.map((r) => r.cells[0])).toEqual(['Enrollment Operations Manager']);
    expect(text(m.blocks)).toMatch(/Informed of the result \(outside parties\): Clearinghouse Account Manager/);
  });
});

describe('documents and the dashboard agree', () => {
  it('state the dashboard figures, qualified as a reference run when only the shipped sample run exists', () => {
    const g = fresh();
    const dash = { evidence: 'sample', totals: { planned: 245, executed: 240, passed: 235, failed: 5, blocked: 0, notRun: 5, automated: 0 }, flaky: [{ testId: 'TC-0002' }], testStatus: {} };
    g.dashboard = () => dash as never;
    expect(runFiguresText(g)).toBe('Reference run: 240 of 245 executed, 235 passed; no real run recorded yet.');
    expect(flakyTestIds(g)).toEqual(['TC-0002']);
    dash.evidence = 'real';
    expect(runFiguresText(g)).toBe('240 of 245 executed, 235 passed.');
  });
  it('real results win over the shipped reference run, and a manual test never shows a reference result', () => {
    const g = fresh();
    const manual = g.kind<TestData>('test').find((t) => automationOf(g, t) === 'manual')!;
    g.results.set(manual.id, { testId: manual.id, status: 'failed', ranAt: '2026-02-01', runs: 2, runSource: 'sample', runOrigin: 'system' });
    const dash = { evidence: 'sample', totals: { planned: 10, executed: 1, passed: 0, failed: 1, blocked: 0, notRun: 9, automated: 0 }, flaky: [], testStatus: { [manual.id]: 'failed' } as Record<string, string> };
    g.dashboard = () => dash as never;
    expect(resultView(g, manual).label.startsWith('Not run')).toBe(true);
    expect(resultView(g, manual).label).not.toContain('reference');
    // a tester recorded a pass before the reference run was loaded: the real result is the one shown, without the qualifier
    dash.evidence = 'real'; dash.testStatus = { [manual.id]: 'passed' };
    dash.totals = { ...dash.totals, passed: 1, failed: 0 };
    expect(resultView(g, manual).label.startsWith('Passed')).toBe(true);
    expect(runFiguresText(g)).toBe('1 of 10 executed, 1 passed.');
  });
  it('a file test whose expected value is unconfirmed is scripted, never manual', () => {
    const g = fresh();
    const t = g.kind<TestData>('test').find((x) => x.data?.layer === 'file')!;
    g.automationPlan = () => new Map([[t.id, { completeness: 'needs-confirmed-value', missing: 'x' }]]) as never;
    expect(automationOf(g, t)).toBe('needs-confirmed-value');
    expect(automationLabel(g, t)).toBe('Scripted, needs a confirmed expected value');
  });
});

describe('UAT branch scenarios', () => {
  it('take only the requirements and tests behind the branch, not the whole flow', () => {
    const r = (id: string, text: string) => ({ id, title: text, data: {} }) as unknown as GraphNode;
    const reqs = [r('REQ-1', 'Match each incoming member on subscriber identifier.'), r('REQ-2', 'Where a match on name finds more than one member, route the record for review.'),
      r('REQ-3', 'Hold retro additions more than 60 days before receipt for approval.')];
    const sup = branchSupport('How many members found? More than one Hold record and create review work item', reqs, [] as GraphNode<TestData>[], (x) => x.title, () => '', () => []);
    expect(sup.reqs.map((x) => x.id)).toEqual(['REQ-2']);
  });
});
