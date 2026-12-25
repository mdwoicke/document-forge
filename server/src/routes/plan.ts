// Plan API: the sprint and release plan computed from the backlog, and a replan that writes sprint and rank to stories.
import type { Express } from 'express';
import type { Ctx, Register } from '../context.ts';
import { WRITE } from '../context.ts';
import { loadGraph } from '../docs/graph.ts';
import { computePlan, buildPlan, SUPPORTED_SPRINT_LENGTHS } from '../plan/planner.ts';
import { backlogSignals } from '../plan/signals.ts';
import { dependencyView } from '../plan/dependencies.ts';
import type { SprintPlan } from '../plan/planner.ts';
import type { Graph } from '../docs/graph.ts';
import { documentRegister, stakeholderRegister } from '../stakeholders/load.ts';
import { applyChanges, ensureEditsTable } from '../stakeholders/edits-store.ts';
import { countsText, parseChanges, stakeholdersCsv } from '../stakeholders/edits-api.ts';
import { forScreen } from '../stakeholders/overlay.ts';
import { rereadStakeholders } from '../stakeholders/reread.ts';
import { encryptStoredFields } from '../stakeholders/store.ts';
import multer from 'multer';

const rereadUpload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 50 * 1024 * 1024, files: 40 } });
const latin1ToUtf8 = (n: string) => { if (!/[\u0080-\u00ff]/.test(n)) return n; const u = Buffer.from(n, 'latin1').toString('utf8'); return u.includes('\ufffd') ? n : u; };

/** criticalPath in the response is the chain Plan > Dependencies, the screens and the documents name (shared/depgraph.ts),
 *  not the planner's own heaviest chain, so the API never names a different one. The stored plan is unchanged. */
function sharedChain(g: Graph, plan: SprintPlan): SprintPlan {
  const c = dependencyView(g, plan).analysis.critical;
  return { ...plan, criticalPath: c ? { ids: c.ids, points: c.points, sprintSpan: c.lastSprint - c.firstSprint + 1 } : { ids: [], points: 0, sprintSpan: 0 } };
}

export const register: Register = (app: Express, ctx: Ctx) => {
  const any = ctx.requireRole();
  const write = ctx.requireRole(...WRITE);
  ensureEditsTable(ctx.db);
  // roles and organisations in the stakeholder table were stored in plain text before they were encrypted
  try { encryptStoredFields(ctx); } catch (e) { console.error(`Stakeholder table: roles could not be encrypted yet: ${(e as Error).message}`); }

  app.get('/api/projects/:p/plan', any, ctx.h((req, res) => {
    const project = ctx.project(req, res);
    if (!project) return;
    const g = loadGraph(ctx, project.id);
    res.json({ ...sharedChain(g, computePlan(g)), supportedSprintLengths: SUPPORTED_SPRINT_LENGTHS });
  }));

  // Read-time signals for the Backlog screen: what each story rests on (an open or assumed blocking question, an
  // unresolved conflict), likely duplicates in other epics, and stories too large to plan. Never stored.
  app.get('/api/projects/:p/plan/signals', any, ctx.h((req, res) => {
    const project = ctx.project(req, res);
    if (!project) return;
    res.json(backlogSignals(loadGraph(ctx, project.id)));
  }));

  // The dependency view: chains, the critical path, slack per story and cycles, plus the inputs the browser needs to
  // rerun the same analysis for a what-if. Read only; a what-if is never saved.
  app.get('/api/projects/:p/plan/dependencies', any, ctx.h((req, res) => {
    const project = ctx.project(req, res);
    if (!project) return;
    res.json(dependencyView(loadGraph(ctx, project.id)));
  }));

  // Stakeholders read from every uploaded document version (sign-off tables, revision history, attendee lines, named
  // owners) and the roles questions are routed to. Deterministic, local only; scrubbed names are restored for display
  // only when the same name appears unscrubbed elsewhere in the project.
  app.get('/api/projects/:p/stakeholders', any, ctx.h((req, res) => {
    const project = ctx.project(req, res);
    if (!project) return;
    const register = forScreen(stakeholderRegister(ctx, project.id));
    // who looked at the register, with counts only: names, roles and organisations are never written to the audit log
    const u = ctx.user(req);
    const named = register.stakeholders.filter((s) => s.nameStatus === 'named').length;
    ctx.repo.audit({ userId: u.id, userName: u.displayName, projectId: project.id, action: 'stakeholders.view', target: project.key,
      detail: `Viewed the stakeholder register: ${register.stakeholders.length} entries, ${named} with a name shown` });
    res.setHeader('Cache-Control', 'no-store');
    res.json(register);
  }));

  // Names typed for a role, links, asked marks, corrections and entries left out (shared/stakeholder-edit.ts). All the
  // changes of one call are saved or none. The audit line holds ids, kinds and counts: never a name, role or organisation.
  app.post('/api/projects/:p/stakeholders/edits', write, ctx.h((req, res) => {
    const project = ctx.project(req, res);
    if (!project) return;
    const parsed = parseChanges(req.body);
    if ('refused' in parsed) return ctx.fail(res, 'invalid', parsed.refused, parsed.change ? { change: parsed.change } : undefined);
    const u = ctx.user(req);
    ctx.repo.transaction(() => {
      const r = applyChanges(ctx, project.id, u.id, parsed.changes, documentRegister(ctx, project.id));
      ctx.repo.audit({ userId: u.id, userName: u.displayName, projectId: project.id, action: 'stakeholders.edit', target: project.key, detail: countsText(r) });
    });
    res.setHeader('Cache-Control', 'no-store');
    res.json(forScreen(stakeholderRegister(ctx, project.id)));
  }));

  // The register as a file. It holds real names and leaves the computer, so the screen warns first; audited with counts only.
  app.get('/api/projects/:p/stakeholders/export.csv', any, ctx.h((req, res) => {
    const project = ctx.project(req, res);
    if (!project) return;
    const register = forScreen(stakeholderRegister(ctx, project.id));
    const u = ctx.user(req);
    const named = register.stakeholders.filter((s) => s.nameStatus === 'named').length;
    ctx.repo.audit({ userId: u.id, userName: u.displayName, projectId: project.id, action: 'stakeholders.export', target: 'csv',
      detail: `Downloaded the stakeholder register: ${register.stakeholders.length} rows, ${named} with a name` });
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${project.key.replace(/[^\w-]/g, '')}-stakeholders.csv"`);
    res.setHeader('Cache-Control', 'no-store');
    res.send(stakeholdersCsv(register));
  }));

  // Read names again from the original files of documents uploaded before names were captured at intake. Admin or
  // author. Only the local, encrypted name table changes; the audit line counts files and never names anyone.
  app.post('/api/projects/:p/stakeholders/reread', write, (req, res, next) => {
    rereadUpload.array('files')(req, res, (err: unknown) => (err ? ctx.fail(res, 'invalid', `The files could not be read: ${(err as Error).message}`) : next()));
  }, ctx.h(async (req, res) => {
    const project = ctx.project(req, res);
    if (!project) return;
    const files = ((req as unknown as { files?: { originalname: string; buffer: Buffer }[] }).files ?? []).map((f) => ({ name: latin1ToUtf8(f.originalname), buffer: f.buffer }));
    if (!files.length) return ctx.fail(res, 'invalid', 'Choose one or more of the files that were uploaded to this project.');
    const result = await rereadStakeholders(ctx, project.id, files);
    const u = ctx.user(req);
    ctx.repo.audit({ userId: u.id, userName: u.displayName, projectId: project.id, action: 'stakeholders.reread', target: project.key,
      detail: `Read stakeholder names again from ${result.read.length} of ${files.length} files` });
    res.json(result);
  }));

  app.post('/api/projects/:p/plan/replan', write, ctx.h((req, res) => {
    const project = ctx.project(req, res);
    if (!project) return;
    const u = ctx.user(req);
    const plan = buildPlan(ctx, project.id, u.id);
    ctx.repo.audit({
      userId: u.id, userName: u.displayName, projectId: project.id, action: 'plan.replan', target: project.key,
      detail: `${plan.totals.placed} of ${plan.totals.stories} stories placed in ${plan.sprints.length} sprints`,
    });
    ctx.emit('graph.changed', { projectId: project.id, source: 'plan' });
    res.json({ ...sharedChain(loadGraph(ctx, project.id), plan), supportedSprintLengths: SUPPORTED_SPRINT_LENGTHS });
  }));
};

export default register;
