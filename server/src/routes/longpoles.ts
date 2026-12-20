// The long pole simulator (shared/longpole.ts): open blocking questions and dated deliveries ranked by how much
// schedule each one holds, with a go-live curve per sprint. Read-only; any signed-in role. No model calls.
import type { Ctx, Register } from '../context.ts';
import { loadGraph } from '../docs/graph.ts';
import { longPoles } from '../plan/longpoles.ts';

export const register: Register = (app, ctx: Ctx) => {
  const any = ctx.requireRole();
  app.get('/api/projects/:p/plan/long-poles', any, ctx.h((req, res) => {
    const p = ctx.project(req, res);
    if (!p) return;
    res.setHeader('Cache-Control', 'no-store');
    res.json(longPoles(loadGraph(ctx, p.id)));
  }));
};

export default register;
