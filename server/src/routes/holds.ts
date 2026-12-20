// Which stories each question holds up (shared/holds.ts), worked out live from the graph and the plan. Read only; any
// signed-in role. No model calls.
import type { Ctx, Register } from '../context.ts';
import { buildHolds } from '../holds/holds.ts';

export const register: Register = (app, ctx: Ctx) => {
  const any = ctx.requireRole();
  app.get('/api/projects/:p/question-holds', any, ctx.h((req, res) => {
    const p = ctx.project(req, res);
    if (!p) return;
    res.setHeader('Cache-Control', 'no-store');
    res.json(buildHolds(ctx, p.id));
  }));
};

export default register;
