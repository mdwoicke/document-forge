// Decision trail from transcripts and meeting notes (shared/decisions.ts). Reading the trail is open to any signed-in
// role; reading meetings, accepting and dismissing are for an author or an admin, each one audited (ids and counts
// only, never the words). The model is asked only with a live provider; otherwise the built-in reader proposes.
import express from 'express';
import type { Response } from 'express';
import { z } from 'zod';
import type { Ctx, Register } from '../context.ts';
import { WRITE } from '../context.ts';
import { DecisionError, readTrail, trailOf } from '../decisions/trail.ts';
import { acceptProposal, dismissProposal } from '../decisions/apply.ts';
import { ensureDecisionTables } from '../decisions/store.ts';
import { ensureTurnTable } from '../intake/transcript.ts';
import { refuseModel } from '../reqregister/mode.ts';

const ReadBody = z.object({ docId: z.string().trim().min(1).max(80).optional() }).strict();
const AcceptBody = z.object({ edit: z.string().max(4000).optional() }).strict();
const DismissBody = z.object({ reason: z.string().max(2000).optional() }).strict();

export const register: Register = (app, ctx: Ctx) => {
  ensureDecisionTables(ctx.db);
  ensureTurnTable(ctx.db);
  const json = express.json({ limit: '64kb' });
  const any = ctx.requireRole();
  const write = ctx.requireRole(...WRITE);
  const base = '/api/projects/:p/decisions';

  const fail = (res: Response, err: unknown): void => {
    if (err instanceof DecisionError) return ctx.fail(res, err.code, err.message);
    throw err;
  };

  app.get(base, any, ctx.h((req, res) => {
    const p = ctx.project(req, res);
    if (!p) return;
    res.setHeader('Cache-Control', 'no-store');
    res.json(trailOf(ctx, p.id));
  }));

  app.post(`${base}/read`, write, json, ctx.h(async (req, res) => {
    const p = ctx.project(req, res);
    if (!p) return;
    if (refuseModel(ctx, req, res, p.id, 'decisions read')) return;
    const body = ReadBody.safeParse(req.body ?? {});
    if (!body.success) return ctx.fail(res, 'invalid', 'Send { } to read every meeting, or { "docId": "<document id>" } to read one.');
    try {
      const r = await readTrail(ctx, p.id, body.data);
      const u = ctx.user(req);
      ctx.repo.audit({ userId: u.id, userName: u.displayName, projectId: p.id, action: 'decisions.read', target: body.data.docId ?? p.key,
        detail: `Read ${r.read} meeting${r.read === 1 ? '' : 's'} with the ${r.reader === 'model' ? 'model' : 'built-in reader'}: ${r.added} new proposal${r.added === 1 ? '' : 's'}${r.refused ? `; ${r.refused} skipped because staff names were not removed` : ''}.` });
      res.json(trailOf(ctx, p.id));
    } catch (err) { fail(res, err); }
  }));

  app.post(`${base}/:id/accept`, write, json, ctx.h((req, res) => {
    const p = ctx.project(req, res);
    if (!p) return;
    const body = AcceptBody.safeParse(req.body ?? {});
    if (!body.success) return ctx.fail(res, 'invalid', 'Send { } to accept as proposed, or { "edit": "the text to record" }.');
    try {
      acceptProposal(ctx, p.id, String(req.params.id), ctx.user(req), body.data.edit);
      res.json(trailOf(ctx, p.id));
    } catch (err) { fail(res, err); }
  }));

  app.post(`${base}/:id/dismiss`, write, json, ctx.h((req, res) => {
    const p = ctx.project(req, res);
    if (!p) return;
    const body = DismissBody.safeParse(req.body ?? {});
    if (!body.success) return ctx.fail(res, 'invalid', 'Send { } or { "reason": "why it does not apply" }.');
    try {
      dismissProposal(ctx, p.id, String(req.params.id), ctx.user(req), body.data.reason);
      res.json(trailOf(ctx, p.id));
    } catch (err) { fail(res, err); }
  }));
};
