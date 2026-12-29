// Writes a stage's output into the graph. Handles, for every stage alike:
// - citation resolution (labels -> sentence ids; unknown labels dropped),
// - assumption flagging (no valid citation and no valid requirement ref -> assumption, confidence low),
// - regeneration: an existing node of the stage that matches a new item is updated in place (keeping its
//   id, so traces and Jira links survive); a human-edited match is never overwritten, a proposal is
//   stored instead; unmatched old generated nodes are deleted when the writer finishes.
// - removed items stay removed: a new item that matches an item a person removed (status 'retired') is dropped,
//   the removed item is left exactly as it is (no update, no proposal, no new links), and it is never deleted,
//   so its id is never reused. New items whose only parent or source is such an item are dropped too.
import type { Ctx } from '../context.ts';
import type { Citation, Confidence, EdgeType, GraphNode, NodeKind, Origin, StageId } from '../../../shared/types.ts';
import { normLabel, similarity, type RefMap } from './common.ts';
import { createProposal, type ProposedNode } from './proposals.ts';

export interface PutSpec {
  kind: NodeKind;
  title: string;
  data: Record<string, unknown>;
  cites?: string[];          // sentence labels as shown to the model
  reqRefs?: string[];        // requirement (or other node) ids this item derives from
  confidence?: Confidence;
  refs?: RefMap;             // label map of the chunk the item came from
  id?: string;               // explicit id (capabilities: CAP-<number>)
  forceAssumption?: boolean; // the model said "implied, not stated"
}

const VOLATILE_KEYS = new Set(['quality', 'invest', 'sprint', 'rank', 'change', 'previousStatement', 'answer', 'answeredBy', 'answeredAt']);

function stableData(d: unknown): string {
  if (!d || typeof d !== 'object') return JSON.stringify(d ?? null);
  const o = d as Record<string, unknown>;
  const keys = Object.keys(o).filter((k) => !VOLATILE_KEYS.has(k) && o[k] !== undefined).sort();
  return JSON.stringify(keys.map((k) => [k, o[k]]));
}

/** A stable identity for matching regenerated items to existing nodes, when the kind has one. */
export function matchKeyOf(kind: NodeKind, title: string, data: Record<string, unknown>): string | undefined {
  switch (kind) {
    case 'requirement': return data.sourceRef ? `src:${String(data.sourceRef).toUpperCase()}` : undefined;
    case 'capability': return data.number ? `cap:${data.number}` : undefined;
    case 'section': return data.sectionKey ? `sec:${data.docType}:${data.sectionKey}` : undefined;
    case 'data-element': return data.name ? `de:${String(data.record ?? '')}:${String(data.name).toLowerCase()}` : undefined;
    case 'term': return `term:${title.toLowerCase()}`;
    case 'backlog': {
      if (data.level === 0) return 'backlog:root';
      // Epics and features carry their capability number as a label: one epic per capability.
      const cap = Array.isArray(data.labels) ? (data.labels as unknown[]).find((l) => typeof l === 'string' && l.startsWith('capability-')) : undefined;
      return (data.level === 1 || data.level === 2) && cap ? `backlog:${data.level}:${cap}` : undefined;
    }
    default: return undefined;
  }
}

function textOf(kind: NodeKind, title: string, data: Record<string, unknown>): string {
  if (kind === 'requirement' && typeof data.statement === 'string') return data.statement;
  if (kind === 'question' && typeof data.question === 'string') return data.question;
  return title;
}

export class Writer {
  ctx: Ctx; projectId: string; stage: StageId; runId: string; by: string; origin: Origin;
  created = 0; updated = 0; proposals = 0; flagged = 0; deleted = 0; unchanged = 0;
  /** Regenerated items that matched a removed item (kept removed, new one dropped), plus new items dropped with them. */
  stayedRemoved = 0;
  /** Ids of removed items that a regenerated item matched. */
  keptRemoved = new Set<string>();
  /** Links that existed to or from removed items when the run started: only these may be written again. */
  private removedLinks = new Set<string>();
  /** New items the stage tried to hang under a removed item (id -> the removed ids). */
  private underRemoved = new Map<string, Set<string>>();
  /** Ids of nodes written (created, updated or protected) by this run. */
  touched = new Set<string>();
  /** Ids of nodes this run created (as opposed to matched). */
  createdIds = new Set<string>();
  /** Ids of existing nodes this run changed. Matched and left the same, or left for a person to decide, is not a change. */
  changedIds = new Set<string>();
  private pool: GraphNode[];
  private mutable: (n: GraphNode) => boolean;
  private claimed = new Set<string>();
  private defaultRefs: RefMap;

  /**
   * `pool` is every existing node the stage owns (matching runs against all of them); `mutable` says which of
   * them this run may update or delete (all of them normally; only stale ones on a stale-only run). A new item
   * that matches a node outside the mutable set reuses that node untouched.
   */
  constructor(ctx: Ctx, projectId: string, stage: StageId, runId: string, by: string, origin: Origin, pool: GraphNode[], defaultRefs: RefMap, mutable: (n: GraphNode) => boolean = () => true) {
    this.ctx = ctx; this.projectId = projectId; this.stage = stage; this.runId = runId; this.by = by; this.origin = origin;
    this.pool = pool; this.defaultRefs = defaultRefs; this.mutable = mutable;
    const removed = new Set(ctx.repo.nodes(projectId, { status: 'retired' }).map((n) => n.id));
    if (removed.size) {
      for (const e of ctx.repo.edges(projectId)) if (removed.has(e.from) || removed.has(e.to)) this.removedLinks.add(`${e.from}|${e.to}|${e.type}`);
    }
  }

  /** Whether an existing node is part of this run's regeneration set (may be updated or deleted). */
  inPool(id: string): boolean { return this.pool.some((n) => n.id === id && this.mutable(n)); }

  resolveCites(labels: string[] | undefined, refs?: RefMap): Citation[] {
    const map = (refs ?? this.defaultRefs).sentences;
    const out: Citation[] = [];
    const seen = new Set<string>();
    for (const raw of labels ?? []) {
      const hit = map.get(normLabel(raw));
      if (!hit || seen.has(hit.id)) continue;
      seen.add(hit.id);
      out.push({ sentenceId: hit.id, quote: hit.text.length > 240 ? hit.text.slice(0, 237) + '...' : hit.text });
    }
    return out;
  }

  /** Source sentences of the referenced requirements (other cited nodes when no requirement is referenced), at most 4. */
  inheritedCitations(ids: string[], max = 4): Citation[] {
    const nodes = ids.map((id) => this.ctx.repo.node(this.projectId, id)).filter((n): n is GraphNode => !!n && n.status !== 'retired');
    const reqs = nodes.filter((n) => n.kind === 'requirement');
    const out: Citation[] = [];
    const seen = new Set<string>();
    for (const n of reqs.length ? reqs : nodes) {
      for (const c of n.citations) {
        if (out.length >= max) return out;
        if (seen.has(c.sentenceId)) continue;
        seen.add(c.sentenceId);
        out.push({ sentenceId: c.sentenceId, ...(c.quote ? { quote: c.quote } : {}) });
      }
    }
    return out;
  }

  /** Node ids that exist (in the chunk's ref set or the graph). */
  validRefs(ids: string[] | undefined, refs?: RefMap): string[] {
    const set = (refs ?? this.defaultRefs).nodes;
    const out: string[] = [];
    for (const raw of ids ?? []) {
      const id = raw.trim().toUpperCase();
      if (out.includes(id)) continue;
      if (set.has(id) || this.ctx.repo.node(this.projectId, id)) out.push(id);
    }
    return out;
  }

  private findMatch(kind: NodeKind, title: string, data: Record<string, unknown>, citations: Citation[]): GraphNode | undefined {
    const free = this.pool.filter((n) => n.kind === kind && !this.claimed.has(n.id)
      && (kind !== 'backlog' || (n.data as Record<string, unknown>).level === data.level));
    if (!free.length) return undefined;
    const key = matchKeyOf(kind, title, data);
    const text = textOf(kind, title, data);
    if (key) {
      // Several nodes can share a key (the atomic parts of one compound source requirement share its sourceRef):
      // take the most similar of them.
      const hits = free.filter((n) => matchKeyOf(n.kind, n.title, n.data as Record<string, unknown>) === key);
      if (hits.length === 1) return hits[0];
      if (hits.length > 1) return hits.reduce((best, n) => (similarity(text, textOf(n.kind, n.title, n.data as Record<string, unknown>)) > similarity(text, textOf(best.kind, best.title, best.data as Record<string, unknown>)) ? n : best));
      // A keyed kind with a key that does not match is a different item (capability 2.1 is not 2.2).
      if (kind === 'capability' || kind === 'section') return undefined;
    }
    let best: GraphNode | undefined; let bestScore = 0;
    for (const n of free) {
      const s = similarity(text, textOf(n.kind, n.title, n.data as Record<string, unknown>));
      if (s > bestScore) { bestScore = s; best = n; }
    }
    if (best && bestScore >= 0.75) return best;
    const mine = new Set(citations.map((c) => c.sentenceId));
    if (mine.size) {
      let bestShared: GraphNode | undefined; let bestSim = -1;
      for (const n of free) {
        if (!n.citations.some((c) => mine.has(c.sentenceId))) continue;
        const s = similarity(text, textOf(n.kind, n.title, n.data as Record<string, unknown>));
        if (s >= 0.4 && s > bestSim) { bestSim = s; bestShared = n; }
      }
      if (bestShared) return bestShared;
    }
    return undefined;
  }

  /** Create or update one node and return its id. */
  put(spec: PutSpec): string {
    const repo = this.ctx.repo;
    let citations = this.resolveCites(spec.cites, spec.refs);
    const reqRefs = this.validRefs(spec.reqRefs, spec.refs);
    // An item the model grounded only on requirement ids cites the source sentences of those requirements, so
    // every generated item can be followed back to a sentence (or is flagged as an assumption).
    if (!citations.length && reqRefs.length && spec.forceAssumption !== true) citations = this.inheritedCitations(reqRefs);
    const assumption = spec.forceAssumption === true || (citations.length === 0 && reqRefs.length === 0);
    let confidence: Confidence = spec.confidence ?? 'medium';
    if (assumption || this.origin === 'heuristic') confidence = 'low';
    if (assumption) this.flagged++;
    const title = spec.title.trim().slice(0, 300) || '(untitled)';
    let match: GraphNode | undefined;
    if (spec.id) {
      // An explicit id (CAP-2.1) that already exists is that item: reuse it, never create a second one.
      const existing = repo.node(this.projectId, spec.id);
      if (existing && (this.claimed.has(existing.id) || !this.pool.some((n) => n.id === existing.id))) {
        this.claimed.add(existing.id);
        return existing.id;
      }
      match = existing;
    }
    match ??= this.findMatch(spec.kind, title, spec.data, citations);
    if (match && match.status === 'retired') {
      // A person removed this item: it stays removed, and the regenerated copy is dropped.
      this.claimed.add(match.id);
      this.keptRemoved.add(match.id);
      this.stayedRemoved++;
      if (assumption) this.flagged--;
      return match.id;
    }
    if (match && !this.mutable(match)) {
      // Outside this run's scope (not stale): keep it exactly as it is.
      this.claimed.add(match.id);
      this.unchanged++;
      return match.id;
    }
    if (match) {
      this.claimed.add(match.id);
      this.touched.add(match.id);
      const differs = match.title !== title || stableData(match.data) !== stableData(spec.data)
        || JSON.stringify(match.citations.map((c) => c.sentenceId).sort()) !== JSON.stringify(citations.map((c) => c.sentenceId).sort());
      if (match.humanEdited) {
        if (differs) {
          const proposed: ProposedNode = { title, data: { ...(match.data as object), ...spec.data }, citations, confidence, assumption };
          createProposal(this.ctx, this.projectId, match.id, proposed, this.runId, this.stage);
          this.proposals++;
        } else this.unchanged++;
        if (match.status === 'stale') repo.updateNode(this.projectId, match.id, { status: 'draft', staleReason: undefined }, this.by);
        return match.id;
      }
      // Keep volatile fields that other stages own (quality scores, sprint, change marks) when updating in place.
      const keep: Record<string, unknown> = {};
      for (const k of VOLATILE_KEYS) {
        const v = (match.data as Record<string, unknown>)[k];
        if (v !== undefined && spec.data[k] === undefined) keep[k] = v;
      }
      this.clearOwnedEdges(match.id);
      repo.updateNode(this.projectId, match.id, {
        title, data: { ...keep, ...spec.data }, citations, confidence, assumption, status: 'draft', staleReason: undefined,
      }, this.by);
      if (differs) { this.updated++; this.changedIds.add(match.id); } else this.unchanged++;
      return match.id;
    }
    const node = repo.createNode(this.projectId, {
      id: spec.id, kind: spec.kind, title, data: spec.data, status: 'draft', origin: this.origin, confidence, assumption,
      citations, stage: this.stage, runId: this.runId,
    }, this.by);
    this.created++;
    this.touched.add(node.id);
    this.createdIds.add(node.id);
    return node.id;
  }

  /** Before a reused node gets fresh edges, drop the edges this kind of stage writes for it. */
  private clearOwnedEdges(id: string): void {
    const repo = this.ctx.repo;
    for (const e of repo.edges(this.projectId, { to: id, type: ['derives', 'raises', 'parent'] })) repo.removeEdge(this.projectId, e.id);
    for (const e of repo.edges(this.projectId, { from: id, type: ['parent', 'implements', 'verifies', 'tests', 'depends-on'] })) repo.removeEdge(this.projectId, e.id);
  }

  edge(from: string | undefined, to: string | undefined, type: EdgeType, note?: string): void {
    if (!from || !to || from === to) return;
    const a = this.ctx.repo.node(this.projectId, from); const b = this.ctx.repo.node(this.projectId, to);
    if (!a || !b) return;
    if (a.status === 'retired' || b.status === 'retired') {
      // A removed item gains no new links. A link it already had (a live child a person kept) may be written again.
      if (this.removedLinks.has(`${from}|${to}|${type}`)) this.ctx.repo.addEdge(this.projectId, from, to, type, note);
      else {
        // Remember new items the stage hung under a removed item: finish() drops them when that was their only support.
        const down = ['verifies', 'tests', 'defect-of'].includes(type) ? a : b;
        const removedEnd = down === a ? b : a;
        if (removedEnd.status === 'retired' && down.status !== 'retired' && this.createdIds.has(down.id) && ['parent', 'derives', 'raises', 'verifies', 'tests'].includes(type)) {
          (this.underRemoved.get(down.id) ?? this.underRemoved.set(down.id, new Set()).get(down.id)!).add(removedEnd.id);
        }
      }
      return;
    }
    this.ctx.repo.addEdge(this.projectId, from, to, type, note);
  }

  /**
   * Delete pool nodes that no new item claimed, unless a human edited them or a person removed them (a removed
   * item is never deleted, so its id is never given to another item). Then drop new items that the stage hung
   * only under removed items: they would come back as orphans of something a person removed.
   */
  finish(): void {
    for (const n of this.pool) {
      if (this.claimed.has(n.id) || n.humanEdited || n.status === 'retired' || !this.mutable(n)) continue;
      this.ctx.repo.deleteNode(this.projectId, n.id);
      this.deleted++;
    }
    const UP_IN: EdgeType[] = ['parent', 'derives', 'raises'];
    const UP_OUT: EdgeType[] = ['verifies', 'tests'];
    // Repeat so that a new sub-task under a dropped new story goes too.
    for (let changed = true; changed;) {
      changed = false;
      for (const [id] of this.underRemoved) {
        if (!this.ctx.repo.node(this.projectId, id)) { this.underRemoved.delete(id); continue; }
        const liveUp = [
          ...this.ctx.repo.edges(this.projectId, { to: id, type: UP_IN }).map((e) => e.from),
          ...this.ctx.repo.edges(this.projectId, { from: id, type: UP_OUT }).map((e) => e.to),
        ].some((u) => { const n = this.ctx.repo.node(this.projectId, u); return !!n && n.status !== 'retired'; });
        if (liveUp) { this.underRemoved.delete(id); continue; }
        // Children of the dropped item that were also new and hung only under it go with it.
        for (const e of this.ctx.repo.edges(this.projectId, { from: id, type: UP_IN })) {
          if (this.createdIds.has(e.to)) (this.underRemoved.get(e.to) ?? this.underRemoved.set(e.to, new Set()).get(e.to)!).add(id);
        }
        for (const e of this.ctx.repo.edges(this.projectId, { to: id, type: UP_OUT })) {
          if (this.createdIds.has(e.from)) (this.underRemoved.get(e.from) ?? this.underRemoved.set(e.from, new Set()).get(e.from)!).add(id);
        }
        this.ctx.repo.deleteNode(this.projectId, id);
        this.underRemoved.delete(id);
        this.createdIds.delete(id); this.touched.delete(id);
        this.created--; this.stayedRemoved++;
        changed = true;
      }
    }
  }
}
