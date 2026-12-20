// Model-drafted suggestions for what to assume on a question that has no answer yet (or was accepted as an
// assumption with nothing stated).
//
// A draft is a suggestion only. It lives in its own table and never touches the question: counts, amber marks and
// documents do not move until a person approves it, which goes through the ordinary "accept as assumption" route
// with that person recorded as the one who accepted it.
//
// What is sent to the model: the question, why it matters, the role it is addressed to, and the statements of the
// requirements that raised it. Nothing else: no source sentences, no citation quotes, no existing answer and no
// names of people (who answered, who re-addressed). This prompt is separate from the pipeline's prompts, so the
// offline replay of the sample is not affected.
import { createHash } from 'node:crypto';
import { z } from 'zod';
import type { Ctx } from '../context.ts';
import type { GraphNode, Project, QuestionData } from '../../../shared/types.ts';
import type { ProviderHub } from '../providers/types.ts';
import { ProviderUnavailable } from '../providers/types.ts';
import { assumedValue, questionState } from '../docs/signals.ts';

export const ASSUME_PROMPT_VERSION = 'assume@1';
export const ASSUME_SYSTEM = `You help a delivery team decide what to assume while an open question waits for an answer from the business.

You are given one question raised during requirements analysis, why it matters, the role it is addressed to, and the requirements that raised it. Propose the working assumption the team should proceed on until that role answers.

Rules:
1. Base the assumption only on the requirements given. Do not invent numbers, dates, names, systems or policies that are not in them.
2. Where the requirements conflict, choose the reading that is safest to build and cheapest to change later, and say which requirement ids you followed.
3. State the assumption as one or two plain sentences that a developer could build from. Do not begin with "Assumed:" or "Assumption:".
4. In "basis", give one sentence on why this is the safest reading and what would change if the role answers differently.
5. If the requirements give no reasonable basis for any assumption (for example the question asks for a value that appears nowhere), set "canAssume" to false, leave "assumption" empty, and use "basis" to say what the role must supply.
6. In "requirementIds", list only ids that appear in the input.
7. Never mention a person by name. Refer to roles only.

Reply with JSON only.`;

export const assumeSchema = z.object({
  canAssume: z.boolean(),
  assumption: z.string(),
  basis: z.string(),
  requirementIds: z.array(z.string()),
});
export type AssumeOutput = z.infer<typeof assumeSchema>;

export interface QuestionDraft {
  nodeId: string;
  /** False when the model found no reasonable basis: the question needs a real answer. */
  canAssume: boolean;
  text: string;
  basis: string;
  requirementIds: string[];
  provider: string; model: string;
  createdAt: string; createdBy: string;
}
export interface DraftJob { total: number; done: number; failed: number; running: boolean; error?: string; startedAt: string; /** The questions this run covers, and the one being drafted now. */ ids: string[]; current?: string; /** True when a person stopped the run. */ cancelled?: boolean }

export class DraftRefused extends Error {
  code: 'not-found' | 'conflict' | 'provider-unavailable';
  constructor(code: DraftRefused['code'], message: string) { super(message); this.code = code; }
}

type Q = GraphNode<QuestionData>;
interface Req { id: string; statement: string }

export function ensureDraftTable(ctx: Ctx): void {
  ctx.db.exec(`create table if not exists question_drafts (
    project_id text not null, node_id text not null, can_assume integer not null, text text not null, basis text not null,
    requirement_ids text not null, provider text not null, model text not null, created_at text not null, created_by text not null,
    primary key (project_id, node_id))`);
}

interface Row { node_id: string; can_assume: number; text: string; basis: string; requirement_ids: string; provider: string; model: string; created_at: string; created_by: string }
const fromRow = (r: Row): QuestionDraft => ({
  nodeId: r.node_id, canAssume: !!r.can_assume, text: r.text, basis: r.basis, requirementIds: JSON.parse(r.requirement_ids) as string[],
  provider: r.provider, model: r.model, createdAt: r.created_at, createdBy: r.created_by,
});

export function listDrafts(ctx: Ctx, projectId: string): QuestionDraft[] {
  return (ctx.db.prepare('select * from question_drafts where project_id = ? order by node_id').all(projectId) as unknown as Row[]).map(fromRow);
}
export function getDraft(ctx: Ctx, projectId: string, nodeId: string): QuestionDraft | undefined {
  const r = ctx.db.prepare('select * from question_drafts where project_id = ? and node_id = ?').get(projectId, nodeId) as unknown as Row | undefined;
  return r ? fromRow(r) : undefined;
}
export function deleteDraft(ctx: Ctx, projectId: string, nodeId: string): boolean {
  return Number(ctx.db.prepare('delete from question_drafts where project_id = ? and node_id = ?').run(projectId, nodeId).changes) > 0;
}

/** A question can take a draft while it is open, or accepted as an assumption with nothing stated. */
export function wantsAssumption(q: Q): boolean {
  if (q.kind !== 'question' || q.status === 'retired') return false;
  const state = questionState(q);
  return state === 'open' || (state === 'assumed' && !assumedValue(q));
}

/** The requirements that raised the question (and any others its text names), not removed, in number order. */
export function requirementsFor(ctx: Ctx, projectId: string, q: Q, limit = 12): Req[] {
  const ids = new Set<string>(ctx.repo.edges(projectId, { to: q.id, type: 'raises' }).map((e) => e.from));
  for (const m of (q.data.question ?? '').matchAll(/\bREQ-\d+\b/g)) ids.add(m[0]);
  const out: Req[] = [];
  for (const id of [...ids].sort((a, b) => a.localeCompare(b, 'en', { numeric: true }))) {
    const n = ctx.repo.node<{ statement?: string }>(projectId, id);
    if (n && n.kind === 'requirement' && n.status !== 'retired' && n.data?.statement) out.push({ id, statement: n.data.statement });
  }
  return out.slice(0, limit);
}

/** The payload: only the question, why, the role and the requirement statements. */
export function assumePayload(q: Q, reqs: Req[], previous?: string): string {
  const role = q.data.readdressedTo || q.data.addressedTo || 'the named role';
  return [
    `Question ${q.id}: ${q.data.question}`,
    `Why it matters: ${q.data.why || 'not stated'}`,
    `Addressed to: ${role}`,
    `Blocking: ${q.data.blocking ? 'yes' : 'no'}`,
    '',
    reqs.length ? 'Requirements that raised it:' : 'No requirement is linked to this question.',
    ...reqs.map((r) => `${r.id}: ${r.statement}`),
    // asked to draft again: the earlier suggestion is given so the model offers a different reading, not the same words
    ...(previous ? ['', `An earlier suggestion, which the reviewer asked to replace: ${previous}`, 'Propose a different reasonable reading, or say plainly if this is the only one the requirements support.'] : []),
  ].join('\n');
}

/** Tidy what the model returned: no "Assumed:" lead-in, only ids that were sent, bounded length. */
export function cleanOutput(o: AssumeOutput, sent: string[]): { canAssume: boolean; text: string; basis: string; requirementIds: string[] } {
  const squeeze = (s: string, max: number) => { const t = s.replace(/\s+/g, ' ').trim(); return t.length > max ? `${t.slice(0, max - 1).trimEnd()}…` : t; };
  const text = squeeze(o.assumption.replace(/^\s*(?:assumed|assumption)\s*:\s*/i, ''), 1500);
  const canAssume = o.canAssume && text.length > 0;
  return { canAssume, text: canAssume ? text : '', basis: squeeze(o.basis, 500), requirementIds: [...new Set(o.requirementIds)].filter((id) => sent.includes(id)) };
}

/** Why no draft can be made right now, or undefined when a model is connected. */
export function draftUnavailable(providers: ProviderHub | undefined): string | undefined {
  if (!providers) return 'No model is connected, so nothing can be drafted. Choose from the requirements or type the assumption yourself.';
  if (providers.active().id === 'mock') return 'The app is set to the offline mock, which cannot draft a suggestion. Connect a model in Settings, or choose from the requirements or type the assumption yourself.';
  return undefined;
}

/** Ask the model for a suggested assumption and store it as a draft. The question itself is not changed. */
export async function draftAssumption(ctx: Ctx, providers: ProviderHub | undefined, project: Project, id: string, by: string, signal?: AbortSignal): Promise<QuestionDraft> {
  const why = draftUnavailable(providers);
  if (why) throw new DraftRefused('provider-unavailable', why);
  const q = ctx.repo.node<QuestionData>(project.id, id);
  if (!q || q.kind !== 'question' || q.status === 'retired') throw new DraftRefused('not-found', `There is no question ${id} in this project.`);
  if (!wantsAssumption(q)) throw new DraftRefused('conflict', `${id} already has an answer or a stated assumption, so there is nothing to draft.`);
  const reqs = requirementsFor(ctx, project.id, q);
  const earlier = getDraft(ctx, project.id, id);
  const user = assumePayload(q, reqs, earlier?.canAssume ? earlier.text : undefined);
  let res;
  try {
    res = await providers!.active().complete({
      stage: 'quality', task: 'assume', promptVersion: ASSUME_PROMPT_VERSION, system: ASSUME_SYSTEM, user, schema: assumeSchema,
      replay: { docHash: createHash('sha256').update(user).digest('hex'), chunkKey: id }, maxTokens: 1200, signal,
    });
  } catch (e) {
    if (e instanceof ProviderUnavailable || (e as { code?: string })?.code === 'provider-unavailable' || (e as { code?: string })?.code === 'no-recording') {
      throw new DraftRefused('provider-unavailable', `The model could not draft a suggestion for ${id}. ${(e as Error).message}`);
    }
    throw e;
  }
  if (res.mode === 'heuristic') throw new DraftRefused('provider-unavailable', 'No model answered, so nothing was drafted.');
  const c = cleanOutput(res.output, reqs.map((r) => r.id));
  const draft: QuestionDraft = { nodeId: id, ...c, provider: res.provider, model: res.model, createdAt: new Date().toISOString(), createdBy: by };
  ctx.db.prepare(`insert into question_drafts (project_id, node_id, can_assume, text, basis, requirement_ids, provider, model, created_at, created_by)
    values (?,?,?,?,?,?,?,?,?,?) on conflict (project_id, node_id) do update set can_assume = excluded.can_assume, text = excluded.text, basis = excluded.basis,
    requirement_ids = excluded.requirement_ids, provider = excluded.provider, model = excluded.model, created_at = excluded.created_at, created_by = excluded.created_by`)
    .run(project.id, id, c.canAssume ? 1 : 0, c.text, c.basis, JSON.stringify(c.requirementIds), draft.provider, draft.model, draft.createdAt, by);
  return draft;
}

/** Drop drafts whose question no longer wants one (answered, assumption stated, or removed). */
export function pruneDrafts(ctx: Ctx, projectId: string, ids?: string[]): number {
  let n = 0;
  for (const d of listDrafts(ctx, projectId)) {
    if (ids && !ids.includes(d.nodeId)) continue;
    const q = ctx.repo.node<QuestionData>(projectId, d.nodeId);
    if (!q || !wantsAssumption(q)) { if (deleteDraft(ctx, projectId, d.nodeId)) n++; }
  }
  return n;
}

// ---------------------------------------------------------------- drafting many, one after another
const jobs = new Map<string, DraftJob & { abort: AbortController }>();

export function jobStatus(projectId: string): DraftJob | undefined {
  const j = jobs.get(projectId);
  if (!j) return undefined;
  const { abort: _abort, ...rest } = j;
  return rest;
}
export function cancelJob(projectId: string): boolean {
  const j = jobs.get(projectId);
  if (!j?.running) return false;
  j.cancelled = true;
  j.abort.abort();
  return true;
}
/** The questions a "draft for all" run would cover: wanting an assumption and without a draft yet. */
export function pendingIds(ctx: Ctx, projectId: string): string[] {
  const have = new Set(listDrafts(ctx, projectId).map((d) => d.nodeId));
  return ctx.repo.nodes<QuestionData>(projectId, { kind: 'question' }).filter((q) => wantsAssumption(q) && !have.has(q.id))
    .map((q) => q.id).sort((a, b) => a.localeCompare(b, 'en', { numeric: true }));
}
/** Start drafting for the given questions, one at a time. Returns at once; jobStatus reports progress. */
export function startJob(ctx: Ctx, providers: ProviderHub | undefined, project: Project, ids: string[], by: string, onDone?: (job: DraftJob) => void): DraftJob {
  const why = draftUnavailable(providers);
  if (why) throw new DraftRefused('provider-unavailable', why);
  if (jobs.get(project.id)?.running) throw new DraftRefused('conflict', 'Suggestions are already being drafted for this project.');
  const job = { total: ids.length, done: 0, failed: 0, running: ids.length > 0, startedAt: new Date().toISOString(), ids: [...ids], abort: new AbortController() } as DraftJob & { abort: AbortController };
  jobs.set(project.id, job);
  void (async () => {
    let ok = 0;
    for (const id of ids) {
      if (job.abort.signal.aborted) break;
      job.current = id;
      try { await draftAssumption(ctx, providers, project, id, by, job.abort.signal); ok++; }
      catch (e) {
        if (job.abort.signal.aborted) break;
        job.failed++;
        job.error = (e as Error).message;
        // a model that is not reachable will fail every question: stop instead of trying them all
        if (e instanceof DraftRefused && e.code === 'provider-unavailable' && job.failed >= 2 && ok === 0) { job.done++; break; }
      }
      job.done++;
    }
    job.running = false; job.current = undefined;
    onDone?.(jobStatus(project.id)!);
  })();
  return jobStatus(project.id)!;
}
