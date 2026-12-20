// Defects are graph nodes of kind 'defect' linked to their test by a 'defect-of' edge.
// A failure never raises a defect by itself: a person raises it from a prefilled draft.
import type { Ctx } from '../context.ts';
import type { Project, GraphNode, DefectData, TestData } from '../../../shared/types.ts';
import { InvalidInput } from './ingest.ts';
import { getResult, testHistory, ensureResultTables } from './store.ts';

export class Conflict extends Error {}
export class NotFound extends Error {}

const SEVERITIES: DefectData['severity'][] = ['critical', 'high', 'medium', 'low'];
const STATES: DefectData['state'][] = ['open', 'fixed', 'closed'];

export function defectsOf(ctx: Ctx, projectId: string, testId: string): GraphNode<DefectData>[] {
  return ctx.repo.edges(projectId, { to: testId, type: 'defect-of' })
    .map((e) => ctx.repo.node<DefectData>(projectId, e.from))
    .filter((n): n is GraphNode<DefectData> => !!n && n.kind === 'defect' && n.status !== 'retired');
}
export function openDefectOf(ctx: Ctx, projectId: string, testId: string): GraphNode<DefectData> | undefined {
  return defectsOf(ctx, projectId, testId).find((d) => d.data.state === 'open');
}

export function listDefects(ctx: Ctx, projectId: string): (GraphNode<DefectData> & { testId?: string })[] {
  return ctx.repo.nodes<DefectData>(projectId, { kind: 'defect' }).filter((d) => d.status !== 'retired').map((d) => ({
    ...d, testId: ctx.repo.edges(projectId, { from: d.id, type: 'defect-of' })[0]?.to,
  }));
}

export interface DefectDraft { testId: string; resultId?: string; title: string; severity: DefectData['severity']; description: string; openDefect?: string }

/** A prefilled defect for a failed result (or the latest failure of a test). */
export function defectDraft(ctx: Ctx, project: Project, q: { resultId?: string; testId?: string }): DefectDraft {
  ensureResultTables(ctx.db);
  const result = q.resultId ? getResult(ctx.db, project.id, q.resultId)
    : q.testId ? testHistory(ctx.db, project.id, q.testId).find((r) => r.status === 'failed' || r.status === 'flaky') : undefined;
  if (q.resultId && !result) throw new NotFound('That result does not exist in this project.');
  const testId = result?.testId ?? q.testId;
  if (!testId) throw new InvalidInput('That result is not matched to a test case, so a defect cannot be linked. Add the TC id to the test title and ingest again.');
  const test = ctx.repo.node<TestData>(project.id, testId);
  if (!test || test.kind !== 'test') throw new NotFound(`${testId} is not a test case in this project.`);
  const severity: DefectData['severity'] = test.data.priority ?? 'medium';
  const lines = [
    `${test.id} "${test.title}" ${result ? `${result.status} in run "${result.runLabel}" on ${result.ranAt.slice(0, 10)}` : 'is failing'}.`,
    `Expected: ${test.data.expected || 'see the test case'}.`,
    result?.message ? `Failure: ${result.message}` : '',
  ].filter(Boolean);
  return { testId: test.id, resultId: result?.id, title: `${test.id} fails: ${test.title}`, severity, description: lines.join('\n'), openDefect: openDefectOf(ctx, project.id, test.id)?.id };
}

export function raiseDefect(ctx: Ctx, project: Project, by: string, input: { testId?: string; resultId?: string; title?: string; severity?: string; description?: string; openedAt?: string }): GraphNode<DefectData> {
  const draft = defectDraft(ctx, project, { resultId: input.resultId, testId: input.testId });
  if (draft.openDefect) throw new Conflict(`${draft.testId} already has an open defect, ${draft.openDefect}. Update that one instead.`);
  const severity = (input.severity ?? draft.severity) as DefectData['severity'];
  if (!SEVERITIES.includes(severity)) throw new InvalidInput('The severity must be critical, high, medium or low.');
  const title = (input.title ?? '').trim() || draft.title;
  const node = ctx.repo.transaction(() => {
    const n = ctx.repo.createNode<DefectData>(project.id, {
      kind: 'defect', title: title.slice(0, 200), stage: 'progress', origin: 'human', confidence: 'high', status: 'approved',
      data: { severity, state: 'open', description: (input.description ?? '').trim() || draft.description, openedAt: input.openedAt ?? new Date().toISOString() },
    }, by);
    ctx.repo.addEdge(project.id, n.id, draft.testId, 'defect-of', draft.resultId ? `result ${draft.resultId}` : undefined);
    return n;
  });
  ctx.repo.audit({ userId: by, projectId: project.id, action: 'defect.raise', target: node.id, detail: `${severity} defect on ${draft.testId}` });
  return node;
}

export function updateDefect(ctx: Ctx, project: Project, by: string, id: string, patch: { state?: string; severity?: string; description?: string; title?: string; at?: string }): GraphNode<DefectData> {
  const node = ctx.repo.node<DefectData>(project.id, id);
  if (!node || node.kind !== 'defect') throw new NotFound(`${id} is not a defect in this project.`);
  const data = { ...node.data };
  if (patch.state !== undefined) {
    if (!STATES.includes(patch.state as DefectData['state'])) throw new InvalidInput('The state must be open, fixed or closed.');
    data.state = patch.state as DefectData['state'];
    if (data.state === 'open') delete data.closedAt;
    else data.closedAt ??= patch.at ?? new Date().toISOString();
  }
  if (patch.severity !== undefined) {
    if (!SEVERITIES.includes(patch.severity as DefectData['severity'])) throw new InvalidInput('The severity must be critical, high, medium or low.');
    data.severity = patch.severity as DefectData['severity'];
  }
  if (typeof patch.description === 'string') data.description = patch.description.trim();
  const updated = ctx.repo.updateNode<DefectData>(project.id, id, { data, ...(patch.title?.trim() ? { title: patch.title.trim() } : {}) }, by, { human: true });
  ctx.repo.audit({ userId: by, projectId: project.id, action: 'defect.update', target: id, detail: `state ${data.state}, severity ${data.severity}` });
  return updated;
}
