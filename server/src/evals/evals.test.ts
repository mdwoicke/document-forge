import { describe, it, expect } from 'vitest';
import type { GraphEdge, GraphNode, StageId } from '../../../shared/types.ts';
import { EVAL_CASES, type GraphView } from './cases.ts';
import { listEvalRuns, runEvals, scoreGraph } from './index.ts';
import { approveStage, runStage, waitForRun } from '../pipeline/engine.ts';
import { fakeCtx, fakeHub } from '../pipeline/testing/fake.ts';
import { CANNED_EXTRACT, setupProject } from '../pipeline/testing/fixture.ts';
import { promptVersion as EXTRACT_PV } from '../pipeline/stages/extract.ts';

let seq = 0;
const node = (kind: GraphNode['kind'], data: Record<string, unknown>, extra: Partial<GraphNode> = {}): GraphNode => ({
  id: `${kind}-${++seq}`, projectId: 'p', kind, title: String(data.statement ?? data.question ?? kind), data, status: 'draft', origin: 'generated', confidence: 'medium',
  assumption: false, citations: [{ sentenceId: 's1' }], humanEdited: false, stage: 'understand', createdAt: '', updatedAt: '', updatedBy: '', rev: 1, ...extra,
});
const edge = (from: string, to: string, type: GraphEdge['type']): GraphEdge => ({ id: `${from}-${type}-${to}`, projectId: 'p', from, to, type });
const score = (g: GraphView, id: string) => EVAL_CASES.find((c) => c.id === id)!.score(g);

describe('eval cases (pure)', () => {
  const sla = node('requirement', { statement: 'The hub shall process updates within one business day of receipt.', priority: 'must', type: 'non-functional' });
  const vague = node('requirement', { statement: 'Rejects should be reported in a timely manner.', priority: 'should', type: 'error-handling' });
  const dup = node('requirement', { statement: 'Rejects should be reported in a timely manner.', priority: 'should', type: 'error-handling' });
  const q = node('question', { question: 'Within how many hours?', addressedTo: 'Operations Lead', why: 'Testability.', blocking: true });
  const unmarked = node('component', { type: 'code' }, { citations: [] });
  const ac = [{ given: 'a', when: 'b', then: 'c' }, { given: 'd', when: 'e', then: 'f' }];
  const stories = (['receive', 'validate', 'reporting'] as const).map((w) => node('backlog', { level: 3, workType: w, acceptance: ac, description: 'As a, I want b, so that c.' }));
  const neg = node('test', { type: 'negative' });
  const g: GraphView = {
    nodes: [sla, vague, dup, q, unmarked, ...stories, neg],
    edges: [edge(vague.id, q.id, 'raises'), ...stories.map((s) => edge(sla.id, s.id, 'derives')), edge(neg.id, sla.id, 'verifies')],
    sentence: (id) => id === 's1' ? { id: 's1', docId: 'd', docVersionId: 'v', idx: 1, sectionPath: [], kind: 'prose', text: 'Updates are processed within 1 business day.', hash: 'h' } : undefined,
  };

  it('has at least eight cases with unique ids', () => {
    expect(EVAL_CASES.length).toBeGreaterThanOrEqual(8);
    expect(new Set(EVAL_CASES.map((c) => c.id)).size).toBe(EVAL_CASES.length);
  });
  it('scores each case against the graph', () => {
    expect(score(g, 'extract-one-business-day')).toMatchObject({ score: 2, max: 2 });
    expect(score(g, 'no-duplicate-requirements').score).toBe(4);
    expect(score(g, 'vague-raises-question').score).toBe(1);
    expect(score(g, 'stories-gwt').score).toBe(10);
    expect(score(g, 'duration-splits').score).toBe(10);
    expect(score(g, 'one-business-day-decomposed').score).toBe(3);
    expect(score(g, 'must-negative-test').score).toBe(10);
    expect(score(g, 'questions-addressed').score).toBe(3);
    const cited = score(g, 'cited-or-flagged');
    expect(cited.score).toBeLessThan(10);
    expect(cited.notes[0]).toContain(unmarked.id);
  });
  it('gives zero with a clear note when there is nothing to score', () => {
    const empty: GraphView = { nodes: [], edges: [], sentence: () => undefined };
    const all = scoreGraph(empty);
    expect(all.find((s) => s.caseId === 'stories-gwt')).toMatchObject({ score: 0, notes: ['There are no stories yet.'] });
  });
});

describe('runEvals over a pipeline-built graph', () => {
  it('scores the project and keeps the previous total', async () => {
    const ctx = fakeCtx();
    const project = setupProject(ctx.repo);
    approveStage(ctx, project.id, 'intake', 'u');
    const hub = fakeHub({ extract: CANNED_EXTRACT });
    for (const s of ['understand', 'quality', 'design', 'backlog', 'tests'] as StageId[]) {
      const r = runStage(ctx, hub, project.id, s, 'u-author');
      expect((await waitForRun(r.id))!.status).toBe('succeeded');
      approveStage(ctx, project.id, s, 'u', { acceptOpenQuestions: true });
    }
    const first = runEvals(ctx, project.id, 'u-admin');
    expect(first.scores).toHaveLength(EVAL_CASES.length);
    expect(first.previousTotal).toBeUndefined();
    expect(first.promptVersions.understand).toBe(EXTRACT_PV);
    const byId = new Map(first.scores.map((s) => [s.caseId, s]));
    expect(byId.get('extract-one-business-day')!.score).toBe(2);
    expect(byId.get('one-business-day-decomposed')!.score).toBe(3); // built-in rules decompose it too
    expect(byId.get('must-negative-test')!.score).toBe(10);
    expect(byId.get('cited-or-flagged')!.score).toBe(10);
    const second = runEvals(ctx, project.id, 'u-admin');
    expect(second.previousTotal).toBe(first.total);
    expect(listEvalRuns(ctx)).toHaveLength(2);
    expect(ctx.repo.audits.some((a) => a.action === 'evals.run')).toBe(true);
  });
});
