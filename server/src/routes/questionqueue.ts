// Questions, the open-question queue (shared/questionqueue.ts). Any signed-in role reads it and exports it; an author or
// admin sets the follow-up time, audited. Answering, accepting and re-addressing stay with the routes in core.ts. Rules
// only: no model is called and nothing is sent to anyone.
import express from 'express';
import { z } from 'zod';
import type { Ctx, Register } from '../context.ts';
import { WRITE } from '../context.ts';
import { MAX_FOLLOW_UP_DAYS, MIN_FOLLOW_UP_DAYS, workingDaysText } from '../../../shared/questionqueue.ts';
import { queueCsv } from '../questionqueue/export.ts';
import { buildQueue, isRole } from '../questionqueue/queue.ts';
import { ensureQueueTable, readFollowUp, saveFollowUp } from '../questionqueue/store.ts';
import { ensurePackTable } from '../share/store.ts';

const FollowUpBody = z.object({ days: z.number().int().min(MIN_FOLLOW_UP_DAYS).max(MAX_FOLLOW_UP_DAYS) }).strict();

export const register: Register = (app, ctx: Ctx) => {
  ensureQueueTable(ctx.db);
  ensurePackTable(ctx);
  const any = ctx.requireRole();
  const write = ctx.requireRole(...WRITE);
  const base = '/api/projects/:p/question-queue';

  app.get(base, any, ctx.h((req, res) => {
    const p = ctx.project(req, res);
    if (!p) return;
    res.setHeader('Cache-Control', 'no-store');
    res.json(buildQueue(ctx, p.id));
  }));

  app.put(`${base}/follow-up`, write, express.json(), ctx.h((req, res) => {
    const p = ctx.project(req, res);
    if (!p) return;
    const body = FollowUpBody.safeParse(req.body ?? {});
    if (!body.success) return ctx.fail(res, 'invalid', `Send the follow-up time in whole working days, from ${MIN_FOLLOW_UP_DAYS} to ${MAX_FOLLOW_UP_DAYS}.`);
    const u = ctx.user(req);
    const was = readFollowUp(ctx.db, p.id);
    const now = ctx.repo.transaction(() => {
      const f = saveFollowUp(ctx.db, p.id, body.data.days, u);
      ctx.repo.audit({ userId: u.id, userName: u.displayName, projectId: p.id, action: 'questionqueue.follow-up', target: 'follow-up', detail: `Follow-up time set to ${workingDaysText(f.days)} (was ${was.days}${was.confirmed ? '' : ', a placeholder'}).` });
      return f;
    });
    res.json(now);
  }));

  app.get(`${base}/export.csv`, any, ctx.h((req, res) => {
    const p = ctx.project(req, res);
    if (!p) return;
    const q = buildQueue(ctx, p.id);
    const role = String(req.query.role ?? '').trim();
    const items = role ? q.items.filter((x) => isRole(x, q, role)) : q.items;
    const u = ctx.user(req);
    ctx.repo.audit({ userId: u.id, userName: u.displayName, projectId: p.id, action: 'questionqueue.export', target: 'csv', detail: `Question list exported (${items.length} question${items.length === 1 ? '' : 's'}).` });
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${p.key.replace(/[^\w-]/g, '')}-questions-${q.today}.csv"`);
    res.setHeader('Cache-Control', 'no-store');
    res.send(queueCsv(q, items));
  }));
};

export default register;
