// Lasso anything (shared/lasso.ts): answers about a loop drawn on a screen, and the pins that keep them. Any signed-in
// role may ask and pin; nothing here changes the project's items. Only the person who made a pin, or an admin, removes it.
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { Ctx, Register } from '../context.ts';
import { LASSO_ACTIONS, LASSO_ID, LASSO_MAX_IDS, LASSO_MAX_NOTE, LASSO_MAX_PINS, LASSO_MAX_TEXT, TEXT_ONLY, type LassoPin, type LassoPins, type LassoRoles } from '../../../shared/lasso.ts';
import { loadGraph } from '../docs/graph.ts';
import { answerLasso, lassoRoles } from '../lasso/answers.ts';
import { ensureLassoTable, lassoStore, type PinRow } from '../lasso/store.ts';

const Ids = z.array(z.string().regex(LASSO_ID)).max(LASSO_MAX_IDS);
const Text = z.string().trim().max(LASSO_MAX_TEXT).optional();
const Action = z.enum(LASSO_ACTIONS as [string, ...string[]]).transform((a) => a as (typeof LASSO_ACTIONS)[number]);
const AskBody = z.object({ action: Action, ids: Ids, text: Text, screen: z.string().max(40).optional() }).strict();
const PinBody = z.object({
  action: Action.optional(), ids: Ids, text: Text,
  // a place inside this project only: never a scheme, a host or another project's address
  path: z.string().max(400).regex(/^[a-z][a-z0-9-]*(?:\/[A-Za-z0-9_.-]+)*(?:\?[^\s#<>"]*)?$/),
  tab: z.string().regex(/^[A-Za-z][\w-]{0,60}$/).optional(),
  note: z.string().trim().max(LASSO_MAX_NOTE).optional(), forRole: z.string().trim().max(120).optional(),
}).strict();
const LIMIT = `A loop holds at most ${LASSO_MAX_IDS} items and ${LASSO_MAX_TEXT} characters, and a note at most ${LASSO_MAX_NOTE} characters.`;

export const register: Register = (app, ctx: Ctx) => {
  ensureLassoTable(ctx.db);
  const any = ctx.requireRole();
  const base = '/api/projects/:p/lasso';

  app.post(`${base}/answer`, any, ctx.h((req, res) => {
    const p = ctx.project(req, res); if (!p) return;
    const b = AskBody.safeParse(req.body ?? {});
    if (!b.success) return ctx.fail(res, 'invalid', `This selection could not be read. ${LIMIT}`);
    if (!b.data.ids.length) return ctx.fail(res, 'invalid', TEXT_ONLY);
    res.json(answerLasso(ctx, p.id, b.data.action, b.data.ids));
  }));

  app.get(`${base}/roles`, any, ctx.h((req, res) => {
    const p = ctx.project(req, res); if (!p) return;
    res.json({ roles: lassoRoles(loadGraph(ctx, p.id)) } satisfies LassoRoles);
  }));

  const shown = (r: PinRow, u: { id: string; role: string }): LassoPin => {
    const { userId, userRole, ...pin } = r;
    return { ...pin, byRole: userRole, mine: userId === u.id, canRemove: userId === u.id || u.role === 'admin' };
  };
  app.get(`${base}/pins`, any, ctx.h((req, res) => {
    const p = ctx.project(req, res); if (!p) return;
    res.setHeader('Cache-Control', 'no-store');
    const u = ctx.user(req);
    res.json({ pins: lassoStore(ctx.db, p.id).list().map((r) => shown(r, u)) } satisfies LassoPins);
  }));

  app.post(`${base}/pins`, any, ctx.h((req, res) => {
    const p = ctx.project(req, res); if (!p) return;
    const b = PinBody.safeParse(req.body ?? {});
    if (!b.success) return ctx.fail(res, 'invalid', `This pin could not be saved. ${LIMIT}`);
    const { action, ids, text, path, tab, note, forRole } = b.data;
    if (!ids.length && !text) return ctx.fail(res, 'invalid', 'Loop around something first, then pin it.');
    if (action && !ids.length) return ctx.fail(res, 'invalid', TEXT_ONLY);
    let role: string | undefined;
    if (forRole) {
      role = lassoRoles(loadGraph(ctx, p.id)).find((r) => r === forRole);
      if (!role) return ctx.fail(res, 'invalid', 'Choose one of the roles this project names.');
    }
    const store = lassoStore(ctx.db, p.id);
    if (store.count() >= LASSO_MAX_PINS) return ctx.fail(res, 'conflict', `This project has ${LASSO_MAX_PINS} pins, which is the most it can hold. Remove one, then pin this.`);
    const u = ctx.user(req);
    const at = new Date().toISOString();
    // the answer is worked out here again, so what is shared is what the project says and not what a browser sent
    const answer = action && answerLasso(ctx, p.id, action, ids, at);
    const row = store.add({ id: randomUUID(), userId: u.id, userRole: u.role, at, ids, path, ...(action ? { action } : {}), ...(answer ? { answer } : {}), ...(text ? { text } : {}), ...(tab ? { tab } : {}), ...(note ? { note } : {}), ...(role ? { forRole: role } : {}) });
    res.status(201).json(shown(row, u));
  }));

  app.delete(`${base}/pins/:id`, any, ctx.h((req, res) => {
    const p = ctx.project(req, res); if (!p) return;
    const store = lassoStore(ctx.db, p.id);
    const pin = store.get(String(req.params.id));
    if (!pin) return ctx.fail(res, 'not-found', 'That pin is no longer on this project.');
    const u = ctx.user(req);
    if (pin.userId !== u.id && u.role !== 'admin') return ctx.fail(res, 'forbidden', 'Only the person who made a pin, or an admin, can remove it.');
    store.remove(pin.id);
    res.json({ ok: true });
  }));
};

export default register;
