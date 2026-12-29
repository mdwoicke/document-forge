// Project rewind (shared/rewind.ts): the project as it stood at an earlier moment. Four read-only routes, any signed-in
// role. Registering also writes down, once, when removed items and links began to be recorded (db/repo.ts does that).
import type { Request, Response } from 'express';
import type { Ctx, Register } from '../context.ts';
import type { NodeKind } from '../../../shared/types.ts';
import { REWIND_KINDS, REWIND_MAX_PAGE, REWIND_PAGE } from '../../../shared/rewind.ts';
import { item, items, state, timeline } from '../rewind/answers.ts';
import { makeLibrary, RECORDING_KEY } from '../rewind/load.ts';

export const register: Register = (app, ctx: Ctx) => {
  if (!ctx.repo.getSetting<string | undefined>(RECORDING_KEY, undefined)) ctx.repo.setSetting(RECORDING_KEY, new Date().toISOString());
  const any = ctx.requireRole();
  const book = makeLibrary(ctx);
  const text = (v: unknown) => (typeof v === 'string' ? v.trim() : '');
  const count = (v: unknown, or: number, max: number) => { const n = Math.floor(Number(text(v) || or)); return Number.isFinite(n) && n >= 0 ? Math.min(n, max) : or; };

  /** The moment asked about; without one, now. Undefined after answering when it is not a time. */
  const moment = (req: Request, res: Response): { at: string; isNow: boolean } | undefined => {
    const raw = text(req.query.at); const now = new Date().toISOString();
    if (!raw || raw === 'now') return { at: now, isNow: true };
    const t = /^\d{4}-\d\d-\d\d/.test(raw) ? new Date(raw) : undefined;
    if (!t || Number.isNaN(t.getTime())) { ctx.fail(res, 'invalid', 'That is not a date and time the timeline can go to. Pick a moment on the slider instead.'); return undefined; }
    const at = t.toISOString();
    return at >= now ? { at: now, isNow: true } : { at, isNow: false };
  };

  app.get('/api/projects/:p/rewind/timeline', any, ctx.h((req, res) => {
    const p = ctx.project(req, res); if (!p) return;
    res.json(timeline(book(p), new Date().toISOString()));
  }));

  app.get('/api/projects/:p/rewind/state', any, ctx.h((req, res) => {
    const p = ctx.project(req, res); if (!p) return;
    const m = moment(req, res); if (!m) return;
    res.json(state(book(p), m.at, m.isNow));
  }));

  app.get('/api/projects/:p/rewind/items', any, ctx.h((req, res) => {
    const p = ctx.project(req, res); if (!p) return;
    const m = moment(req, res); if (!m) return;
    const kind = text(req.query.kind);
    if (kind && !REWIND_KINDS.some((k) => k.kind === kind)) return ctx.fail(res, 'invalid', `"${kind.slice(0, 40)}" is not a kind of item.`);
    res.json(items(book(p), m.at, {
      ...(kind ? { kind: kind as NodeKind } : {}), q: text(req.query.q).slice(0, 200), onlyChanged: text(req.query.show) === 'changed',
      limit: Math.max(1, count(req.query.limit, REWIND_PAGE, REWIND_MAX_PAGE)), offset: count(req.query.offset, 0, 1_000_000),
    }));
  }));

  app.get('/api/projects/:p/rewind/item/:id', any, ctx.h((req, res) => {
    const p = ctx.project(req, res); if (!p) return;
    const m = moment(req, res); if (!m) return;
    const found = item(book(p), String(req.params.id), m.at);
    if (!found) return ctx.fail(res, 'not-found', `${String(req.params.id).slice(0, 40)} was not in the project at that moment.`);
    res.json(found);
  }));
};
