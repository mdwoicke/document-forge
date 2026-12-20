// Document refresh (shared/refresh.ts): which documents differ from their last saved version and why, which drafted
// sections need the model to write them again first, and saving every changed document as a new version in one go,
// with the deltas kept per document. Every document is rendered once per request. No model calls here: re-drafting
// goes through the existing stage run (onlyStale) and its approval.
import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type { Ctx } from '../context.ts';
import type { DocBlock, DocModel, DocType, GraphNode, QuestionData, SectionData, StageId } from '../../../shared/types.ts';
import type {
  BlockDelta, Cause, DocDelta, DocImpact, RedraftSection, RedraftStep, RefreshBatch, RefreshBatchSummary, RefreshPlan,
} from '../../../shared/refresh.ts';
import { DOC_TYPES, blockRefs } from './registry.ts';
import { loadGraph, type Graph } from './graph.ts';
import { deletedHigh, ensureDocTables, getDoc, hashBlocks, type ServedBlock } from './store.ts';
import { displayNames } from '../routes/present.ts';
import { STAGE_LABEL, STAGE_ORDER } from '../pipeline/common.ts';
import { CONTEXT_TYPES } from '../pipeline/stages/quality.ts';

export class RefreshError extends Error {
  code: 'not-found' | 'invalid' | 'conflict';
  detail?: unknown;
  constructor(code: RefreshError['code'], message: string, detail?: unknown) { super(message); this.code = code; this.detail = detail; }
}

// =====================================================================================================================
// Tables
// =====================================================================================================================

const ready = new WeakSet<DatabaseSync>();
export function ensureRefreshTables(db: DatabaseSync): void {
  if (ready.has(db)) return;
  db.exec(`
    create table if not exists doc_refresh_batches (
      id text primary key, project_id text not null, seq integer not null, at text not null,
      by_id text not null, by_name text not null, note text not null default '',
      docs integer not null, counts text not null, documents text not null, unchanged text not null
    );
    create index if not exists doc_refresh_batches_project on doc_refresh_batches(project_id, at);
  `);
  ready.add(db);
}

// =====================================================================================================================
// Readable text, the volatile-text mask and block deltas (pure)
// =====================================================================================================================

const MONTHS = 'January|February|March|April|May|June|July|August|September|October|November|December|Jan|Feb|Mar|Apr|Jun|Jul|Aug|Sep|Sept|Oct|Nov|Dec';
const DAY_DATE = new RegExp(`\\b\\d{1,2} (?:${MONTHS}) \\d{4}\\b`, 'g');

/**
 * Blocks that state today's date and nothing else that moves with the clock: "Status of <project> on 15 December 2026."
 * (status report) and "... as at 15 December 2026: ..." (stakeholder update). Found by rendering every document of
 * every project at shifted clocks (1 to 400 days): these two are the only blocks that change from one day to the next.
 * Blocks that change when a sprint starts or an item falls past due (status report facts and next steps, stakeholder
 * update, RAID tables) are real changes in position and are kept; their cause reads "The calendar moved on".
 */
export const VOLATILE_DATE_BLOCKS: ReadonlySet<string> = new Set(['status-report:p:purpose', 'stakeholder-update:p:purpose']);
/** Blocks whose text follows the calendar (sprint in progress, past-due marks), by id prefix. */
const CALENDAR_BLOCKS = ['status-report:table:facts', 'status-report:list:next', 'status-report:callout:rag', 'stakeholder-update:p:where', 'stakeholder-update:list:next', 'raid:table:'];

/** Mask the text of a block that only says what day it is. Other text is returned as is. */
export function normaliseText(blockId: string, text: string): string {
  return VOLATILE_DATE_BLOCKS.has(blockId.replace(/~\d+$/, '')) ? text.replace(DAY_DATE, '(today)') : text;
}

const OVERLAY = ['generated', 'editedBy', 'editedAt', 'conflict'] as const;

/** A block as compared: the served overlay fields dropped, the day-only text masked. */
export function normaliseBlock(b: DocBlock): DocBlock {
  const out = { ...(b as ServedBlock) } as Record<string, unknown>;
  for (const k of OVERLAY) delete out[k];
  if ((b.t === 'p' || b.t === 'callout') && VOLATILE_DATE_BLOCKS.has(b.id.replace(/~\d+$/, ''))) out.text = normaliseText(b.id, b.text);
  return out as DocBlock;
}

function stable(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(stable).join(',')}]`;
  if (v && typeof v === 'object') {
    return `{${Object.keys(v as object).filter((k) => (v as Record<string, unknown>)[k] !== undefined).sort()
      .map((k) => `${JSON.stringify(k)}:${stable((v as Record<string, unknown>)[k])}`).join(',')}}`;
  }
  return JSON.stringify(v);
}

/** Equal when two block lists are the same once the overlay fields are dropped and day-only text is masked. */
export function sameBlocks(a: DocBlock[], b: DocBlock[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (stable(normaliseBlock(a[i])) !== stable(normaliseBlock(b[i]))) return false;
  return true;
}

/** Readable text of a block: headings and paragraphs as is, list items one per line, tables as "cell | cell" rows. */
export function readableLines(b: DocBlock): string[] {
  switch (b.t) {
    case 'h': case 'p': case 'callout': return [normaliseText(b.id, b.text)];
    case 'list': return b.items.map((i) => i.text);
    case 'table': return [b.columns.join(' | '), ...b.rows.map((r) => r.cells.join(' | '))];
    case 'mermaid': return [b.code];
  }
}
export function readableText(b: DocBlock): string { return readableLines(b).join('\n'); }

const DIFF_KEEP = 6;
/**
 * The before and after text of a changed block. Lists and tables longer than a few lines show only the lines that
 * differ (a table keeps its header), with a count of the lines left out, so one changed row of a 200-row table reads
 * as one row.
 */
export function changedPair(t: DocBlock['t'], before: string[], after: string[]): { before: string; after: string } {
  if ((t !== 'list' && t !== 'table') || Math.max(before.length, after.length) <= DIFF_KEEP) return { before: before.join('\n'), after: after.join('\n') };
  const head = t === 'table' ? 1 : 0;
  const count = (xs: string[]) => { const m = new Map<string, number>(); for (const x of xs) m.set(x, (m.get(x) ?? 0) + 1); return m; };
  const a = count(before.slice(head)); const b = count(after.slice(head));
  const only = (xs: string[], other: Map<string, number>) => {
    const left = new Map(other);
    return xs.filter((x) => { const n = left.get(x) ?? 0; if (n > 0) { left.set(x, n - 1); return false; } return true; });
  };
  const ob = only(before.slice(head), b); const oa = only(after.slice(head), a);
  const same = before.length - head - ob.length;
  const note = same > 0 ? [`(${same} unchanged ${t === 'table' ? (same === 1 ? 'row' : 'rows') : (same === 1 ? 'item' : 'items')} not shown)`] : [];
  return { before: [...before.slice(0, head), ...ob, ...note].join('\n'), after: [...after.slice(0, head), ...oa, ...note].join('\n') };
}

/** Block id -> the nearest heading at or above it. */
function sectionsOf(blocks: DocBlock[]): Map<string, string> {
  const out = new Map<string, string>();
  let cur = '';
  for (const b of blocks) {
    if (b.t === 'h') cur = b.text.replace(/\s*\[(?:CARRIED|CHANGED|NEW)\]\s*$/, '');
    out.set(b.id, cur);
  }
  return out;
}

/** Deltas per block id between a saved version and the live document. Moves without a text change are not deltas. */
export function diffBlocks(before: DocBlock[], after: DocBlock[]): BlockDelta[] {
  const bm = new Map(before.map((b) => [b.id, b] as const));
  const ai = new Map(after.map((b, i) => [b.id, i] as const));
  const secA = sectionsOf(after); const secB = sectionsOf(before);
  const keyed: { key: number; d: BlockDelta }[] = [];
  after.forEach((a, i) => {
    const b = bm.get(a.id);
    if (!b) { keyed.push({ key: i, d: { blockId: a.id, kind: 'added', section: secA.get(a.id) ?? '', after: readableText(a), refs: blockRefs(a) } }); return; }
    const la = readableLines(a); const lb = readableLines(b);
    if (la.join('\n') === lb.join('\n')) return;
    const pair = changedPair(a.t, lb, la);
    const refs = blockRefs(a);
    keyed.push({ key: i, d: { blockId: a.id, kind: 'changed', section: secA.get(a.id) ?? '', before: pair.before, after: pair.after, refs: refs.length ? refs : blockRefs(b) } });
  });
  // a removed block goes where it stood: just after the nearest earlier block that is still there
  before.forEach((b, i) => {
    if (ai.has(b.id)) return;
    let anchor = -1;
    for (let k = i - 1; k >= 0; k--) { const at = ai.get(before[k].id); if (at !== undefined) { anchor = at; break; } }
    keyed.push({ key: anchor + 0.5 + i / (before.length + 1) / 2, d: { blockId: b.id, kind: 'removed', section: secB.get(b.id) ?? '', before: readableText(b), refs: blockRefs(b) } });
  });
  return keyed.sort((x, y) => x.key - y.key).map((x) => x.d);
}

export function countDeltas(ds: BlockDelta[]): { added: number; removed: number; changed: number } {
  return { added: ds.filter((d) => d.kind === 'added').length, removed: ds.filter((d) => d.kind === 'removed').length, changed: ds.filter((d) => d.kind === 'changed').length };
}

// =====================================================================================================================
// Audit, history and content-change times
// =====================================================================================================================

export interface AuditRow { at: string; userId: string; userName: string; action: string; target: string; detail: string }

/** Actions that can explain why a document changed. */
const CAUSE_ACTIONS = [
  'ripple.approve', 'flow.edit', 'node.edit', 'node.create', 'node.remove', 'node.restore', 'question.answer', 'question.accept',
  'split.story', 'split.move', 'split.merge', 'proposal.accept', 'stage.approve', 'stage.run', 'stage.run.start', 'intake.upload', 'intake.version',
  'document.edit', 'document.revert', 'document.conflict.accept-generated', 'document.conflict.keep-edit', 'documents.redraft-mark',
];

/** Audit entries of the project since `since` (oldest first). Read from the audit table; a test repo's own log is the fallback. */
export function readAudit(ctx: Ctx, projectId: string, since = ''): AuditRow[] {
  try {
    const marks = CAUSE_ACTIONS.map(() => '?').join(',');
    const rows = ctx.db.prepare(`select at, user_id, user_name, action, target, detail from audit where project_id = ? and at > ? and action in (${marks}) order by at, rowid`)
      .all(projectId, since, ...CAUSE_ACTIONS) as { at: string; user_id: string; user_name: string | null; action: string; target: string | null; detail: string | null }[];
    return rows.map((r) => ({ at: r.at, userId: r.user_id, userName: r.user_name ?? r.user_id, action: r.action, target: r.target ?? '', detail: r.detail ?? '' }));
  } catch {
    const log = ((ctx.repo as unknown as { audits?: unknown[]; auditLog?: unknown[] }).audits ?? (ctx.repo as unknown as { auditLog?: unknown[] }).auditLog ?? []) as { at: string; userId: string; userName?: string; projectId?: string; action: string; target?: string; detail?: string }[];
    return log.filter((e) => e.projectId === projectId && e.at > since && CAUSE_ACTIONS.includes(e.action))
      .map((e) => ({ at: e.at, userId: e.userId, userName: e.userName ?? e.userId, action: e.action, target: e.target ?? '', detail: e.detail ?? '' }));
  }
}

/** Data fields other stages write onto an item (scores, sprint, ranks, change marks): not a change to what it says. */
const VOLATILE_KEYS = new Set(['quality', 'invest', 'sprint', 'rank', 'change', 'previousStatement', 'lastStatus', 'lastRunAt']);
/** What an item says: title, data less the volatile fields, and whether it was removed. */
export function contentSignature(n: Pick<GraphNode, 'title' | 'data' | 'status'>): string {
  const d = n.data && typeof n.data === 'object' ? Object.fromEntries(Object.entries(n.data as Record<string, unknown>).filter(([k]) => !VOLATILE_KEYS.has(k))) : n.data;
  return stable([n.title, d, n.status === 'retired']);
}
/** What a drafted section says: its heading and body. */
function sectionSignature(n: Pick<GraphNode, 'title' | 'data' | 'status'>): string {
  const d = (n.data ?? {}) as SectionData;
  return stable([n.title, d.heading, d.body]);
}

interface Change { at: string; by: string }

/**
 * The last time `sig` of a node changed, from its history (node_history keeps each previous revision with the time it
 * was replaced). Falls back to the creation time when nothing changed or there is no history.
 */
export function lastChange(ctx: Ctx, projectId: string, n: GraphNode, sig: (x: GraphNode) => string, cache?: Map<string, { rev: number; snapshot: GraphNode; at: string; by: string }[]>): Change {
  let hist = cache?.get(n.id);
  if (!hist) { try { hist = [...ctx.repo.nodeHistory(projectId, n.id)].sort((a, b) => a.rev - b.rev); } catch { hist = []; } cache?.set(n.id, hist); }
  let last: Change = { at: n.createdAt, by: n.updatedBy };
  for (let i = 0; i < hist.length; i++) {
    const next = i + 1 < hist.length ? hist[i + 1].snapshot : n;
    if (sig(hist[i].snapshot) !== sig(next)) last = { at: hist[i].at, by: hist[i].by };
  }
  return last;
}

/** The last time a node left the 'stale' status (a re-draft that kept the same text still counts as drafted). */
function lastUnstale(ctx: Ctx, projectId: string, n: GraphNode, cache: Map<string, { rev: number; snapshot: GraphNode; at: string; by: string }[]>): string | undefined {
  const hist = cache.get(n.id) ?? [];
  let at: string | undefined;
  for (let i = 0; i < hist.length; i++) {
    const next = i + 1 < hist.length ? hist[i + 1].snapshot : n;
    if (hist[i].snapshot.status === 'stale' && next.status !== 'stale') at = hist[i].at;
  }
  return at;
}

// =====================================================================================================================
// Re-draft: out-of-date drafted sections
// =====================================================================================================================

const shortTitle = (t: string) => (t.length > 70 ? `${t.slice(0, 67).trimEnd()}...` : t);

/** The plain cause for an item that changed, preferring the audit entry that changed it (it names the action). */
function itemCause(id: string, node: GraphNode | undefined, change: Change, audits: AuditRow[], names: Map<string, string>): Cause {
  const by = (u: string | undefined) => (u ? names.get(u) ?? u : undefined);
  const hit = [...audits].reverse().find((a) => a.target.split(' ')[0] === id && a.at >= change.at.slice(0, 19));
  const title = node ? `: ${shortTitle(node.title)}` : '';
  if (hit?.action === 'question.answer') return { kind: 'answer', id, text: `${id} was answered${title}`, at: hit.at, by: by(hit.userId) };
  if (hit?.action === 'question.accept') return { kind: 'answer', id, text: `${id} was accepted as an assumption${title}`, at: hit.at, by: by(hit.userId) };
  if (hit?.action === 'flow.edit') return { kind: 'flow-edit', id, text: `A change to the flow ${id} was accepted${title}`, at: hit.at, by: by(hit.userId) };
  if (hit) return { kind: 'item-edit', id, text: `${id} ${VERB[hit.action] ?? 'was changed'}${title}`, at: hit.at, by: by(hit.userId) };
  if (node?.status === 'stale') return { kind: 'stale-item', id, text: `${id} is out of date${node.staleReason ? `: ${shortTitle(node.staleReason)}` : title}` };
  return { kind: 'item-edit', id, text: `${id} changed${title}`, at: change.at, by: names.get(change.by) ?? change.by };
}

const VERB: Record<string, string> = {
  'node.edit': 'was edited', 'node.create': 'was added', 'node.remove': 'was removed', 'node.restore': 'was restored',
  'split.story': 'was split', 'split.move': 'was moved', 'split.merge': 'was merged', 'proposal.accept': 'took a proposed change',
};

export interface SectionCheck extends RedraftSection { node: GraphNode<SectionData> }

/**
 * Technical Specification sections that need the model to draft them again: the ones already marked stale, and the
 * ones an item they derive from or cite changed after they were last drafted (requirements, the questions those
 * requirements raise, the flows they feed, and every id the drafted text cites). Content changes only: approvals,
 * citation repointing and score updates do not count.
 */
export function sectionsToRedraft(ctx: Ctx, projectId: string, g: Graph, audits?: AuditRow[]): SectionCheck[] {
  const names = displayNames(ctx.db);
  const log = audits ?? readAudit(ctx, projectId);
  const cache = new Map<string, { rev: number; snapshot: GraphNode; at: string; by: string }[]>();
  const changeOf = new Map<string, Change>();
  const changed = (n: GraphNode) => { let c = changeOf.get(n.id); if (!c) { c = lastChange(ctx, projectId, n, contentSignature as (x: GraphNode) => string, cache); changeOf.set(n.id, c); } return c; };
  // A full (not stale-only) documents run re-drafts every section against the graph as it was when it started.
  const fullRuns = log.filter((a) => a.action === 'stage.run.start' && a.target === 'documents' && !/stale items only/.test(a.detail)).map((a) => a.at);
  const lastFull = fullRuns.length ? fullRuns[fullRuns.length - 1] : '';
  const out: SectionCheck[] = [];
  const sections = g.kind<SectionData>('section').filter((s) => s.data?.docType === 'tech-spec' && s.status !== 'retired')
    .sort((a, b) => (a.data.order ?? 0) - (b.data.order ?? 0));
  for (const s of sections) {
    const heading = s.data.heading || s.title;
    if (s.status === 'stale') {
      out.push({ node: s, id: s.id, heading, marked: true, edited: s.humanEdited, why: s.staleReason ?? 'Marked for re-drafting.', causes: [] });
      continue;
    }
    const drafted = [lastChange(ctx, projectId, s as GraphNode, sectionSignature as (x: GraphNode) => string, cache).at, lastUnstale(ctx, projectId, s as GraphNode, cache) ?? '', lastFull]
      .reduce((a, b) => (b > a ? b : a), '');
    const reqs = g.in(s.id, 'derives').filter((n) => n.kind === 'requirement');
    const ids = new Set<string>(reqs.map((r) => r.id));
    for (const b of s.data.body ?? []) for (const r of blockRefs(b)) ids.add(r);
    for (const r of reqs) {
      for (const q of g.out<QuestionData>(r.id, 'raises')) if (q.kind === 'question') ids.add(q.id);
      for (const f of g.out(r.id, 'derives')) if (f.kind === 'flow') ids.add(f.id);
    }
    const causes: Cause[] = [];
    for (const id of [...ids].sort((a, b) => a.localeCompare(b, 'en', { numeric: true }))) {
      const n = g.get(id);
      if (!n || n.kind === 'section') continue;
      const c = changed(n as GraphNode);
      if (n.status === 'stale' || c.at > drafted) causes.push(itemCause(id, n as GraphNode, c, log, names));
    }
    if (!causes.length) continue;
    const list = causes.slice(0, 3).map((c) => c.id).join(', ') + (causes.length > 3 ? ` and ${causes.length - 3} more` : '');
    out.push({ node: s, id: s.id, heading, marked: false, edited: s.humanEdited, why: `${list} changed after this section was drafted.`, causes });
  }
  return out;
}

// =====================================================================================================================
// The plan
// =====================================================================================================================

interface SnapRow { doc_type: string; version: number; model: string | null; content_hash: string; created_at: string; created_by: string }

function latestSnapshots(ctx: Ctx, projectId: string): Map<string, SnapRow> {
  ensureDocTables(ctx.db);
  const rows = ctx.db.prepare(`select s.doc_type, s.version, s.content_hash, s.created_at, s.created_by from doc_snapshots s
    where s.project_id = ? and s.version = (select max(version) from doc_snapshots x where x.project_id = s.project_id and x.doc_type = s.doc_type)`)
    .all(projectId) as unknown as SnapRow[];
  return new Map(rows.map((r) => [r.doc_type, { ...r, model: null }] as const));
}
function snapshotModel(ctx: Ctx, projectId: string, type: string, version: number): DocModel | undefined {
  const r = ctx.db.prepare('select model from doc_snapshots where project_id = ? and doc_type = ? and version = ?').get(projectId, type, version) as { model: string } | undefined;
  return r ? (JSON.parse(r.model) as DocModel) : undefined;
}

/** Everything one plan needs, rendered once; POST /refresh saves from the same live models. */
interface Worked {
  plan: RefreshPlan;
  live: Map<DocType, DocModel>;
  deltas: Map<DocType, BlockDelta[]>;
  snaps: Map<string, SnapRow>;
  redraftNeeded: boolean;
}

const ID_IN_TEXT = /\b[A-Z]{1,4}-[A-Za-z0-9.]*[0-9][A-Za-z0-9]*\b/g;
const ITEM_ACTIONS = new Set(['node.edit', 'node.create', 'node.remove', 'node.restore', 'split.story', 'split.move', 'split.merge', 'proposal.accept']);

function auditCause(a: AuditRow, g: Graph, names: Map<string, string>, extra: { rippleTitle?: string; docName?: string } = {}): Cause {
  const by = names.get(a.userId) ?? a.userName;
  const id = a.target.split(' ')[0];
  const n = g.get(id);
  const title = n ? `: ${shortTitle(n.title)}` : '';
  if (a.action === 'ripple.approve') return { kind: 'ripple', id, text: `A change from a new source document version was approved${extra.rippleTitle ? ` (${extra.rippleTitle})` : ''}`, at: a.at, by };
  if (a.action === 'flow.edit') return { kind: 'flow-edit', id, text: `A change to the flow ${id} was accepted${title}`, at: a.at, by };
  if (a.action === 'question.answer') return { kind: 'answer', id, text: `${id} was answered${title}`, at: a.at, by };
  if (a.action === 'question.accept') return { kind: 'answer', id, text: `${id} was accepted as an assumption${title}`, at: a.at, by };
  if (ITEM_ACTIONS.has(a.action)) return { kind: 'item-edit', id, text: `${id} ${VERB[a.action]}${title}`, at: a.at, by };
  if (a.action === 'stage.approve') return { kind: 'stage', id, text: `The ${STAGE_LABEL[id as StageId] ?? id} stage was approved`, at: a.at, by };
  if (a.action === 'stage.run') return { kind: 'stage', id, text: `The ${STAGE_LABEL[id as StageId] ?? id} stage was run again`, at: a.at, by };
  if (a.action === 'intake.upload' || a.action === 'intake.version') return { kind: 'other', id, text: `${a.action === 'intake.version' ? 'A new version of' : 'A new source document,'} ${extra.docName ?? 'a source document'} was uploaded`, at: a.at, by };
  if (a.action.startsWith('document.')) return { kind: 'other', id: a.target, text: a.action === 'document.edit' ? 'A person edited this text in the document' : a.action === 'document.revert' ? 'A person put the generated text back' : a.action === 'document.conflict.accept-generated' ? 'A person took the regenerated text over their edit' : 'A person kept their edit over the regenerated text', at: a.at, by };
  return { kind: 'other', id, text: a.action, at: a.at, by };
}

function causeKey(c: Cause): string { return `${c.kind}\u0001${c.id}`; }
function addCause(list: Cause[], c: Cause): void {
  const i = list.findIndex((x) => causeKey(x) === causeKey(c));
  if (i < 0) list.push(c);
  else if ((c.at ?? '') > (list[i].at ?? '')) list[i] = c;
}

// what people did comes first; an item marked out of date is the consequence, so it follows
const ORDER: Record<Cause['kind'], number> = { 'item-edit': 0, answer: 1, 'flow-edit': 2, ripple: 3, stage: 4, 'new-input': 5, 'stale-item': 6, other: 7 };

/** Work out the plan: render every document once, compare with its latest saved version, find the causes. */
function work(ctx: Ctx, projectId: string): Worked {
  ensureRefreshTables(ctx.db);
  const g = loadGraph(ctx, projectId);
  const pid = g.project.id;
  const names = displayNames(ctx.db);
  const snaps = latestSnapshots(ctx, pid);
  const live = new Map<DocType, DocModel>();
  for (const m of DOC_TYPES) live.set(m.type, getDoc(ctx, pid, m.type, g));

  const allAudit = readAudit(ctx, pid);
  const sections = sectionsToRedraft(ctx, pid, g, allAudit);
  const rippleCache = new Map<string, { stale: Set<string>; docs: Set<string>; title: string } | null>();
  const ripple = (id: string) => {
    if (!rippleCache.has(id)) {
      try {
        const row = ctx.db.prepare('select ripple from ripples where project_id = ? and id = ?').get(pid, id) as { ripple: string } | undefined;
        const r = row ? JSON.parse(row.ripple) as { stale?: { nodeId: string }[]; staleDocs?: string[]; fromVersion?: number; toVersion?: number } : undefined;
        rippleCache.set(id, r ? { stale: new Set((r.stale ?? []).map((s) => s.nodeId)), docs: new Set(r.staleDocs ?? []), title: r.fromVersion && r.toVersion ? `version ${r.fromVersion} to ${r.toVersion}` : '' } : null);
      } catch { rippleCache.set(id, null); }
    }
    return rippleCache.get(id) ?? undefined;
  };
  const docNames = new Map(ctx.repo.listDocs(pid).map((d) => [d.id, d.name] as const));
  const docOfSentence = (sid: string) => sid.slice(0, sid.lastIndexOf(':'));
  const versionDoc = new Map<string, string>();
  for (const d of ctx.repo.listDocs(pid)) for (const v of ctx.repo.listDocVersions(d.id)) versionDoc.set(v.id, d.id);

  // stages with stale items, in pipeline order (the documents stage also holds the out-of-date sections)
  const staleByStage = new Map<StageId, number>();
  for (const n of g.nodes) if (n.status === 'stale' && n.kind !== 'section') staleByStage.set(n.stage, (staleByStage.get(n.stage) ?? 0) + 1);
  const docStage = g.stages.find((s) => s.stage === 'documents');
  const lastMark = [...allAudit].reverse().find((a) => a.action === 'documents.redraft-mark')?.at;
  const awaiting = !!lastMark && !!docStage && (docStage.state === 'awaiting-approval' || docStage.state === 'running') && (!docStage.approvedAt || docStage.approvedAt < lastMark);
  const redraft: RedraftStep[] = [];
  for (const st of STAGE_ORDER) {
    const stateOf = g.stages.find((s) => s.stage === st)?.state ?? 'locked';
    if (st === 'documents') {
      if (sections.length || awaiting || staleByStage.get(st)) {
        redraft.push({
          stage: st, label: STAGE_LABEL[st], items: sections.length + (staleByStage.get(st) ?? 0), state: stateOf, awaitingApproval: awaiting && !sections.some((s) => s.marked),
          sections: sections.map(({ node: _n, ...rest }) => rest),
        });
      }
    } else if (staleByStage.get(st)) redraft.push({ stage: st, label: STAGE_LABEL[st], items: staleByStage.get(st)!, state: stateOf });
  }

  // new inputs: context documents uploaded after the Quality gate was last approved
  const quality = g.stages.find((s) => s.stage === 'quality');
  const newInputs: Cause[] = [];
  if (quality?.approvedAt) {
    for (const d of ctx.repo.listDocs(pid)) {
      if (!(CONTEXT_TYPES as readonly string[]).includes(d.docType)) continue;
      const late = ctx.repo.listDocVersions(d.id).filter((v) => v.uploadedAt > quality.approvedAt!).sort((a, b) => b.version - a.version)[0];
      if (!late) continue;
      newInputs.push({
        kind: 'new-input', id: d.id, at: late.uploadedAt, by: names.get(late.uploadedBy) ?? late.uploadedBy,
        text: `${d.docType === 'meeting-notes' ? 'Meeting notes' : 'A companion guide'} (${d.name}${late.version > 1 ? `, version ${late.version}` : ''}) arrived after the Quality gate was approved and nothing has read them yet. Reopen and run the Quality gate, then refresh.`,
      });
    }
  }

  const deltas = new Map<DocType, BlockDelta[]>();
  const docs: DocImpact[] = [];
  const today = new Date().toISOString().slice(0, 10);
  for (const m of DOC_TYPES) {
    const model = live.get(m.type)!;
    const snap = snaps.get(m.type);
    const base: DocImpact = { type: m.type, title: model.title, lastVersion: snap?.version ?? 0, status: 'new', counts: { added: 0, removed: 0, changed: 0 }, causes: [] };
    if (!snap) { docs.push(base); continue; }
    if (snap.content_hash === hashBlocks(model.blocks)) { docs.push({ ...base, status: 'unchanged' }); continue; }
    const saved = snapshotModel(ctx, pid, m.type, snap.version);
    if (!saved || sameBlocks(saved.blocks, model.blocks)) { docs.push({ ...base, status: 'unchanged' }); continue; }
    const ds = diffBlocks(saved.blocks, model.blocks);
    deltas.set(m.type, ds);
    const causes: Cause[] = [];
    const deltaRefs = new Set<string>();
    // ids a changed block cites, and ids its changed text names (a matrix row names its requirement in a cell)
    for (const d of ds) {
      for (const r of d.refs) deltaRefs.add(r);
      for (const m of `${d.before ?? ''}\n${d.after ?? ''}`.matchAll(ID_IN_TEXT)) if (g.byId.has(m[0])) deltaRefs.add(m[0]);
    }
    const flowIds = new Set<string>(model.blocks.flatMap((b) => (b.t === 'mermaid' && b.flowId && ds.some((d) => d.blockId === b.id) ? [b.flowId] : [])));
    const docRefs = new Set<string>(model.blocks.flatMap((b) => blockRefs(b)));
    for (const r of model.staleRefs) if (deltaRefs.has(r) || docRefs.has(r)) {
      const n = g.get(r);
      // marked out of date before the saved version was made: that version already showed it, so it explains nothing new
      if (n && n.updatedAt <= snap.created_at) continue;
      const text = n?.kind === 'section'
        ? `The section "${shortTitle((n.data as SectionData)?.heading || n.title)}" is marked for re-drafting${n.staleReason ? `: ${shortTitle(n.staleReason).replace(/\.+$/, '')}` : ''}`
        : `${r} is out of date${n?.staleReason ? `: ${shortTitle(n.staleReason)}` : n ? `: ${shortTitle(n.title)}` : ''}`;
      addCause(causes, { kind: 'stale-item', id: r, text });
    }
    const deltaIds = new Set(ds.map((d) => d.blockId));
    for (const a of allAudit) {
      if (a.at <= snap.created_at) continue;
      const id = a.target.split(' ')[0];
      let hit = false;
      let extra: { rippleTitle?: string; docName?: string } = {};
      if (ITEM_ACTIONS.has(a.action) || a.action === 'question.answer' || a.action === 'question.accept') hit = deltaRefs.has(id);
      else if (a.action === 'flow.edit') hit = deltaRefs.has(id) || flowIds.has(id);
      else if (a.action === 'ripple.approve') { const r = ripple(id); hit = !!r && (r.docs.has(m.type) || [...r.stale].some((x) => docRefs.has(x))); extra = { rippleTitle: r?.title }; }
      else if (a.action === 'stage.approve' || a.action === 'stage.run') {
        hit = [...deltaRefs].some((r) => g.get(r)?.stage === id) || (id === 'documents' && m.type === 'tech-spec' && ds.some((d) => /^tech-spec:(?:h|p|list|table|callout|mermaid):sec:/.test(d.blockId)));
      } else if (a.action === 'intake.upload' || a.action === 'intake.version') {
        const versions = new Set([...versionDoc].filter(([, doc]) => doc === id).map(([v]) => v));
        hit = [...deltaRefs].some((r) => (g.get(r)?.citations ?? []).some((c) => versions.has(docOfSentence(c.sentenceId))));
        extra = { docName: docNames.get(id) };
      } else if (a.action.startsWith('document.') && a.target.startsWith(`${m.type}:`)) hit = deltaIds.has(a.target.slice(m.type.length + 1));
      if (hit) addCause(causes, auditCause(a, g, names, extra));
    }
    if (snap.created_at.slice(0, 10) !== today && ds.some((d) => CALENDAR_BLOCKS.some((p) => d.blockId.startsWith(p)))) {
      addCause(causes, { kind: 'other', id: 'calendar', text: 'The calendar moved on since the last saved version: a sprint started or items fell past due' });
    }
    if (!ds.length) addCause(causes, { kind: 'other', id: 'marks', text: 'Only citations or assumption marks changed; the wording is the same' });
    causes.sort((a, b) => ORDER[a.kind] - ORDER[b.kind] || (b.at ?? '').localeCompare(a.at ?? ''));
    const impact: DocImpact = { ...base, status: 'changed', counts: countDeltas(ds), causes };
    docs.push(impact);
  }
  // drafted text that needs the model first
  const spec = docs.find((d) => d.type === 'tech-spec');
  if (spec && sections.length) {
    spec.redraft = { stage: 'documents', items: sections.map((s) => s.id), text: `${plural(sections.length, 'section')} of the Technical Specification ${sections.length === 1 ? 'needs' : 'need'} re-drafting: ${sections.map((s) => s.heading).slice(0, 4).join('; ')}${sections.length > 4 ? '; ...' : ''}` };
  }
  for (const d of docs) {
    if (d.redraft) continue;
    const stale = live.get(d.type)!.staleRefs.filter((r) => { const n = g.get(r); return n && n.kind !== 'section' && staleByStage.has(n.stage); });
    if (stale.length) {
      const st = g.get(stale[0])!.stage;
      d.redraft = { stage: st, items: stale, text: `${plural(stale.length, 'item')} it draws on ${stale.length === 1 ? 'is' : 'are'} out of date: run the ${STAGE_LABEL[st]} stage again for the stale items and approve it.` };
    }
  }

  const changed = docs.filter((d) => d.status === 'changed').length;
  const fresh = docs.filter((d) => d.status === 'new').length;
  const firstSave = fresh > docs.length / 2;
  const redraftNeeded = redraft.length > 0;
  const parts: string[] = [];
  if (firstSave) parts.push(fresh === docs.length ? 'No document has a saved version yet. Save a starting version of every document; changes are tracked from then on.' : `${fresh} of ${docs.length} documents have never been saved. Save a starting version of every document; changes are tracked from then on.`);
  else {
    parts.push(changed ? `${plural(changed, 'document')} changed since ${changed === 1 ? 'its' : 'their'} last saved version` : 'Every saved document is up to date');
    if (fresh) parts[0] += `; ${fresh} ${fresh === 1 ? 'has' : 'have'} never been saved`;
    parts[0] += '.';
  }
  if (sections.length) parts.push(`${plural(sections.length, 'Technical Specification section')} ${sections.length === 1 ? 'needs' : 'need'} re-drafting${parts.length && !/up to date/.test(parts[parts.length - 1]) ? ' first' : ''}.`);
  for (const r of redraft) if (r.stage !== 'documents') parts.push(`The ${r.label} stage has ${plural(r.items, 'out-of-date item')} to run again first.`);
  if (awaiting && !sections.length) parts.push('The re-drafted sections are waiting for the Documents stage to be approved.');
  if (newInputs.length) parts.push(`${plural(newInputs.length, 'new input')} ${newInputs.length === 1 ? 'is' : 'are'} waiting for the Quality gate.`);
  const plan: RefreshPlan = { docs, redraft, summary: parts.join(' '), firstSave, newInputs, at: new Date().toISOString() };
  return { plan, live, deltas, snaps, redraftNeeded };
}

function plural(n: number, one: string, many = `${one}s`): string { return `${n} ${n === 1 ? one : many}`; }

export function refreshPlan(ctx: Ctx, projectId: string): RefreshPlan {
  return work(ctx, projectId).plan;
}

// =====================================================================================================================
// Re-draft marking
// =====================================================================================================================

/** Mark the out-of-date Technical Specification sections stale, each with the reason. Never runs or approves a stage. */
export function markRedraft(ctx: Ctx, projectId: string, stage: StageId, by: { id: string; displayName: string }): { marked: string[]; plan: RefreshPlan } {
  if (stage !== 'documents') throw new RefreshError('invalid', 'Only the Documents stage has drafted text to mark for re-drafting.');
  const project = ctx.repo.getProject(projectId);
  if (!project) throw new RefreshError('not-found', 'That project does not exist.');
  const g = loadGraph(ctx, project.id);
  const todo = sectionsToRedraft(ctx, project.id, g).filter((s) => !s.marked);
  if (!todo.length) throw new RefreshError('conflict', 'No drafted section is out of date: there is nothing to mark.');
  ctx.repo.transaction(() => {
    for (const s of todo) ctx.repo.updateNode(project.id, s.id, { status: 'stale', staleReason: s.why }, by.displayName);
    const st = ctx.repo.stages(project.id).find((x) => x.stage === 'documents')?.state;
    if (st === 'approved' || st === 'awaiting-approval' || st === 'error') ctx.repo.setStage(project.id, 'documents', { state: 'stale' });
  });
  ctx.repo.audit({ userId: by.id, userName: by.displayName, projectId: project.id, action: 'documents.redraft-mark', target: 'documents',
    detail: `Marked ${plural(todo.length, 'section')} for re-drafting: ${todo.map((s) => s.id).join(', ')}.` });
  ctx.emit('graph.changed', { projectId: project.id, ids: todo.map((s) => s.id), by: by.displayName });
  ctx.emit(`project:${project.id}:stages`, { stage: 'documents' });
  return { marked: todo.map((s) => s.id), plan: refreshPlan(ctx, project.id) };
}

// =====================================================================================================================
// Batches
// =====================================================================================================================

interface BatchRow { id: string; project_id: string; seq: number; at: string; by_id: string; by_name: string; note: string; docs: number; counts: string; documents: string; unchanged: string }

function toSummary(r: BatchRow): RefreshBatchSummary {
  return { id: r.id, at: r.at, by: r.by_name, note: r.note, docs: r.docs, counts: JSON.parse(r.counts) };
}
function toBatch(r: BatchRow): RefreshBatch & { seq: number } {
  return { ...toSummary(r), seq: r.seq, documents: JSON.parse(r.documents), unchanged: JSON.parse(r.unchanged) };
}

/** A short "what caused it" line for the version note: the first few causes across the documents. */
export function causesSummary(docs: { causes: Cause[] }[]): string {
  const seen = new Map<string, Cause>();
  for (const d of docs) for (const c of d.causes) if (!seen.has(causeKey(c))) seen.set(causeKey(c), c);
  const all = [...seen.values()].filter((c) => c.kind !== 'other' || c.id === 'calendar').sort((a, b) => ORDER[a.kind] - ORDER[b.kind]);
  if (!all.length) return '';
  // sections marked for re-drafting are a consequence of the edits; name them only when nothing else explains the refresh
  const people = all.filter((c) => c.kind !== 'stale-item');
  const named = people.length ? people : all;
  const words = named.slice(0, 4).map((c) => c.text.split(':')[0]);
  return `${words.join('; ')}${named.length > 4 ? `; and ${named.length - 4} more` : ''}`;
}

export interface CreateInput { docs?: DocType[]; note?: string; skipRedraft?: boolean }

/** Save every changed or new document (or the subset asked for) as a new version in one transaction, with its deltas. */
export function createRefresh(ctx: Ctx, projectId: string, input: CreateInput, by: { id: string; displayName: string }): RefreshBatch {
  const project = ctx.repo.getProject(projectId);
  if (!project) throw new RefreshError('not-found', 'That project does not exist.');
  const pid = project.id;
  const w = work(ctx, pid);
  const wanted = input.docs?.length ? new Set(input.docs) : undefined;
  if (wanted) for (const t of wanted) if (!w.live.has(t)) throw new RefreshError('invalid', `There is no document type called "${t}".`);
  const targets = w.plan.docs.filter((d) => d.status !== 'unchanged' && (!wanted || wanted.has(d.type)));
  if (!targets.length) throw new RefreshError('conflict', wanted ? 'The documents you chose are already up to date: there is nothing to save.' : 'Every document is already up to date: there is nothing to save.');
  // a first save of documents that were never saved is a starting point, never held back by a re-draft
  if (w.redraftNeeded && !input.skipRedraft && targets.some((d) => d.status === 'changed')) {
    const first = w.plan.redraft[0];
    throw new RefreshError('conflict', first.stage === 'documents'
      ? (first.awaitingApproval
        ? 'The re-drafted Technical Specification sections are waiting for approval. Approve the Documents stage first, or save the versions anyway.'
        : `${plural(first.items, 'Technical Specification section')} ${first.items === 1 ? 'needs' : 'need'} re-drafting first. Mark ${first.items === 1 ? 'it' : 'them'}, run the Documents stage for the stale items and approve it, or save the versions anyway.`)
      : `The ${first.label} stage has ${plural(first.items, 'out-of-date item')}. Run it again for the stale items and approve it, or save the versions anyway.`,
    { redraft: w.plan.redraft.map((r) => ({ stage: r.stage, items: r.items })) });
  }
  const fromCauses = causesSummary(targets);
  const allNew = targets.every((d) => d.status === 'new');
  const reason = (input.note ?? '').trim() || (allNew ? 'starting version' : fromCauses || 'documents brought up to date');
  const note = `Refresh: ${reason}`.slice(0, 500);
  const at = new Date().toISOString();
  const id = `rf_${randomUUID().replace(/-/g, '').slice(0, 16)}`;
  const documents: DocDelta[] = [];
  ensureRefreshTables(ctx.db);
  const batch = ctx.repo.transaction(() => {
    for (const d of targets) {
      const model = w.live.get(d.type)!;
      const version = Math.max(w.snaps.get(d.type)?.version ?? 0, deletedHigh(ctx, pid, d.type)) + 1;
      ctx.db.prepare('insert into doc_snapshots (id, project_id, doc_type, version, model, content_hash, note, created_by, created_at) values (?, ?, ?, ?, ?, ?, ?, ?, ?)')
        .run(randomUUID(), pid, d.type, version, JSON.stringify({ ...model, version }), hashBlocks(model.blocks), note, by.id, at);
      const ds = d.status === 'new' ? [] : (w.deltas.get(d.type) ?? []);
      documents.push({ type: d.type, title: d.title, fromVersion: d.status === 'new' ? 0 : d.lastVersion, toVersion: version, counts: countDeltas(ds), deltas: ds, causes: d.causes });
    }
    const counts = documents.reduce((a, d) => ({ added: a.added + d.counts.added, removed: a.removed + d.counts.removed, changed: a.changed + d.counts.changed }), { added: 0, removed: 0, changed: 0 });
    const unchanged = w.plan.docs.filter((d) => d.status === 'unchanged').map((d) => d.type);
    const seq = Number((ctx.db.prepare('select coalesce(max(seq), 0) + 1 as n from doc_refresh_batches where project_id = ?').get(pid) as { n: number }).n);
    const row: BatchRow = { id, project_id: pid, seq, at, by_id: by.id, by_name: by.displayName, note, docs: documents.length, counts: JSON.stringify(counts), documents: JSON.stringify(documents), unchanged: JSON.stringify(unchanged) };
    ctx.db.prepare('insert into doc_refresh_batches (id, project_id, seq, at, by_id, by_name, note, docs, counts, documents, unchanged) values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run(row.id, row.project_id, row.seq, row.at, row.by_id, row.by_name, row.note, row.docs, row.counts, row.documents, row.unchanged);
    return toBatch(row);
  });
  ctx.repo.audit({ userId: by.id, userName: by.displayName, projectId: pid, action: 'documents.refresh', target: id,
    detail: `${plural(documents.length, 'document')} saved${input.skipRedraft && w.redraftNeeded ? ' without waiting for the re-draft' : ''}: ${documents.map((d) => `${d.type} v${d.toVersion}`).join(', ')}`.slice(0, 1000) });
  return batch;
}

export function listBatches(ctx: Ctx, projectId: string): RefreshBatchSummary[] {
  ensureRefreshTables(ctx.db);
  return (ctx.db.prepare('select * from doc_refresh_batches where project_id = ? order by at desc, seq desc').all(projectId) as unknown as BatchRow[]).map(toSummary);
}

export function getBatch(ctx: Ctx, projectId: string, id: string): (RefreshBatch & { seq: number }) | undefined {
  ensureRefreshTables(ctx.db);
  const r = ctx.db.prepare('select * from doc_refresh_batches where project_id = ? and id = ?').get(projectId, id) as unknown as BatchRow | undefined;
  return r ? toBatch(r) : undefined;
}
