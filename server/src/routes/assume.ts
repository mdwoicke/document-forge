// Model-drafted suggestions for what to assume on a question (see graph/assume.ts). A draft is never used until a
// person approves it through the ordinary accept route; these routes only make, list and discard drafts.
import type { Request, Response } from 'express';
import type { Ctx, Register } from '../context.ts';
import { REVIEW } from '../context.ts';
import type { CoreCtx } from '../app.ts';
import {
  DraftRefused, cancelJob, deleteDraft, draftAssumption, draftUnavailable, ensureDraftTable, jobStatus, listDrafts,
  pendingIds, pruneDrafts, startJob, wantsAssumption,
} from '../graph/assume.ts';
import type { QuestionData } from '../../../shared/types.ts';
import { refuseModel } from '../reqregister/mode.ts';

export const register: Register = (app, ctx: Ctx) => {
  ensureDraftTable(ctx);
  const any = ctx.requireRole();
  const review = ctx.requireRole(...REVIEW);
  const providers = () => (ctx as CoreCtx).providers;
  const refuse = (res: Response, e: unknown) => {
    if (e instanceof DraftRefused) return ctx.fail(res, e.code, e.message);
    throw e;
  };
  const audit = (req: Request, action: string, projectId: string, target: string, detail: string) => {
    const u = ctx.user(req);
    ctx.repo.audit({ userId: u.id, userName: u.displayName, projectId, action, target, detail });
  };

  // a question that was answered, given a stated assumption or removed no longer keeps a draft
  ctx.on('graph.changed', (payload) => {
    const p = payload as { projectId?: string; ids?: string[] };
    if (!p?.projectId) return;
    try { pruneDrafts(ctx, p.projectId, p.ids); } catch { /* the draft table is advisory: never break a save */ }
  });

  app.get('/api/projects/:p/question-drafts', any, ctx.h((req, res) => {
    const p = ctx.project(req, res);
    if (!p) return;
    pruneDrafts(ctx, p.id);
    res.json({ drafts: listDrafts(ctx, p.id), job: jobStatus(p.id), pending: pendingIds(ctx, p.id).length, unavailable: draftUnavailable(providers()) });
  }));

  app.post('/api/projects/:p/questions/:id/draft', review, ctx.h(async (req, res) => {
    const p = ctx.project(req, res);
    if (!p) return;
    if (refuseModel(ctx, req, res, p.id, 'question draft')) return;
    const id = String(req.params.id);
    try {
      const d = await draftAssumption(ctx, providers(), p, id, ctx.user(req).displayName);
      // the audit log records that a draft was made and by which model, never its words
      audit(req, 'question.draft', p.id, id, d.canAssume ? `The model drafted a suggested assumption (${d.model}). Not used until a person approves it.` : `The model found no basis for an assumption (${d.model}).`);
      res.status(201).json(d);
    } catch (e) { refuse(res, e); }
  }));

  app.delete('/api/projects/:p/questions/:id/draft', review, ctx.h((req, res) => {
    const p = ctx.project(req, res);
    if (!p) return;
    const id = String(req.params.id);
    if (deleteDraft(ctx, p.id, id)) audit(req, 'question.draft-discard', p.id, id, 'The drafted suggestion was discarded.');
    res.json({ ok: true });
  }));

  // Draft for many questions, one after another. Returns at once; GET question-drafts reports progress.
  app.post('/api/projects/:p/question-drafts/run', review, ctx.h((req, res) => {
    const p = ctx.project(req, res);
    if (!p) return;
    if (refuseModel(ctx, req, res, p.id, 'question drafts run')) return;
    const body = (req.body ?? {}) as { ids?: unknown };
    const asked = Array.isArray(body.ids) ? body.ids.filter((x): x is string => typeof x === 'string') : undefined;
    const ids = asked
      ? asked.filter((id) => { const q = ctx.repo.node<QuestionData>(p.id, id); return !!q && wantsAssumption(q); })
      : pendingIds(ctx, p.id);
    const u = ctx.user(req);
    try {
      const job = startJob(ctx, providers(), p, ids, u.displayName, (done) => {
        ctx.repo.audit({ userId: u.id, userName: u.displayName, projectId: p.id, action: 'question.draft-run', target: p.key,
          detail: `The model drafted suggested assumptions for ${done.done - done.failed} of ${done.total} questions${done.failed ? `; ${done.failed} failed` : ''}. None is used until a person approves it.` });
      });
      res.status(202).json(job);
    } catch (e) { refuse(res, e); }
  }));

  app.post('/api/projects/:p/question-drafts/cancel', review, ctx.h((req, res) => {
    const p = ctx.project(req, res);
    if (!p) return;
    res.json({ cancelled: cancelJob(p.id), job: jobStatus(p.id) });
  }));
};
