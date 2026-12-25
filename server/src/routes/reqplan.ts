// Register > Plan (design 13.2, updates 8 and 9): Dev-only sizing, capacity per sprint up to a target date, priority
// waves and day one. Any signed-in role reads; an author or admin saves. One read serves everything the tab shows,
// including the sprints with their working days and named days off, so the browser works out the plan and the three
// what-ifs (add a developer, move the date, defer features not needed on day one) without another call. Nothing is
// saved until a person confirms. Rules only: no model, nothing sent to Jira.
//
// Revisions: settings, point ranges and capability waves take the register's `rev`; a feature's wave and day one take
// the feature's own `rev`, the same the Features tab uses for its wave. A stale one gives 409 and changes nothing.
import express from 'express';
import type { Request, Response } from 'express';
import { z } from 'zod';
import type { Ctx, Register } from '../context.ts';
import { WRITE } from '../context.ts';
import type { Project } from '../../../shared/types.ts';
import type { PlanWriteResult } from '../../../shared/reqregister-plan.ts';
import { ensureRegisterTables } from '../reqregister/store.ts';
import { PlanError, planPage, saveCapacity, saveFeaturePlan, saveSizing, saveWaves, type PlanActor } from '../reqregister/plan-store.ts';

const Rev = z.number().int().min(0);
const Num = z.number().finite();
const Iso = z.string().max(10);
const Range = z.object({ low: Num, high: Num }).strict();

const SettingsBody = z.object({
  firstSprintStart: Iso.optional(), sprintWeeks: Num.optional(), targetDate: Iso.optional(), developers: Num.optional(),
  pointsPerDeveloper: Num.optional(), deferNotDayOne: z.boolean().optional(), rev: Rev,
}).strict();
const SizingBody = z.object({
  sizing: z.object({ XS: Range.optional(), S: Range.optional(), M: Range.optional(), L: Range.optional(), XL: Range.optional() }).strict(), rev: Rev,
}).strict();
const WavesBody = z.object({
  waves: z.array(z.object({ number: z.string().regex(/^\d+(\.\d+)*$/).max(40), wave: Num.nullable() }).strict()).min(1).max(500), rev: Rev,
}).strict();
const FeatureBody = z.object({ wave: Num.nullable().optional(), dayOne: z.boolean().nullable().optional(), rev: Rev }).strict();

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

export const register: Register = (app, ctx: Ctx) => {
  ensureRegisterTables(ctx.db);
  const json = express.json({ limit: '256kb' });
  const any = ctx.requireRole();
  const write = ctx.requireRole(...WRITE);
  const base = '/api/projects/:p/register/plan';
  const noStore = (res: Response) => res.setHeader('Cache-Control', 'no-store');
  const actor = (req: Request): PlanActor => { const u = ctx.user(req); return { userId: u.id, userName: u.displayName, role: u.role }; };
  const projectOf = (req: Request, res: Response): Project | undefined => ctx.project(req, res) ?? undefined;
  const parse = <T>(res: Response, schema: z.ZodType<T>, body: unknown, help: string): T | undefined => {
    const r = schema.safeParse(body ?? {});
    if (!r.success) { ctx.fail(res, 'invalid', help); return undefined; }
    return r.data;
  };
  const run = (res: Response, fn: () => PlanWriteResult) => {
    try { const out = fn(); noStore(res); res.json(out); }
    catch (e) { if (e instanceof PlanError) return ctx.fail(res, e.code, e.message); throw e; }
  };

  app.get(base, any, ctx.h((req, res) => {
    const p = projectOf(req, res);
    if (!p) return;
    noStore(res);
    res.json(planPage(ctx.db, p.id));
  }));

  app.put(`${base}/settings`, write, json, ctx.h((req, res) => {
    const p = projectOf(req, res);
    if (!p) return;
    const b = parse(res, SettingsBody, req.body, 'Send { rev } with any of firstSprintStart and targetDate (YYYY-MM-DD), sprintWeeks, developers, pointsPerDeveloper (numbers) and deferNotDayOne (true or false).');
    if (!b) return;
    const { rev, ...patch } = b;
    run(res, () => {
      const r = saveCapacity(ctx, p.id, actor(req), patch, rev);
      return { rev: r.rev, message: r.changed ? `Saved: ${r.fields.join(', ')}.` : 'Nothing changed: those numbers were saved already.' };
    });
  }));

  app.put(`${base}/sizing`, write, json, ctx.h((req, res) => {
    const p = projectOf(req, res);
    if (!p) return;
    const b = parse(res, SizingBody, req.body, 'Send { sizing, rev } where sizing gives { low, high } points for any of XS, S, M, L, XL.');
    if (!b) return;
    run(res, () => {
      const r = saveSizing(ctx, p.id, actor(req), b.sizing, b.rev);
      return { rev: r.rev, message: r.changed ? `Point ranges saved for ${r.sizes.join(', ')}.` : 'Nothing changed: those point ranges were saved already.' };
    });
  }));

  app.put(`${base}/waves`, write, json, ctx.h((req, res) => {
    const p = projectOf(req, res);
    if (!p) return;
    const b = parse(res, WavesBody, req.body, 'Send { waves, rev } where waves lists { number, wave } for level 1 and level 2 capabilities (wave null goes back to the starting wave).');
    if (!b) return;
    run(res, () => {
      const r = saveWaves(ctx, p.id, actor(req), b.waves, b.rev);
      return { rev: r.rev, message: r.changed ? `Waves saved for ${plural(r.count, 'capability', 'capabilities')}.` : 'Nothing changed: those waves were saved already.' };
    });
  }));

  app.put(`${base}/features/:id`, write, json, ctx.h((req, res) => {
    const p = projectOf(req, res);
    if (!p) return;
    const b = parse(res, FeatureBody, req.body, "Send { rev } (the feature's own revision) with wave (a whole number or null) and or dayOne (true, false or null).");
    if (!b) return;
    const id = String(req.params.id);
    run(res, () => {
      const r = saveFeaturePlan(ctx, p.id, actor(req), id, { wave: b.wave, dayOne: b.dayOne }, b.rev);
      return { rev: r.rev, featureRev: r.featureRev, message: r.changed ? `Feature ${id} saved.` : `Nothing changed on ${id}.` };
    });
  }));
};

export default register;
