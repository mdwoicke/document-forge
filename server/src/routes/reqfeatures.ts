// Register > Features (design 5.3): the feature register of a register project. Any signed-in role reads; an author or
// admin changes features; a reviewer, author or admin records the sign-off state a person set on the form (sign-off
// itself happens on the form, not here). Every change is one transaction, raises the register's revision and is audited
// with ids, counts and lengths only (server/src/reqregister/features.ts). Rules only: no model, nothing sent to Jira.
//
// Revisions: PATCH needs the feature's own `rev` (409 when it moved on); the other writes on one feature take it when
// sent. Proposals are matched by their key, which changes whenever their rule, anchor or rows do.
import express from 'express';
import type { Request, Response } from 'express';
import { z } from 'zod';
import type { Ctx, Register } from '../context.ts';
import { REVIEW, WRITE } from '../context.ts';
import type { Project } from '../../../shared/types.ts';
import { MAX_FEATURE_NAME, MAX_OWNER, MAX_WAVE, type FeatureWriteResult } from '../../../shared/reqregister-group.ts';
import { SIGNOFF_LABEL, SIGNOFF_STATES, SIZES, type RegisterFeature } from '../../../shared/reqregister.ts';
import { ensureRegisterTables } from '../reqregister/store.ts';
import {
  FeatureError, changeRows, confirmProposals, createFeature, deleteFeature, featuresPage, mergeFeatures, patchFeature, setSignoff,
  splitFeature, type FeatureActor,
} from '../reqregister/features.ts';

const RowId = z.string().regex(/^R-\d{4,}$/);
const FeatureId = z.string().regex(/^F-\d+(\.\d+)*-\d{2,}$/).max(80);
const Rev = z.number().int().min(0);
const Name = z.string().max(MAX_FEATURE_NAME * 2);
const Key = z.string().min(1).max(80);

const CreateBody = z.object({ name: Name, anchor: z.string().regex(/^\d+(\.\d+)*$/).max(40).optional(), rowIds: z.array(RowId).min(1).max(20000), fromProposal: Key.optional() }).strict();
const ConfirmAllBody = z.object({ keys: z.array(Key).min(1).max(5000), names: z.record(Key, Name).optional() }).strict();
const PatchBody = z.object({
  name: Name.optional(), size: z.string().max(4).optional(), wave: z.number().int().nullable().optional(),
  ownerRole: z.string().max(MAX_OWNER * 2).optional(), rev: Rev,
}).strict();
const RowsBody = z.object({ add: z.array(RowId).max(20000).default([]), remove: z.array(RowId).max(20000).default([]), rev: Rev.optional() }).strict();
const MergeBody = z.object({ into: FeatureId, from: z.array(FeatureId).min(1).max(500), rev: Rev.optional() }).strict();
const SplitBody = z.object({ rowIds: z.array(RowId).min(1).max(20000), name: Name, rev: Rev.optional() }).strict();
const SignoffBody = z.object({ state: z.string().max(40), rev: Rev.optional() }).strict();
const DeleteBody = z.object({ rev: Rev.optional() }).strict();

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

export const register: Register = (app, ctx: Ctx) => {
  ensureRegisterTables(ctx.db);
  const json = express.json({ limit: '2mb' });
  const any = ctx.requireRole();
  const write = ctx.requireRole(...WRITE);
  const review = ctx.requireRole(...REVIEW);
  const base = '/api/projects/:p/register/features';
  const noStore = (res: Response) => res.setHeader('Cache-Control', 'no-store');
  const actor = (req: Request): FeatureActor => { const u = ctx.user(req); return { userId: u.id, userName: u.displayName, role: u.role }; };

  /** Runs a write and answers with what changed, or with the plain reason it was refused. */
  const run = (res: Response, fn: () => { feature: RegisterFeature | null; message: string; rev: number; confirmed?: string[]; skipped?: number }) => {
    try {
      const out: FeatureWriteResult = fn();
      noStore(res);
      res.json(out);
    } catch (e) {
      if (e instanceof FeatureError) return ctx.fail(res, e.code, e.message);
      throw e;
    }
  };
  const parse = <T>(res: Response, schema: z.ZodType<T>, body: unknown, help: string): T | undefined => {
    const r = schema.safeParse(body ?? {});
    if (!r.success) { ctx.fail(res, 'invalid', help); return undefined; }
    return r.data;
  };
  const projectOf = (req: Request, res: Response): Project | undefined => ctx.project(req, res) ?? undefined;

  // ------------------------------------------------------------------ read

  app.get(base, any, ctx.h((req, res) => {
    const p = projectOf(req, res);
    if (!p) return;
    noStore(res);
    res.json(featuresPage(ctx.db, p.id));
  }));

  // ------------------------------------------------------------------ writes (author or admin)

  app.post(base, write, json, ctx.h((req, res) => {
    const p = projectOf(req, res);
    if (!p) return;
    const b = parse(res, CreateBody, req.body, 'Send { name, rowIds } and, if you want, an anchor and the key of the proposal you saw.');
    if (!b) return;
    run(res, () => {
      const r = createFeature(ctx, p.id, actor(req), b);
      return { feature: r.value, rev: r.rev, message: `Feature ${r.value.id} made with ${plural(r.value.rowIds.length, 'row')}.` };
    });
  }));

  app.post(`${base}/confirm-all`, write, json, ctx.h((req, res) => {
    const p = projectOf(req, res);
    if (!p) return;
    const b = parse(res, ConfirmAllBody, req.body, 'Send { keys } with the keys of the proposals you saw.');
    if (!b) return;
    run(res, () => {
      const r = confirmProposals(ctx, p.id, actor(req), b.keys, b.names ?? {});
      const { confirmed, skipped } = r.value;
      return {
        feature: null, rev: r.rev, confirmed, skipped,
        message: `${plural(confirmed.length, 'feature')} made.${skipped ? ` ${plural(skipped, 'proposal was', 'proposals were')} left out because ${skipped === 1 ? 'it' : 'they'} changed or shared rows with one confirmed first.` : ''}`,
      };
    });
  }));

  app.patch(`${base}/:id`, write, json, ctx.h((req, res) => {
    const p = projectOf(req, res);
    if (!p) return;
    const b = parse(res, PatchBody, req.body, `Send { rev } with any of name, size (${SIZES.filter(Boolean).join(', ')} or blank), wave (a whole number or null) and ownerRole.`);
    if (!b) return;
    if (b.wave !== undefined && b.wave !== null && (b.wave < 0 || b.wave > MAX_WAVE)) return ctx.fail(res, 'invalid', `The wave is a whole number from 0 to ${MAX_WAVE}, or empty.`);
    const { rev, ...input } = b;
    run(res, () => {
      const r = patchFeature(ctx, p.id, actor(req), String(req.params.id), input, rev);
      return { feature: r.value, rev: r.rev, message: `Feature ${r.value.id} saved.` };
    });
  }));

  app.post(`${base}/merge`, write, json, ctx.h((req, res) => {
    const p = projectOf(req, res);
    if (!p) return;
    const b = parse(res, MergeBody, req.body, 'Send { into, from } with the feature to keep and the features to merge into it.');
    if (!b) return;
    run(res, () => {
      const r = mergeFeatures(ctx, p.id, actor(req), b.into, b.from, b.rev);
      return { feature: r.value, rev: r.rev, message: `Merged into ${r.value.id}, which now has ${plural(r.value.rowIds.length, 'row')}.` };
    });
  }));

  app.post(`${base}/:id/rows`, write, json, ctx.h((req, res) => {
    const p = projectOf(req, res);
    if (!p) return;
    const b = parse(res, RowsBody, req.body, 'Send { add, remove } with row ids.');
    if (!b) return;
    run(res, () => {
      const r = changeRows(ctx, p.id, actor(req), String(req.params.id), b.add, b.remove, b.rev);
      const said = [b.add.length ? `${plural(b.add.length, 'row')} added` : '', b.remove.length ? `${plural(b.remove.length, 'row')} removed` : ''].filter(Boolean).join(' and ');
      return { feature: r.value, rev: r.rev, message: `${said[0].toUpperCase()}${said.slice(1)}. ${r.value.id} has ${plural(r.value.rowIds.length, 'row')}.` };
    });
  }));

  app.post(`${base}/:id/split`, write, json, ctx.h((req, res) => {
    const p = projectOf(req, res);
    if (!p) return;
    const b = parse(res, SplitBody, req.body, 'Send { rowIds, name } with the rows that go to the new feature and its name.');
    if (!b) return;
    const from = String(req.params.id);
    run(res, () => {
      const r = splitFeature(ctx, p.id, actor(req), from, b.rowIds, b.name, b.rev);
      return { feature: r.value, rev: r.rev, message: `Feature ${r.value.id} made from ${plural(r.value.rowIds.length, 'row')} of ${from}.` };
    });
  }));

  app.delete(`${base}/:id`, write, json, ctx.h((req, res) => {
    const p = projectOf(req, res);
    if (!p) return;
    const b = parse(res, DeleteBody, req.body, 'Send nothing, or { rev }.');
    if (!b) return;
    const id = String(req.params.id);
    run(res, () => {
      const r = deleteFeature(ctx, p.id, actor(req), id, b.rev);
      return { feature: null, rev: r.rev, message: `Feature ${id} deleted. Its rows are not in a feature now, and the id ${id} is not used again.` };
    });
  }));

  // ------------------------------------------------------------------ sign-off state (reviewer, author or admin)

  app.put(`${base}/:id/signoff`, review, json, ctx.h((req, res) => {
    const p = projectOf(req, res);
    if (!p) return;
    const b = parse(res, SignoffBody, req.body, `Send { state } with one of ${SIGNOFF_STATES.join(', ')}.`);
    if (!b) return;
    run(res, () => {
      const r = setSignoff(ctx, p.id, actor(req), String(req.params.id), b.state, b.rev);
      return { feature: r.value, rev: r.rev, message: `Sign-off state of ${r.value.id} recorded as ${SIGNOFF_LABEL[r.value.signoff]}.` };
    });
  }));
};

export default register;
