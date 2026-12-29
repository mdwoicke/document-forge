// Shared pipeline plumbing: stage order, gating, text similarity, citation label handling and the
// StageDef shape every model stage implements.
import type { z } from 'zod';
import type { Ctx } from '../context.ts';
import type { Project, StageId, StageState, GraphNode, Sentence, SourceDoc } from '../../../shared/types.ts';
import type { Writer } from './writer.ts';
import type { PartReads, RawDraft } from './preview.ts';

export const STAGE_ORDER: StageId[] = [
  'intake', 'understand', 'quality', 'design', 'backlog', 'tests', 'documents', 'plan', 'jira', 'automation', 'progress',
];

/** The stage whose approval unlocks this one. Documents, plan, jira, automation and progress all hang off tests. */
export function prerequisite(stage: StageId): StageId | null {
  switch (stage) {
    case 'intake': return null;
    case 'understand': return 'intake';
    case 'quality': return 'understand';
    case 'design': return 'quality';
    case 'backlog': return 'design';
    case 'tests': return 'backlog';
    default: return 'tests';
  }
}

/** Stages directly unlocked when `stage` is approved. */
export function successors(stage: StageId): StageId[] {
  return STAGE_ORDER.filter((s) => prerequisite(s) === stage);
}

/** Every stage downstream of `stage` (transitively). */
export function descendants(stage: StageId): StageId[] {
  const out: StageId[] = [];
  const queue = successors(stage);
  while (queue.length) {
    const s = queue.shift()!;
    if (out.includes(s)) continue;
    out.push(s);
    queue.push(...successors(s));
  }
  return out;
}

export const MODEL_TASK: Partial<Record<StageId, string>> = {
  understand: 'extract', quality: 'quality', design: 'design', backlog: 'backlog', tests: 'tests', documents: 'techspec',
};

export const STAGE_LABEL: Record<StageId, string> = {
  intake: 'Intake', understand: 'Understand', quality: 'Quality gate', design: 'Design', backlog: 'Backlog',
  tests: 'Test cases', documents: 'Documents', plan: 'Plan', jira: 'Jira', automation: 'Automation', progress: 'Test progress',
};

export function stateOf(ctx: Ctx, projectId: string, stage: StageId): StageState {
  const row = ctx.repo.stages(projectId).find((s) => s.stage === stage);
  if (row) return row.state;
  return stage === 'intake' ? 'ready' : 'locked';
}

/** A stage can run when its prerequisite is approved (intake has none). Its own stored state is not trusted for this. */
export function canRun(ctx: Ctx, projectId: string, stage: StageId): { ok: boolean; reason?: string } {
  const pre = prerequisite(stage);
  if (pre && stateOf(ctx, projectId, pre) !== 'approved') {
    return { ok: false, reason: `The ${STAGE_LABEL[stage]} stage is locked until the ${STAGE_LABEL[pre]} stage is approved.` };
  }
  if (stateOf(ctx, projectId, stage) === 'running') {
    return { ok: false, reason: `The ${STAGE_LABEL[stage]} stage is already running. Wait for it to finish before starting it again.` };
  }
  return { ok: true };
}

export class PipelineError extends Error {
  code: 'not-found' | 'invalid' | 'conflict' | 'provider-unavailable' | 'internal';
  detail?: unknown;
  constructor(code: PipelineError['code'], message: string, detail?: unknown) {
    super(message);
    this.code = code;
    this.detail = detail;
  }
}

// ---------- text helpers ----------
const STOP = new Set(['the', 'a', 'an', 'of', 'to', 'and', 'or', 'in', 'on', 'for', 'be', 'is', 'are', 'by', 'with', 'at', 'as', 'that', 'this', 'it']);

export function tokens(text: string): string[] {
  return text.toLowerCase().replace(/[^a-z0-9]+/g, ' ').split(' ').filter((t) => t && !STOP.has(t));
}

/** Token Jaccard similarity, 0..1. Two empty strings are identical. */
export function similarity(a: string, b: string): number {
  const ta = new Set(tokens(a));
  const tb = new Set(tokens(b));
  if (!ta.size && !tb.size) return 1;
  let inter = 0;
  for (const t of ta) if (tb.has(t)) inter++;
  return inter / (ta.size + tb.size - inter);
}

/** Normalise a cite label the model returned: "[S-12]", "s-12", "B:S-4", "B: S-4" -> "S-12" / "B:S-4". */
export function normLabel(label: string): string {
  return label.trim().replace(/^\[|\]$/g, '').replace(/\s+/g, '').toUpperCase();
}

export function shortHash(text: string): string {
  // FNV-1a, enough to key chunks deterministically; the provider computes its own replay hashes.
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(16).padStart(8, '0');
}

// ---------- the StageDef shape ----------
/** Maps the labels shown to the model back to graph ids. */
export interface RefMap {
  sentences: Map<string, { id: string; text: string }>; // "S-12" | "B:S-4" -> sentence id + text
  nodes: Set<string>;                                     // node ids the model may reference (REQ-001, CMP-01 ...)
}
export function emptyRefs(): RefMap { return { sentences: new Map(), nodes: new Set() }; }

export interface Chunk<I = unknown> { chunkKey: string; user: string; input: I; refs: RefMap }

export interface PlanEnv {
  ctx: Ctx;
  project: Project;
  /** Requirement ids to regenerate for (onlyStale runs). Undefined = everything. */
  scope?: Set<string>;
  /** Changed or added sentence ids from the latest approved ripple (onlyStale extract runs). */
  scopeSentences?: Set<string>;
}

export interface StagePlan<I> { docHash: string; chunks: Chunk<I>[] }

export interface StageDef<T = any, I = any> {
  stage: StageId;
  task: string;
  promptVersion: string;
  system: string;
  schema: z.ZodType<T>;
  plan(env: PlanEnv): StagePlan<I>;
  heuristic(chunk: Chunk<I>, env: PlanEnv): T;
  apply(w: Writer, results: { chunk: Chunk<I>; output: T }[], env: PlanEnv): void;
  /** Which existing nodes this stage regenerates (and may delete). Default: nodes whose `stage` is this stage. */
  owns?(n: GraphNode): boolean;
  /** What a part's answer holds, for the preview. Pure. Lists the items `apply` would put, before merging. */
  preview?(chunk: Chunk<I>, output: T): RawDraft[];
  /** What a part reads, for the preview. */
  reads?(chunk: Chunk<I>): PartReads;
}

// ---------- document helpers ----------
export function currentSentences(ctx: Ctx, doc: SourceDoc): { versionId: string; sha: string; sentences: Sentence[]; outline: import('../../../shared/types.ts').OutlineNode[] } | undefined {
  const v = ctx.repo.getDocVersion(doc.id, doc.currentVersion);
  if (!v) return undefined;
  return { versionId: v.id, sha: v.sha256, sentences: ctx.repo.sentences(v.id), outline: v.outline };
}

export function primaryOrFail(ctx: Ctx, projectId: string): SourceDoc {
  const doc = ctx.repo.primaryDoc(projectId);
  if (!doc) throw new PipelineError('invalid', 'This project has no primary document yet. Upload a BRD or FRD and mark it as primary first.');
  return doc;
}

/** sha256 of the primary document's current version: the replay address for every stage. */
export function docHashOf(ctx: Ctx, projectId: string): string {
  const doc = ctx.repo.primaryDoc(projectId);
  if (!doc) return 'no-primary-doc';
  return ctx.repo.getDocVersion(doc.id, doc.currentVersion)?.sha256 ?? 'no-primary-doc';
}

/** Requirements currently in the graph (excluding retired), in id order. */
export function requirements(ctx: Ctx, projectId: string): GraphNode<import('../../../shared/types.ts').RequirementData>[] {
  return ctx.repo.nodes<import('../../../shared/types.ts').RequirementData>(projectId, { kind: 'requirement' })
    .filter((n) => n.status !== 'retired')
    .sort((a, b) => a.id.localeCompare(b.id, 'en', { numeric: true }));
}

export function byIdOrder<T extends { id: string }>(xs: T[]): T[] {
  return [...xs].sort((a, b) => a.id.localeCompare(b.id, 'en', { numeric: true }));
}

/** Short one-line rendering of a requirement for payloads. */
export function reqLine(r: GraphNode<import('../../../shared/types.ts').RequirementData>): string {
  const d = r.data;
  const bits = [d.type, d.priority, d.capabilityRef ? `cap ${d.capabilityRef}` : '', d.sourceRef ?? '', d.actor ? `actor: ${d.actor}` : '']
    .filter(Boolean).join('; ');
  return `${r.id} (${bits}): ${d.statement}`;
}
