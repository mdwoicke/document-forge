// Storyboard playback and role home (contract in shared/storyboard.ts). Everything here is open to any signed-in role
// and read only, except that a slide export is written to the audit log. No model calls.
import type { Ctx, Register } from '../context.ts';
import { storyboard } from '../storyboard/build.ts';
import { exportName, storyboardPdf, storyboardPptx } from '../storyboard/export.ts';
import { buildRoleHome, homeData, homeRoles } from '../home/home.ts';

const PPTX = 'application/vnd.openxmlformats-officedocument.presentationml.presentation';

export const register: Register = (app, ctx: Ctx) => {
  const any = ctx.requireRole();
  const base = '/api/projects/:p';

  app.get(`${base}/storyboard`, any, ctx.h((req, res) => {
    const p = ctx.project(req, res);
    if (!p) return;
    res.setHeader('Cache-Control', 'no-store');
    res.json(storyboard(ctx, p.id));
  }));

  app.get(`${base}/storyboard/export`, any, ctx.h(async (req, res) => {
    const p = ctx.project(req, res);
    if (!p) return;
    const format = String(req.query.format ?? 'pptx');
    if (format !== 'pptx' && format !== 'pdf') return ctx.fail(res, 'invalid', 'Ask for format=pptx (PowerPoint) or format=pdf.');
    const sb = storyboard(ctx, p.id);
    const buf = format === 'pptx' ? await storyboardPptx(sb) : await storyboardPdf(sb);
    const u = ctx.user(req);
    ctx.repo.audit({ userId: u.id, userName: u.displayName, projectId: p.id, action: 'storyboard.export', target: format, detail: `Storyboard exported as ${format === 'pptx' ? 'PowerPoint' : 'PDF'} (${sb.frames.length + 1} slides).` });
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Content-Type', format === 'pptx' ? PPTX : 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="${exportName(p.key, format)}"`);
    res.send(buf);
  }));

  app.get(`${base}/home/roles`, any, ctx.h((req, res) => {
    const p = ctx.project(req, res);
    if (!p) return;
    const { g, candidates } = homeData(ctx, p.id);
    res.setHeader('Cache-Control', 'no-store');
    res.json(homeRoles(g, candidates));
  }));

  app.get(`${base}/home`, any, ctx.h((req, res) => {
    const p = ctx.project(req, res);
    if (!p) return;
    const role = typeof req.query.role === 'string' ? req.query.role.trim().slice(0, 120) : '';
    const { g, x, candidates } = homeData(ctx, p.id);
    res.setHeader('Cache-Control', 'no-store');
    res.json(buildRoleHome(g, x, role, candidates));
  }));
};

export default register;
