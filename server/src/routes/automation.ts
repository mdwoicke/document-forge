// The generated test automation project: manifest, single file view, zip download.
import JSZip from 'jszip';
import type { Register } from '../context.ts';
import { generateProject } from '../automation/generate.ts';

export const register: Register = (app, ctx) => {
  const any = ctx.requireRole();

  app.get('/api/projects/:p/automation/manifest', any, ctx.h((req, res) => {
    const project = ctx.project(req, res); if (!project) return;
    const gen = generateProject(ctx, project.id);
    const counts: Record<string, number> = {};
    for (const t of gen.tests) counts[t.completeness] = (counts[t.completeness] ?? 0) + 1;
    res.json({
      projectKey: gen.projectKey, folder: gen.folder,
      files: gen.files.map((f) => ({ path: f.path, completeness: f.completeness, note: f.note, bytes: Buffer.byteLength(f.content), testIds: f.testIds ?? [] })),
      tests: gen.tests.map((t) => ({ testId: t.testId, title: t.title, layer: t.layer, file: t.file, completeness: t.completeness, missing: t.missing, requirements: t.requirements, capability: t.capability })),
      counts,
      layoutNotes: gen.layout.notes,
    });
  }));

  app.get('/api/projects/:p/automation/file', any, ctx.h((req, res) => {
    const project = ctx.project(req, res); if (!project) return;
    const path = typeof req.query.path === 'string' ? req.query.path : '';
    if (!path) return ctx.fail(res, 'invalid', 'Say which file to show with ?path=, for example ?path=README.md.');
    const file = generateProject(ctx, project.id).files.find((f) => f.path === path);
    if (!file) return ctx.fail(res, 'not-found', `The generated project has no file called ${path}.`);
    res.json(file);
  }));

  app.get('/api/projects/:p/automation/download', any, ctx.h(async (req, res) => {
    const project = ctx.project(req, res); if (!project) return;
    const gen = generateProject(ctx, project.id);
    const zip = new JSZip();
    const root = zip.folder(gen.folder)!;
    for (const f of gen.files) root.file(f.path, f.content);
    const buf = await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
    ctx.repo.audit({ userId: ctx.user(req).id, projectId: project.id, action: 'automation.download', detail: `${gen.files.length} files` });
    res.setHeader('content-type', 'application/zip');
    res.setHeader('content-disposition', `attachment; filename="${gen.folder}.zip"`);
    res.send(buf);
  }));
};

export default register;
