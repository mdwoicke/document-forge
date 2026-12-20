// The shared set of links (shared/tracelinks.ts): requirements, stories, tests, their test state and the holes between
// them, worked out live from the graph. Read-only; any signed-in role. No model calls.
import type { Ctx, Register } from '../context.ts';
import { buildLinks } from '../tracelinks/links.ts';

export const register: Register = (app, ctx: Ctx) => {
  const any = ctx.requireRole();
  app.get('/api/projects/:p/trace-links', any, ctx.h((req, res) => {
    const p = ctx.project(req, res);
    if (!p) return;
    res.setHeader('Cache-Control', 'no-store');
    res.json(buildLinks(ctx, p.id));
  }));
};

export default register;
