// "Watch it split" (shared/split.ts): read one requirement's stories with readiness lights, preview the backlog under
// another set of level names, and split, merge or move stories. Reading is open to any signed-in role; the three
// changes are for an author or an admin, each one audited. Optional ?req= names the requirement whose view a change
// returns (default: the story's first requirement). No model calls.
import express from 'express';
import type { Request, Response } from 'express';
import { z } from 'zod';
import type { Ctx, Register } from '../context.ts';
import { WRITE } from '../context.ts';
import { loadGraph } from '../docs/graph.ts';
import { RemovalError } from '../graph/removal.ts';
import { SplitError, mergeStories, moveStory, namingPreview, splitStory, splitView } from '../backlog/split.ts';

const Id = z.string().trim().min(1).max(64);
const PreviewBody = z.object({ preset: z.enum(['standard', 'epic-as-feature', 'project']), reqId: Id.optional() }).strict();
const SplitBody = z.object({ move: z.array(z.number().int().min(0)).min(1).max(200), title: z.string().trim().min(1).max(255), description: z.string().max(4000).optional() }).strict();
const MergeBody = z.object({ keep: Id, absorb: Id, title: z.string().trim().min(1).max(255).optional() }).strict();
const MoveBody = z.object({ parent: Id }).strict();

export const register: Register = (app, ctx: Ctx) => {
  const json = express.json({ limit: '64kb' });
  const any = ctx.requireRole();
  const write = ctx.requireRole(...WRITE);
  const base = '/api/projects/:p/split';

  const fail = (res: Response, err: unknown): void => {
    if (err instanceof SplitError || err instanceof RemovalError) return ctx.fail(res, err.code, err.message);
    throw err;
  };
  const who = (req: Request) => { const u = ctx.user(req); return { id: u.id, displayName: u.displayName }; };
  const reqParam = (req: Request) => (typeof req.query.req === 'string' && req.query.req.trim() ? req.query.req.trim() : undefined);

  app.post(`${base}/preview-names`, any, json, ctx.h((req, res) => {
    const p = ctx.project(req, res);
    if (!p) return;
    const body = PreviewBody.safeParse(req.body ?? {});
    if (!body.success) return ctx.fail(res, 'invalid', 'Send { "preset": "standard", "epic-as-feature" or "project" }, with an optional "reqId".');
    res.setHeader('Cache-Control', 'no-store');
    res.json(namingPreview(loadGraph(ctx, p.id), body.data.preset, body.data.reqId));
  }));

  app.post(`${base}/merge`, write, json, ctx.h((req, res) => {
    const p = ctx.project(req, res);
    if (!p) return;
    const body = MergeBody.safeParse(req.body ?? {});
    if (!body.success) return ctx.fail(res, 'invalid', 'Send { "keep": <story id>, "absorb": <story id> }, with an optional new "title".');
    try { res.json(mergeStories(ctx, p.id, body.data, who(req), reqParam(req))); } catch (err) { fail(res, err); }
  }));

  app.post(`${base}/stories/:id/split`, write, json, ctx.h((req, res) => {
    const p = ctx.project(req, res);
    if (!p) return;
    const body = SplitBody.safeParse(req.body ?? {});
    if (!body.success) return ctx.fail(res, 'invalid', 'Send { "move": [indexes of the acceptance criteria to move], "title": <title of the new story> }, with an optional "description".');
    try { res.status(201).json(splitStory(ctx, p.id, String(req.params.id), body.data, who(req), reqParam(req))); } catch (err) { fail(res, err); }
  }));

  app.post(`${base}/stories/:id/move`, write, json, ctx.h((req, res) => {
    const p = ctx.project(req, res);
    if (!p) return;
    const body = MoveBody.safeParse(req.body ?? {});
    if (!body.success) return ctx.fail(res, 'invalid', 'Send { "parent": <id of the item to move the story under> }.');
    try { res.json(moveStory(ctx, p.id, String(req.params.id), body.data, who(req), reqParam(req))); } catch (err) { fail(res, err); }
  }));

  app.get(`${base}/:reqId`, any, ctx.h((req, res) => {
    const p = ctx.project(req, res);
    if (!p) return;
    const v = splitView(loadGraph(ctx, p.id), String(req.params.reqId));
    if (!v) return ctx.fail(res, 'not-found', `There is no requirement ${req.params.reqId} in this project.`);
    res.setHeader('Cache-Control', 'no-store');
    res.json(v);
  }));
};

export default register;
