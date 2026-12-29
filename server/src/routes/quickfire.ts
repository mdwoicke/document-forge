// Quick-fire cards (shared/quickfire.ts). Any signed-in role reads the deck; the roles that may answer a question deal,
// pick, undo, flag and skip. The work is in ../quickfire/.
import type { Request } from 'express';
import type { Ctx, Register } from '../context.ts';
import { REVIEW } from '../context.ts';
import type { Project, User } from '../../../shared/types.ts';
import { makeModelAccess, type ModelAccess } from '../ask/model.ts';
import { ensurePackTable } from '../share/store.ts';
import { CardProblem, dealRules, mark, pick, undo } from '../quickfire/act.ts';
import { buildDeck, countReady } from '../quickfire/deck.ts';
import { jobOf, startModelDeal, stopJob } from '../quickfire/model.ts';
import { ensureQuickfireTables } from '../quickfire/store.ts';
import { registerMode, refuseModel } from '../reqregister/mode.ts';

/** What a test may replace. The app itself never sets it. */
export type QuickfireCtx = Ctx & { quickfireDeps?: { model?: ModelAccess } };

export const register: Register = (app, ctx: QuickfireCtx) => {
  ensureQuickfireTables(ctx.db);
  ensurePackTable(ctx);
  const real = makeModelAccess(ctx);
  const model = () => ctx.quickfireDeps?.model ?? real;
  const any = ctx.requireRole();
  const review = ctx.requireRole(...REVIEW);
  const base = '/api/projects/:p/quick-fire';
  const deck = async (p: Project, u: User) => {
    const m = registerMode(ctx.db, p.id).register ? {} : await model().choose();
    return buildDeck(ctx, p.id, { userId: u.id, model: { available: 'provider' in m && !!m.provider, ...('label' in m && m.label ? { label: m.label } : {}) }, job: jobOf(p.id) });
  };

  app.get(base, any, ctx.h(async (req, res) => {
    const p = ctx.project(req, res); if (!p) return;
    res.setHeader('Cache-Control', 'no-store');
    res.json(await deck(p, ctx.user(req)));
  }));
  app.get(`${base}/count`, any, ctx.h((req, res) => {
    const p = ctx.project(req, res); if (!p) return;
    res.setHeader('Cache-Control', 'no-store');
    res.json(countReady(ctx, p.id));
  }));

  app.post(`${base}/deal`, review, ctx.h(async (req, res) => {
    const p = ctx.project(req, res); if (!p) return;
    const mode = (req.body as { mode?: unknown } | undefined)?.mode ?? 'rules'; const u = ctx.user(req);
    if (mode !== 'rules' && mode !== 'model') return ctx.fail(res, 'invalid', 'Deal the cards from the rules or with the model.');
    if (mode === 'rules') { dealRules(ctx, p.id, u); res.json(await deck(p, u)); return; }
    if (refuseModel(ctx, req, res, p.id, 'quick-fire cards')) return;
    if (!(await model().choose()).provider) return ctx.fail(res, 'provider-unavailable', 'No model is connected, so the cards can only be dealt from the rules.');
    dealRules(ctx, p.id, u);
    if (!startModelDeal(ctx, model(), p, u)) return ctx.fail(res, 'conflict', 'The model is already drafting cards for this project.');
    res.status(202).json(await deck(p, u));
  }));
  app.post(`${base}/deal/stop`, review, ctx.h(async (req, res) => {
    const p = ctx.project(req, res); if (!p) return;
    stopJob(p.id);
    res.json(await deck(p, ctx.user(req)));
  }));

  /** A change to one card, answered with the deck as it is afterwards. */
  const card = (path: string, act: (p: Project, id: string, u: User, body: Record<string, unknown>, req: Request) => void) => app.post(`${base}/cards/:id/${path}`, review, ctx.h(async (req, res) => {
    const p = ctx.project(req, res); if (!p) return;
    const u = ctx.user(req);
    try { act(p, String(req.params.id), u, (req.body ?? {}) as Record<string, unknown>, req); } catch (e) { if (e instanceof CardProblem) return ctx.fail(res, e.code, e.message); throw e; }
    res.json(await deck(p, u));
  }));
  card('pick', (p, id, u, b) => {
    if (b.reading !== 'A' && b.reading !== 'B') throw new CardProblem('invalid', 'Pick one of the two readings.');
    pick(ctx, p.id, id, b.reading, u);
  });
  card('undo', (p, id, u) => undo(ctx, p.id, id, u));
  card('flag', (p, id, u, b) => {
    if (b.note !== undefined && typeof b.note !== 'string') throw new CardProblem('invalid', 'The note must be text.');
    mark(ctx, p.id, id, 'flagged', u, b.note);
  });
  card('skip', (p, id, u) => mark(ctx, p.id, id, 'skipped', u));
  card('return', (p, id, u) => mark(ctx, p.id, id, 'ready', u));
};

export default register;
