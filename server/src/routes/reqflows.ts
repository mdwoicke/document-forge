// Register > Flows (design 13.1): flow files uploaded on the tab, their tech-dev callouts, the links a person makes from
// callouts to features, and the coverage per flow. Any signed-in role reads and downloads the coverage; an author or
// admin uploads, matches, removes, sets the marker, links and makes features. Every write takes the register's `rev`
// the person saw (409 when it moved on), is one transaction and is audited with ids, counts and sizes only
// (server/src/reqregister/flow-store.ts). Flow files are never source documents and never reach a model: they are read
// by rules only. Nothing is linked or made by Forge on its own. A GET never writes; the coverage download adds one
// audit entry and nothing else.
import express from 'express';
import multer from 'multer';
import type { Request, Response } from 'express';
import { z } from 'zod';
import type { Ctx, Register } from '../context.ts';
import { WRITE } from '../context.ts';
import type { Project } from '../../../shared/types.ts';
import { MAX_FEATURE_NAME } from '../../../shared/reqregister-group.ts';
import { ensureRegisterTables } from '../reqregister/store.ts';
import { decodeName } from './intake.ts';
import { FLOW_MAX_BYTES, FLOW_TYPES_TEXT, MARKER_MAX, flowFormat } from '../reqregister/flow-read.ts';
import {
  FlowError, ensureFlowTables, featureFromCallout, flowsView, linkCallout, removeFlowFile, setFileMatch, setMarker, uploadFlowFile,
} from '../reqregister/flow-store.ts';
import type { FeatureActor } from '../reqregister/features.ts';
import { coverageWorkbook } from '../reqregister/flow-xlsx.ts';
import type { FlowWriteResult } from '../reqregister/flow-coverage.ts';

const Rev = z.number().int().min(0);
const FileId = z.string().regex(/^FF-\d{3,}$/);
const CalloutId = z.string().regex(/^CO-\d{4,}$/);
const MatchBody = z.object({ flowOrd: z.number().int().min(0).nullable(), rev: Rev }).strict();
const RevBody = z.object({ rev: Rev }).strict();
const MarkerBody = z.object({ marker: z.string().max(MARKER_MAX * 2), rev: Rev }).strict();
const LinkBody = z.object({ featureId: z.string().regex(/^F-\d+(\.\d+)*-\d{2,}$/).max(80).nullable(), rev: Rev }).strict();
const NewFeatureBody = z.object({
  rowIds: z.array(z.string().regex(/^R-\d{4,}$/)).min(1).max(20000), name: z.string().max(MAX_FEATURE_NAME * 2).optional(),
  anchor: z.string().regex(/^\d+(\.\d+)*$/).max(40).optional(), rev: Rev,
}).strict();

const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: FLOW_MAX_BYTES, files: 1, fields: 4 } });
function runUpload(req: Request, res: Response): Promise<string | undefined> {
  return new Promise((resolve) => {
    upload.single('file')(req, res, (err: unknown) => {
      if (!err) return resolve(undefined);
      const code = (err as { code?: string }).code;
      if (code === 'LIMIT_FILE_SIZE') return resolve(`This file is larger than the ${FLOW_MAX_BYTES / 1024 / 1024} MB limit for a flow file. Nothing was stored.`);
      if (code === 'LIMIT_FILE_COUNT' || code === 'LIMIT_UNEXPECTED_FILE') return resolve('Upload one flow file at a time in the form field named "file".');
      resolve('The upload could not be read. Nothing was stored.');
    });
  });
}

export const register: Register = (app, ctx: Ctx) => {
  ensureRegisterTables(ctx.db);
  ensureFlowTables(ctx.db);
  const json = express.json({ limit: '2mb' });
  const any = ctx.requireRole();
  const write = ctx.requireRole(...WRITE);
  const base = '/api/projects/:p/register/flows';
  const noStore = (res: Response) => res.setHeader('Cache-Control', 'no-store');
  const actor = (req: Request): FeatureActor => { const u = ctx.user(req); return { userId: u.id, userName: u.displayName, role: u.role }; };
  const projectOf = (req: Request, res: Response): Project | undefined => ctx.project(req, res) ?? undefined;
  const parse = <T>(res: Response, schema: z.ZodType<T>, body: unknown, help: string): T | undefined => {
    const r = schema.safeParse(body ?? {});
    if (!r.success) { ctx.fail(res, 'invalid', help); return undefined; }
    return r.data;
  };
  const param = <T>(res: Response, schema: z.ZodType<T>, v: unknown, what: string): T | undefined => {
    const r = schema.safeParse(v);
    if (!r.success) { ctx.fail(res, 'not-found', `There is no such ${what}.`); return undefined; }
    return r.data;
  };
  const answer = async (res: Response, fn: () => FlowWriteResult | Promise<FlowWriteResult>) => {
    try {
      const out = await fn();
      noStore(res);
      res.json(out);
    } catch (e) {
      if (e instanceof FlowError) return ctx.fail(res, e.code, e.message);
      throw e;
    }
  };

  // ------------------------------------------------------------------ reads (any signed-in role)

  app.get(base, any, ctx.h((req, res) => {
    const p = projectOf(req, res);
    if (!p) return;
    noStore(res);
    res.json(flowsView(ctx.db, p.id));
  }));

  app.get(`${base}/coverage.xlsx`, any, ctx.h(async (req, res) => {
    const p = projectOf(req, res);
    if (!p) return;
    const v = flowsView(ctx.db, p.id);
    const now = new Date();
    const buf = await coverageWorkbook(v, { projectKey: p.key, projectName: p.name, now });
    const u = ctx.user(req);
    ctx.repo.audit({ userId: u.id, userName: u.displayName, projectId: p.id, action: 'register.flows-coverage-export', target: p.key,
      detail: `Flow coverage downloaded as Excel: ${v.coverage.counts.files} files, ${v.coverage.counts.callouts} callouts, ${buf.length} bytes.` });
    noStore(res);
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename="${p.key.replace(/[^\w-]/g, '')}-flow-coverage-${now.toISOString().slice(0, 10)}.xlsx"`);
    res.send(buf);
  }));

  // ------------------------------------------------------------------ writes (author or admin)

  app.post(`${base}/files`, write, ctx.h(async (req, res) => {
    const p = projectOf(req, res);
    if (!p) return;
    const err = await runUpload(req, res);
    if (err) return ctx.fail(res, 'invalid', err);
    const file = (req as Request & { file?: { buffer: Buffer; originalname: string; size: number } }).file;
    if (!file) return ctx.fail(res, 'invalid', 'Send the flow file in the form field named "file", with the register revision in the field "rev".');
    const name = decodeName(file.originalname || 'flow').replace(/[\u0000-\u001F\u007F]/g, '').slice(0, 255);
    if (!flowFormat(name)) return ctx.fail(res, 'invalid', `Flows reads ${FLOW_TYPES_TEXT}. Other files are not read and nothing was stored.`);
    const rev = Number((req.body as Record<string, unknown> | undefined)?.rev);
    if (!Number.isInteger(rev) || rev < 0) return ctx.fail(res, 'invalid', 'Send the register revision you were looking at in the field "rev".');
    await answer(res, () => uploadFlowFile(ctx, p.id, actor(req), { bytes: file.buffer, fileName: name }, rev));
  }));

  app.put(`${base}/files/:id/match`, write, json, ctx.h(async (req, res) => {
    const p = projectOf(req, res);
    if (!p) return;
    const id = param(res, FileId, req.params.id, 'flow file');
    if (!id) return;
    const b = parse(res, MatchBody, req.body, 'Send { flowOrd, rev }: the Flow Inventory entry (or null for none) and the revision you were looking at.');
    if (!b) return;
    await answer(res, () => setFileMatch(ctx, p.id, actor(req), id, b.flowOrd, b.rev));
  }));

  app.delete(`${base}/files/:id`, write, json, ctx.h(async (req, res) => {
    const p = projectOf(req, res);
    if (!p) return;
    const id = param(res, FileId, req.params.id, 'flow file');
    if (!id) return;
    const b = parse(res, RevBody, req.body, 'Send { rev } with the revision you were looking at.');
    if (!b) return;
    await answer(res, () => removeFlowFile(ctx, p.id, actor(req), id, b.rev));
  }));

  app.put(`${base}/marker`, write, json, ctx.h(async (req, res) => {
    const p = projectOf(req, res);
    if (!p) return;
    const b = parse(res, MarkerBody, req.body, 'Send { marker, rev }. A blank marker goes back to the default, tech-dev.');
    if (!b) return;
    await answer(res, () => setMarker(ctx, p.id, actor(req), b.marker, b.rev));
  }));

  app.put(`${base}/callouts/:id/feature`, write, json, ctx.h(async (req, res) => {
    const p = projectOf(req, res);
    if (!p) return;
    const id = param(res, CalloutId, req.params.id, 'callout');
    if (!id) return;
    const b = parse(res, LinkBody, req.body, 'Send { featureId, rev }: the feature to link (or null to remove the link) and the revision you were looking at.');
    if (!b) return;
    await answer(res, () => linkCallout(ctx, p.id, actor(req), id, b.featureId, b.rev));
  }));

  app.post(`${base}/callouts/:id/feature`, write, json, ctx.h(async (req, res) => {
    const p = projectOf(req, res);
    if (!p) return;
    const id = param(res, CalloutId, req.params.id, 'callout');
    if (!id) return;
    const b = parse(res, NewFeatureBody, req.body, 'Send { rowIds, rev } and, if you want, a name and an anchor for the new feature.');
    if (!b) return;
    await answer(res, () => featureFromCallout(ctx, p.id, actor(req), id, { rowIds: b.rowIds, name: b.name, anchor: b.anchor }, b.rev));
  }));
};
