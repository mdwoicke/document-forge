// Governance HTTP API: agent cards and the evaluation set. (The audit log endpoint is core's.)
import type { Register } from '../context.ts';
import { ADMIN } from '../context.ts';
import { agentCards } from '../pipeline/cards.ts';
import { PipelineError } from '../pipeline/common.ts';
import { EVAL_CASES, ensureEvalTable, listEvalRuns, runEvals } from '../evals/index.ts';

export const register: Register = (app, ctx) => {
  ensureEvalTable(ctx);

  app.get('/api/agent-cards', ctx.requireRole(), (_req, res) => { res.json(agentCards()); });

  /** `{ cases, runs }`: the fixed cases and the scored runs, newest first. `?project=` narrows the runs. */
  app.get('/api/evals', ctx.requireRole(), ctx.h((req, res) => {
    const filter = typeof req.query.project === 'string' ? ctx.repo.getProject(req.query.project)?.id ?? '__none__' : undefined;
    const runs = listEvalRuns(ctx, 200).filter((r) => !filter || r.projectId === filter);
    res.json({ cases: EVAL_CASES.map(({ id, stage, name, description }) => ({ id, stage, name, description })), runs });
  }));

  app.post('/api/evals/run', ctx.requireRole(...ADMIN), ctx.h((req, res) => {
    const projectId = (req.body ?? {}).projectId;
    if (typeof projectId !== 'string' || !projectId) return ctx.fail(res, 'invalid', 'Choose the project whose graph should be scored (projectId).');
    const project = ctx.repo.getProject(projectId);
    if (!project) return ctx.fail(res, 'not-found', `There is no project called ${projectId}.`);
    try {
      res.json(runEvals(ctx, project.id, ctx.user(req).id));
    } catch (err) {
      if (err instanceof PipelineError) return ctx.fail(res, err.code, err.message, err.detail);
      throw err;
    }
  }));
};

export default register;
