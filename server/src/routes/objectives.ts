// The business-objective delivery report (shared/objectives.ts): objectives found in the BRD or FRD, the requirements
// tied to each, and how much is built, tested and accepted. Reading is open to any signed-in role; an author or an
// admin decides what is an objective; a reviewer too may decide links and read build status from Jira. Nothing is
// written to Jira and no model is called.
import express from 'express';
import type { Response } from 'express';
import { z } from 'zod';
import type { Ctx, Register } from '../context.ts';
import type { JiraReadResult } from '../../../shared/objectives.ts';
import { REVIEW, WRITE } from '../context.ts';
import { loadGraph } from '../docs/graph.ts';
import { JiraError, type ClientOverrides } from '../jira/client.ts';
import { addObjective, bulkConfirm, decideLink, decideObjective, ObjectiveError } from '../objectives/decide.ts';
import { exportObjectives } from '../objectives/export.ts';
import { readBuildStatus } from '../objectives/jira-status.ts';
import { buildReport } from '../objectives/report.ts';
import { ensureObjectiveTables } from '../objectives/store.ts';
import { buildLinks } from '../tracelinks/links.ts';

const reason = z.string().max(500).optional();
const AddBody = z.object({ text: z.string().trim().min(1).max(1000), measure: z.string().max(1000).optional(), sourceRef: z.string().max(20).optional() }).strict();
const DecideBody = z.object({ action: z.enum(['confirm', 'dismiss', 'reopen']), reason }).strict();
const LinkBody = z.object({ reqId: z.string().trim().min(1).max(40), action: z.enum(['confirm', 'dismiss', 'add', 'remove']), reason }).strict();
const BulkBody = z.object({ reqIds: z.array(z.string().min(1).max(40)).max(500).optional() }).strict();

/** Test hook: lets tests answer for Jira without touching the request path. */
export const objectivesJira: ClientOverrides = {};

export const register: Register = (app, ctx: Ctx) => {
  ensureObjectiveTables(ctx.db);
  const json = express.json({ limit: '64kb' });
  const any = ctx.requireRole();
  const write = ctx.requireRole(...WRITE);
  const review = ctx.requireRole(...REVIEW);
  const base = '/api/projects/:p/objectives';

  const fail = (res: Response, e: unknown): void => {
    if (e instanceof ObjectiveError) return ctx.fail(res, e.code, e.message);
    throw e;
  };

  app.get(base, any, ctx.h((req, res) => {
    const p = ctx.project(req, res);
    if (!p) return;
    res.setHeader('Cache-Control', 'no-store');
    res.json(buildReport(ctx, p.id));
  }));

  app.get(`${base}/export`, any, ctx.h(async (req, res) => {
    const p = ctx.project(req, res);
    if (!p) return;
    const format = String(req.query.format ?? 'docx');
    if (format !== 'docx' && format !== 'pdf' && format !== 'xlsx') return ctx.fail(res, 'invalid', 'The format must be docx, pdf or xlsx.');
    const g = loadGraph(ctx, p.id);
    const report = buildReport(ctx, p.id, buildLinks(ctx, p.id, g));
    const out = await exportObjectives(report, g, p, format);
    const u = ctx.user(req);
    ctx.repo.audit({ userId: u.id, userName: u.displayName, projectId: p.id, action: 'objectives.export', target: format, detail: `Objective delivery report with ${report.totals.confirmed} confirmed objectives.` });
    res.setHeader('Content-Type', out.mime);
    res.setHeader('Content-Disposition', `attachment; filename="${out.fileName.replace(/[^A-Za-z0-9._-]/g, '_')}"`);
    res.send(out.buffer);
  }));

  app.post(base, write, json, ctx.h((req, res) => {
    const p = ctx.project(req, res);
    if (!p) return;
    const body = AddBody.safeParse(req.body ?? {});
    if (!body.success) return ctx.fail(res, 'invalid', 'Write the objective (up to 1000 characters). A measure and an id such as OBJ-6 are optional.');
    try { addObjective(ctx, p.id, ctx.user(req), body.data); res.status(201).json(buildReport(ctx, p.id)); } catch (e) { fail(res, e); }
  }));

  // before /:key, so "jira-status" is never taken for an objective
  app.post(`${base}/jira-status/read`, review, ctx.h(async (req, res) => {
    const p = ctx.project(req, res);
    if (!p) return;
    const u = ctx.user(req);
    const audit = (detail: string) => ctx.repo.audit({ userId: u.id, userName: u.displayName, projectId: p.id, action: 'objectives.jira-read', target: p.key, detail });
    try {
      const out = await readBuildStatus(ctx, p.id, objectivesJira);
      audit(`Read build status: ${out.withStatus} of ${out.asked} linked stories with a status, ${out.done} done.`);
      const answer: JiraReadResult = { message: out.message, report: buildReport(ctx, p.id) };
      res.json(answer);
    } catch (e) {
      if (!(e instanceof JiraError)) throw e;
      audit(`Failed: ${e.message}`);
      const kept = buildReport(ctx, p.id).jira.at ? 'The figures still show what was read last time.' : '"Built" stays "No data".';
      ctx.fail(res, e.code === 'jira-unreachable' ? 'jira-unreachable' : 'invalid', `${e.message} ${kept}`);
    }
  }));

  app.post(`${base}/:key/decide`, write, json, ctx.h((req, res) => {
    const p = ctx.project(req, res);
    if (!p) return;
    const body = DecideBody.safeParse(req.body ?? {});
    if (!body.success) return ctx.fail(res, 'invalid', 'Send { "action": "confirm" | "dismiss" | "reopen" }, with a "reason" if there is one.');
    try { decideObjective(ctx, p.id, ctx.user(req), String(req.params.key), body.data); res.json(buildReport(ctx, p.id)); } catch (e) { fail(res, e); }
  }));

  app.post(`${base}/:key/links`, review, json, ctx.h((req, res) => {
    const p = ctx.project(req, res);
    if (!p) return;
    const body = LinkBody.safeParse(req.body ?? {});
    if (!body.success) return ctx.fail(res, 'invalid', 'Send { "reqId": "REQ-001", "action": "confirm" | "dismiss" | "add" | "remove" }, with a "reason" if there is one.');
    try { decideLink(ctx, p.id, ctx.user(req), String(req.params.key), body.data); res.json(buildReport(ctx, p.id)); } catch (e) { fail(res, e); }
  }));

  app.post(`${base}/:key/links/bulk-confirm`, review, json, ctx.h((req, res) => {
    const p = ctx.project(req, res);
    if (!p) return;
    const body = BulkBody.safeParse(req.body ?? {});
    if (!body.success) return ctx.fail(res, 'invalid', 'Send { } to confirm every strong match, or { "reqIds": [...] } to confirm those only.');
    try { bulkConfirm(ctx, p.id, ctx.user(req), String(req.params.key), body.data.reqIds); res.json(buildReport(ctx, p.id)); } catch (e) { fail(res, e); }
  }));
};

export default register;
