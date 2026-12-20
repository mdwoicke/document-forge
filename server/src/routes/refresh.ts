// Document refresh (shared/refresh.ts): the plan of which documents changed since their last saved version and why,
// marking out-of-date drafted sections for re-drafting, saving every changed document as a new version in one go, and
// the record of each refresh with its deltas and a downloadable change report. Reading is open to any signed-in role;
// marking and saving are for an author or an admin, each one audited. No model calls.
import express from 'express';
import type { Request, Response } from 'express';
import { z } from 'zod';
import type { Ctx, Register } from '../context.ts';
import { WRITE } from '../context.ts';
import type { DocType } from '../../../shared/types.ts';
import { isDocType } from '../docs/registry.ts';
import { RefreshError, createRefresh, ensureRefreshTables, getBatch, listBatches, markRedraft, refreshPlan } from '../docs/refresh.ts';
import { changeReportModel } from '../docs/refresh-report.ts';
import { exportDoc } from '../export/index.ts';

const CreateBody = z.object({
  docs: z.array(z.string().trim().min(1).max(64)).max(64).optional(),
  note: z.string().max(500).optional(),
  skipRedraft: z.boolean().optional(),
}).strict();
const RedraftBody = z.object({ stage: z.literal('documents') }).strict();
const FORMATS = ['md', 'docx', 'pdf'] as const;

function contentDisposition(fileName: string): string {
  const ascii = fileName.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_');
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(fileName)}`;
}

export const register: Register = (app, ctx: Ctx) => {
  ensureRefreshTables(ctx.db);
  const json = express.json({ limit: '64kb' });
  const any = ctx.requireRole();
  const write = ctx.requireRole(...WRITE);
  const base = '/api/projects/:p/refresh';

  const fail = (res: Response, err: unknown): void => {
    if (err instanceof RefreshError) return ctx.fail(res, err.code, err.message, err.detail);
    throw err;
  };
  const who = (req: Request) => { const u = ctx.user(req); return { id: u.id, displayName: u.displayName }; };

  app.get(base, any, ctx.h((req, res) => {
    const p = ctx.project(req, res);
    if (!p) return;
    res.setHeader('Cache-Control', 'no-store');
    res.json(refreshPlan(ctx, p.id));
  }));

  app.post(base, write, json, ctx.h((req, res) => {
    const p = ctx.project(req, res);
    if (!p) return;
    const body = CreateBody.safeParse(req.body ?? {});
    if (!body.success) return ctx.fail(res, 'invalid', 'Send { } to save every changed document, or { "docs": [document types], "note": "why", "skipRedraft": true }.');
    const bad = (body.data.docs ?? []).filter((t) => !isDocType(t));
    if (bad.length) return ctx.fail(res, 'invalid', `There is no document type called ${bad.map((t) => `"${t}"`).join(', ')}.`);
    try { res.status(201).json(createRefresh(ctx, p.id, { ...body.data, docs: body.data.docs as DocType[] | undefined }, who(req))); } catch (err) { fail(res, err); }
  }));

  app.post(`${base}/redraft`, write, json, ctx.h((req, res) => {
    const p = ctx.project(req, res);
    if (!p) return;
    const body = RedraftBody.safeParse(req.body ?? {});
    if (!body.success) return ctx.fail(res, 'invalid', 'Send { "stage": "documents" }: only the Documents stage has drafted text to mark.');
    try { res.json(markRedraft(ctx, p.id, body.data.stage, who(req))); } catch (err) { fail(res, err); }
  }));

  app.get(`${base}/batches`, any, ctx.h((req, res) => {
    const p = ctx.project(req, res);
    if (!p) return;
    res.setHeader('Cache-Control', 'no-store');
    res.json(listBatches(ctx, p.id));
  }));

  app.get(`${base}/batches/:id`, any, ctx.h((req, res) => {
    const p = ctx.project(req, res);
    if (!p) return;
    const b = getBatch(ctx, p.id, String(req.params.id));
    if (!b) return ctx.fail(res, 'not-found', 'There is no such refresh in this project.');
    const { seq: _s, ...out } = b;
    res.json(out);
  }));

  app.get(`${base}/batches/:id/export`, any, ctx.h(async (req, res) => {
    const p = ctx.project(req, res);
    if (!p) return;
    const format = String(req.query.format ?? 'docx') as (typeof FORMATS)[number];
    if (!FORMATS.includes(format)) return ctx.fail(res, 'invalid', `The change report can be downloaded as ${FORMATS.join(', ')}, not "${format}".`);
    const b = getBatch(ctx, p.id, String(req.params.id));
    if (!b) return ctx.fail(res, 'not-found', 'There is no such refresh in this project.');
    const model = changeReportModel(b, p.id, p.name);
    const out = await exportDoc(model, format, { projectName: p.name, projectKey: p.key, flows: [] });
    const u = who(req);
    ctx.repo.audit({ userId: u.id, userName: u.displayName, projectId: p.id, action: 'documents.refresh-export', target: b.id, detail: format });
    res.setHeader('Content-Type', out.mime);
    res.setHeader('Content-Disposition', contentDisposition(out.fileName));
    res.send(out.buffer);
  }));
};

export default register;
