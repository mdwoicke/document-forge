// Change handling: when a new version of a source document arrives, diff its sentences against the
// previous version, find the requirements that change and everything downstream of them, and propose
// a ripple. Nothing changes in the graph until a human approves it.
import type { Ctx } from '../context.ts';
import type { Citation, DocType, GraphNode, NodeKind, QuestionData, RequirementData, Ripple, Sentence, SentenceDiff, StageId } from '../../../shared/types.ts';
import { PipelineError, similarity, stateOf } from './common.ts';
import { humanAnswered } from './stages/quality.ts';
import { loadGraph } from '../docs/graph.ts';
import { DOC_TYPES, blockRefs, renderFromGraph } from '../docs/registry.ts';

export const SIMILARITY_THRESHOLD = 0.6;
const REQUIREMENT_LANGUAGE = /\b(shall|must|will|should|may|is required to|are required to)\b/i;
/** A story whose title and description share at least this much wording with a new or reworded requirement is flagged for review. */
export const OVERLAP_THRESHOLD = 0.25;
/** At most this many overlapping stories are flagged per requirement change. */
export const OVERLAP_PER_REQUIREMENT = 3;

/**
 * A requirements-table row reads "Req ID: BR-002; Requirement: The system shall ...; Priority: Must". For display
 * and like-for-like comparison, keep only the requirement text, and the row id as a separate tag. Prose passes through.
 */
export function rowText(s: Pick<Sentence, 'text'> & Partial<Pick<Sentence, 'table'>>): { ref?: string; text: string } {
  let pairs: [string, string][] | undefined;
  if (s.table && s.table.headers.length && s.table.headers.length === s.table.cells.length) pairs = s.table.headers.map((h, i) => [h, s.table!.cells[i]]);
  else {
    const parts = s.text.split(/;\s+(?=[A-Z][A-Za-z0-9 ()/.,'-]{0,40}:\s)/);
    if (parts.length > 1 && parts.every((x) => /^[A-Z][A-Za-z0-9 ()/.,'-]{0,40}:\s/.test(x))) pairs = parts.map((x) => { const i = x.indexOf(':'); return [x.slice(0, i), x.slice(i + 1).trim()]; });
  }
  if (!pairs) return { text: s.text };
  const ref = pairs.find(([h, v]) => /\b(req(uirement)?\s*)?id\b/i.test(h) && /^[A-Z]{1,6}-?\d+/.test(v.trim()))?.[1].trim();
  const body = pairs.find(([h]) => /^(requirement|description|statement|rule)$/i.test(h.trim()))?.[1]
    ?? [...pairs].filter(([h]) => !/\bid\b/i.test(h)).sort((a, b) => b[1].length - a[1].length)[0]?.[1];
  return { ...(ref ? { ref } : {}), text: (body ?? s.text).trim() };
}

export function ensureRippleTable(ctx: Ctx): void {
  ctx.db.exec(`create table if not exists ripples (
    id text primary key, project_id text not null, doc_id text not null, created_at text not null, state text not null, ripple text not null)`);
  ctx.db.exec('create index if not exists ripples_project on ripples(project_id, created_at)');
}

/** Pair old and new sentences: exact hash first, then the best similarity >= 0.6 within the same section. */
export function diffSentences(before: Sentence[], after: Sentence[]): SentenceDiff[] {
  const usedOld = new Set<string>();
  const result = new Map<string, SentenceDiff>(); // keyed by new sentence id
  const byHash = new Map<string, Sentence[]>();
  for (const s of before) { if (!byHash.has(s.hash)) byHash.set(s.hash, []); byHash.get(s.hash)!.push(s); }
  for (const s of after) {
    const hit = byHash.get(s.hash)?.find((o) => !usedOld.has(o.id));
    if (hit) { usedOld.add(hit.id); result.set(s.id, { op: 'same', before: hit, after: s, similarity: 1 }); }
  }
  // Greedy best-pair matching among the rest, same section only.
  const candidates: { o: Sentence; n: Sentence; sim: number }[] = [];
  const restNew = after.filter((s) => !result.has(s.id));
  const restOld = before.filter((s) => !usedOld.has(s.id));
  for (const n of restNew) for (const o of restOld) {
    if (o.sectionPath.join('\u0001') !== n.sectionPath.join('\u0001')) continue;
    const sim = similarity(o.text, n.text);
    if (sim >= SIMILARITY_THRESHOLD) candidates.push({ o, n, sim });
  }
  candidates.sort((a, b) => b.sim - a.sim || a.n.idx - b.n.idx);
  for (const c of candidates) {
    if (usedOld.has(c.o.id) || result.has(c.n.id)) continue;
    usedOld.add(c.o.id);
    result.set(c.n.id, { op: 'changed', before: c.o, after: c.n, similarity: Math.round(c.sim * 100) / 100 });
  }
  const out: SentenceDiff[] = after.map((s) => result.get(s.id) ?? { op: 'added', after: s });
  for (const o of before) if (!usedOld.has(o.id)) out.push({ op: 'removed', before: o });
  return out;
}

/** One item flagged by a ripple: the reason, and the id path from the changed requirement that reached it. */
export interface Flag { via: string[]; reason: string }
/** A ripple as stored: the shared shape plus the items flagged for review only (parents, shared components). */
export type RippleRecord = Ripple & { review?: { nodeId: string; kind: NodeKind; title: string; reason: string; via: string[] }[] };

function jiraKeys(ctx: Ctx, projectId: string): Map<string, string> {
  const out = new Map<string, string>();
  try {
    const rows = ctx.db.prepare('select node_id, jira_key from jira_links where project_id = ?').all(projectId) as { node_id: string; jira_key: string }[];
    for (const r of rows) out.set(r.node_id, r.jira_key);
  } catch { /* the jira area has not created its table yet */ }
  return out;
}

/** Every node id a section's body refers to ("refs" arrays at any depth of its data). */
function sectionRefs(data: unknown, out = new Set<string>()): Set<string> {
  if (Array.isArray(data)) { for (const x of data) sectionRefs(x, out); return out; }
  if (data && typeof data === 'object') {
    for (const [k, v] of Object.entries(data as Record<string, unknown>)) {
      if (k === 'refs' && Array.isArray(v)) { for (const id of v) if (typeof id === 'string') out.add(id); } else sectionRefs(v, out);
    }
  }
  return out;
}

/**
 * Decide what a set of changed requirements makes stale, narrowly:
 * - an item is stale only when its own source requirements changed: its direct "derives" links (or, for an item
 *   with none, such as a subtask, its parent's sources). Questions and risks a changed requirement "raises" are
 *   stale, so the quality gate re-checks them; a question a person answered or accepted is flagged for review. Nothing cascades down "parent" into children with sources of their own;
 * - a test is stale when it verifies a changed requirement or tests a stale story;
 * - a component reached only through "implements" is stale when every story implementing it is stale, and is
 *   flagged for review when only some are;
 * - an epic or feature (a parent) is never regenerated for a child's change: it is flagged for review;
 * - a document section is stale when it refers to a stale item.
 * Returns the stale items and the review-only items, each with the id path that reached it.
 */
export function staleWalk(ctx: Ctx, projectId: string, roots: { id: string; reason: string; removedIn?: number }[]): Map<string, Flag> & { review: Map<string, Flag> } {
  const repo = ctx.repo;
  const stale = new Map<string, Flag>() as Map<string, Flag> & { review: Map<string, Flag> };
  const review = new Map<string, Flag>();
  stale.review = review;
  const changed = new Set(roots.map((r) => r.id));
  for (const r of roots) if (!stale.has(r.id)) stale.set(r.id, { via: [r.id], reason: r.reason });
  const nodes = repo.nodes(projectId).filter((n) => n.status !== 'retired');
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const edges = repo.edges(projectId);
  const removedIn = new Map(roots.filter((r) => r.removedIn).map((r) => [r.id, r.removedIn!]));
  const reasonFor = (via: string[]) => `Upstream ${via[0]} ${removedIn.has(via[0]) ? `was removed in version ${removedIn.get(via[0])}` : 'changed'} (via ${via.join(' > ')}).`;
  const mark = (map: Map<string, Flag>, id: string, via: string[]) => { if (!stale.has(id) && !map.has(id)) map.set(id, { via, reason: reasonFor(via) }); };
  const isParent = (id: string) => { const n = byId.get(id); return n?.kind === 'backlog' && ((n.data as { level?: number }).level ?? 3) <= 2; };

  // 1. Items whose own sources changed (derives), and questions and risks a changed requirement raised.
  const sources = new Map<string, string[]>();
  for (const e of edges) {
    if (e.type !== 'derives' || byId.get(e.from)?.kind !== 'requirement') continue;
    if (!sources.has(e.to)) sources.set(e.to, []);
    sources.get(e.to)!.push(e.from);
  }
  for (const [id, src] of sources) {
    const hit = src.find((r) => changed.has(r));
    if (!hit || !byId.has(id)) continue;
    mark(isParent(id) ? review : stale, id, [hit, id]);
  }
  // A question a person answered or accepted is theirs, and the quality stage never rewrites it: the person
  // re-checks their answer against the changed requirement (review) instead.
  const personAnswered = (id: string) => { const n = byId.get(id); return n?.kind === 'question' && humanAnswered(n.data as QuestionData); };
  for (const e of edges) if (e.type === 'raises' && changed.has(e.from) && byId.has(e.to)) mark(personAnswered(e.to) ? review : stale, e.to, [e.from, e.to]);

  // 2. Children with no sources of their own follow their parent (subtasks follow their story), level by level.
  const childrenOf = new Map<string, string[]>();
  for (const e of edges) if (e.type === 'parent') { if (!childrenOf.has(e.from)) childrenOf.set(e.from, []); childrenOf.get(e.from)!.push(e.to); }
  const queue = [...stale.keys()];
  while (queue.length) {
    const id = queue.shift()!;
    for (const child of childrenOf.get(id) ?? []) {
      if (sources.has(child) || stale.has(child) || !byId.has(child)) continue;
      stale.set(child, { via: [...stale.get(id)!.via, child], reason: reasonFor([...stale.get(id)!.via, child]) });
      queue.push(child);
    }
  }
  // Parents of stale backlog items are flagged for review, never regenerated.
  for (const e of edges) if (e.type === 'parent' && stale.has(e.to) && isParent(e.from)) mark(review, e.from, [...stale.get(e.to)!.via, e.from]);

  // 3. Tests: verify a changed requirement, or test a stale story.
  for (const e of edges) {
    if (e.type === 'verifies' && changed.has(e.to) && byId.get(e.from)?.kind === 'test') mark(stale, e.from, [e.to, e.from]);
  }
  for (const e of edges) {
    if (e.type === 'tests' && stale.has(e.to) && byId.get(e.from)?.kind === 'test') mark(stale, e.from, [...stale.get(e.to)!.via, e.from]);
  }

  // 4. Components reached through "implements": stale when every implementing story is stale, else review.
  const implementers = new Map<string, string[]>();
  for (const e of edges) if (e.type === 'implements') { if (!implementers.has(e.to)) implementers.set(e.to, []); implementers.get(e.to)!.push(e.from); }
  for (const [comp, stories] of implementers) {
    if (stale.has(comp) || !byId.has(comp)) continue;
    const staleStories = stories.filter((s) => stale.has(s));
    if (!staleStories.length) continue;
    const via = [...stale.get(staleStories[0])!.via, comp];
    if (staleStories.length === stories.length) mark(stale, comp, via); else mark(review, comp, via);
  }

  // 5. Document sections that refer to a stale item.
  for (const n of nodes) {
    if (n.kind !== 'section' || stale.has(n.id)) continue;
    const hit = [...sectionRefs(n.data)].find((id) => stale.has(id));
    if (hit) mark(stale, n.id, [...stale.get(hit)!.via, n.id]);
  }
  for (const id of review.keys()) if (stale.has(id)) review.delete(id);
  return stale;
}

/**
 * The documents a ripple makes stale, and how many of each one's items are stale: every document is rendered from
 * the graph as it stands and a document counts only when one of its blocks, rows or list items refers to a stale
 * item (the same rule the documents screen uses once the ripple is approved). New requirements have no item yet;
 * they will appear in the documents that list every requirement (traceability matrix, technical specification).
 */
export function staleDocuments(ctx: Ctx, projectId: string, staleIds: Set<string>, added = 0): Partial<Record<DocType, number>> {
  const out: Partial<Record<DocType, number>> = {};
  if (!staleIds.size && !added) return out;
  let g: ReturnType<typeof loadGraph>;
  try { g = loadGraph(ctx, projectId); } catch { return out; }
  for (const { type } of DOC_TYPES) {
    let refs: Set<string>;
    try { refs = new Set(renderFromGraph(g, type).blocks.flatMap(blockRefs)); } catch { continue; }
    let n = 0;
    for (const id of refs) if (staleIds.has(id)) n++;
    if (added && (type === 'rtm' || type === 'tech-spec')) n += added;
    if (n) out[type] = n;
  }
  return out;
}

/**
 * Stories that may overlap a new or reworded requirement: existing stories, not already stale or flagged, that share
 * wording with the new sentence (token similarity against the title, the description, or both, whichever is
 * highest). Each story goes to the requirement it matches best; at most a few per requirement, strongest first.
 */
export function overlapReview(ctx: Ctx, projectId: string, changes: Ripple['requirementChanges'], exclude: Set<string>): NonNullable<RippleRecord['review']> {
  const stories = ctx.repo.nodes<{ level?: number; description?: string }>(projectId, { kind: 'backlog' })
    .filter((n) => n.status !== 'retired' && (n.data.level ?? 3) === 3 && !exclude.has(n.id));
  const targets: { c: Ripple['requirementChanges'][number]; name: string }[] = [];
  const seen = new Set<string>();
  for (const c of changes) {
    if (c.change === 'removed' || !c.sourceAfter) continue;
    const key = c.sentenceIds.join('|');
    if (seen.has(key)) continue; // several requirements drawn from one reworded sentence: check its neighbours once
    seen.add(key);
    targets.push({ c, name: c.ref ?? c.nodeId ?? `S-${c.sentenceIds[0]?.split(':').pop()}` });
  }
  const pairs: { t: number; s: (typeof stories)[number]; sim: number }[] = [];
  targets.forEach(({ c }, t) => {
    for (const s of stories) {
      const desc = s.data.description ?? '';
      const sim = Math.max(similarity(c.sourceAfter!, `${s.title} ${desc}`), similarity(c.sourceAfter!, s.title), desc ? similarity(c.sourceAfter!, desc) : 0);
      if (sim >= OVERLAP_THRESHOLD) pairs.push({ t, s, sim });
    }
  });
  pairs.sort((a, b) => b.sim - a.sim || a.t - b.t || a.s.id.localeCompare(b.s.id, 'en', { numeric: true }));
  const taken = new Set<string>();
  const per = new Map<number, number>();
  const out: (NonNullable<RippleRecord['review']>[number] & { t: number; sim: number })[] = [];
  for (const p of pairs) {
    if (taken.has(p.s.id) || (per.get(p.t) ?? 0) >= OVERLAP_PER_REQUIREMENT) continue;
    taken.add(p.s.id); per.set(p.t, (per.get(p.t) ?? 0) + 1);
    const { c, name } = targets[p.t];
    out.push({ nodeId: p.s.id, kind: p.s.kind, title: p.s.title, reason: `May overlap ${c.change === 'added' ? 'new' : 'reworded'} requirement ${name}.`, via: [...(c.nodeId ? [c.nodeId] : []), p.s.id], t: p.t, sim: p.sim });
  }
  return out.sort((a, b) => a.t - b.t || b.sim - a.sim).map(({ t: _t, sim: _s, ...r }) => r);
}

function rippleId(): string { return 'rip_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8); }

function save(ctx: Ctx, r: Ripple): void {
  ensureRippleTable(ctx);
  ctx.db.prepare('insert or replace into ripples (id, project_id, doc_id, created_at, state, ripple) values (?,?,?,?,?,?)')
    .run(r.id, r.projectId, r.docId, r.createdAt, r.state, JSON.stringify(r));
}

export function proposeRipple(ctx: Ctx, projectId: string, docId: string, fromVersion: number, toVersion: number): RippleRecord {
  const doc = ctx.repo.getDoc(projectId, docId);
  if (!doc) throw new PipelineError('not-found', 'That document does not exist in this project.');
  const vFrom = ctx.repo.getDocVersion(docId, fromVersion);
  const vTo = ctx.repo.getDocVersion(docId, toVersion);
  if (!vFrom || !vTo) throw new PipelineError('not-found', `Version ${!vFrom ? fromVersion : toVersion} of "${doc.name}" does not exist.`);
  const diffs = diffSentences(ctx.repo.sentences(vFrom.id), ctx.repo.sentences(vTo.id));
  const counts = { added: 0, changed: 0, removed: 0, same: 0 };
  for (const d of diffs) counts[d.op]++;
  const changedOld = new Map<string, SentenceDiff>();
  for (const d of diffs) if ((d.op === 'changed' || d.op === 'removed') && d.before) changedOld.set(d.before.id, d);

  const reqs = ctx.repo.nodes<RequirementData>(projectId, { kind: 'requirement' }).filter((r) => r.status !== 'retired');
  const requirementChanges: Ripple['requirementChanges'] = [];
  const roots: { id: string; reason: string; removedIn?: number }[] = [];
  const label = (d: SentenceDiff) => { const ref = rowText(d.before ?? d.after!).ref; return `S-${(d.before ?? d.after)!.idx}${ref ? ` (${ref})` : ''}`; };
  for (const r of reqs) {
    const hits = r.citations.map((c) => changedOld.get(c.sentenceId)).filter((d): d is SentenceDiff => !!d);
    if (!hits.length) continue;
    const ownOnThisDoc = r.citations.filter((c) => ctx.repo.sentence(c.sentenceId)?.docVersionId === vFrom.id);
    const allRemoved = hits.every((h) => h.op === 'removed') && hits.length >= ownOnThisDoc.length;
    const change = allRemoved ? 'removed' : 'changed';
    const after = hits.filter((h) => h.after).map((h) => h.after!.text).join(' ');
    // The old and the new source sentence, both raw from the document, so the diff shows only what the business changed.
    const sourceBefore = hits.map((h) => rowText(h.before!).text).join(' ');
    const sourceAfter = hits.filter((h) => h.after).map((h) => rowText(h.after!).text).join(' ');
    const ref = rowText(hits[0].before!).ref;
    const reworded = hits.filter((h) => h.op === 'changed');
    const reason = change === 'removed'
      ? `Removed in version ${toVersion}.`
      : `Its source sentence ${(reworded.length ? reworded : hits).map(label).join(', ')} was reworded in version ${toVersion}.`;
    requirementChanges.push({
      nodeId: r.id, change, before: r.data.statement, ...(after ? { after } : {}), sentenceIds: hits.map((h) => h.before!.id),
      ...(ref ? { ref } : {}), sourceBefore, ...(sourceAfter ? { sourceAfter } : {}), reason,
    });
    roots.push({ id: r.id, reason, ...(change === 'removed' ? { removedIn: toVersion } : {}) });
  }
  for (const d of diffs) {
    if (d.op === 'added' && d.after && d.after.kind !== 'heading' && REQUIREMENT_LANGUAGE.test(d.after.text)) {
      const row = rowText(d.after);
      requirementChanges.push({ change: 'added', after: d.after.text, sentenceIds: [d.after.id], ...(row.ref ? { ref: row.ref } : {}), sourceAfter: row.text, reason: `New in version ${toVersion}.` });
    }
  }
  const walk = staleWalk(ctx, projectId, roots);
  const jira = jiraKeys(ctx, projectId);
  const review: NonNullable<RippleRecord['review']> = [];
  for (const [id, info] of walk.review) {
    const n = ctx.repo.node(projectId, id);
    if (n) review.push({ nodeId: id, kind: n.kind, title: n.title, reason: `Review: ${info.reason}`, via: info.via });
  }
  const stale: Ripple['stale'] = [];
  for (const [id, info] of walk) {
    const n = ctx.repo.node(projectId, id);
    if (!n) continue;
    stale.push({ nodeId: id, kind: n.kind, title: n.title, reason: info.reason, via: info.via, humanEdited: n.humanEdited, ...(jira.has(id) ? { jiraKey: jira.get(id) } : {}) });
  }
  review.push(...overlapReview(ctx, projectId, requirementChanges, new Set([...walk.keys(), ...review.map((x) => x.nodeId)])));
  const staleDocItems = staleDocuments(ctx, projectId, new Set(walk.keys()), requirementChanges.filter((c) => c.change === 'added').length);
  const staleDocs = Object.keys(staleDocItems) as DocType[];
  // Keep the non-same entries plus one sentence of context either side of each change.
  const keep = new Set<number>();
  const afterList = diffs.filter((d) => d.op !== 'removed');
  afterList.forEach((d, i) => { if (d.op !== 'same') { keep.add(i - 1); keep.add(i); keep.add(i + 1); } });
  const sentenceDiffs = [...afterList.filter((_, i) => keep.has(i)), ...diffs.filter((d) => d.op === 'removed')];
  const ripple: RippleRecord = {
    id: rippleId(), projectId, docId, fromVersion, toVersion, createdAt: new Date().toISOString(), state: 'proposed',
    diff: counts, sentenceDiffs, requirementChanges, stale, staleDocs: staleDocs.sort(), staleDocItems, review,
  };
  save(ctx, ripple);
  ctx.emit(`project:${projectId}:ripple`, { id: ripple.id });
  return ripple;
}

export function listRipples(ctx: Ctx, projectId: string): Ripple[] {
  ensureRippleTable(ctx);
  const rows = ctx.db.prepare('select ripple from ripples where project_id = ? order by created_at desc').all(projectId) as { ripple: string }[];
  return rows.map((r) => JSON.parse(r.ripple) as Ripple);
}

export function getRipple(ctx: Ctx, projectId: string, id: string): Ripple | undefined {
  ensureRippleTable(ctx);
  const row = ctx.db.prepare('select ripple from ripples where project_id = ? and id = ?').get(projectId, id) as { ripple: string } | undefined;
  return row ? JSON.parse(row.ripple) as Ripple : undefined;
}

export function approveRipple(ctx: Ctx, projectId: string, id: string, by: string): Ripple {
  const r = getRipple(ctx, projectId, id);
  if (!r) throw new PipelineError('not-found', 'That change ripple does not exist.');
  if (r.state !== 'proposed') throw new PipelineError('conflict', `That ripple was already ${r.state}.`);
  const vFrom = ctx.repo.getDocVersion(r.docId, r.fromVersion);
  const vTo = ctx.repo.getDocVersion(r.docId, r.toVersion);
  if (!vFrom || !vTo) throw new PipelineError('not-found', 'One of the document versions in this ripple no longer exists.');
  // Recompute the full pairing (the stored diff keeps only changes and context).
  const diffs = diffSentences(ctx.repo.sentences(vFrom.id), ctx.repo.sentences(vTo.id));
  const repoint = new Map<string, Sentence>();
  for (const d of diffs) if ((d.op === 'same' || d.op === 'changed') && d.before && d.after) repoint.set(d.before.id, d.after);
  const affectedStages = new Set<StageId>();
  ctx.repo.transaction(() => {
    for (const n of ctx.repo.nodes(projectId)) {
      if (!n.citations.some((c) => repoint.has(c.sentenceId))) continue;
      const citations: Citation[] = n.citations.map((c) => {
        const to = repoint.get(c.sentenceId);
        return to ? { sentenceId: to.id, quote: to.text.length > 240 ? to.text.slice(0, 237) + '...' : to.text } : c;
      });
      ctx.repo.updateNode(projectId, n.id, { citations }, by);
    }
    for (const s of r.stale) {
      const n = ctx.repo.node(projectId, s.nodeId);
      if (!n || n.status === 'retired') continue; // a removed item stays removed
      ctx.repo.updateNode(projectId, n.id, { status: 'stale', staleReason: s.reason }, by);
      affectedStages.add(n.stage);
    }
    for (const c of r.requirementChanges) {
      if (!c.nodeId) continue;
      const n = ctx.repo.node<RequirementData>(projectId, c.nodeId) as GraphNode<RequirementData> | undefined;
      if (!n) continue;
      ctx.repo.updateNode(projectId, n.id, { data: { ...n.data, change: c.change, previousStatement: n.data.statement } }, by);
    }
    if (r.requirementChanges.length) affectedStages.add('understand');
    if (r.staleDocs.length) affectedStages.add('documents');
    for (const st of affectedStages) {
      if (st === 'intake') continue;
      const cur = stateOf(ctx, projectId, st);
      if (cur === 'approved' || cur === 'awaiting-approval' || cur === 'error') ctx.repo.setStage(projectId, st, { state: 'stale' });
    }
    r.state = 'approved';
    // When and by whom, for the Change screen (read back by presentRipple; never part of a model request).
    r.approvedAt = new Date().toISOString();
    r.approvedBy = by;
    save(ctx, r);
  });
  ctx.repo.audit({ userId: by, projectId, action: 'ripple.approve', target: id, detail: `${r.stale.length} item(s) marked stale; stages: ${[...affectedStages].join(', ') || 'none'}.` });
  ctx.emit(`project:${projectId}:stages`, { ripple: id });
  return r;
}

export function dismissRipple(ctx: Ctx, projectId: string, id: string, by: string): Ripple {
  const r = getRipple(ctx, projectId, id);
  if (!r) throw new PipelineError('not-found', 'That change ripple does not exist.');
  if (r.state !== 'proposed') throw new PipelineError('conflict', `That ripple was already ${r.state}.`);
  r.state = 'dismissed';
  save(ctx, r);
  ctx.repo.audit({ userId: by, projectId, action: 'ripple.dismiss', target: id });
  return r;
}
