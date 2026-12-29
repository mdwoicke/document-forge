// Pipeline HTTP API: run, watch, approve and reopen stages; regeneration proposals; change ripples.
// Also mounts the providers area's routes.
import type { Request, Response } from 'express';
import type { Ctx, Register } from '../context.ts';
import { REVIEW, WRITE } from '../context.ts';
import type { Project, QuestionData, Run, StageId } from '../../../shared/types.ts';
import { RUN_PREVIEW_SSE, runPreviewChannel, type RunPreviewEvent } from '../../../shared/runpreview.ts';
import { assumedValue, questionState } from '../docs/signals.ts';
import type { ProviderHub } from '../providers/types.ts';
import { canRun, PipelineError, STAGE_ORDER, stateOf } from '../pipeline/common.ts';
import { approveStage, recoverStuck, reopenStage, runStage, STAGE_DEFS } from '../pipeline/engine.ts';
import { previewsOf } from '../pipeline/preview.ts';
import { refuseModel } from '../reqregister/mode.ts';
import { decideProposal, ensureProposalTable, listProposals, type Proposal } from '../pipeline/proposals.ts';
import { approveRipple, dismissRipple, ensureRippleTable, getRipple, listRipples, proposeRipple } from '../pipeline/ripple.ts';
import { presentStages } from './present.ts';
import { presentRipple } from '../pipeline/ripple-live.ts';

function sendError(ctx: Ctx, res: Response, err: unknown): void {
  if (err instanceof PipelineError) { ctx.fail(res, err.code, err.message, err.detail); return; }
  throw err;
}

function stageParam(req: Request): StageId | undefined {
  const s = String(req.params.stage) as StageId;
  return STAGE_ORDER.includes(s) ? s : undefined;
}

/** A run of this project. One cut short by a server restart is marked failed first, so it never looks alive to a watcher. */
function currentRun(ctx: Ctx, project: Project, runId: string): Run | undefined {
  const found = ctx.repo.getRun(runId);
  if (!found || found.projectId !== project.id) return undefined;
  if (found.status !== 'running') return found;
  recoverStuck(ctx, project.id, found.stage);
  return ctx.repo.getRun(runId);
}

/** Load the provider hub lazily, so a providers area that is not ready yet does not break the pipeline routes. */
function hubLoader(ctx: Ctx): { get(): Promise<ProviderHub | undefined>; error(): string | undefined; fromCore(): boolean } {
  let hub: ProviderHub | undefined;
  let lastError: string | undefined;
  let tried = 0;
  // app.ts creates the hub (and mounts the provider routes) and exposes it as ctx.providers.
  const core = () => (ctx as Ctx & { providers?: ProviderHub }).providers;
  return {
    fromCore: () => !!core(),
    async get() {
      if (core()) return core();
      if (hub) return hub;
      if (Date.now() - tried < 5_000) return undefined;
      tried = Date.now();
      try {
        const mod = (await import(new URL('../providers/index.ts', import.meta.url).href)) as { makeProviderHub?: (c: Ctx) => ProviderHub };
        if (typeof mod.makeProviderHub !== 'function') throw new Error('The providers module does not export makeProviderHub.');
        hub = mod.makeProviderHub(ctx);
        lastError = undefined;
      } catch (err) {
        lastError = err instanceof Error ? err.message : String(err);
      }
      return hub;
    },
    error: () => lastError,
  };
}

export const register: Register = async (app, ctx) => {
  ensureProposalTable(ctx);
  ensureRippleTable(ctx);
  const hubs = hubLoader(ctx);
  await hubs.get();

  // The providers area's own routes (status, settings, test calls), unless app.ts already mounted them.
  if (!hubs.fromCore()) try {
    const mod = (await import(new URL('../providers/routes.ts', import.meta.url).href)) as Record<string, unknown>;
    const fn = (mod.providerRoutes ?? mod.register) as ((a: typeof app, c: Ctx, h?: ProviderHub) => unknown) | undefined;
    if (typeof fn === 'function') await fn(app, ctx, await hubs.get());
  } catch (err) {
    console.warn(`[pipeline] Provider routes were not mounted: ${err instanceof Error ? err.message : String(err)}`);
  }

  app.post('/api/projects/:p/stages/:stage/run', ctx.requireRole(...WRITE), ctx.h(async (req, res) => {
    const project = ctx.project(req, res); if (!project) return;
    const stage = stageParam(req);
    if (!stage) return ctx.fail(res, 'invalid', `"${req.params.stage}" is not a pipeline stage.`);
    // a register project has no model step (and no rule-based draft either): its rows stay word for word
    if (STAGE_DEFS[stage] && refuseModel(ctx, req, res, project.id, `stage ${stage}`)) return;
    const body = (req.body ?? {}) as { onlyStale?: unknown; allowHeuristic?: unknown };
    const allowHeuristic = typeof body.allowHeuristic === 'boolean' ? body.allowHeuristic : undefined;
    const gate = canRun(ctx, project.id, stage);
    if (!gate.ok) return ctx.fail(res, stateOf(ctx, project.id, stage) === 'running' ? 'conflict' : 'invalid', gate.reason!);
    const hub = await hubs.get();
    if (!hub && allowHeuristic !== true && !['plan', 'jira', 'automation', 'progress', 'intake'].includes(stage)) {
      return ctx.fail(res, 'provider-unavailable', 'No model provider could be started, so this stage cannot run with a model. Choose "Draft with built-in rules instead" to make a labelled rule-based draft.', { reason: hubs.error() });
    }
    try {
      const run = runStage(ctx, hub, project.id, stage, ctx.user(req).id, { onlyStale: body.onlyStale === true, allowHeuristic });
      res.status(202).json(run);
    } catch (err) { sendError(ctx, res, err); }
  }));

  app.get('/api/projects/:p/runs/:r', ctx.requireRole(), ctx.h((req, res) => {
    const project = ctx.project(req, res); if (!project) return;
    const run = currentRun(ctx, project, String(req.params.r));
    if (!run) return ctx.fail(res, 'not-found', 'That run does not exist in this project.');
    res.json(run);
  }));

  app.get('/api/projects/:p/runs/:r/events', ctx.requireRole(), ctx.h((req, res) => {
    const project = ctx.project(req, res); if (!project) return;
    const run = currentRun(ctx, project, String(req.params.r));
    if (!run) return ctx.fail(res, 'not-found', 'That run does not exist in this project.');
    res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', connection: 'keep-alive', 'x-accel-buffering': 'no' });
    const send = (r: Run) => res.write(`event: run\ndata: ${JSON.stringify(r)}\n\n`);
    let lastSeq = 0;
    const sendPreview = (e: RunPreviewEvent) => {
      if (e.seq <= lastSeq) return;
      lastSeq = e.seq;
      res.write(`event: ${RUN_PREVIEW_SSE}\ndata: ${JSON.stringify(e)}\n\n`);
    };
    // A run that is over: what it drafted (while that is still held), then how it ended.
    if (run.status !== 'running') { previewsOf(run.id).forEach(sendPreview); send(run); res.end(); return; }
    send(run);
    // Listen before reading what is held, so nothing falls between the two; `seq` drops anything seen twice.
    const offPreview = ctx.on(runPreviewChannel(run.id), (payload) => sendPreview(payload as RunPreviewEvent));
    previewsOf(run.id).forEach(sendPreview);
    const ping = setInterval(() => res.write(': keep-alive\n\n'), 15_000);
    const stop = () => { off(); offPreview(); clearInterval(ping); };
    const off = ctx.on(`run:${run.id}`, (payload) => {
      const r = payload as Run;
      send(r);
      if (r.status !== 'running') { stop(); res.end(); }
    });
    req.on('close', stop);
  }));

  app.post('/api/projects/:p/stages/:stage/approve', ctx.requireRole(...REVIEW), ctx.h((req, res) => {
    const project = ctx.project(req, res); if (!project) return;
    const stage = stageParam(req);
    if (!stage) return ctx.fail(res, 'invalid', `"${req.params.stage}" is not a pipeline stage.`);
    const body = (req.body ?? {}) as { acceptOpenQuestions?: unknown };
    try {
      const u = ctx.user(req);
      approveStage(ctx, project.id, stage, u.id, { acceptOpenQuestions: body.acceptOpenQuestions === true });
      // Approving is the person's call, but the record says what was accepted with no stated assumption.
      if (stage === 'quality') {
        const noValue = ctx.repo.nodes<QuestionData>(project.id, { kind: 'question' })
          .filter((q) => q.status !== 'retired' && q.data?.blocking && questionState(q) === 'assumed' && !assumedValue(q)).map((q) => q.id)
          .sort((a, b) => a.localeCompare(b, 'en', { numeric: true }));
        if (noValue.length) {
          const row = ctx.db.prepare(`select id, detail from audit where project_id = ? and action = 'stage.approve' and target = 'quality' and user_id = ? order by at desc, rowid desc limit 1`).get(project.id, u.id) as { id: string; detail: string | null } | undefined;
          const note = `${noValue.length} blocking question${noValue.length === 1 ? '' : 's'} accepted without a stated assumption: ${noValue.join(', ')}.`;
          if (row) ctx.db.prepare('update audit set detail = ? where id = ?').run(`${row.detail ? `${row.detail} ` : ''}${note}`, row.id);
        }
      }
      res.json(presentStages(ctx.db, ctx.repo.stages(project.id), project.id));
    } catch (err) { sendError(ctx, res, err); }
  }));

  app.post('/api/projects/:p/stages/:stage/reopen', ctx.requireRole(...REVIEW), ctx.h((req, res) => {
    const project = ctx.project(req, res); if (!project) return;
    const stage = stageParam(req);
    if (!stage) return ctx.fail(res, 'invalid', `"${req.params.stage}" is not a pipeline stage.`);
    const body = (req.body ?? {}) as { reason?: unknown };
    if (body.reason !== undefined && typeof body.reason !== 'string') return ctx.fail(res, 'invalid', 'The reason for sending the stage back must be text.');
    const reason = typeof body.reason === 'string' ? body.reason.trim().slice(0, 1000) : '';
    try {
      const u = ctx.user(req);
      reopenStage(ctx, project.id, stage, u.id);
      // The engine writes the stage.reopen audit entry; the reason the person gave goes on that same entry.
      if (reason) {
        ctx.db.prepare(`update audit set detail = ?, user_name = ? where id = (select id from audit where project_id = ? and action = 'stage.reopen' and target = ? and user_id = ? order by at desc, rowid desc limit 1)`)
          .run(`Sent back: ${reason}`, u.displayName, project.id, stage, u.id);
      }
      res.json(presentStages(ctx.db, ctx.repo.stages(project.id)));
    } catch (err) { sendError(ctx, res, err); }
  }));

  // ---------- regeneration proposals (model output vs human edits) ----------
  app.get('/api/projects/:p/proposals', ctx.requireRole(), ctx.h((req, res) => {
    const project = ctx.project(req, res); if (!project) return;
    const state = String(req.query.state ?? 'open');
    if (!['open', 'accepted', 'dismissed', 'all'].includes(state)) return ctx.fail(res, 'invalid', 'state must be open, accepted, dismissed or all.');
    res.json(listProposals(ctx, project.id, state as Proposal['state'] | 'all'));
  }));

  app.post('/api/projects/:p/proposals/:id/:decision', ctx.requireRole(...WRITE), ctx.h((req, res) => {
    const project = ctx.project(req, res); if (!project) return;
    const decision = String(req.params.decision);
    if (decision !== 'accept' && decision !== 'dismiss') return ctx.fail(res, 'not-found', 'Use accept or dismiss.');
    try { res.json(decideProposal(ctx, project.id, String(req.params.id), decision, ctx.user(req).id)); } catch (err) { sendError(ctx, res, err); }
  }));

  // ---------- change ripples ----------
  app.get('/api/projects/:p/ripples', ctx.requireRole(), ctx.h((req, res) => {
    const project = ctx.project(req, res); if (!project) return;
    res.json(listRipples(ctx, project.id).map((r) => presentRipple(ctx, project.id, r)));
  }));

  // Propose a ripple between two versions of a document (the intake area calls proposeRipple directly on upload).
  app.post('/api/projects/:p/ripples', ctx.requireRole(...WRITE), ctx.h((req, res) => {
    const project = ctx.project(req, res); if (!project) return;
    const b = (req.body ?? {}) as { docId?: unknown; fromVersion?: unknown; toVersion?: unknown };
    const doc = typeof b.docId === 'string' ? ctx.repo.getDoc(project.id, b.docId) : ctx.repo.primaryDoc(project.id);
    if (!doc) return ctx.fail(res, 'invalid', 'Name the document (docId), or mark a primary document first.');
    const to = typeof b.toVersion === 'number' ? b.toVersion : doc.currentVersion;
    const from = typeof b.fromVersion === 'number' ? b.fromVersion : to - 1;
    if (from < 1 || from >= to) return ctx.fail(res, 'invalid', 'A ripple compares an earlier version with a later one; this document has only one version.');
    try {
      const ripple = proposeRipple(ctx, project.id, doc.id, from, to);
      ctx.repo.audit({ userId: ctx.user(req).id, projectId: project.id, action: 'ripple.propose', target: ripple.id, detail: `${doc.name} v${from} to v${to}: ${ripple.stale.length} item(s) would go stale.` });
      res.status(201).json(ripple);
    } catch (err) { sendError(ctx, res, err); }
  }));

  app.get('/api/projects/:p/ripples/:id', ctx.requireRole(), ctx.h((req, res) => {
    const project = ctx.project(req, res); if (!project) return;
    const r = getRipple(ctx, project.id, String(req.params.id));
    if (!r) return ctx.fail(res, 'not-found', 'That change ripple does not exist.');
    res.json(presentRipple(ctx, project.id, r));
  }));

  app.post('/api/projects/:p/ripples/:id/:decision', ctx.requireRole(...WRITE), ctx.h((req, res) => {
    const project = ctx.project(req, res); if (!project) return;
    const decision = String(req.params.decision);
    if (decision !== 'approve' && decision !== 'dismiss') return ctx.fail(res, 'not-found', 'Use approve or dismiss.');
    try {
      const by = ctx.user(req).id;
      res.json(decision === 'approve' ? approveRipple(ctx, project.id, String(req.params.id), by) : dismissRipple(ctx, project.id, String(req.params.id), by));
    } catch (err) { sendError(ctx, res, err); }
  }));
};

export default register;
