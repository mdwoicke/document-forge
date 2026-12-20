// Runs the evaluation cases over a project's current graph and keeps the history in eval_runs.
import type { Ctx } from '../context.ts';
import type { EvalRun } from '../../../shared/types.ts';
import { EVAL_CASES, type GraphView } from './cases.ts';
import { STAGE_DEFS } from '../pipeline/engine.ts';
import { PipelineError } from '../pipeline/common.ts';

export function ensureEvalTable(ctx: Ctx): void {
  ctx.db.exec(`create table if not exists eval_runs (
    id text primary key, project_id text, ran_at text not null, run text not null)`);
}

export function graphView(ctx: Ctx, projectId: string): GraphView {
  return { nodes: ctx.repo.nodes(projectId), edges: ctx.repo.edges(projectId), sentence: (id) => ctx.repo.sentence(id) };
}

export function scoreGraph(g: GraphView): EvalRun['scores'] {
  return EVAL_CASES.map((c) => {
    try { return c.score(g); } catch (err) { return { caseId: c.id, score: 0, max: 1, notes: [`The case could not be scored: ${err instanceof Error ? err.message : String(err)}`] }; }
  });
}

export function listEvalRuns(ctx: Ctx, limit = 50): (EvalRun & { projectId?: string })[] {
  ensureEvalTable(ctx);
  const rows = ctx.db.prepare('select project_id, run from eval_runs order by ran_at desc limit ?').all(limit) as { project_id: string | null; run: string }[];
  return rows.map((r) => ({ ...(JSON.parse(r.run) as EvalRun), ...(r.project_id ? { projectId: r.project_id } : {}) }));
}

export function runEvals(ctx: Ctx, projectId: string, by: string): EvalRun & { projectId: string } {
  const project = ctx.repo.getProject(projectId);
  if (!project) throw new PipelineError('not-found', 'That project does not exist.');
  ensureEvalTable(ctx);
  const scores = scoreGraph(graphView(ctx, project.id));
  const total = Math.round(scores.reduce((a, s) => a + s.score, 0) * 10) / 10;
  const max = scores.reduce((a, s) => a + s.max, 0);
  // Provider and model: whatever produced the latest model-stage runs of this project.
  const runs = ctx.repo.stages(project.id).map((s) => (s.lastRunId ? ctx.repo.getRun(s.lastRunId) : undefined)).filter((r) => r && r.provider !== 'none');
  const providers = [...new Set(runs.map((r) => r!.provider))];
  const models = [...new Set(runs.map((r) => r!.model))];
  const promptVersions: Record<string, string> = {};
  for (const [stage, def] of Object.entries(STAGE_DEFS)) if (def) promptVersions[stage] = def.promptVersion;
  const prev = ctx.db.prepare('select run from eval_runs where project_id = ? order by ran_at desc limit 1').get(project.id) as { run: string } | undefined;
  const run: EvalRun = {
    id: 'eval_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6), ranAt: new Date().toISOString(),
    provider: providers.join(', ') || 'none', model: models.join(', ') || 'none', promptVersions, scores, total, max,
    ...(prev ? { previousTotal: (JSON.parse(prev.run) as EvalRun).total } : {}),
  };
  ctx.db.prepare('insert into eval_runs (id, project_id, ran_at, run) values (?,?,?,?)').run(run.id, project.id, run.ranAt, JSON.stringify(run));
  ctx.repo.audit({ userId: by, projectId: project.id, action: 'evals.run', detail: `Scored ${total} of ${max}${run.previousTotal !== undefined ? ` (previously ${run.previousTotal})` : ''}.`, model: run.model, promptVersion: Object.values(promptVersions).join(', ') });
  return { ...run, projectId: project.id };
}

export { EVAL_CASES };
