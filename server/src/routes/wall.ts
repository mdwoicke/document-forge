// The test wall (shared/wall.ts): one tile per test case, grouped by capability, for a screen in the team room.
// Read-only; any signed-in role. The figures and the verdict are the dashboard's own (results/wall.ts). No model calls.
import type { Ctx, Register } from '../context.ts';
import { buildWall } from '../results/wall.ts';

export const register: Register = (app, ctx: Ctx) => {
  const any = ctx.requireRole();
  app.get('/api/projects/:p/wall', any, ctx.h((req, res) => {
    const p = ctx.project(req, res);
    if (!p) return;
    res.setHeader('Cache-Control', 'no-store');
    res.json(buildWall(ctx, p.id));
  }));
};
