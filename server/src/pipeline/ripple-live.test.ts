import { describe, it, expect } from 'vitest';
import type { RequirementData } from '../../../shared/types.ts';
import { approveStage, runStage, waitForRun } from './engine.ts';
import { approveRipple, getRipple, proposeRipple } from './ripple.ts';
import { changedFigures, presentRipple, quantities, traceTargets } from './ripple-live.ts';
import { addDoc, fakeCtx, fakeHub } from './testing/fake.ts';
import { BRD_V1, CANNED_EXTRACT, setupProject } from './testing/fixture.ts';

const BRD_V2: [string[], string][] = BRD_V1
  .filter((l) => !l[1].includes('CCYYMMDD'))
  .map((l) => l[1].includes('one business day') ? [l[0], 'The Enrollment Hub shall process eligibility updates within two business days of receipt.'] : l);

describe('figures', () => {
  it('reads numbers with units, in digits or words, and compares them by value', () => {
    expect(quantities('every 30 minutes, more than 2.0% of records, seven days a week, up to 12 months').map((q) => `${q.value} ${q.unit}`))
      .toEqual(['30 minute', '2 %', '7 day', '12 month']);
    expect(quantities('within one business day').map((q) => q.unit)).toEqual(['business day']);
    const f = changedFigures('check every 30 minutes, seven days a week', 'check every 15 minutes, seven days a week');
    expect(f.old.map((q) => q.text)).toEqual(['30 minutes']);
    expect(f.new.map((q) => q.text)).toEqual(['15 minutes']);
    expect(changedFigures('more than 2% fail', 'more than 2.0% fail').old).toEqual([]);
  });

  it('reads the trace column of a requirements row', () => {
    expect(traceTargets({ id: 's', docId: 'd', docVersionId: 'v', idx: 1, sectionPath: [], kind: 'table-row', hash: '', text: 'x',
      table: { row: 1, headers: ['FR ID', 'Requirement', 'Traces To'], cells: ['FR-044', 'EIS shall show status.', 'BR-038, BR-040'] } })).toEqual(['BR-038', 'BR-040']);
    expect(traceTargets({ id: 's', docId: 'd', docVersionId: 'v', idx: 1, sectionPath: [], kind: 'prose', hash: '', text: 'FR ID: FR-001; Requirement: Poll every 30 minutes.; Traces To: BR-002' })).toEqual(['BR-002']);
  });
});

async function build() {
  const ctx = fakeCtx();
  const project = setupProject(ctx.repo);
  const pid = project.id;
  approveStage(ctx, pid, 'intake', 'u');
  const r = runStage(ctx, fakeHub({ extract: CANNED_EXTRACT }), pid, 'understand', 'u');
  expect((await waitForRun(r.id))!.status).toBe('succeeded');
  approveStage(ctx, pid, 'understand', 'u');
  const reqs = ctx.repo.nodes<RequirementData>(pid, { kind: 'requirement' });
  const sla = reqs.find((x) => x.data.statement.includes('one business day'))!;
  const mk = (kind: 'backlog' | 'test' | 'term' | 'requirement', title: string, data: Record<string, unknown>, stage: 'backlog' | 'tests' | 'design' | 'understand') =>
    ctx.repo.createNode(pid, { kind, title, data, stage }, 'u').id;
  const epic = mk('backlog', 'Processing epic', { level: 1, description: 'Process every update within one business day of receipt.', acceptance: [] }, 'backlog');
  const feature = mk('backlog', 'Processing feature', { level: 2, description: '', acceptance: [] }, 'backlog');
  const story = mk('backlog', 'Load within the processing window', { level: 3, description: '', acceptance: [] }, 'backlog');
  // A detailed requirement sharing the story, still at the old figure.
  const detail = mk('requirement', 'The hub shall load each update within one business day of receipt.', { statement: 'The hub shall load each update within one business day of receipt.', type: 'functional', priority: 'must' }, 'understand');
  // An unlinked test that still has the old figure with the same wording around it, and one that only shares the figure.
  const oldTest = mk('test', 'Eligibility update processed within one business day of receipt', { type: 'positive', steps: [] }, 'tests');
  const otherTest = mk('test', 'Report emailed within one business day', { type: 'positive', steps: [] }, 'tests');
  const term = mk('term', 'Eligibility updates', { definition: 'Changes sent by the plan.' }, 'design');
  const e = (from: string, to: string, type: Parameters<typeof ctx.repo.addEdge>[3]) => ctx.repo.addEdge(pid, from, to, type);
  e(epic, feature, 'parent'); e(feature, story, 'parent');
  e(sla.id, story, 'derives'); e(detail, story, 'derives');
  addDoc(ctx.repo, pid, { docId: 'docA', docType: 'brd', primary: true, version: 2, lines: BRD_V2 });
  return { ctx, pid, sla, epic, feature, story, detail, oldTest, otherTest, term };
}

describe('presentRipple', () => {
  it('adds check-by-hand knock-ons without touching the stale or review lists', async () => {
    const t = await build();
    const stored = proposeRipple(t.ctx, t.pid, 'docA', 1, 2);
    const shown = presentRipple(t.ctx, t.pid, stored);
    // the stored record is not changed
    expect(getRipple(t.ctx, t.pid, stored.id)).toEqual(JSON.parse(JSON.stringify(stored)));
    expect(shown.stale).toEqual(stored.stale);
    expect((shown as typeof stored).review).toEqual(stored.review);
    const checks = new Map((shown.checkByHand ?? []).map((c) => [c.nodeId, c]));
    expect(checks.get(t.detail)).toMatchObject({ rule: 'number-mismatch', oldValue: 'one business day', newValue: 'two business days' });
    expect(checks.get(t.oldTest)).toMatchObject({ rule: 'old-value', oldValue: 'one business day' });
    expect(checks.has(t.otherTest)).toBe(false);
    expect(checks.get(t.epic)?.rule).toBe('old-value');
    expect(checks.get(t.term)).toMatchObject({ rule: 'traced' });
    for (const c of shown.checkByHand ?? []) expect(stored.stale.some((s) => s.nodeId === c.nodeId), c.nodeId).toBe(false);
    // the live view follows the graph
    const i = stored.requirementChanges.findIndex((c) => c.nodeId === t.sla.id);
    expect(shown.live![i]).toMatchObject({ exists: true, nodeIds: [t.sla.id] });
    expect(shown.live![i].stories.map((s) => s.id)).toEqual([t.story]);
    expect(shown.regeneration).toBeUndefined();
  });

  it('after approval says when and by whom, and lists each touched stage as waiting until it runs again', async () => {
    const t = await build();
    const stored = proposeRipple(t.ctx, t.pid, 'docA', 1, 2);
    approveRipple(t.ctx, t.pid, stored.id, 'u');
    const shown = presentRipple(t.ctx, t.pid, getRipple(t.ctx, t.pid, stored.id)!);
    expect(shown.state).toBe('approved');
    expect(shown.approvedAt).toBeTruthy();
    expect(shown.approvedBy).toBe('u');
    expect(shown.regeneration!.map((s) => s.stage)).toContain('understand');
    expect(shown.regeneration!.every((s) => s.status === 'waiting')).toBe(true);
  });
});
