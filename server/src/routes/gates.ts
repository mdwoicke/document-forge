// Plan > Review gates (shared/gates.ts). Any signed-in role reads it and exports it; a reviewer, author or admin decides
// about a flag; an author or admin owns the lead times and which reviews are used. Every change is audited. Rules only:
// no model is called, nothing is sent to Jira and no email is sent.
import express from 'express';
import type { Request, Response } from 'express';
import { z } from 'zod';
import type { Ctx, Register } from '../context.ts';
import { REVIEW, WRITE } from '../context.ts';
import { GATE_TYPE_IDS, leadText, MAX_LEAD_DAYS, type GatesReport, type GateTypeId } from '../../../shared/gates.ts';
import type { Project } from '../../../shared/types.ts';
import { localToday } from '../gates/dates.ts';
import { gatesCsv } from '../gates/export.ts';
import { buildGates, loadGates, typeOf, type GateSource } from '../gates/report.ts';
import { clearDecision, ensureGateTables, gateTypes, saveDecision, saveEnabled, saveLeadTime } from '../gates/store.ts';

const TypeBody = z.object({ leadDays: z.number().int().min(0).max(MAX_LEAD_DAYS).optional(), enabled: z.boolean().optional() }).strict()
  .refine((b) => b.leadDays !== undefined || b.enabled !== undefined);
const FlagBody = z.object({
  itemId: z.string().trim().min(1).max(80), typeId: z.enum(GATE_TYPE_IDS as [GateTypeId, ...GateTypeId[]]),
  action: z.enum(['confirm', 'dismiss', 'add', 'reopen']), reason: z.string().trim().max(500).optional(),
  /** The hash of the text the person was looking at. */
  textHash: z.string().max(64).optional(),
  /** The state the person was looking at. Needed for every action but "add", so nobody overwrites a decision unseen. */
  expectedState: z.enum(['suggested', 'confirmed', 'dismissed']).optional(),
}).strict().refine((b) => b.action === 'add' || b.expectedState !== undefined);
const BulkBody = z.object({
  typeId: z.enum(GATE_TYPE_IDS as [GateTypeId, ...GateTypeId[]]),
  /** What the person saw. Anything new or changed since is left for them to read. */
  seen: z.array(z.object({ itemId: z.string().max(80), textHash: z.string().max(64) }).strict()).max(20000).optional(),
}).strict();

export const register: Register = (app, ctx: Ctx) => {
  ensureGateTables(ctx.db);
  const json = express.json({ limit: '2mb' });
  const any = ctx.requireRole();
  const decide = ctx.requireRole(...REVIEW);
  const write = ctx.requireRole(...WRITE);
  const base = '/api/projects/:p/gates';

  const report = (src: GateSource): GatesReport => buildGates(src, localToday());
  const send = (res: Response, src: GateSource): void => { res.setHeader('Cache-Control', 'no-store'); res.json(report(src)); };
  const audit = (req: Request, p: Project, action: string, target: string, detail: string): void => {
    const u = ctx.user(req);
    ctx.repo.audit({ userId: u.id, userName: u.displayName, projectId: p.id, action, target, detail });
  };

  app.get(base, any, ctx.h((req, res) => {
    const p = ctx.project(req, res);
    if (p) send(res, loadGates(ctx, p.id));
  }));

  app.get(`${base}/export.csv`, any, ctx.h((req, res) => {
    const p = ctx.project(req, res);
    if (!p) return;
    const r = report(loadGates(ctx, p.id));
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${p.key.replace(/[^\w-]/g, '')}-review-gates-${r.today}.csv"`);
    res.setHeader('Cache-Control', 'no-store');
    res.send(gatesCsv(r));
  }));

  app.put(`${base}/types/:id`, write, json, ctx.h((req, res) => {
    const p = ctx.project(req, res);
    if (!p) return;
    const was = typeOf(gateTypes(ctx.db, p.id), String(req.params.id));
    if (!was) return ctx.fail(res, 'not-found', 'There is no such review type.');
    const body = TypeBody.safeParse(req.body ?? {});
    if (!body.success) return ctx.fail(res, 'invalid', `Send a lead time in whole working days from 0 to ${MAX_LEAD_DAYS}, or whether the review is used.`);
    const { leadDays, enabled } = body.data;
    ctx.repo.transaction(() => {
      if (leadDays !== undefined) {
        saveLeadTime(ctx.db, p.id, was.id, leadDays, ctx.user(req).role);
        audit(req, p, 'gates.lead-time', was.id, `${was.name} lead time set to ${leadText({ leadDays, leadConfirmed: true })} (was ${leadText(was)}).`);
      }
      if (enabled !== undefined && enabled !== was.enabled) {
        saveEnabled(ctx.db, p.id, was.id, enabled);
        audit(req, p, 'gates.type', was.id, `${was.name} ${enabled ? 'switched on' : 'switched off'} for this project.`);
      }
    });
    send(res, loadGates(ctx, p.id));
  }));

  app.post(`${base}/flags/bulk-confirm`, decide, json, ctx.h((req, res) => {
    const p = ctx.project(req, res);
    if (!p) return;
    const body = BulkBody.safeParse(req.body ?? {});
    if (!body.success) return ctx.fail(res, 'invalid', 'Send { "typeId": "security" } to confirm every suggestion of one review type.');
    const src = loadGates(ctx, p.id);
    const r = report(src);
    const t = typeOf(r.types, body.data.typeId)!;
    if (!t.enabled) return ctx.fail(res, 'conflict', `${t.name} is switched off for this project.`);
    const seen = body.data.seen && new Map(body.data.seen.map((x) => [x.itemId, x.textHash]));
    // a row whose text changed after a decision is read one by one, never swept up
    const todo = r.rows.filter((x) => x.typeId === t.id && x.state === 'suggested' && !x.changed && (!seen || seen.get(x.itemId) === x.textHash));
    if (!todo.length) return ctx.fail(res, 'conflict', `There is nothing to confirm in one go for the ${t.name.toLowerCase()}. The page has been refreshed.`);
    ctx.repo.transaction(() => {
      for (const x of todo) saveDecision(ctx.db, p.id, { itemId: x.itemId, typeId: t.id, state: 'confirmed', origin: x.origin, textHash: x.textHash }, ctx.user(req));
      audit(req, p, 'gates.bulk-confirm', t.id, `${t.name}: ${todo.length} suggestion${todo.length === 1 ? '' : 's'} confirmed in one go.`);
    });
    send(res, src);
  }));

  app.post(`${base}/flags`, decide, json, ctx.h((req, res) => {
    const p = ctx.project(req, res);
    if (!p) return;
    const body = FlagBody.safeParse(req.body ?? {});
    if (!body.success) return ctx.fail(res, 'invalid', 'Send an item, a review type, an action (confirm, dismiss, add or reopen) and, except for add, the state you were looking at as expectedState. A reason is at most 500 characters.');
    const { itemId, typeId, action, reason, textHash, expectedState } = body.data;
    const src = loadGates(ctx, p.id);
    const r = report(src);
    const t = typeOf(r.types, typeId)!;
    if (!t.enabled) return ctx.fail(res, 'conflict', `${t.name} is switched off for this project.`);
    const row = r.rows.find((x) => x.typeId === typeId && x.itemId === itemId);
    const user = ctx.user(req);
    const name = t.name.toLowerCase();

    if (action === 'add') {
      if (!reason) return ctx.fail(res, 'invalid', 'Say why this review is needed.');
      if (!r.items.some((x) => x.id === itemId)) {
        return ctx.fail(res, 'not-found', `${itemId} is not a story, or a requirement with no story yet, in this project. When a requirement has stories, add the review to the story.`);
      }
      if (row) return ctx.fail(res, 'conflict', `${itemId} already has a ${name} on this page (${row.state}). Decide it there.`);
      const hash = src.hashes.get(itemId)!;
      ctx.repo.transaction(() => {
        saveDecision(ctx.db, p.id, { itemId, typeId, state: 'confirmed', origin: 'person', reason, textHash: hash }, user);
        audit(req, p, 'gates.flag-add', itemId, `${t.name} added by hand: ${reason}`);
      });
      return send(res, src);
    }

    if (!row) return ctx.fail(res, 'not-found', `There is no ${name} on ${itemId} to decide. Use "Add a review" if it needs one.`);
    if (textHash && textHash !== row.textHash) return ctx.fail(res, 'conflict', `The text of ${itemId} changed after you opened this page. The page has been refreshed: read the new text first.`);
    if (expectedState !== row.state) {
      const now = row.state === 'suggested' ? 'put back to suggested' : `${row.state} by ${row.decidedRole === 'author' || row.decidedRole === 'admin' ? 'an' : 'a'} ${row.decidedRole}`;
      return ctx.fail(res, 'conflict', `The ${name} for ${itemId} was ${now} after you opened this page. Nothing was changed. The page has been refreshed.`);
    }
    // asked for what it already is: who decided, when and why stay as they were, and nothing is audited
    if ((action === 'confirm' && row.state === 'confirmed') || (action === 'dismiss' && row.state === 'dismissed')) return send(res, src);
    if (action === 'dismiss' && !reason) return ctx.fail(res, 'invalid', 'Give a short reason for dismissing it.');
    if (action === 'reopen' && row.state === 'suggested') return ctx.fail(res, 'conflict', `${itemId} is already waiting for a decision.`);
    ctx.repo.transaction(() => {
      if (action === 'reopen') clearDecision(ctx.db, p.id, itemId, typeId);
      else saveDecision(ctx.db, p.id, { itemId, typeId, state: action === 'confirm' ? 'confirmed' : 'dismissed', origin: row.origin, textHash: row.textHash, ...(reason ? { reason } : {}) }, user);
      audit(req, p, `gates.flag-${action}`, itemId, `${t.name} ${action === 'confirm' ? 'confirmed' : action === 'dismiss' ? 'dismissed' : `reopened (it was ${row.state})`}${reason ? `: ${reason}` : ''}.`);
    });
    send(res, src);
  }));
};

export default register;
