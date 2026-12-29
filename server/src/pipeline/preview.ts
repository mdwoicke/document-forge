// Watch the run draft, server side: what a running stage tells anyone watching it, before anything is saved. The
// contract is shared/runpreview.ts. Previews only ever describe a run: nothing here writes to the project, and
// nothing here may throw into the run. Every public function catches, says so once in the log, and carries on.
import type { Ctx } from '../context.ts';
import type { GraphNode, NodeKind, Run } from '../../../shared/types.ts';
import {
  draftKey, PREVIEW_KEEP_MS, PREVIEW_MAX_DRAFTS, PREVIEW_MAX_IDS, PREVIEW_MAX_SENTENCES, previewTitle, runPreviewChannel,
  type DraftSource, type PreviewApplied, type PreviewBase, type PreviewDraft, type PreviewPlan, type RunPreviewEvent,
} from '../../../shared/runpreview.ts';
import { normLabel, type Chunk } from './common.ts';

/** What a part of a run reads. `label` is a noun phrase that reads after "Reading". */
export interface PartReads { label: string; sentenceIds: string[]; itemIds: string[] }

/** One item of a part's answer, as the stage describes it: labels and ids are still the ones the model gave. */
export interface RawDraft { kind: NodeKind; title: string; cites?: string[]; fromIds?: string[]; forceAssumption?: boolean }

export interface PreviewFeed {
  plan(parts: PreviewPlan['parts']): void;
  reading(part: number, of: number, reads: PartReads): void;
  /** Applies PREVIEW_MAX_DRAFTS over the whole run and sets `more`. */
  drafts(part: number, of: number, source: DraftSource, ms: number, drafts: PreviewDraft[]): void;
  applied(a: Omit<PreviewApplied, keyof PreviewBase | 'type'>): void;
  /** The run is over: keep what is held for PREVIEW_KEEP_MS, then drop it. The timer is unref'd. */
  close(): void;
}

/** The previews of recent runs, in seq order. In memory only: a restart loses them, and that is fine. */
const held = new Map<string, RunPreviewEvent[]>();

function warn(what: string, err: unknown): void {
  try { console.warn(`[preview] ${what}: ${err instanceof Error ? err.message : String(err)}`); } catch { /* a preview never fails a run */ }
}

/** Work a preview needs that is done outside the feed (a stage's own `reads` or `preview`): a failure gives `fallback`. */
export function safely<T>(what: string, fn: () => T, fallback: T): T {
  try { return fn(); } catch (err) { warn(what, err); return fallback; }
}

type WithoutBase<E> = E extends RunPreviewEvent ? Omit<E, keyof PreviewBase> : never;

export function openPreview(ctx: Ctx, run: Pick<Run, 'id' | 'stage'>): PreviewFeed {
  const events: RunPreviewEvent[] = [];
  held.set(run.id, events);
  let sent = 0;
  let closed = false;
  let warned = false;
  // One line in the log for each run, however many of its previews go wrong.
  const attempt = (fn: () => void): void => {
    try { fn(); } catch (err) {
      if (!warned) warn(`The previews of run ${run.id} are incomplete`, err);
      warned = true;
    }
  };
  const push = (body: WithoutBase<RunPreviewEvent>): void => {
    // Held before it is sent, so a listener that fails cannot leave a gap in `seq`.
    const event = { ...body, seq: events.length + 1, runId: run.id, stage: run.stage, at: new Date().toISOString() } as RunPreviewEvent;
    events.push(event);
    ctx.emit(runPreviewChannel(run.id), event);
  };
  return {
    plan: (parts) => attempt(() => push({ type: 'plan', parts })),
    reading: (part, of, reads) => attempt(() => push({
      type: 'reading', part, of, label: reads.label,
      sentenceIds: reads.sentenceIds.slice(0, PREVIEW_MAX_IDS), sentences: reads.sentenceIds.length,
      itemIds: reads.itemIds.slice(0, PREVIEW_MAX_IDS), items: reads.itemIds.length,
    })),
    drafts: (part, of, source, ms, drafts) => attempt(() => {
      const kept = drafts.slice(0, Math.max(0, PREVIEW_MAX_DRAFTS - sent));
      sent += kept.length;
      push({ type: 'drafts', part, of, source, ms, drafts: kept, more: drafts.length - kept.length });
    }),
    applied: (a) => attempt(() => push({
      type: 'applied', ...a,
      created: a.created.slice(0, PREVIEW_MAX_IDS), updated: a.updated.slice(0, PREVIEW_MAX_IDS), sentenceIds: a.sentenceIds.slice(0, PREVIEW_MAX_IDS),
    })),
    close: () => attempt(() => {
      if (closed) return;
      closed = true;
      setTimeout(() => { held.delete(run.id); }, PREVIEW_KEEP_MS).unref?.();
    }),
  };
}

/** Everything held for a run, in seq order; [] when nothing is held. */
export function previewsOf(runId: string): RunPreviewEvent[] {
  return [...(held.get(runId) ?? [])];
}

/** The distinct source sentences cited by these saved items, in item order. */
export function citedBy(ctx: Ctx, projectId: string, ids: string[]): string[] {
  return safely('The cited sentences could not be read', () => {
    const out = new Set<string>();
    for (const id of ids) for (const c of ctx.repo.node(projectId, id)?.citations ?? []) out.add(c.sentenceId);
    return [...out];
  }, []);
}

/**
 * The sentences an item with no citation of its own takes from the items it was drafted from. Mirrors
 * Writer.inheritedCitations: requirements first, other items only when no requirement is named, removed ones never.
 */
function inheritedSentences(ctx: Ctx, projectId: string, ids: string[]): string[] {
  const nodes = ids.map((id) => ctx.repo.node(projectId, id)).filter((n): n is GraphNode => !!n && n.status !== 'retired');
  const reqs = nodes.filter((n) => n.kind === 'requirement');
  const out = new Set<string>();
  for (const n of reqs.length ? reqs : nodes) {
    for (const c of n.citations) {
      if (out.size >= PREVIEW_MAX_SENTENCES) return [...out];
      out.add(c.sentenceId);
    }
  }
  return [...out];
}

/** Turns what a stage says about its output into drafts: resolves cite labels, checks ids, finds inherited sentences. */
export function toDrafts(ctx: Ctx, projectId: string, part: number, chunk: Chunk, raw: RawDraft[]): PreviewDraft[] {
  return safely(`The drafts of part ${part} could not be shown`, () => raw.map((r, i): PreviewDraft => {
    const cited = new Set<string>();
    for (const label of r.cites ?? []) {
      const hit = chunk.refs.sentences.get(normLabel(label));
      if (hit) cited.add(hit.id);
    }
    const from = new Set<string>();
    for (const rawId of r.fromIds ?? []) {
      const id = rawId.trim().toUpperCase();
      if (!from.has(id) && (chunk.refs.nodes.has(id) || ctx.repo.node(projectId, id))) from.add(id);
    }
    const fromIds = [...from];
    // The Writer gives a forced assumption no inherited citations, so its draft names no sentence either.
    const inherited = !cited.size && fromIds.length && r.forceAssumption !== true ? inheritedSentences(ctx, projectId, fromIds) : [];
    return {
      key: draftKey(part, i + 1), kind: r.kind, title: previewTitle(r.title),
      sentenceIds: cited.size ? [...cited].slice(0, PREVIEW_MAX_SENTENCES) : inherited,
      ...(inherited.length ? { inherited: true } : {}),
      fromIds,
      assumption: r.forceAssumption === true || (!cited.size && !fromIds.length),
    };
  }), []);
}

/** "3 requirements", "1 sentence". */
export const countOf = (n: number, noun: string): string => `${n} ${noun}${n === 1 ? '' : 's'}`;

/** "requirements REQ-013 to REQ-024", for a part that reads a run of requirements in id order. */
export function requirementSpan(ids: string[]): string {
  if (!ids.length) return 'no requirements';
  return ids.length === 1 ? `requirement ${ids[0]}` : `requirements ${ids[0]} to ${ids[ids.length - 1]}`;
}
