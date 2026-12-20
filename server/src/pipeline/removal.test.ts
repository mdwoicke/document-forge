// A removed item stays removed: re-running a stage keeps the removed item as it is, drops the regenerated copy,
// never reuses its id, and says so in the run summary.
import { describe, it, expect } from 'vitest';
import type { Ctx } from '../context.ts';
import type { BacklogData, RequirementData, Run, StageId } from '../../../shared/types.ts';
import { approveStage, runStage, waitForRun } from './engine.ts';
import { listProposals } from './proposals.ts';
import { fakeCtx, fakeHub } from './testing/fake.ts';
import { CANNED_EXTRACT, setupProject } from './testing/fixture.ts';
import { listRemoved, removalImpact, removeItems, restoreItems } from '../graph/removal.ts';

async function finish(run: Run): Promise<Run> {
  const done = await waitForRun(run.id);
  if (!done) throw new Error('run did not register');
  return done;
}
const live = (ctx: Ctx, pid: string, kind: 'requirement' | 'test' | 'backlog') => ctx.repo.nodes(pid, { kind }).filter((n) => n.status !== 'retired');
const num = (id: string) => Number(/(\d+)$/.exec(id)?.[1] ?? 0);

describe('a removed item stays removed when its stage runs again', () => {
  it('keyed and unkeyed requirements: kept removed, regenerated copy dropped, id not reused, summary says so', async () => {
    const ctx = fakeCtx();
    const project = setupProject(ctx.repo);
    approveStage(ctx, project.id, 'intake', 'u');
    const hub = fakeHub({ extract: CANNED_EXTRACT });
    await finish(runStage(ctx, hub, project.id, 'understand', 'u-author'));
    const reqs = ctx.repo.nodes<RequirementData>(project.id, { kind: 'requirement' });
    const keyed = reqs.find((r) => r.data.sourceRef === 'BR-002')!;
    const unkeyed = reqs.find((r) => !r.data.sourceRef && r.citations.length)!;
    expect(keyed && unkeyed).toBeTruthy();
    const maxBefore = Math.max(...reqs.map((r) => num(r.id)));
    removeItems(ctx.repo, ctx.db, project.id, keyed.id, { reason: 'Out of scope' }, 'Author');
    removeItems(ctx.repo, ctx.db, project.id, unkeyed.id, {}, 'Author');
    // Removal is not a human edit: the item comes back as it was.
    expect(ctx.repo.node(project.id, keyed.id)!.humanEdited).toBe(false);

    const run = await finish(runStage(ctx, hub, project.id, 'understand', 'u-author'));
    expect(run.status, run.error).toBe('succeeded');
    expect(run.stayedRemoved).toBe(2);
    expect(run.progress.note).toContain('2 items stayed removed');
    expect(run.created).toBe(0);
    for (const id of [keyed.id, unkeyed.id]) expect(ctx.repo.node(project.id, id)!.status).toBe('retired');
    const after = ctx.repo.nodes<RequirementData>(project.id, { kind: 'requirement' });
    expect(after).toHaveLength(reqs.length); // nothing new, nothing deleted
    expect(after.filter((r) => r.data.sourceRef === 'BR-002')).toHaveLength(1);
    expect(Math.max(...after.map((r) => num(r.id)))).toBe(maxBefore);
    expect(listProposals(ctx, project.id)).toHaveLength(0); // no proposal written against a removed item
    expect(listRemoved(ctx.repo, ctx.db, project.id).map((r) => r.id).sort()).toEqual([keyed.id, unkeyed.id].sort());

    // Restored, it is regenerated in place again.
    restoreItems(ctx.repo, ctx.db, project.id, keyed.id, {}, 'Author');
    expect(ctx.repo.node(project.id, keyed.id)!.status).toBe('draft');
    const again = await finish(runStage(ctx, hub, project.id, 'understand', 'u-author'));
    expect(again.stayedRemoved).toBe(1);
    expect(ctx.repo.node(project.id, keyed.id)!.status).toBe('draft');
  });

  it('tests and stories (unkeyed kinds): removed with their sole-support items, they stay removed on a re-run', async () => {
    const ctx = fakeCtx();
    const project = setupProject(ctx.repo);
    const hub = fakeHub({ extract: CANNED_EXTRACT }); // later stages fall back to built-in rules, which are deterministic
    approveStage(ctx, project.id, 'intake', 'u');
    for (const s of ['understand', 'quality', 'design', 'backlog', 'tests'] as StageId[]) {
      const run = await finish(runStage(ctx, hub, project.id, s, 'u-author'));
      expect(run.status, `${s}: ${run.error}`).toBe('succeeded');
      if (s !== 'tests') approveStage(ctx, project.id, s, 'u-reviewer', { acceptOpenQuestions: true });
    }
    // A test on its own.
    const tests = live(ctx, project.id, 'test');
    const maxTest = Math.max(...ctx.repo.nodes(project.id, { kind: 'test' }).map((t) => num(t.id)));
    const tc = tests[0];
    removeItems(ctx.repo, ctx.db, project.id, tc.id, {}, 'Author');
    const rerun = await finish(runStage(ctx, hub, project.id, 'tests', 'u-author'));
    expect(rerun.status, rerun.error).toBe('succeeded');
    expect(rerun.stayedRemoved).toBeGreaterThanOrEqual(1);
    expect(ctx.repo.node(project.id, tc.id)!.status).toBe('retired');
    expect(live(ctx, project.id, 'test')).toHaveLength(tests.length - 1);
    expect(Math.max(...ctx.repo.nodes(project.id, { kind: 'test' }).map((t) => num(t.id)))).toBe(maxTest);

    // A story with everything that hangs only on it.
    const story = live(ctx, project.id, 'backlog').find((n) => (n.data as BacklogData).level === 3 && ctx.repo.edges(project.id, { to: n.id, type: 'tests' }).length)!;
    const impact = removalImpact(ctx.repo, ctx.db, project.id, story.id);
    const sole = impact.dependents.filter((d) => d.soleSupport).map((d) => d.id);
    expect(sole.length).toBeGreaterThan(0);
    const { removed } = removeItems(ctx.repo, ctx.db, project.id, story.id, { also: sole }, 'Author');
    const removedIds = removed.map((n) => n.id);
    const liveBacklog = live(ctx, project.id, 'backlog').length;
    const liveTests = live(ctx, project.id, 'test').length;
    approveStage(ctx, project.id, 'tests', 'u-reviewer');
    // Re-run the backlog (the design stays approved) and then the tests.
    const b = await finish(runStage(ctx, hub, project.id, 'backlog', 'u-author'));
    expect(b.status, b.error).toBe('succeeded');
    expect(b.stayedRemoved).toBeGreaterThanOrEqual(1);
    approveStage(ctx, project.id, 'backlog', 'u-reviewer');
    const t = await finish(runStage(ctx, hub, project.id, 'tests', 'u-author'));
    expect(t.status, t.error).toBe('succeeded');
    for (const id of removedIds) expect(ctx.repo.node(project.id, id)!.status, id).toBe('retired');
    expect(live(ctx, project.id, 'backlog')).toHaveLength(liveBacklog);
    expect(live(ctx, project.id, 'test')).toHaveLength(liveTests);
  });
});
