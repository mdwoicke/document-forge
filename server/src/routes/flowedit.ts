// "Talk to the diagram" (shared/flowedit.ts): propose a change to a future-state flow in plain words, then accept
// (all or some of the edits) or dismiss it. Reading the list is open to any signed-in role; the rest is for an author
// or an admin. Nothing reaches the flow until a proposal is accepted.
import express from 'express';
import type { Response } from 'express';
import { z } from 'zod';
import type { Ctx, Register } from '../context.ts';
import { WRITE } from '../context.ts';
import type { CoreCtx } from '../app.ts';
import { FlowEditError, accept, dismiss, listProposals, propose } from '../flows/proposals.ts';
import { refuseModel } from '../reqregister/mode.ts';

const ProposeBody = z.object({ text: z.string().trim().min(1).max(2000) }).strict();
const AcceptBody = z.object({ only: z.array(z.number().int().min(0).max(100)).max(100).optional() }).strict();

export const register: Register = (app, ctx: Ctx) => {
  const json = express.json({ limit: '64kb' });
  const any = ctx.requireRole();
  const write = ctx.requireRole(...WRITE);
  const providers = () => (ctx as CoreCtx).providers;
  const base = '/api/projects/:p/flows/:flowId/proposals';
  const fail = (res: Response, err: unknown): void => {
    if (err instanceof FlowEditError) return ctx.fail(res, err.code, err.message);
    throw err;
  };

  app.get(base, any, ctx.h((req, res) => {
    const p = ctx.project(req, res);
    if (!p) return;
    res.setHeader('Cache-Control', 'no-store');
    res.json(listProposals(ctx, p.id, String(req.params.flowId)));
  }));

  app.post(base, write, json, ctx.h(async (req, res) => {
    const p = ctx.project(req, res);
    if (!p) return;
    if (refuseModel(ctx, req, res, p.id, 'flow proposal')) return;
    const body = ProposeBody.safeParse(req.body ?? {});
    if (!body.success) return ctx.fail(res, 'invalid', 'Type the change you want, in up to 2,000 characters: { "text": "..." }.');
    try { res.status(201).json(await propose(ctx, providers(), p.id, String(req.params.flowId), body.data.text, ctx.user(req))); } catch (err) { fail(res, err); }
  }));

  app.post(`${base}/:id/accept`, write, json, ctx.h((req, res) => {
    const p = ctx.project(req, res);
    if (!p) return;
    const body = AcceptBody.safeParse(req.body ?? {});
    if (!body.success) return ctx.fail(res, 'invalid', 'Send {} to accept every change, or { "only": [numbers of the changes to accept] }.');
    try { res.json(accept(ctx, p.id, String(req.params.flowId), String(req.params.id), body.data.only, ctx.user(req))); } catch (err) { fail(res, err); }
  }));

  app.post(`${base}/:id/dismiss`, write, ctx.h((req, res) => {
    const p = ctx.project(req, res);
    if (!p) return;
    try {
      const out = dismiss(ctx, p.id, String(req.params.flowId), String(req.params.id), ctx.user(req));
      const u = ctx.user(req);
      ctx.repo.audit({ userId: u.id, userName: u.displayName, projectId: p.id, action: 'flow.proposal-dismiss', target: String(req.params.flowId), detail: `Dismissed proposal ${out.id}.` });
      res.json({ ok: true });
    } catch (err) { fail(res, err); }
  }));
};

export default register;
