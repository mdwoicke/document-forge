import { describe, it, expect, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import type { Ctx } from '../context.ts';
import type { QuestionData, RequirementData, Run, StageId } from '../../../shared/types.ts';
import { approveStage, reopenStage, runStage, STAGE_DEFS, waitForRun } from './engine.ts';
import { PipelineError, stateOf } from './common.ts';
import { listProposals, decideProposal } from './proposals.ts';
import { fakeCtx, fakeHub } from './testing/fake.ts';
import { CANNED_EXTRACT, label, setupProject } from './testing/fixture.ts';
import type { ExtractOutput } from './stages/extract.ts';
import { promptVersion as EXTRACT_PV } from './stages/extract.ts';
import type { CompleteRequest, ProviderHub } from '../providers/types.ts';
import { runPreviewChannel, type RunPreviewEvent } from '../../../shared/runpreview.ts';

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

/** A live provider that answers only when the test says so. */
function heldHub() {
  const asked: { req: CompleteRequest<unknown>; answer(output: unknown): void; fail(err: Error): void }[] = [];
  const provider = {
    id: 'claude',
    status: async () => ({ id: 'claude', label: 'Claude', configured: true, detail: '', active: true }),
    complete: (req: CompleteRequest<unknown>) => new Promise((resolve, reject) => {
      asked.push({
        req, fail: reject,
        answer: (output) => resolve({ output: req.schema.parse(output), mode: 'live', provider: 'claude', model: 'test-model', inputTokens: 1, outputTokens: 1, cachedTokens: 0, durationMs: 1 }),
      });
    }),
  };
  const nth = async (n: number) => { await vi.waitFor(() => expect(asked.length).toBeGreaterThanOrEqual(n)); return asked[n - 1]; };
  return { hub: { active: () => provider, statuses: async () => [], record: () => undefined } as unknown as ProviderHub, nth };
}

/** The Backlog stage of the fixture runs in three parts, one for each top-level capability of the rule-made design. */
async function readyForBacklog() {
  const { ctx, project } = setup();
  approveStage(ctx, project.id, 'intake', 'u');
  const hub = fakeHub({ extract: CANNED_EXTRACT });
  for (const s of ['understand', 'quality', 'design'] as StageId[]) {
    expect((await finish(runStage(ctx, hub, project.id, s, 'u-author'))).status).toBe('succeeded');
    approveThrough(ctx, project.id, [s]);
  }
  ctx.events.length = 0;
  return { ctx, project };
}

const epicOf = (n: number, title = `Drafted epic ${n}`) => ({ epic: { title, description: 'Drafted.' }, features: [], stories: [] });
const graphOf = (ctx: ReturnType<typeof fakeCtx>) => JSON.stringify([[...ctx.repo.nodeMap], ctx.repo.edgeList]);
const previewsIn = (ctx: ReturnType<typeof fakeCtx>, runId: string) => ctx.events.filter((e) => e.topic === runPreviewChannel(runId)).map((e) => e.payload as RunPreviewEvent);

describe('previews of a run', () => {
  it('sends the drafts of a part as soon as it returns, while nothing is saved, then says what was saved', async () => {
    const { ctx, project } = await readyForBacklog();
    const before = graphOf(ctx);
    const known = new Set(ctx.repo.nodes(project.id).map((n) => n.id));
    const { hub, nth } = heldHub();
    const started = runStage(ctx, hub, project.id, 'backlog', 'u-author');
    (await nth(1)).answer(epicOf(1));
    await nth(2);
    // Part 2 is out: the drafts of part 1 are known to a watcher and to nobody else.
    const midway = previewsIn(ctx, started.id);
    expect(midway.map((e) => e.type)).toEqual(['plan', 'reading', 'drafts', 'reading']);
    expect(midway[2]).toMatchObject({ part: 1, of: 3, source: 'model', more: 0, drafts: [{ key: 'p1-1', kind: 'backlog', title: 'Drafted epic 1' }] });
    expect(ctx.repo.nodes(project.id).some((n) => n.title === 'Drafted epic 1')).toBe(false);
    expect(graphOf(ctx)).toBe(before);

    (await nth(2)).answer(epicOf(2));
    (await nth(3)).answer(epicOf(3));
    const run = await finish(started);
    expect(run.status, run.error).toBe('succeeded');
    const all = previewsIn(ctx, run.id);
    expect(all.map((e) => e.type)).toEqual(['plan', 'reading', 'drafts', 'reading', 'drafts', 'reading', 'drafts', 'applied']);
    expect(all.map((e) => e.seq)).toEqual(all.map((_, i) => i + 1));
    const plan = all[0] as Extract<RunPreviewEvent, { type: 'plan' }>;
    expect(plan.parts.map((p) => p.label)).toEqual(all.filter((e) => e.type === 'reading').map((e) => e.label));
    expect(plan.parts[2].label).toBe('capability 4, Other requirements');
    const applied = all.at(-1) as Extract<RunPreviewEvent, { type: 'applied' }>;
    const fresh = ctx.repo.nodes(project.id).filter((n) => !known.has(n.id));
    expect([...applied.created].sort()).toEqual(fresh.map((n) => n.id).sort());
    expect(applied).toMatchObject({ createdCount: run.created, updated: [], updatedCount: 0, removedCount: 0 });
    expect(new Set(applied.sentenceIds)).toEqual(new Set(fresh.flatMap((n) => n.citations.map((c) => c.sentenceId))));
    // `applied` goes out before the final run, and no preview ever travels on the run's own channel.
    const order = ctx.events.map((e) => e.topic === `run:${run.id}` ? (e.payload as Run).status : e.topic === runPreviewChannel(run.id) ? (e.payload as RunPreviewEvent).type : '').filter(Boolean);
    expect(order.slice(-2)).toEqual(['applied', 'succeeded']);
    for (const e of ctx.events.filter((x) => x.topic === `run:${run.id}`)) expect(e.payload).not.toHaveProperty('seq');
  });

  it('leaves the graph exactly as it was when a later part fails, and claims nothing was saved', async () => {
    const { ctx, project } = await readyForBacklog();
    const before = graphOf(ctx);
    const { hub, nth } = heldHub();
    const started = runStage(ctx, hub, project.id, 'backlog', 'u-author');
    (await nth(1)).answer(epicOf(1));
    (await nth(2)).fail(new Error('The model went away.'));
    const run = await finish(started);
    expect(run.status).toBe('failed');
    expect(run.error).toMatch(/Nothing was changed/);
    expect(graphOf(ctx)).toBe(before);
    expect(previewsIn(ctx, run.id).map((e) => e.type)).toEqual(['plan', 'reading', 'drafts', 'reading']);
  });

  it('names changed items on a re-run, but not the ones left the same or kept for a person to decide', async () => {
    const { ctx, project } = setup();
    approveStage(ctx, project.id, 'intake', 'u');
    await finish(runStage(ctx, fakeHub({ extract: CANNED_EXTRACT }), project.id, 'understand', 'u-author'));
    const reqs = ctx.repo.nodes<RequirementData>(project.id, { kind: 'requirement' });
    const dob = reqs.find((r) => r.data.statement.includes('CCYYMMDD'))!;
    const edited = reqs.find((r) => r.data.sourceRef === 'BR-002')!;
    ctx.repo.updateNode(project.id, edited.id, { title: 'Agreed by a person' }, 'u-author', { human: true });
    const reworded = { requirements: CANNED_EXTRACT.requirements.map((r) => r.statement.includes('CCYYMMDD') ? { ...r, priority: 'should' as const } : r) };
    const run = await finish(runStage(ctx, fakeHub({ extract: reworded }), project.id, 'understand', 'u-author'));
    expect(run.status, run.error).toBe('succeeded');
    expect(listProposals(ctx, project.id)).toHaveLength(1);
    expect(previewsIn(ctx, run.id).at(-1)).toMatchObject({ type: 'applied', created: [], updated: [dob.id], updatedCount: run.updated });
  });

  it('finishes the run when every part of the preview path breaks', async () => {
    const { ctx, project } = setup();
    approveStage(ctx, project.id, 'intake', 'u');
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const broken = () => { throw new Error('preview broke'); };
    const def = STAGE_DEFS.understand!;
    const spies = [vi.spyOn(def, 'preview').mockImplementation(broken), vi.spyOn(def, 'reads').mockImplementation(broken)];
    const emit = ctx.emit;
    ctx.emit = (topic, payload) => { if (topic.startsWith('run-preview:')) broken(); emit(topic, payload); };
    try {
      const run = await finish(runStage(ctx, fakeHub({ extract: CANNED_EXTRACT }), project.id, 'understand', 'u-author'));
      expect(run.status, run.error).toBe('succeeded');
      expect(run.created).toBe(8);
      expect(warn).toHaveBeenCalled();
    } finally { for (const s of [...spies, warn]) s.mockRestore(); }
  });
});
