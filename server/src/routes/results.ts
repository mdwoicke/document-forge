// Results, ingestion, defects and the dashboard. Paths are registered with their full /api prefix.
import express from 'express';
import type { Request, Response } from 'express';
import multer from 'multer';
import { join } from 'node:path';
import { mkdirSync } from 'node:fs';
import type { Ctx, Register } from '../context.ts';
import { REVIEW } from '../context.ts';
import type { Project } from '../../../shared/types.ts';
import { ensureResultTables, listRuns, getRun, runResults, testHistory, deleteRun } from '../results/store.ts';
import {
  ingestReport, ingestToken, rotateIngestToken, verifyIngestToken, hasIngestToken, hashStoredIngestTokens, recordManualResults, startInboxWatcher, InvalidInput,
} from '../results/ingest.ts';
import type { CoreCtx } from '../app.ts';
import { defectDraft, raiseDefect, updateDefect, listDefects, Conflict, NotFound } from '../results/defects.ts';
import { buildDashboard } from '../results/dashboard.ts';

const MAX_REPORT = 25 * 1024 * 1024;

function handleError(ctx: Ctx, res: Response, err: unknown): void {
  if (err instanceof InvalidInput) return ctx.fail(res, 'invalid', err.message);
  if (err instanceof Conflict) return ctx.fail(res, 'conflict', err.message);
  if (err instanceof NotFound) return ctx.fail(res, 'not-found', err.message);
  throw err;
}

/** Body as text whether or not an earlier global parser already read it. */
function bodyText(req: Request): string {
  const b = req.body as unknown;
  if (typeof b === 'string') return b;
  if (Buffer.isBuffer(b)) return b.toString('utf8');
  if (b && typeof b === 'object' && Object.keys(b).length) return JSON.stringify(b);
  return '';
}

export const register: Register = (app, ctx) => {
  ensureResultTables(ctx.db);
  // tokens stored in plain text by an earlier build: keep only their hash (they keep working)
  try { hashStoredIngestTokens(ctx); } catch (e) { console.error(`Results upload tokens could not be hashed yet: ${(e as Error).message}`); }
  const json = express.json({ limit: '2mb' });
  const any = ctx.requireRole();
  const review = ctx.requireRole(...REVIEW);
  const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: MAX_REPORT, files: 20 } });

  // ---- upload (several files)
  app.post('/api/projects/:p/results/upload', review, (req, res, next) => {
    upload.any()(req, res, (err: unknown) => {
      if (err) return ctx.fail(res, 'invalid', (err as { code?: string }).code === 'LIMIT_FILE_SIZE' ? 'A report is larger than 25 MB.' : `The upload could not be read: ${(err as Error).message}`);
      next();
    });
  }, ctx.h((req, res) => {
    const project = ctx.project(req, res); if (!project) return;
    const files = (req.files as Express.Multer.File[] | undefined) ?? [];
    if (!files.length) return ctx.fail(res, 'invalid', 'Choose at least one report file (JUnit XML, Playwright JSON or Cucumber JSON).');
    const label = typeof req.body?.label === 'string' ? req.body.label : undefined;
    const by = ctx.user(req).id;
    const outcomes = files.map((f) => {
      try {
        const run = ingestReport(ctx, project, f.buffer.toString('utf8'), { source: 'upload', origin: req.body?.origin === 'reference' ? 'reference' : 'system', fileName: f.originalname, label: label && files.length > 1 ? `${label} (${f.originalname})` : label, by });
        return { file: f.originalname, ok: true, run };
      } catch (err) {
        if (err instanceof InvalidInput) return { file: f.originalname, ok: false, error: err.message };
        throw err;
      }
    });
    res.status(outcomes.some((o) => o.ok) ? 201 : 400).json({ results: outcomes });
  }));

  // ---- POST a report with the project's token (CI, scripts/push-results.mjs)
  // Posted results drive the readiness verdict, so the endpoint is throttled by the sign-in limiter (failures for a
  // project key, and from an address, make the next attempt wait longer) and every refusal is in the audit log.
  const core = ctx as Partial<CoreCtx>;
  const limiter = core.limiter;
  const clientOf = (req: Request) => core.clientAddress?.(req) ?? (req.socket?.remoteAddress ?? 'unknown');
  const shown = (s: string) => s.replace(/[^\x20-\x7e]/g, '?').slice(0, 64);
  app.post('/api/ingest/:projectKey', express.text({ type: () => true, limit: MAX_REPORT }), ctx.h(async (req, res) => {
    const key = String(req.params.projectKey);
    const client = clientOf(req);
    const limitKey = `ingest:${key.toLowerCase()}`;
    if (limiter && !limiter.begin(client)) {
      res.setHeader('Retry-After', '5');
      res.status(429).json({ error: { code: 'forbidden', message: 'Too many result uploads are running at once from this address. Wait a few seconds, then try again.' } });
      return;
    }
    try {
      const wait = limiter?.delayFor(limitKey, client) ?? 0;
      if (wait > 0) await limiter!.sleep(wait);
      const project = ctx.repo.getProject(key);
      const token = req.header('x-forge-token');
      // Same answer for an unknown project and a wrong token, so the endpoint does not reveal project keys.
      if (!project || !verifyIngestToken(ctx, project, token)) {
        const f = limiter?.fail(limitKey, client) ?? { audit: true, floodStarted: false };
        if (f.audit) {
          ctx.repo.audit({ userId: '', userName: 'system', projectId: project?.id, action: 'ingest.fail', target: shown(key),
            detail: `Results post refused from ${shown(client)}: ${!project ? 'no such project' : token ? 'wrong token' : 'no token sent'}.` });
        }
        return ctx.fail(res, 'unauthenticated', 'The x-forge-token header is missing or wrong. Copy the ingest token from Test progress in Document Forge.');
      }
      limiter?.succeed(limitKey);
      const content = bodyText(req);
      if (!content.trim()) {
        ctx.repo.audit({ userId: '', userName: 'system', projectId: project.id, action: 'ingest.fail', target: project.key, detail: `Results post from ${shown(client)} had an empty body.` });
        return ctx.fail(res, 'invalid', 'The request body is empty. Send the report file as the body.');
      }
      try {
        // ?origin=reference (or the x-forge-origin header) marks a run against the generated reference validator.
        const origin = String(req.query.origin ?? req.header('x-forge-origin') ?? '').toLowerCase() === 'reference' ? 'reference' as const : 'system' as const;
        const run = ingestReport(ctx, project, content, { source: 'post', origin, label: typeof req.query.label === 'string' ? req.query.label : undefined, ranAt: typeof req.query.ranAt === 'string' ? req.query.ranAt : undefined });
        res.status(201).json(run);
      } catch (err) {
        if (err instanceof InvalidInput) {
          ctx.repo.audit({ userId: '', userName: 'system', projectId: project.id, action: 'ingest.fail', target: project.key, detail: `Results post from ${shown(client)} could not be read as a report.` });
        }
        handleError(ctx, res, err);
      }
    } finally {
      limiter?.end(client);
    }
  }));

  // Reading never issues a token: tokenSet says whether one exists. The first token comes only from the explicit
  // POST below, so opening a page cannot spend it.
  app.get('/api/projects/:p/results/ingest-info', ctx.requireRole('admin', 'author'), ctx.h((req, res) => {
    const project = ctx.project(req, res); if (!project) return;
    res.json(ingestInfo(ctx, project, undefined));
  }));
  app.post('/api/projects/:p/results/ingest-info/issue', ctx.requireRole('admin', 'author'), ctx.h((req, res) => {
    const project = ctx.project(req, res); if (!project) return;
    if (hasIngestToken(ctx, project)) return ctx.fail(res, 'conflict', 'This project already has a results upload token, and it is not shown again. If nobody has it any more, an admin can issue a new one with Rotate token.');
    // The watched folder is made first, so a failure here cannot leave a token issued but never shown.
    try { mkdirSync(join(ctx.dataDir, 'inbox', project.key), { recursive: true }); }
    catch (e) { console.error(`The inbox folder for ${project.key} could not be created: ${(e as Error).message}`); }
    const token = ingestToken(ctx, project); // issued (and shown) only when the project had none
    if (!token) return ctx.fail(res, 'conflict', 'This project already has a results upload token, and it is not shown again.');
    ctx.repo.audit({ userId: ctx.user(req).id, userName: ctx.user(req).displayName, projectId: project.id, action: 'results.token-issue', target: project.key, detail: 'Issued the first results upload token.' });
    res.status(201).json(ingestInfo(ctx, project, token));
  }));
  app.post('/api/projects/:p/results/ingest-info/rotate', ctx.requireRole('admin'), ctx.h((req, res) => {
    const project = ctx.project(req, res); if (!project) return;
    const token = rotateIngestToken(ctx, project);
    ctx.repo.audit({ userId: ctx.user(req).id, userName: ctx.user(req).displayName, projectId: project.id, action: 'results.token-rotate' });
    res.json(ingestInfo(ctx, project, token));
  }));

  // ---- manual entry (UAT)
  app.post('/api/projects/:p/results/manual', review, json, ctx.h((req, res) => {
    const project = ctx.project(req, res); if (!project) return;
    try {
      res.status(201).json(recordManualResults(ctx, project, ctx.user(req).id, req.body ?? {}));
    } catch (err) { handleError(ctx, res, err); }
  }));

  // ---- runs, history, dashboard
  app.get('/api/projects/:p/dashboard', any, ctx.h((req, res) => {
    const project = ctx.project(req, res); if (!project) return;
    res.json(buildDashboard(ctx, project.id));
  }));
  app.get('/api/projects/:p/results/runs', any, ctx.h((req, res) => {
    const project = ctx.project(req, res); if (!project) return;
    res.json(listRuns(ctx.db, project.id));
  }));
  app.get('/api/projects/:p/results/runs/:id', any, ctx.h((req, res) => {
    const project = ctx.project(req, res); if (!project) return;
    const run = getRun(ctx.db, project.id, String(req.params.id));
    if (!run) return ctx.fail(res, 'not-found', 'That test run does not exist in this project.');
    res.json({ run, results: runResults(ctx.db, run.id) });
  }));
  // A mis-loaded run can be deleted (it cannot be undone): its results go with it and the dashboard recomputes.
  app.delete('/api/projects/:p/results/runs/:id', review, ctx.h((req, res) => {
    const project = ctx.project(req, res); if (!project) return;
    const run = deleteRun(ctx.db, project.id, String(req.params.id));
    if (!run) return ctx.fail(res, 'not-found', 'That test run does not exist in this project.');
    const u = ctx.user(req);
    // Counts and the run's source only: never its label or file name.
    ctx.repo.audit({ userId: u.id, userName: u.displayName, projectId: project.id, action: 'results.run-delete', target: run.id,
      detail: `Deleted a ${run.source}${run.origin === 'reference' ? ' reference' : ''} run with ${run.total} results (${run.passed} passed, ${run.failed} failed, ${run.blocked} blocked, ${run.skipped} skipped).` });
    ctx.emit(`results:${project.id}`, { runId: run.id, deleted: true });
    res.json({ ok: true });
  }));
  app.get('/api/projects/:p/results/tests/:testId', any, ctx.h((req, res) => {
    const project = ctx.project(req, res); if (!project) return;
    const testId = String(req.params.testId);
    const test = ctx.repo.node(project.id, testId);
    if (!test || test.kind !== 'test') return ctx.fail(res, 'not-found', `${testId} is not a test case in this project.`);
    res.json({ testId, title: test.title, history: testHistory(ctx.db, project.id, testId) });
  }));

  // ---- defects: raised by a person from a failure, never automatically
  app.get('/api/projects/:p/results/defects', any, ctx.h((req, res) => {
    const project = ctx.project(req, res); if (!project) return;
    res.json(listDefects(ctx, project.id));
  }));
  app.get('/api/projects/:p/results/defects/draft', review, ctx.h((req, res) => {
    const project = ctx.project(req, res); if (!project) return;
    const resultId = typeof req.query.resultId === 'string' ? req.query.resultId : undefined;
    const testId = typeof req.query.testId === 'string' ? req.query.testId : undefined;
    if (!resultId && !testId) return ctx.fail(res, 'invalid', 'Say which failed result (resultId) or test case (testId) the defect is for.');
    try { res.json(defectDraft(ctx, project, { resultId, testId })); } catch (err) { handleError(ctx, res, err); }
  }));
  app.post('/api/projects/:p/results/defects', review, json, ctx.h((req, res) => {
    const project = ctx.project(req, res); if (!project) return;
    const b = req.body ?? {};
    if (!b.resultId && !b.testId) return ctx.fail(res, 'invalid', 'Say which failed result (resultId) or test case (testId) the defect is for.');
    try { res.status(201).json(raiseDefect(ctx, project, ctx.user(req).id, b)); } catch (err) { handleError(ctx, res, err); }
  }));
  app.patch('/api/projects/:p/results/defects/:id', review, json, ctx.h((req, res) => {
    const project = ctx.project(req, res); if (!project) return;
    try { res.json(updateDefect(ctx, project, ctx.user(req).id, String(req.params.id), req.body ?? {})); } catch (err) { handleError(ctx, res, err); }
  }));

  startInboxWatcher(ctx);
};

/** `token` is present only in the answer that issued it; afterwards `tokenSet` says one exists. */
function ingestInfo(ctx: Ctx, project: Project, token: string | undefined) {
  return {
    url: `/api/ingest/${encodeURIComponent(project.key)}`,
    header: 'x-forge-token',
    ...(token ? { token } : {}),
    tokenSet: hasIngestToken(ctx, project),
    inbox: join(ctx.dataDir, 'inbox', project.key),
    formats: ['JUnit XML', 'Playwright JSON', 'Cucumber JSON'],
    maxBytes: MAX_REPORT,
  };
}

export default register;
