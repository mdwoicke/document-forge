// Traceability (shared/tracematrix.ts): the live matrix with the history of review packages, for any signed-in role,
// and building a package, for an author or an admin. No model calls; the project itself is never changed.
import type { Ctx, Register } from '../context.ts';
import { WRITE } from '../context.ts';
import type { TraceMatrixView } from '../../../shared/tracematrix.ts';
import { deltaOf, stageReady } from '../../../shared/tracematrix.ts';
import { loadGraph } from '../docs/graph.ts';
import { TRACE_MEANING } from '../docs/renderers/testing-common.ts';
import { buildLinks } from '../tracelinks/links.ts';
import { PackageError, buildPackage } from '../tracematrix/package.ts';
import { ensurePackageTable, listPackages, toRecord } from '../tracematrix/store.ts';

export const register: Register = (app, ctx: Ctx) => {
  ensurePackageTable(ctx.db);
  const any = ctx.requireRole();
  const write = ctx.requireRole(...WRITE);
  const base = '/api/projects/:p/trace-matrix';

  app.get(base, any, ctx.h((req, res) => {
    const p = ctx.project(req, res);
    if (!p) return;
    const g = loadGraph(ctx, p.id);
    const links = buildLinks(ctx, p.id, g);
    const ready = stageReady(links, g.stages);
    const packages = listPackages(ctx.db, p.id);
    const view: TraceMatrixView = { links, ready, meanings: TRACE_MEANING, packages: packages.map(toRecord), ...(packages[0] ? { lastDelta: deltaOf(packages[0], links, ready) } : {}) };
    res.setHeader('Cache-Control', 'no-store');
    res.json(view);
  }));

  app.get(`${base}/packages/:id`, any, ctx.h((req, res) => {
    const p = ctx.project(req, res);
    if (!p) return;
    const found = listPackages(ctx.db, p.id).find((x) => x.id === String(req.params.id).toUpperCase());
    if (!found) return ctx.fail(res, 'not-found', 'There is no such review package in this project.');
    res.setHeader('Cache-Control', 'no-store');
    res.json(found);
  }));

  app.post(`${base}/packages`, write, ctx.h(async (req, res) => {
    const p = ctx.project(req, res);
    if (!p) return;
    try {
      const out = await buildPackage(ctx, p.id, ctx.user(req));
      res.status(201).setHeader('Content-Type', 'application/zip');
      res.setHeader('Content-Disposition', `attachment; filename="${out.fileName}"`);
      res.setHeader('X-Package-Id', out.id);
      res.setHeader('Cache-Control', 'no-store');
      res.send(out.zip);
    } catch (err) {
      if (err instanceof PackageError) return ctx.fail(res, err.code, err.message);
      throw err;
    }
  }));
};

export default register;
