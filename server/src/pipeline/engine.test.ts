import { describe, it, expect } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import type { Ctx } from '../context.ts';
import type { QuestionData, RequirementData, Run, StageId } from '../../../shared/types.ts';
import { approveStage, reopenStage, runStage, waitForRun } from './engine.ts';
import { PipelineError, stateOf } from './common.ts';
import { listProposals, decideProposal } from './proposals.ts';
import { fakeCtx, fakeHub } from './testing/fake.ts';
import { CANNED_EXTRACT, label, setupProject } from './testing/fixture.ts';
import type { ExtractOutput } from './stages/extract.ts';
import { promptVersion as EXTRACT_PV } from './stages/extract.ts';

async function finish(run: Run): Promise<Run> {
  const done = await waitForRun(run.id);
  if (!done) throw new Error('run did not register');
  return done;
}

function setup() {
  const ctx = fakeCtx();
  const project = setupProject(ctx.repo);
  return { ctx, project };
}

const approveThrough = (ctx: Ctx, pid: string, stages: StageId[]) => { for (const s of stages) approveStage(ctx, pid, s, 'u-reviewer', { acceptOpenQuestions: true }); };

describe('gating', () => {
  it('locks a stage until the previous stage is approved', () => {
    const { ctx, project } = setup();
    const hub = fakeHub({ extract: CANNED_EXTRACT });
    expect(() => runStage(ctx, hub, project.id, 'understand', 'u-author')).toThrow(/locked until the Intake stage is approved/);
    expect(() => runStage(ctx, hub, project.id, 'design', 'u-author')).toThrow(PipelineError);
    expect(() => runStage(ctx, hub, project.id, 'intake', 'u-author')).toThrow(/Intake runs when documents are uploaded/);
    approveStage(ctx, project.id, 'intake', 'u-reviewer');
    expect(stateOf(ctx, project.id, 'understand')).toBe('ready');
    expect(stateOf(ctx, project.id, 'quality')).toBe('locked');
    expect(() => approveStage(ctx, project.id, 'understand', 'u-reviewer')).toThrow(/run the Understand stage first/);
  });

  it('unlocks documents, plan, jira, automation and progress together when tests are approved', async () => {
    const { ctx, project } = setup();
    const hub = fakeHub({ extract: CANNED_EXTRACT }); // later stages fall back to built-in rules
    approveStage(ctx, project.id, 'intake', 'u');
    for (const s of ['understand', 'quality', 'design', 'backlog', 'tests'] as StageId[]) {
      const run = await finish(runStage(ctx, hub, project.id, s, 'u-author'));
      expect(run.status, `${s}: ${run.error}`).toBe('succeeded');
      approveThrough(ctx, project.id, [s]);
    }
    for (const s of ['documents', 'plan', 'jira', 'automation', 'progress'] as StageId[]) expect(stateOf(ctx, project.id, s)).toBe('ready');
    // A non-model stage run is a recorded no-op.
    const plan = runStage(ctx, hub, project.id, 'plan', 'u-author');
    expect(plan.status).toBe('succeeded');
    expect(plan.calls).toBe(0);
    // Reopening an early stage marks approved downstream stages stale and they cannot run until it is approved again.
    reopenStage(ctx, project.id, 'design', 'u-reviewer');
    expect(stateOf(ctx, project.id, 'design')).toBe('awaiting-approval');
    expect(stateOf(ctx, project.id, 'backlog')).toBe('stale');
    expect(() => runStage(ctx, hub, project.id, 'backlog', 'u-author')).toThrow(/locked until the Design stage/);
    approveStage(ctx, project.id, 'design', 'u');
    const rerun = await finish(runStage(ctx, hub, project.id, 'backlog', 'u-author'));
    expect(rerun.status).toBe('succeeded');
  });

  it('refuses a second run while one is running', () => {
    const { ctx, project } = setup();
    approveStage(ctx, project.id, 'intake', 'u');
    const hub = fakeHub({ extract: CANNED_EXTRACT });
    runStage(ctx, hub, project.id, 'understand', 'u-author');
    expect(() => runStage(ctx, hub, project.id, 'understand', 'u-author')).toThrow(/already running/);
  });
});

describe('understand stage through a fake provider', () => {
  it('writes requirements with resolved citations and flags unsupported ones as assumptions', async () => {
    const { ctx, project } = setup();
    approveStage(ctx, project.id, 'intake', 'u');
    const hub = fakeHub({ extract: CANNED_EXTRACT });
    const started = runStage(ctx, hub, project.id, 'understand', 'u-author');
    expect(started.status).toBe('running');
    const run = await finish(started);
    expect(run.status, run.error).toBe('succeeded');
    expect(run.mode).toBe('replay');
    expect(run.promptVersion).toBe(EXTRACT_PV);
    expect(run.created).toBe(8);
    expect(run.flaggedAssumptions).toBe(2);
    expect(hub.calls).toHaveLength(1);
    expect(hub.calls[0].user).toContain(`[${label('one business day')}] The Enrollment Hub shall process`);
    expect(hub.calls[0].replay.chunkKey).toBe('all');
    expect(stateOf(ctx, project.id, 'understand')).toBe('awaiting-approval');

    const reqs = ctx.repo.nodes<RequirementData>(project.id, { kind: 'requirement' });
    expect(reqs).toHaveLength(8);
    const sla = reqs.find((r) => r.data.statement.includes('one business day'))!;
    expect(sla.citations).toEqual([{ sentenceId: `docAv1:${label('one business day').slice(2)}`, quote: 'The Enrollment Hub shall process eligibility updates within one business day of receipt.' }]);
    expect(sla.assumption).toBe(false);
    expect(sla.data.capabilityRef).toBe('3.1');
    const ack = reqs.find((r) => r.data.statement.includes('acknowledgement'))!;
    expect(ack.citations).toHaveLength(1); // "[S-14]" with brackets still resolves
    const bogus = reqs.find((r) => r.data.statement.includes('archive'))!;
    expect(bogus.citations).toHaveLength(0);
    expect(bogus.assumption).toBe(true);
    expect(bogus.confidence).toBe('low');
    const implied = reqs.find((r) => r.data.statement.includes('which records were rejected'))!;
    expect(implied.assumption).toBe(true);
    expect(reqs.find((r) => r.data.sourceRef === 'BR-002')).toBeTruthy();
    // Progress events went out on run:<id>, ending with the final state.
    const events = ctx.events.filter((e) => e.topic === `run:${run.id}`).map((e) => e.payload as Run);
    expect(events.length).toBeGreaterThan(2);
    expect(events.at(-1)!.status).toBe('succeeded');
    expect(ctx.repo.audits.some((a) => a.action === 'stage.run' && a.promptVersion === EXTRACT_PV)).toBe(true);

    approveStage(ctx, project.id, 'understand', 'u-reviewer');
    expect(ctx.repo.nodes(project.id, { kind: 'requirement', status: 'approved' })).toHaveLength(8);
    expect(stateOf(ctx, project.id, 'quality')).toBe('ready');
  });

  it('keeps ids on re-run and stores a proposal instead of overwriting a human edit', async () => {
    const { ctx, project } = setup();
    approveStage(ctx, project.id, 'intake', 'u');
    const hub = fakeHub({ extract: CANNED_EXTRACT });
    await finish(runStage(ctx, hub, project.id, 'understand', 'u-author'));
    const before = ctx.repo.nodes<RequirementData>(project.id, { kind: 'requirement' });
    const target = before.find((r) => r.data.sourceRef === 'BR-002')!;
    ctx.repo.updateNode(project.id, target.id, { data: { ...target.data, statement: 'The Enrollment Hub shall reject a record when the member id is not exactly 11 numeric digits.' } }, 'u-author', { human: true });

    // The model now words BR-002 differently.
    const changed: ExtractOutput = { requirements: CANNED_EXTRACT.requirements.map((r) => r.sourceRef === 'BR-002' ? { ...r, statement: 'The Enrollment Hub shall reject each member record with a member id that is not 11 digits long.' } : r) };
    const run = await finish(runStage(ctx, fakeHub({ extract: changed }), project.id, 'understand', 'u-author'));
    expect(run.status, run.error).toBe('succeeded');
    const after = ctx.repo.nodes<RequirementData>(project.id, { kind: 'requirement' });
    expect(after.map((n) => n.id).sort()).toEqual(before.map((n) => n.id).sort());
    const kept = ctx.repo.node<RequirementData>(project.id, target.id)!;
    expect(kept.data.statement).toContain('exactly 11 numeric digits'); // human text kept
    const props = listProposals(ctx, project.id);
    expect(props).toHaveLength(1);
    expect(props[0].nodeId).toBe(target.id);
    expect((props[0].proposed.data as RequirementData).statement).toContain('11 digits long');
    expect(props[0].current?.id).toBe(target.id);

    decideProposal(ctx, project.id, props[0].id, 'accept', 'u-author');
    expect(ctx.repo.node<RequirementData>(project.id, target.id)!.data.statement).toContain('11 digits long');
    expect(listProposals(ctx, project.id)).toHaveLength(0);
    expect(() => decideProposal(ctx, project.id, props[0].id, 'dismiss', 'u')).toThrow(/already accepted/);
  });

  it('removes generated requirements the model no longer returns, but never human-edited ones', async () => {
    const { ctx, project } = setup();
    approveStage(ctx, project.id, 'intake', 'u');
    await finish(runStage(ctx, fakeHub({ extract: CANNED_EXTRACT }), project.id, 'understand', 'u-author'));
    const archive = ctx.repo.nodes<RequirementData>(project.id, { kind: 'requirement' }).find((r) => r.data.statement.includes('archive'))!;
    const ack = ctx.repo.nodes<RequirementData>(project.id, { kind: 'requirement' }).find((r) => r.data.statement.includes('acknowledgement'))!;
    ctx.repo.updateNode(project.id, ack.id, { title: 'Acknowledge every file' }, 'u-author', { human: true });
    const fewer = { requirements: CANNED_EXTRACT.requirements.filter((r) => !r.statement.includes('archive') && !r.statement.includes('acknowledgement')) };
    await finish(runStage(ctx, fakeHub({ extract: fewer }), project.id, 'understand', 'u-author'));
    expect(ctx.repo.node(project.id, archive.id)).toBeUndefined();
    expect(ctx.repo.node(project.id, ack.id)).toBeTruthy();
  });
});

describe('provider failures', () => {
  it('shows a live failure as an error with the built-in rules option, then drafts with rules when asked', async () => {
    const { ctx, project } = setup();
    approveStage(ctx, project.id, 'intake', 'u');
    const live = fakeHub({}, 'claude');
    const failed = await finish(runStage(ctx, live, project.id, 'understand', 'u-author'));
    expect(failed.status).toBe('failed');
    expect(failed.error).toMatch(/Draft with built-in rules instead/);
    expect(stateOf(ctx, project.id, 'understand')).toBe('error');
    expect(ctx.repo.stages(project.id).find((s) => s.stage === 'understand')!.error).toMatch(/Nothing was changed/);
    expect(ctx.repo.nodes(project.id, { kind: 'requirement' })).toHaveLength(0);

    const drafted = await finish(runStage(ctx, live, project.id, 'understand', 'u-author', { allowHeuristic: true }));
    expect(drafted.status, drafted.error).toBe('succeeded');
    expect(drafted.mode).toBe('heuristic');
    const reqs = ctx.repo.nodes<RequirementData>(project.id, { kind: 'requirement' });
    expect(reqs.length).toBeGreaterThan(8);
    expect(reqs.every((r) => r.origin === 'heuristic' && r.confidence === 'low')).toBe(true);
  });

  it('falls back to built-in rules by default on the mock provider when nothing is recorded', async () => {
    const { ctx, project } = setup();
    approveStage(ctx, project.id, 'intake', 'u');
    const run = await finish(runStage(ctx, fakeHub({}), project.id, 'understand', 'u-author'));
    expect(run.status).toBe('succeeded');
    expect(run.mode).toBe('heuristic');
  });

  it('runs with built-in rules when no hub exists at all', async () => {
    const { ctx, project } = setup();
    approveStage(ctx, project.id, 'intake', 'u');
    const run = await finish(runStage(ctx, undefined, project.id, 'understand', 'u-author', { allowHeuristic: true }));
    expect(run.status).toBe('succeeded');
    expect(run.provider).toBe('none');
  });
});

describe('quality gate approval', () => {
  it('blocks approval while blocking questions are open unless they are accepted as assumptions', async () => {
    const { ctx, project } = setup();
    approveStage(ctx, project.id, 'intake', 'u');
    await finish(runStage(ctx, fakeHub({ extract: CANNED_EXTRACT }), project.id, 'understand', 'u-author'));
    approveStage(ctx, project.id, 'understand', 'u');
    const reqs = ctx.repo.nodes<RequirementData>(project.id, { kind: 'requirement' });
    const timely = reqs.find((r) => r.data.statement.includes('timely'))!;
    const quality = {
      scores: [{ id: timely.id, ambiguity: 30, testability: 20, completeness: 70, issues: [{ dimension: 'ambiguity', note: '"Timely" has no agreed meaning.', suggestion: 'The Enrollment Hub shall report rejected records within [N] hours.' }] }],
      conflicts: [], duplicates: [{ a: reqs[0].id, b: reqs[0].id, note: 'self pair is ignored' }],
      gaps: [{ topic: 'volumes', description: 'No volumes are given.', relatedIds: [reqs[0].id], question: 'How many records does a weekly file hold?', addressedTo: 'Plan Integration Analyst', why: 'Load sizing.', blocking: false, proposedAssumption: 'Assume up to [N] records until confirmed.' }],
      questions: [{ question: 'Within how many hours must rejected records be reported?', addressedTo: 'Enrollment Operations Lead', why: 'Untestable otherwise.', blocking: true, relatedIds: [timely.id, 'REQ-999'] }],
    };
    const run = await finish(runStage(ctx, fakeHub({ quality }), project.id, 'quality', 'u-author'));
    expect(run.status, run.error).toBe('succeeded');
    const scored = ctx.repo.node<RequirementData>(project.id, timely.id)!;
    expect(scored.data.quality?.overall).toBe(40);
    expect(scored.data.quality?.issues[0].suggestion).toContain('[N] hours');
    const qs = ctx.repo.nodes<QuestionData>(project.id, { kind: 'question' });
    expect(qs).toHaveLength(1);
    expect(qs[0].assumption).toBe(false);
    expect(ctx.repo.edges(project.id, { from: timely.id, to: qs[0].id, type: 'raises' })).toHaveLength(1);
    const risk = ctx.repo.nodes(project.id, { kind: 'risk' });
    expect(risk).toHaveLength(1);
    expect((risk[0].data as { raidType: string }).raidType).toBe('assumption');
    expect(risk[0].assumption).toBe(true);
    expect(ctx.repo.edges(project.id, { type: 'duplicates' })).toHaveLength(0);

    expect(() => approveStage(ctx, project.id, 'quality', 'u-reviewer')).toThrow(/1 blocking question is still open/);
    approveStage(ctx, project.id, 'quality', 'u-reviewer', { acceptOpenQuestions: true });
    expect(stateOf(ctx, project.id, 'quality')).toBe('approved');
    expect(ctx.repo.node<QuestionData>(project.id, qs[0].id)!.data.answer).toMatch(/working assumption/);
  });
});

describe('with the real core repo', () => {
  it('runs the understand stage end to end on SQLite', async () => {
    let dir: string | undefined;
    try {
      const { openDb } = await import('../db/open.ts');
      const { createRepo } = await import('../db/repo.ts');
      dir = mkdtempSync(join(tmpdir(), 'forge-pipeline-'));
      const db = openDb(dir);
      const repo = createRepo(db, { secretKey: randomBytes(32) });
      const ctx = fakeCtx() as unknown as Ctx;
      (ctx as { db: unknown }).db = db;
      (ctx as { repo: unknown }).repo = repo;
      const project = setupProject(repo);
      approveStage(ctx, project.id, 'intake', 'u-author');
      const run = await finish(runStage(ctx, fakeHub({ extract: CANNED_EXTRACT }), project.id, 'understand', 'u-author'));
      expect(run.status, run.error).toBe('succeeded');
      const reqs = repo.nodes<RequirementData>(project.id, { kind: 'requirement' });
      expect(reqs.map((r) => r.id)).toContain('REQ-001');
      expect(reqs.filter((r) => r.assumption)).toHaveLength(2);
      expect(repo.getRun(run.id)?.status).toBe('succeeded');
      db.close();
    } finally {
      if (dir) rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('restart recovery', () => {
  it('treats a stage left running by a stopped server as failed, so it can run again', async () => {
    const ctx = fakeCtx();
    const project = setupProject(ctx.repo);
    approveStage(ctx, project.id, 'intake', 'u');
    ctx.repo.setStage(project.id, 'understand', { state: 'running', lastRunId: 'run_from_before_restart' });
    const run = runStage(ctx, fakeHub({ extract: CANNED_EXTRACT }), project.id, 'understand', 'u-author');
    expect((await waitForRun(run.id))!.status).toBe('succeeded');
  });
});
