// Change from any document (shared/docchange.ts): bring in meeting notes, a transcript, an FRD or requirements sheet, a
// companion guide, a file layout, a current-state flow or a spec template on the Change screen, and follow the same
// steps every time, ending in new document versions with deltas. Reading is open to any signed-in role; making and
// closing a change are for an author or an admin. Opening or listing changes never changes anything.
import express from 'express';
import { z } from 'zod';
import type { Ctx, Register } from '../context.ts';
import { WRITE } from '../context.ts';
import { IntakeError, decodeName, ingestDocument, runMulter } from './intake.ts';
import { refuseModel } from '../reqregister/mode.ts';
import { auditDetail, createChange } from '../changes/create.ts';
import { presentChange, presentSummaries } from '../changes/plan.ts';
import { closeChange, ensureChangeTable, getChange, listChanges } from '../changes/store.ts';

const CreateBody = z.object({ docId: z.string().trim().min(1).max(80), version: z.number().int().positive().optional() }).strict();
const CloseBody = z.object({ reason: z.string().max(500).optional() }).strict();

export const register: Register = (app, ctx: Ctx) => {
  ensureChangeTable(ctx.db);
  const json = express.json({ limit: '16kb' });
  const any = ctx.requireRole();
  const write = ctx.requireRole(...WRITE);
  const base = '/api/projects/:p/changes';

  // bring in a file: the normal intake upload (type detection, scrub profile 2, names removed), then the change
  app.post(`${base}/upload`, write, ctx.h(async (req, res) => {
    const p = ctx.project(req, res);
    if (!p) return;
    // a change may read a meeting with the model: a register project has no model step
    if (refuseModel(ctx, req, res, p.id, 'change upload')) return;
    const multerError = await runMulter(req, res);
    if (multerError) return ctx.fail(res, 'invalid', multerError);
    const file = req.file;
    if (!file) return ctx.fail(res, 'invalid', 'Attach a file in the form field named "file".');
    const body = (req.body ?? {}) as Record<string, string | undefined>;
    const u = ctx.user(req);
    let out;
    try {
      out = await ingestDocument(ctx, p, { buffer: file.buffer, fileName: decodeName(file.originalname || 'upload'), docType: body.type || undefined, docId: body.versionOf || undefined }, u);
    } catch (e) {
      if (e instanceof IntakeError) return ctx.fail(res, e.code, e.message);
      throw e;
    }
    const { record } = await createChange(ctx, p, out.doc, out.version.version, u, { rippleId: out.rippleId });
    ctx.repo.audit({ userId: u.id, userName: u.displayName, projectId: p.id, action: 'change.upload', target: record.id, detail: auditDetail(record, out.doc.docType) });
    res.status(201).json(presentChange(ctx, p, record));
  }));

  // a document already uploaded
  app.post(base, write, json, ctx.h(async (req, res) => {
    const p = ctx.project(req, res);
    if (!p) return;
    if (refuseModel(ctx, req, res, p.id, 'change')) return;
    const body = CreateBody.safeParse(req.body ?? {});
    if (!body.success) return ctx.fail(res, 'invalid', 'Send { "docId": "<document id>" }, with "version" to pick an earlier version.');
    const doc = ctx.repo.getDoc(p.id, body.data.docId);
    if (!doc) return ctx.fail(res, 'not-found', 'This document is not in the project.');
    const version = body.data.version ?? doc.currentVersion;
    if (!ctx.repo.getDocVersion(doc.id, version)) return ctx.fail(res, 'not-found', `Version ${version} of this document does not exist.`);
    const u = ctx.user(req);
    const { record, created } = await createChange(ctx, p, doc, version, u);
    if (created) ctx.repo.audit({ userId: u.id, userName: u.displayName, projectId: p.id, action: 'change.create', target: record.id, detail: auditDetail(record, doc.docType) });
    res.status(created ? 201 : 200).json(presentChange(ctx, p, record));
  }));

  app.get(base, any, ctx.h((req, res) => {
    const p = ctx.project(req, res);
    if (!p) return;
    res.setHeader('Cache-Control', 'no-store');
    res.json(presentSummaries(ctx, p, listChanges(ctx.db, p.id)));
  }));

  app.get(`${base}/:id`, any, ctx.h((req, res) => {
    const p = ctx.project(req, res);
    if (!p) return;
    const c = getChange(ctx.db, p.id, String(req.params.id));
    if (!c) return ctx.fail(res, 'not-found', 'There is no such change in this project.');
    res.setHeader('Cache-Control', 'no-store');
    res.json(presentChange(ctx, p, c));
  }));

  // close: "done" when every step is finished, otherwise "dismissed"
  app.post(`${base}/:id/close`, write, json, ctx.h((req, res) => {
    const p = ctx.project(req, res);
    if (!p) return;
    const body = CloseBody.safeParse(req.body ?? {});
    if (!body.success) return ctx.fail(res, 'invalid', 'Send { } or { "reason": "why" }.');
    const c = getChange(ctx.db, p.id, String(req.params.id));
    if (!c) return ctx.fail(res, 'not-found', 'There is no such change in this project.');
    if (c.closedAt) return ctx.fail(res, 'conflict', `This change was already closed as ${c.closedAs ?? 'done'}.`);
    const now = presentChange(ctx, p, c);
    const as = now.steps.every((s) => s.state === 'done' || s.state === 'skipped') ? 'done' : 'dismissed';
    closeChange(ctx.db, p.id, c.id, as, body.data.reason?.trim() || undefined, new Date().toISOString());
    const u = ctx.user(req);
    // the reason a person typed stays on the change; the audit says only how it was closed
    ctx.repo.audit({ userId: u.id, userName: u.displayName, projectId: p.id, action: 'change.close', target: c.id, detail: `Closed as ${as} with ${now.steps.filter((s) => s.state === 'done').length} of ${now.steps.length} steps done.` });
    res.json(presentChange(ctx, p, getChange(ctx.db, p.id, c.id)!));
  }));
};

export default register;
