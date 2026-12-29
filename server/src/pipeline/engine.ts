// The pipeline engine: runs a stage (asynchronously, with progress events), applies its output to the
// graph in one transaction, and handles approval, reopening and gating.
import type { Ctx } from '../context.ts';
import type { GraphNode, QuestionData, RequirementData, Run, StageId } from '../../../shared/types.ts';
import type { Provider, ProviderHub } from '../providers/types.ts';
import {
  canRun, descendants, MODEL_TASK, PipelineError, STAGE_LABEL, stateOf, successors, type Chunk, type PlanEnv, type StageDef,
} from './common.ts';
import { Writer } from './writer.ts';
import { extractStage } from './stages/extract.ts';
import { GATE_ACCEPTED, qualityStage } from './stages/quality.ts';
import { designStage } from './stages/design.ts';
import { backlogStage, storeInvest } from './stages/backlog.ts';
import { testsStage } from './stages/tests.ts';
import { techspecStage } from './stages/techspec.ts';
import { ensureProposalTable } from './proposals.ts';
import { citedBy, openPreview, safely, toDrafts, type PartReads } from './preview.ts';
import type { DraftSource } from '../../../shared/runpreview.ts';

export const STAGE_DEFS: Partial<Record<StageId, StageDef>> = {
  understand: extractStage, quality: qualityStage, design: designStage, backlog: backlogStage, tests: testsStage, documents: techspecStage,
};

export interface RunOptions { onlyStale?: boolean; allowHeuristic?: boolean }

const pending = new Map<string, Promise<Run>>();
/** Resolves when the run finishes (succeeded or failed). For tests and for callers that want to wait. */
export function waitForRun(runId: string): Promise<Run | undefined> {
  return pending.get(runId) ?? Promise.resolve(undefined);
}

function runId(): string {
  return 'run_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
}

function errCode(err: unknown): string | undefined {
  return err && typeof err === 'object' && 'code' in err ? String((err as { code: unknown }).code) : undefined;
}

/** A provider failure the heuristic engine may stand in for. */
function isFallbackable(err: unknown): boolean {
  const code = errCode(err);
  const name = err instanceof Error ? err.name : '';
  return code === 'no-recording' || code === 'provider-unavailable' || name === 'NoRecording' || name === 'ProviderUnavailable';
}

function friendlyProviderError(err: unknown, provider: string): string {
  const raw = err instanceof Error ? err.message : String(err);
  if (errCode(err) === 'no-recording') {
    return `No recorded model output matches this document, and built-in rules were not allowed for this run. Nothing was changed. Choose "Draft with built-in rules instead" to make a labelled rule-based draft.`;
  }
  return `The ${provider} model could not complete this stage (${raw.replace(/\s+/g, ' ').slice(0, 300)}). Nothing was changed. Try again, or choose "Draft with built-in rules instead" to make a labelled rule-based draft.`;
}

/** Requirement ids touched by stale nodes of a stage (onlyStale runs). */
function staleScope(ctx: Ctx, projectId: string, stage: StageId, def: StageDef): Set<string> {
  const owns = def.owns ?? ((n: GraphNode) => n.stage === stage);
  const stale = ctx.repo.nodes(projectId, { status: 'stale' });
  const scope = new Set<string>();
  for (const n of stale) {
    if (n.kind === 'requirement') { scope.add(n.id); continue; }
    if (!owns(n)) continue;
    // A stale drafted section is planned by its own key; widening the scope to its requirements would also send
    // every other section over those requirements to the model, and link them to whatever that discarded output cited.
    if (n.kind === 'section') continue;
    for (const e of ctx.repo.edges(projectId, { to: n.id, type: ['derives', 'raises'] })) scope.add(e.from);
    for (const e of ctx.repo.edges(projectId, { from: n.id, type: 'verifies' })) scope.add(e.to);
  }
  // Requirements added by a new document version have nothing downstream yet, so nothing is stale for them:
  // include each one this stage has not produced anything for.
  const ownedIds = new Set(ctx.repo.nodes(projectId).filter(owns).map((n) => n.id));
  for (const r of ctx.repo.nodes<RequirementData>(projectId, { kind: 'requirement' })) {
    if (r.data.change !== 'added' || scope.has(r.id)) continue;
    const linked = stage === 'quality' ? !!r.data.quality
      : ctx.repo.edges(projectId, { from: r.id, type: ['derives', 'raises'] }).some((e) => ownedIds.has(e.to))
        || ctx.repo.edges(projectId, { to: r.id, type: 'verifies' }).some((e) => ownedIds.has(e.from));
    if (!linked) scope.add(r.id);
  }
  return scope;
}

/** Changed or added sentence ids of the latest approved ripple on the primary doc (for onlyStale extraction). */
function rippleSentences(ctx: Ctx, projectId: string): Set<string> | undefined {
  try {
    const row = ctx.db.prepare(`select ripple from ripples where project_id = ? and state in ('approved','applied') order by created_at desc limit 1`).get(projectId) as { ripple: string } | undefined;
    if (!row) return undefined;
    const r = JSON.parse(row.ripple) as { sentenceDiffs: { op: string; after?: { id: string } }[] };
    return new Set(r.sentenceDiffs.filter((d) => (d.op === 'changed' || d.op === 'added') && d.after).map((d) => d.after!.id));
  } catch { return undefined; }
}

/** A stage left `running` by a server restart (its run is not in this process) is moved to `error`. */
export function recoverStuck(ctx: Ctx, projectId: string, stage: StageId): void {
  const row = ctx.repo.stages(projectId).find((s) => s.stage === stage);
  if (row?.state !== 'running') return;
  if (row.lastRunId && pending.has(row.lastRunId)) return;
  const message = 'The server stopped while this stage was running, so the run did not finish. Nothing was changed; run the stage again.';
  ctx.repo.setStage(projectId, stage, { state: 'error', error: message });
  const run = row.lastRunId ? ctx.repo.getRun(row.lastRunId) : undefined;
  if (run && run.status === 'running') ctx.repo.saveRun({ ...run, status: 'failed', error: message, endedAt: new Date().toISOString() });
}

function emitRun(ctx: Ctx, run: Run): void {
  ctx.repo.saveRun(run);
  ctx.emit(`run:${run.id}`, { ...run });
}

/**
 * Start a stage. Returns the new Run straight away; the work continues in the background and the run is
 * saved and emitted on `run:<id>` as it progresses. Throws PipelineError when the stage cannot start.
 */
export function runStage(ctx: Ctx, hub: ProviderHub | undefined, projectId: string, stage: StageId, by: string, opts: RunOptions = {}): Run {
  ensureProposalTable(ctx);
  const project = ctx.repo.getProject(projectId);
  if (!project) throw new PipelineError('not-found', 'That project does not exist.');
  if (!STAGE_LABEL[stage]) throw new PipelineError('invalid', `"${stage}" is not a pipeline stage.`);
  if (stage === 'intake') throw new PipelineError('invalid', 'Intake runs when documents are uploaded. Check what was read, then approve the Intake stage.');
  recoverStuck(ctx, project.id, stage);
  const gate = canRun(ctx, project.id, stage);
  if (!gate.ok) throw new PipelineError(stateOf(ctx, project.id, stage) === 'running' ? 'conflict' : 'invalid', gate.reason!);
  const def = STAGE_DEFS[stage];
  const now = new Date().toISOString();

  // Non-model stages (plan, jira, automation, progress) are rendered from the graph by their own areas.
  if (!def) {
    const run: Run = {
      id: runId(), projectId: project.id, stage, status: 'succeeded', provider: 'none', model: 'none', promptVersion: 'none', mode: 'heuristic',
      startedBy: by, startedAt: now, endedAt: now, calls: 0, progress: { done: 1, total: 1, note: `${STAGE_LABEL[stage]} is built from the graph; there is nothing to generate.` },
      created: 0, updated: 0, flaggedAssumptions: 0,
    };
    ctx.repo.saveRun(run);
    if (stateOf(ctx, project.id, stage) === 'locked') ctx.repo.setStage(project.id, stage, { state: 'ready' });
    ctx.repo.setStage(project.id, stage, { lastRunId: run.id });
    ctx.repo.audit({ userId: by, projectId: project.id, action: 'stage.run', target: stage, detail: 'No model step for this stage.' });
    pending.set(run.id, Promise.resolve(run));
    return run;
  }

  const provider: Provider | undefined = (() => { try { return hub?.active(); } catch { return undefined; } })();
  const allowHeuristic = opts.allowHeuristic ?? (!provider || provider.id === 'mock');
  if (!provider && !allowHeuristic) throw new PipelineError('provider-unavailable', 'No model provider is available. Configure one in Settings, or run with built-in rules.');

  const env: PlanEnv = { ctx, project };
  if (opts.onlyStale) {
    env.scope = staleScope(ctx, project.id, stage, def);
    if (stage === 'understand') env.scopeSentences = rippleSentences(ctx, project.id) ?? new Set();
  }
  const plan = def.plan(env); // throws PipelineError('invalid') when inputs are missing

  const run: Run = {
    id: runId(), projectId: project.id, stage, status: 'running', provider: provider?.id ?? 'none', model: 'pending', promptVersion: def.promptVersion,
    mode: provider ? 'live' : 'heuristic', startedBy: by, startedAt: now, calls: 0,
    progress: { done: 0, total: plan.chunks.length, note: plan.chunks.length ? `Preparing ${plan.chunks.length} call(s).` : 'Nothing to regenerate.' },
    created: 0, updated: 0, flaggedAssumptions: 0,
  };
  ctx.repo.setStage(project.id, stage, { state: 'running', lastRunId: run.id, error: undefined });
  emitRun(ctx, run);
  ctx.repo.audit({ userId: by, projectId: project.id, action: 'stage.run.start', target: stage, detail: `${plan.chunks.length} call(s)${opts.onlyStale ? ', stale items only' : ''}`, promptVersion: def.promptVersion });

  // Previews for anyone watching (preview.ts). They never touch the graph and cannot make the run fail.
  const feed = openPreview(ctx, run);
  const readsOf = (chunk: Chunk, i: number): PartReads =>
    safely('What a part reads could not be described', () => def.reads?.(chunk), undefined) ?? { label: `part ${i + 1} of the work`, sentenceIds: [], itemIds: [] };
  feed.plan(plan.chunks.map((chunk, i) => { const r = readsOf(chunk, i); return { label: r.label, sentences: r.sentenceIds.length, items: r.itemIds.length }; }));

  const work = (async (): Promise<Run> => {
    await Promise.resolve(); // let the caller receive the run first
    const results: { chunk: Chunk; output: unknown }[] = [];
    let usedHeuristic = false; let usedLive = false; let usedReplay = false;
    let inTok = 0; let outTok = 0; let model = provider ? 'unknown' : 'built-in rules';
    let saved: Writer | undefined;
    try {
      for (const [i, chunk] of plan.chunks.entries()) {
        run.progress = { done: i, total: plan.chunks.length, note: `Working on ${chunk.chunkKey} (${i + 1} of ${plan.chunks.length}).` };
        emitRun(ctx, run);
        feed.reading(i + 1, plan.chunks.length, readsOf(chunk, i));
        const askedAt = Date.now();
        let source: DraftSource = 'rules';
        let output: unknown;
        try {
          if (!provider) throw Object.assign(new Error('No model provider is configured.'), { code: 'provider-unavailable' });
          const res = await provider.complete({
            stage, task: def.task, promptVersion: def.promptVersion, system: def.system, user: chunk.user, schema: def.schema,
            replay: { docHash: plan.docHash, chunkKey: chunk.chunkKey },
          });
          output = res.output;
          model = res.model; inTok += res.inputTokens; outTok += res.outputTokens;
          if (res.mode === 'heuristic') usedHeuristic = true; else if (res.mode === 'replay') usedReplay = true; else usedLive = true;
          source = res.mode === 'replay' ? 'replay' : res.mode === 'heuristic' ? 'rules' : 'model';
          run.calls++;
        } catch (err) {
          if (!(allowHeuristic && (isFallbackable(err) || !provider))) throw err;
          output = def.schema.parse(def.heuristic(chunk, env));
          usedHeuristic = true;
        }
        results.push({ chunk, output });
        const raw = safely('What a part returned could not be described', () => def.preview?.(chunk, output) ?? [], []);
        feed.drafts(i + 1, plan.chunks.length, source, Date.now() - askedAt, toDrafts(ctx, project.id, i + 1, chunk, raw));
      }
      run.progress = { done: plan.chunks.length, total: plan.chunks.length, note: 'Writing results to the project graph.' };
      emitRun(ctx, run);
      const origin = usedHeuristic && !usedLive && !usedReplay ? 'heuristic' : 'generated';
      const owns = def.owns ?? ((n: GraphNode) => n.stage === stage);
      let failingInvest = 0;
      const w = ctx.repo.transaction(() => {
        const pool = ctx.repo.nodes(project.id).filter((n) => owns(n));
        const mutable = opts.onlyStale ? (n: GraphNode) => n.status === 'stale' : () => true;
        const writer = new Writer(ctx, project.id, stage, run.id, by, origin, pool, { sentences: new Map(), nodes: new Set() }, mutable);
        def.apply(writer, results as never, env);
        writer.finish();
        if (opts.onlyStale && stage === 'understand') {
          // Requirements that first appear in a new document version are marked as added.
          for (const id of writer.createdIds) {
            const n = ctx.repo.node<Record<string, unknown>>(project.id, id);
            if (n?.kind === 'requirement') ctx.repo.updateNode(project.id, id, { data: { ...n.data, change: 'added' } }, by);
          }
        }
        if (stage === 'backlog') failingInvest = storeInvest(writer);
        return writer;
      });
      saved = w;
      run.status = 'succeeded';
      run.mode = usedHeuristic ? 'heuristic' : usedLive ? 'live' : 'replay';
      run.model = model; run.inputTokens = inTok; run.outputTokens = outTok;
      run.created = w.created; run.updated = w.updated; run.flaggedAssumptions = w.flagged;
      if (w.stayedRemoved) run.stayedRemoved = w.stayedRemoved;
      run.endedAt = new Date().toISOString();
      const bits = [`${w.created} created`, `${w.updated} updated`, `${w.deleted} removed`, `${w.flagged} flagged as assumptions`];
      if (w.stayedRemoved) bits.push(`${w.stayedRemoved} item${w.stayedRemoved === 1 ? '' : 's'} stayed removed`);
      if (w.proposals) bits.push(`${w.proposals} change(s) to human-edited items waiting for review`);
      if (stage === 'backlog') bits.push(`${failingInvest} stor${failingInvest === 1 ? 'y fails' : 'ies fail'} an INVEST rule`);
      if (usedHeuristic) bits.push('drafted with built-in rules where no model output was available');
      run.progress = { done: plan.chunks.length, total: plan.chunks.length, note: `Done: ${bits.join(', ')}.` };
      ctx.repo.saveRun(run);
      ctx.repo.setStage(project.id, stage, { state: 'awaiting-approval', error: undefined, lastRunId: run.id });
      for (const d of descendants(stage)) {
        const st = stateOf(ctx, project.id, d);
        if (st === 'approved' || st === 'awaiting-approval') ctx.repo.setStage(project.id, d, { state: 'stale' });
      }
      ctx.repo.audit({ userId: by, projectId: project.id, action: 'stage.run', target: stage, detail: run.progress.note, model: run.model, promptVersion: def.promptVersion });
    } catch (err) {
      run.status = 'failed';
      run.endedAt = new Date().toISOString();
      run.model = model;
      const message = err instanceof PipelineError ? err.message
        : isFallbackable(err) || errCode(err) === 'provider-unavailable' ? friendlyProviderError(err, provider?.id ?? 'configured')
          : `The ${STAGE_LABEL[stage]} stage failed: ${err instanceof Error ? err.message : String(err)}. Nothing was changed.`;
      run.error = message;
      run.progress = { ...run.progress, note: 'Failed.' };
      ctx.repo.saveRun(run);
      ctx.repo.setStage(project.id, stage, { state: 'error', error: message, lastRunId: run.id });
      ctx.repo.audit({ userId: by, projectId: project.id, action: 'stage.run.failed', target: stage, detail: message, model, promptVersion: def.promptVersion });
    } finally {
      // Only a run that ended well says what it saved. The final `run` event goes out after this.
      if (saved && run.status === 'succeeded') {
        const created = [...saved.createdIds]; const updated = [...saved.changedIds];
        feed.applied({
          created, updated, createdCount: created.length, updatedCount: updated.length, removedCount: saved.deleted,
          sentenceIds: citedBy(ctx, project.id, [...created, ...updated]),
        });
      }
      feed.close();
    }
    ctx.emit(`run:${run.id}`, { ...run });
    ctx.emit(`project:${project.id}:stages`, { stage });
    return run;
  })();
  pending.set(run.id, work);
  work.finally(() => setTimeout(() => pending.delete(run.id), 60_000).unref?.());
  return run;
}

export interface ApproveOptions { acceptOpenQuestions?: boolean }

/** Approve a stage: marks its draft items approved and unlocks the next stage(s). */
export function approveStage(ctx: Ctx, projectId: string, stage: StageId, by: string, opts: ApproveOptions = {}): void {
  const project = ctx.repo.getProject(projectId);
  if (!project) throw new PipelineError('not-found', 'That project does not exist.');
  if (!STAGE_LABEL[stage]) throw new PipelineError('invalid', `"${stage}" is not a pipeline stage.`);
  recoverStuck(ctx, project.id, stage);
  const st = stateOf(ctx, project.id, stage);
  const pre = canRun(ctx, project.id, stage);
  if (st === 'locked' || (!pre.ok && st !== 'running')) throw new PipelineError('invalid', pre.reason ?? `The ${STAGE_LABEL[stage]} stage is locked.`);
  if (st === 'running') throw new PipelineError('conflict', `The ${STAGE_LABEL[stage]} stage is still running. Approve it when the run has finished.`);
  if (STAGE_DEFS[stage] && st !== 'awaiting-approval' && st !== 'approved') {
    throw new PipelineError('invalid', st === 'error'
      ? `The last ${STAGE_LABEL[stage]} run failed. Run it again before approving.`
      : `There is nothing to approve yet: run the ${STAGE_LABEL[stage]} stage first.`);
  }
  if (stage === 'quality') {
    const open = ctx.repo.nodes<QuestionData>(project.id, { kind: 'question' }).filter((q) => q.status !== 'retired' && q.data.blocking && !q.data.answer);
    if (open.length && !opts.acceptOpenQuestions) {
      throw new PipelineError('conflict', `${open.length} blocking question${open.length === 1 ? ' is' : 's are'} still open (${open.map((q) => q.id).join(', ')}). Answer them, or approve with "accept open questions as assumptions".`, { openQuestions: open.map((q) => q.id) });
    }
    ctx.repo.transaction(() => {
      for (const q of open) {
        ctx.repo.updateNode(project.id, q.id, {
          data: { ...q.data, answer: `${GATE_ACCEPTED}; still to be confirmed.`, answeredBy: by, answeredAt: new Date().toISOString() },
          assumption: true,
        }, by);
      }
    });
  }
  const at = new Date().toISOString();
  ctx.repo.transaction(() => {
    for (const n of ctx.repo.nodes(project.id, { stage, status: 'draft' })) ctx.repo.updateNode(project.id, n.id, { status: 'approved' }, by);
    ctx.repo.setStage(project.id, stage, { state: 'approved', approvedBy: by, approvedAt: at, error: undefined });
    for (const next of successors(stage)) if (stateOf(ctx, project.id, next) === 'locked') ctx.repo.setStage(project.id, next, { state: 'ready' });
  });
  ctx.repo.audit({ userId: by, projectId: project.id, action: 'stage.approve', target: stage, detail: opts.acceptOpenQuestions ? 'Open blocking questions accepted as assumptions.' : undefined, promptVersion: STAGE_DEFS[stage]?.promptVersion });
  ctx.emit(`project:${project.id}:stages`, { stage });
}

/** Reopen an approved stage for changes. Downstream stages stay as they are but cannot run until it is approved again. */
export function reopenStage(ctx: Ctx, projectId: string, stage: StageId, by: string): void {
  const project = ctx.repo.getProject(projectId);
  if (!project) throw new PipelineError('not-found', 'That project does not exist.');
  recoverStuck(ctx, project.id, stage);
  const st = stateOf(ctx, project.id, stage);
  if (st !== 'approved' && st !== 'awaiting-approval' && st !== 'stale' && st !== 'error') {
    throw new PipelineError('invalid', `The ${STAGE_LABEL[stage]} stage is ${st}; only an approved, stale, failed or waiting stage can be reopened.`);
  }
  ctx.repo.setStage(project.id, stage, { state: STAGE_DEFS[stage] || stage === 'intake' ? 'awaiting-approval' : 'ready', approvedBy: undefined, approvedAt: undefined });
  for (const d of descendants(stage)) if (stateOf(ctx, project.id, d) === 'approved') ctx.repo.setStage(project.id, d, { state: 'stale' });
  ctx.repo.audit({ userId: by, projectId: project.id, action: 'stage.reopen', target: stage });
  ctx.emit(`project:${project.id}:stages`, { stage });
}

export { MODEL_TASK };
