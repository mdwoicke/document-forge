// Read-time view of a change ripple: what the regeneration did per stage, what each changed requirement says
// now and what is linked to it now, and "check by hand" knock-ons found by deterministic text checks.
// Nothing here is stored or sent to a model: the GET routes call presentRipple on a copy of the stored record.
import type { Ctx } from '../context.ts';
import type {
  GraphEdge, GraphNode, NodeKind, RequirementData, Ripple, RippleCheck, RippleLiveLink, RippleLiveRequirement, RippleStageResult,
  Run, Sentence, StageId,
} from '../../../shared/types.ts';
import { STAGE_ORDER } from './common.ts';
import { diffSentences, rowText } from './ripple.ts';
import { displayNames, nameOf } from '../routes/present.ts';

// ---------- figures: a number with its unit ----------

export interface Quantity { value: number; unit: string; text: string; index: number }
const WORDS: Record<string, number> = {
  one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12,
  fifteen: 15, twenty: 20, thirty: 30, forty: 40, 'forty-five': 45, sixty: 60, ninety: 90,
};
const UNIT_SRC = '(%|per\\s?cent|percent|minutes?|mins?|hours?|hrs?|(?:calendar\\s+|business\\s+|working\\s+)?days?|weeks?|months?|years?|seconds?|secs?)';
const QTY = new RegExp(`(?<![\\w.])(\\d+(?:\\.\\d+)?|${Object.keys(WORDS).sort((a, b) => b.length - a.length).join('|')})(?:\\s*-\\s*|\\s*)${UNIT_SRC}(?![a-z])`, 'gi');

function unitKey(u: string): string {
  const s = u.toLowerCase().replace(/\s+/g, ' ');
  if (s === '%' || /cent/.test(s)) return '%';
  if (/^(business|working) day/.test(s)) return 'business day';
  if (/day/.test(s)) return 'day';
  if (/^min/.test(s)) return 'minute';
  if (/^(hour|hr)/.test(s)) return 'hour';
  if (/^week/.test(s)) return 'week';
  if (/^month/.test(s)) return 'month';
  if (/^year/.test(s)) return 'year';
  return 'second';
}

/** Every "number + unit" figure in a text: "every 30 minutes", "2.0%", "seven days", "12 months". */
export function quantities(text: string): Quantity[] {
  const out: Quantity[] = [];
  for (const m of text.matchAll(QTY)) {
    const raw = m[1].toLowerCase();
    const value = WORDS[raw] ?? Number(raw);
    if (!Number.isFinite(value)) continue;
    out.push({ value, unit: unitKey(m[2]), text: m[0].trim(), index: m.index ?? 0 });
  }
  return out;
}
const sameQ = (a: Quantity, b: Quantity) => a.unit === b.unit && a.value === b.value;

/** The figures a change took out (old) and put in (new): a figure in both texts did not change. */
export function changedFigures(before: string, after: string): { old: Quantity[]; new: Quantity[] } {
  const b = quantities(before); const a = quantities(after);
  return { old: b.filter((q) => !a.some((x) => sameQ(x, q))), new: a.filter((q) => !b.some((x) => sameQ(x, q))) };
}

// ---------- shared wording near a figure ----------

const STOP = new Set('a an the and or of to in on for by with within at from as is are be shall must will should may can could not no any each every this that these those it its their than more less fewer up into per when which who whose before after during until also only so all'.split(' '));
const stem = (w: string) => w.toLowerCase().replace(/(ing|ed|es|s)$/, '');
function words(text: string): string[] { return (text.toLowerCase().match(/[a-z][a-z0-9:-]*|\d{2}:\d{2}/g) ?? []).filter((w) => !STOP.has(w) && w.length > 1); }
/** Content words within a few words either side of a position in a text. */
function windowWords(text: string, q: { index: number; text: string }, span = 70): Set<string> {
  // the figure itself ("30 minutes") is left out: only the words around it say what it is about
  const before = text.slice(Math.max(0, q.index - span), q.index);
  const after = text.slice(q.index + q.text.length, q.index + q.text.length + span);
  return new Set(words(`${before} ${after}`).map(stem));
}

/** Text of a node a person reads: its title and every string in its data (scores and checks left out). */
export function nodeText(n: GraphNode): string {
  const parts: string[] = [n.title];
  const walk = (v: unknown, key = '') => {
    if (['quality', 'invest', 'estimate', 'lastStatus', 'lastRunAt', 'previousStatement'].includes(key)) return;
    if (typeof v === 'string') parts.push(v);
    else if (Array.isArray(v)) v.forEach((x) => walk(x));
    else if (v && typeof v === 'object') for (const [k, x] of Object.entries(v as Record<string, unknown>)) walk(x, k);
  };
  walk(n.data);
  return parts.join(' \n ');
}

// ---------- trace columns of a requirements table row ----------

const TRACE_HEADER = /trace|parent|business req|br ref|source req|derived from|related br/i;
/** Ids a requirements row traces to ("Traces To: BR-038"). */
export function traceTargets(s: Sentence | undefined): string[] {
  if (!s) return [];
  let cells: string[] = [];
  if (s.table && s.table.headers.length === s.table.cells.length) cells = s.table.headers.map((h, i) => (TRACE_HEADER.test(h) ? s.table!.cells[i] : '')).filter(Boolean);
  else for (const part of s.text.split(/;\s+/)) { const i = part.indexOf(':'); if (i > 0 && TRACE_HEADER.test(part.slice(0, i))) cells.push(part.slice(i + 1)); }
  return [...new Set(cells.flatMap((c) => c.match(/\b[A-Z]{1,6}-\d+\b/g) ?? []))];
}

// ---------- the view ----------

const KIND_STAGE: Partial<Record<NodeKind, StageId>> = {
  requirement: 'understand', question: 'quality', risk: 'quality', capability: 'design', component: 'design', interface: 'design',
  'data-element': 'design', mapping: 'design', flow: 'design', term: 'design', backlog: 'backlog', test: 'tests', section: 'documents',
};

interface Env {
  ctx: Ctx; projectId: string; nodes: Map<string, GraphNode>; edges: GraphEdge[];
  out: Map<string, GraphEdge[]>; inn: Map<string, GraphEdge[]>;
}
function env(ctx: Ctx, projectId: string): Env {
  const nodes = new Map(ctx.repo.nodes(projectId).filter((n) => n.status !== 'retired').map((n) => [n.id, n]));
  const edges = ctx.repo.edges(projectId);
  const out = new Map<string, GraphEdge[]>(); const inn = new Map<string, GraphEdge[]>();
  for (const e of edges) { (out.get(e.from) ?? out.set(e.from, []).get(e.from)!).push(e); (inn.get(e.to) ?? inn.set(e.to, []).get(e.to)!).push(e); }
  return { ctx, projectId, nodes, edges, out, inn };
}
const link = (n: GraphNode): RippleLiveLink => ({ id: n.id, kind: n.kind, title: n.title, status: n.status });
const level = (n: GraphNode | undefined) => Number((n?.data as { level?: number } | undefined)?.level ?? 3);
const byIdOrder = (a: { id: string }, b: { id: string }) => a.id.localeCompare(b.id, 'en', { numeric: true });

function linked(e: Env, reqId: string) {
  const derived = (e.out.get(reqId) ?? []).filter((x) => x.type === 'derives').map((x) => e.nodes.get(x.to)).filter((n): n is GraphNode => !!n);
  const stories = derived.filter((n) => n.kind === 'backlog' && level(n) >= 3);
  const storyIds = new Set(stories.map((s) => s.id));
  const tests = new Map<string, GraphNode>();
  for (const x of e.inn.get(reqId) ?? []) if (x.type === 'verifies' && e.nodes.get(x.from)?.kind === 'test') tests.set(x.from, e.nodes.get(x.from)!);
  for (const s of storyIds) for (const x of e.inn.get(s) ?? []) if (x.type === 'tests' && e.nodes.get(x.from)?.kind === 'test') tests.set(x.from, e.nodes.get(x.from)!);
  const sections = derived.filter((n) => n.kind === 'section');
  // Epics and features above the stories (and any derived directly).
  const parents = new Map<string, GraphNode>();
  const queue = [...derived.filter((n) => n.kind === 'backlog').map((n) => n.id)];
  const seen = new Set(queue);
  while (queue.length) {
    const id = queue.shift()!;
    const n = e.nodes.get(id);
    if (n && n.kind === 'backlog' && level(n) <= 2) parents.set(id, n);
    for (const x of e.inn.get(id) ?? []) if (x.type === 'parent' && !seen.has(x.from)) { seen.add(x.from); queue.push(x.from); }
  }
  const others = derived.filter((n) => n.kind !== 'backlog' && n.kind !== 'section');
  return { stories: stories.sort(byIdOrder), tests: [...tests.values()].sort(byIdOrder), sections: sections.sort(byIdOrder), parents: [...parents.values()], others };
}

interface ChangeInfo {
  change: Ripple['requirementChanges'][number];
  /** The source row id (BR-002), from the stored change or its sentence. */
  ref?: string;
  before: string; after: string;
  liveIds: string[];
}

function changeInfos(e: Env, r: Ripple): ChangeInfo[] {
  const repo = e.ctx.repo;
  const vFrom = repo.getDocVersion(r.docId, r.fromVersion);
  const vTo = repo.getDocVersion(r.docId, r.toVersion);
  const pairs = new Map<string, Sentence>();
  if (vFrom && vTo) for (const d of diffSentences(repo.sentences(vFrom.id), repo.sentences(vTo.id))) if (d.before && d.after) pairs.set(d.before.id, d.after);
  const reqs = [...e.nodes.values()].filter((n) => n.kind === 'requirement');
  const citing = (sid: string) => reqs.filter((n) => n.citations.some((c) => c.sentenceId === sid)).map((n) => n.id);
  return r.requirementChanges.map((c) => {
    const s0 = c.sentenceIds[0] ? repo.sentence(c.sentenceIds[0]) : undefined;
    const ref = c.ref ?? (s0 ? rowText(s0).ref : undefined) ?? (c.after ? rowText({ text: c.after }).ref : undefined);
    const before = c.sourceBefore ?? c.sentenceIds.map((id) => repo.sentence(id)).filter((s): s is Sentence => !!s && c.change !== 'added').map((s) => rowText(s).text).join(' ') ?? c.before ?? '';
    const afterSents = c.change === 'added' ? [] : c.sentenceIds.map((id) => pairs.get(id)).filter((s): s is Sentence => !!s);
    const after = c.sourceAfter ?? (afterSents.length ? afterSents.map((s) => rowText(s).text).join(' ') : c.after ? rowText({ text: c.after }).text : '');
    let liveIds: string[] = [];
    if (c.nodeId && e.nodes.has(c.nodeId)) liveIds = [c.nodeId];
    else if (c.change === 'added') liveIds = c.sentenceIds.flatMap(citing);
    else if (c.change === 'changed') liveIds = afterSents.flatMap((s) => citing(s.id));
    return { change: c, ref, before: before || c.before || '', after, liveIds: [...new Set(liveIds)] };
  });
}

function liveView(e: Env, infos: ChangeInfo[]): RippleLiveRequirement[] {
  return infos.map((i) => {
    const stories = new Map<string, GraphNode>(); const tests = new Map<string, GraphNode>(); const sections = new Map<string, GraphNode>();
    for (const id of i.liveIds) {
      const l = linked(e, id);
      for (const n of l.stories) stories.set(n.id, n);
      for (const n of l.tests) tests.set(n.id, n);
      for (const n of l.sections) sections.set(n.id, n);
    }
    return {
      nodeIds: i.liveIds, exists: i.liveIds.length > 0,
      statements: i.liveIds.map((id) => { const n = e.nodes.get(id) as GraphNode<RequirementData>; return { nodeId: id, text: n.data?.statement ?? n.title, status: n.status }; }),
      stories: [...stories.values()].sort(byIdOrder).map(link), tests: [...tests.values()].sort(byIdOrder).map(link), sections: [...sections.values()].sort(byIdOrder).map(link),
    };
  });
}

const fig = (qs: Quantity[]) => qs.map((q) => q.text).join(', ');
const nameOfChange = (i: ChangeInfo) => (i.change.nodeId && i.ref ? `${i.change.nodeId} (${i.ref})` : i.change.nodeId ?? i.ref ?? 'a source sentence');

/**
 * Knock-on checks, deterministic and read-only:
 *  - removed-source: a live requirement whose source sentence was removed, or whose "Traces To" target was removed;
 *  - number-mismatch: a requirement that details a changed one (its row traces to the changed row, or it shares a
 *    derived story with it) and still states a different figure in the same unit;
 *  - old-value: any item whose text still has a changed requirement's old figure, when it is linked to that
 *    requirement or shares wording with the old sentence around the figure (while proposed, items about to be
 *    regenerated are left out);
 *  - traced: glossary terms, epics and features, and tests linked to a changed requirement that the ripple did not
 *    make stale or flag for review.
 */
export function knockOns(e: Env, r: Ripple, infos: ChangeInfo[]): RippleCheck[] {
  const repo = e.ctx.repo;
  const out = new Map<string, RippleCheck>();
  const staleIds = new Set(r.stale.map((s) => s.nodeId));
  const reviewIds = new Set((r.review ?? []).map((s) => s.nodeId));
  const rootIds = new Set(r.requirementChanges.map((c) => c.nodeId).filter(Boolean) as string[]);
  const add = (n: GraphNode, c: Omit<RippleCheck, 'nodeId' | 'kind' | 'title'>) => {
    const prev = out.get(n.id);
    if (prev && prev.rule === 'number-mismatch' && c.rule === 'old-value' && prev.about === c.about) return;
    if (prev) { if (!prev.reason.includes(c.reason)) prev.reason += ` ${c.reason}`; if (prev.rule === 'traced') prev.rule = c.rule; return; }
    out.set(n.id, { nodeId: n.id, kind: n.kind, title: n.title, ...c });
  };
  const reqs = [...e.nodes.values()].filter((n) => n.kind === 'requirement') as GraphNode<RequirementData>[];
  const tracesOf = new Map(reqs.map((q) => [q.id, [...new Set(q.citations.flatMap((c) => traceTargets(repo.sentence(c.sentenceId))))]]));
  const scoreNote = (q: GraphNode<RequirementData>) => (q.data.quality && q.data.quality.overall > 60 ? ` Its quality score of ${q.data.quality.overall} was given before the change.` : '');

  // removed-source
  const vFrom = repo.getDocVersion(r.docId, r.fromVersion);
  const vTo = repo.getDocVersion(r.docId, r.toVersion);
  const removedSentences = new Set<string>();
  if (vFrom && vTo) for (const d of diffSentences(repo.sentences(vFrom.id), repo.sentences(vTo.id))) if (d.op === 'removed' && d.before) removedSentences.add(d.before.id);
  const removedRefs = new Map<string, ChangeInfo>();
  for (const i of infos) if (i.change.change === 'removed' && i.ref) removedRefs.set(i.ref, i);
  const stillThere = new Set(reqs.map((q) => q.data.sourceRef).filter(Boolean) as string[]);
  for (const q of reqs) {
    if (rootIds.has(q.id) && staleIds.has(q.id) && r.state === 'proposed') continue;
    const gone = q.citations.filter((c) => removedSentences.has(c.sentenceId));
    if (gone.length && gone.length === q.citations.length) {
      add(q, { rule: 'removed-source', about: q.id, reason: `Its source sentence was removed in version ${r.toVersion}, but the requirement is still in the graph.${scoreNote(q)}` });
    }
    for (const t of tracesOf.get(q.id) ?? []) {
      const i = removedRefs.get(t);
      if (!i || stillThere.has(t)) continue;
      add(q, { rule: 'removed-source', about: t, reason: `It traces to ${t}${i.change.nodeId ? ` (${i.change.nodeId})` : ''}, which was removed in version ${r.toVersion}.${scoreNote(q)}` });
    }
  }

  // Changes drawn from one source row (several requirements from BR-010) are checked once, named together.
  interface Group { info: ChangeInfo; liveIds: string[]; ids: string[]; name: string }
  const groups = new Map<string, Group>();
  for (const i of infos) {
    if (i.change.change === 'added') continue;
    const key = i.ref ?? i.change.nodeId ?? i.change.sentenceIds.join('|');
    const g = groups.get(key) ?? groups.set(key, { info: i, liveIds: [], ids: [], name: '' }).get(key)!;
    for (const id of i.liveIds) if (!g.liveIds.includes(id)) g.liveIds.push(id);
    if (i.change.nodeId && !g.ids.includes(i.change.nodeId)) g.ids.push(i.change.nodeId);
  }
  for (const g of groups.values()) g.name = g.info.ref ? (g.ids.length ? `${g.info.ref} (${g.ids.join(', ')})` : g.info.ref) : g.ids[0] ?? 'a source sentence';

  // number-mismatch and old-value
  const candidates = [...e.nodes.values()].filter((n) => n.kind !== 'defect');
  const texts = new Map(candidates.map((n) => [n.id, nodeText(n)]));
  // Words most items use ("file", "record") say nothing about whether an item is about the changed rule.
  const df = new Map<string, number>();
  for (const t of texts.values()) for (const w of new Set(words(t).map(stem))) df.set(w, (df.get(w) ?? 0) + 1);
  const common = (w: string) => (df.get(w) ?? 0) > Math.max(4, candidates.length * 0.15);
  for (const g of groups.values()) {
    const i = g.info;
    if (i.change.change !== 'changed' || !i.before || !i.after) continue;
    const figs = changedFigures(i.before, i.after);
    if (!figs.old.length && !figs.new.length) continue;
    const name = g.name;
    const about = g.ids[0] ?? i.ref;
    const detail = new Set<string>();
    if (i.ref) for (const q of reqs) if (!g.liveIds.includes(q.id) && (tracesOf.get(q.id) ?? []).includes(i.ref)) detail.add(q.id);
    const myStories = new Set(g.liveIds.flatMap((id) => linked(e, id).stories.map((s) => s.id)));
    const sharing = new Set<string>();
    for (const s of myStories) for (const x of e.inn.get(s) ?? []) if (x.type === 'derives' && e.nodes.get(x.from)?.kind === 'requirement' && !g.liveIds.includes(x.from) && !rootIds.has(x.from)) sharing.add(x.from);
    for (const id of [...detail, ...sharing]) {
      const q = e.nodes.get(id) as GraphNode<RequirementData>;
      const theirs = quantities(q.data.statement ?? q.title);
      for (const nq of figs.new) {
        // a requirement that only shares a story must still state the old figure, not merely another one
        const clash = theirs.find((t) => t.unit === nq.unit && t.value !== nq.value && (detail.has(id) || figs.old.some((o) => sameQ(o, t))));
        if (!clash || theirs.some((t) => sameQ(t, nq))) continue;
        detail.add(id);
        add(q, { rule: 'number-mismatch', about, oldValue: clash.text, newValue: nq.text,
          reason: `It details ${name} and still says ${clash.text}, but ${name} now says ${nq.text}.` });
        break;
      }
    }
    if (!figs.old.length) continue;
    // Items linked to the changed requirement, and the wording around each old figure.
    const near = new Set<string>(detail);
    for (const id of g.liveIds) {
      const l = linked(e, id);
      for (const n of [...l.stories, ...l.tests, ...l.sections, ...l.parents, ...l.others]) near.add(n.id);
      for (const s of l.stories) for (const x of e.out.get(s.id) ?? []) if (x.type === 'parent') near.add(x.to);
    }
    for (const s of r.stale) if (g.ids.includes(s.via[0])) near.add(s.nodeId);
    const oldWords = figs.old.map((q) => windowWords(i.before, q));
    for (const n of candidates) {
      if (g.liveIds.includes(n.id)) continue;
      if (r.state === 'proposed' && staleIds.has(n.id)) continue;
      const text = texts.get(n.id)!;
      const found = quantities(text);
      let done = false;
      for (const [k, oq] of figs.old.entries()) {
        for (const hit of found.filter((t) => sameQ(t, oq))) {
          const shared = [...windowWords(text, hit, 50)].filter((w) => oldWords[k].has(w));
          const specific = shared.filter((w) => !common(w)).length;
          if (!near.has(n.id) && !(shared.length >= 2 && specific >= 1)) continue;
          const now = figs.new.find((q) => q.unit === oq.unit) ?? figs.new[0];
          add(n, { rule: 'old-value', about, oldValue: hit.text, ...(now ? { newValue: now.text } : {}),
            reason: `It still says ${hit.text}, the figure ${name} had before version ${r.toVersion}${now ? `; it now says ${now.text}` : ''}.` });
          done = true;
          break;
        }
        if (done) break;
      }
    }
  }

  // traced: terms, epics and features, tests the ripple did not reach
  const terms = [...e.nodes.values()].filter((n) => n.kind === 'term');
  for (const g of groups.values()) {
    const i = g.info;
    if (!g.liveIds.length) continue;
    const name = g.name;
    const about = g.ids[0] ?? i.ref;
    const skip = (id: string) => staleIds.has(id) || reviewIds.has(id) || rootIds.has(id) || g.liveIds.includes(id);
    for (const id of g.liveIds) {
      const l = linked(e, id);
      for (const n of l.parents) if (!skip(n.id)) add(n, { rule: 'traced', about, reason: `Its ${level(n) <= 1 ? 'epic' : 'feature'} description covers ${name}, which changed in version ${r.toVersion}; it was not regenerated.` });
      for (const n of l.tests) if (!skip(n.id)) add(n, { rule: 'traced', about, reason: `It tests ${name}, which changed in version ${r.toVersion}; it was not regenerated.` });
    }
    const text = new Set(words(`${i.before} ${i.after}`).map(stem));
    for (const t of terms) {
      if (skip(t.id)) continue;
      const tw = words(t.title).map(stem);
      if (tw.length >= 2 && tw.every((w) => text.has(w))) add(t, { rule: 'traced', about, reason: `The glossary term matches the wording of ${name}, which changed in version ${r.toVersion}; check its definition.` });
    }
  }

  const order: RippleCheck['rule'][] = ['removed-source', 'number-mismatch', 'old-value', 'traced'];
  return [...out.values()].sort((a, b) => order.indexOf(a.rule) - order.indexOf(b.rule) || a.nodeId.localeCompare(b.nodeId, 'en', { numeric: true }));
}

function touchedStages(r: Ripple): StageId[] {
  const set = new Set<StageId>();
  for (const s of r.stale) { const st = KIND_STAGE[s.kind]; if (st) set.add(st); }
  if (r.requirementChanges.length) set.add('understand');
  if (r.staleDocs.length) set.add('documents');
  return STAGE_ORDER.filter((s) => set.has(s));
}

function approval(ctx: Ctx, projectId: string, r: Ripple & { approvedAt?: string; approvedBy?: string }): { at?: string; by?: string } {
  if (r.approvedAt) return { at: r.approvedAt, by: r.approvedBy };
  try {
    const row = ctx.db.prepare("select at, user_id from audit where project_id = ? and action = 'ripple.approve' and target = ? order by at desc limit 1").get(projectId, r.id) as { at: string; user_id: string } | undefined;
    return row ? { at: row.at, by: row.user_id } : {};
  } catch { return {}; }
}

function regeneration(ctx: Ctx, projectId: string, r: Ripple, at: string, names: Map<string, string>): RippleStageResult[] {
  return touchedStages(r).map((stage) => {
    let runs: Run[] = [];
    try {
      runs = (ctx.db.prepare('select data from runs where project_id = ? and stage = ? and started_at >= ? order by started_at').all(projectId, stage, at) as { data: string }[])
        .map((x) => JSON.parse(x.data) as Run);
    } catch { /* no runs table yet */ }
    const run = runs.find((x) => x.status === 'succeeded') ?? runs[runs.length - 1];
    const base: RippleStageResult = { stage, status: 'waiting', created: 0, updated: 0, removed: 0, flagged: 0, conflictsWaiting: 0 };
    if (!run) return base;
    let waiting = 0;
    try { waiting = (ctx.db.prepare("select count(*) n from proposals where project_id = ? and run_id = ? and state = 'open'").get(projectId, run.id) as { n: number }).n; } catch { /* none */ }
    const removed = Number(/(\d+) removed/.exec(run.progress?.note ?? '')?.[1] ?? 0);
    return {
      ...base, status: run.status === 'succeeded' ? 'done' : run.status === 'running' ? 'running' : 'failed',
      runId: run.id, startedAt: run.startedAt, ...(run.endedAt ? { endedAt: run.endedAt } : {}), by: nameOf(names, run.startedBy),
      created: run.created ?? 0, updated: run.updated ?? 0, removed, flagged: run.flaggedAssumptions ?? 0, conflictsWaiting: waiting,
    };
  });
}

/** The stored ripple plus the read-time fields (see the Ripple type). Never saved. */
export function presentRipple(ctx: Ctx, projectId: string, stored: Ripple): Ripple {
  const r: Ripple = structuredClone(stored);
  const e = env(ctx, projectId);
  const infos = changeInfos(e, r);
  const names = displayNames(ctx.db);
  r.live = liveView(e, infos);
  r.checkByHand = knockOns(e, r, infos);
  if (r.state === 'approved' || r.state === 'applied') {
    const a = approval(ctx, projectId, r);
    if (a.at) {
      r.approvedAt = a.at;
      if (a.by) { r.approvedBy = nameOf(names, a.by); if (r.approvedBy && /^[0-9a-f]{8}-[0-9a-f]{4}-/i.test(r.approvedBy)) r.approvedBy = 'A former user'; }
      r.regeneration = regeneration(ctx, projectId, r, a.at, names);
      for (const s of r.regeneration) if (s.by && /^[0-9a-f]{8}-[0-9a-f]{4}-/i.test(s.by)) s.by = 'A former user';
      const stageState = new Map(ctx.repo.stages(projectId).map((s) => [s.stage, s.state]));
      const done = r.regeneration.length > 0 && r.regeneration.every((s) => s.status === 'done' && stageState.get(s.stage) !== 'stale');
      if (done) {
        r.state = 'applied';
        r.appliedAt = r.regeneration.map((s) => s.endedAt ?? '').sort().pop() || undefined;
      }
    }
  }
  return r;
}

/** For tests and other read-only callers. */
export function rippleChecks(ctx: Ctx, projectId: string, r: Ripple): RippleCheck[] {
  const e = env(ctx, projectId);
  return knockOns(e, r, changeInfos(e, r));
}
