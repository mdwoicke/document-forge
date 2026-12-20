// Generation slider (shared/generations.ts): the technical specification, current generation (the spec template's own
// text) against next generation (the drafted sections), with each section's tag, change note and the reasons it moved.
// Read-only, any signed-in role. No model calls.
import type { Ctx, Register } from '../context.ts';
import { generationsView } from '../generations/view.ts';

export const register: Register = (app, ctx: Ctx) => {
  const any = ctx.requireRole();
  app.get('/api/projects/:p/generations/tech-spec', any, ctx.h((req, res) => {
    const p = ctx.project(req, res);
    if (!p) return;
    res.json(generationsView(ctx, p.id));
  }));
};

export default register;
