// What the core datasets share: one read of the project (kept until the project changes), the name guard, reading of
// AskParams, and word search. Nothing here writes, and nothing here is a dataset by itself.
import type { DatabaseSync } from 'node:sqlite';
import type { Ctx } from '../../../context.ts';
import type { AskBlock, AskItem, AskRef } from '../../../../../shared/ask.ts';
import type {
  BacklogData, Dashboard, GraphNode, NodeKind, QuestionData, RequirementData, Sentence, SourceDoc, SourceDocVersion, StageStatus, TestData,
} from '../../../../../shared/types.ts';
import { NODE_KINDS } from '../../../db/defaults.ts';
import { loadGraph, storyPriority, type Graph } from '../../../docs/graph.ts';
import { questionState } from '../../../docs/signals.ts';
import { coverage, type Coverage } from '../../../graph/coverage.ts';
import { LineageIndex, naturalCompare } from '../../../graph/lineage.ts';
import { stakeholderRegister } from '../../../stakeholders/load.ts';
import { maskDeep, nameGuard, type NameGuard } from '../../../waitmap/parties.ts';
import { asItem, asRef, line, words as plainWords } from '../../lib.ts';
import type { AskEnv, AskParams, Dataset, DatasetResult } from '../../types.ts';

type Row = Record<string, any>;
export interface DocInfo { doc: SourceDoc; version?: SourceDocVersion; versions: SourceDocVersion[] }
export interface Hit<T> { item: T; score: number; matched: number }

/** One project as the core datasets read it: live items only (removed ones are left out). */
export interface Snap {
  pid: string; key: string; g: Graph; idx: LineageIndex; stages: StageStatus[]; docs: DocInfo[];
  /** Runs recorded for this project (0 when no result has ever been loaded). */
  runCount: number;
  /** The Test progress figures; undefined before the results tables exist. */
  dash(): Dashboard | undefined;
  cov(): Coverage;
  /** Sentences of a document's current version. */
  sentences(docId: string): Sentence[];
  /** Any stored sentence, older versions included. */
  sentence(id: string): Sentence | undefined;
  /** An item's words, ready for matching. */
  hay(n: GraphNode): Hay;
  sentenceHay(s: Sentence): Hay;
  /** Sentence id -> ids of the live items that cite it. */
  citedBy(): Map<string, string[]>;
}
export interface Hay { head: string; body: string }

const hasTable = (db: DatabaseSync, name: string) => !!db.prepare("select name from sqlite_master where type = 'table' and name = ?").get(name);

/** Changes whenever anything a Snap holds can have changed. */
function fingerprint(ctx: Ctx, pid: string, updatedAt: string): string {
  const one = (sql: string) => Object.values((ctx.db.prepare(sql).get(pid) ?? {}) as Row).join(',');
  return [
    updatedAt,
    one('select count(*), max(updated_at), sum(rev) from nodes where project_id = ?'),
    one('select count(*), max(rowid), max(created_at) from edges where project_id = ?'),
    one('select count(*), max(v.uploaded_at), sum(d.current_version), group_concat(d.name || d.doc_type) from source_docs d left join source_doc_versions v on v.doc_id = d.id where d.project_id = ?'),
    one("select group_concat(stage || state || coalesce(approved_at, '') || coalesce(error, '')) from stages where project_id = ?"),
    hasTable(ctx.db, 'test_runs') ? one('select count(*), max(ran_at), sum(total), max(rowid) from test_runs where project_id = ?') : '',
  ].join('|');
}

const words = (s: string) => ` ${s.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()} `;
/** Every word in an item's data, without the field names. Ids of people are left out. */
export function dataWords(v: unknown, key = ''): string {
  if (v === null || v === undefined || typeof v === 'boolean' || /^(answeredBy|readdressedBy)$/.test(key)) return '';
  if (typeof v !== 'object') return String(v);
  return (Array.isArray(v) ? v.map((x) => dataWords(x)) : Object.entries(v as Row).map(([k, x]) => dataWords(x, k))).filter(Boolean).join(' ');
}

function build(ctx: Ctx, pid: string, key: string): Snap {
  const g = loadGraph(ctx, pid);
  const docs = ctx.repo.listDocs(pid).map((doc): DocInfo => {
    const versions = ctx.repo.listDocVersions(doc.id);
    return { doc, versions, version: versions.find((v) => v.version === doc.currentVersion) };
  });
  const sentences = new Map<string, Sentence[]>(); const byId = new Map<string, Sentence | undefined>();
  const hays = new Map<string, Hay>(); const sHays = new Map<string, Hay>();
  let cov: Coverage | undefined; let cited: Map<string, string[]> | undefined;
  return {
    pid, key, g, idx: new LineageIndex(g.edges), stages: g.stages, docs,
    runCount: hasTable(ctx.db, 'test_runs') ? Number((ctx.db.prepare('select count(*) n from test_runs where project_id = ?').get(pid) as Row).n) : 0,
    dash: () => g.dashboard?.(),
    cov: () => (cov ??= coverage(ctx.repo, ctx.db, pid)),
    sentences(docId) {
      const had = sentences.get(docId); if (had) return had;
      const v = docs.find((d) => d.doc.id === docId)?.version;
      const list = v ? ctx.repo.sentences(v.id) : [];
      sentences.set(docId, list);
      for (const s of list) byId.set(s.id, s);
      return list;
    },
    sentence(id) { if (!byId.has(id)) { const s = ctx.repo.sentence(id); byId.set(id, s && docs.some((d) => d.doc.id === s.docId) ? s : undefined); } return byId.get(id); },
    hay(n) { let h = hays.get(n.id); if (!h) hays.set(n.id, h = { head: words(`${n.id} ${n.title}`), body: words(dataWords(n.data)) }); return h; },
    sentenceHay(s) { let h = sHays.get(s.id); if (!h) sHays.set(s.id, h = { head: words(s.text), body: words(s.sectionPath.join(' ')) }); return h; },
    citedBy() {
      if (!cited) { cited = new Map(); for (const n of g.nodes) for (const c of n.citations) cited.set(c.sentenceId, [...(cited.get(c.sentenceId) ?? []), n.id]); }
      return cited;
    },
  };
}

const kept = new WeakMap<Ctx, Map<string, { fp: string; snap: Snap }>>();
const perEnv = new WeakMap<AskEnv, { snap?: Snap; guard?: NameGuard; names?: Map<string, string> }>();
const memo = (env: AskEnv) => { let m = perEnv.get(env); if (!m) perEnv.set(env, m = {}); return m; };

/** The project as it is now. Read once per question, and kept between questions until something in the project changes. */
export function snap(env: AskEnv): Snap {
  const m = memo(env);
  if (m.snap) return m.snap;
  const pid = env.project.id;
  let all = kept.get(env.ctx); if (!all) kept.set(env.ctx, all = new Map());
  const fp = fingerprint(env.ctx, pid, env.ctx.repo.getProject(pid)?.updatedAt ?? '');
  const had = all.get(pid);
  if (had?.fp === fp) return (m.snap = had.snap);
  const made = build(env.ctx, pid, env.project.key);
  all.delete(pid); all.set(pid, { fp, snap: made });
  if (all.size > 6) all.delete(all.keys().next().value!);
  return (m.snap = made);
}

// ---------------------------------------------------------------- people

/** Person id -> the name written in this project's own activity log. The users table is never read by the chat. */
export function peopleNames(env: AskEnv): Map<string, string> {
  const m = memo(env);
  if (m.names) return m.names;
  const rows = env.ctx.db.prepare('select user_id, user_name, max(at) at from audit where project_id = ? group by user_id, user_name order by at').all(env.project.id) as Row[];
  const out = new Map<string, string>();
  // older entries hold the sign-in name in lower case beside the display name: the display name wins
  for (const r of rows) if (r.user_name && r.user_name !== r.user_id && (/[A-Z]/.test(r.user_name) || !out.has(r.user_id))) out.set(r.user_id, r.user_name);
  return (m.names = out);
}
export const personName = (env: AskEnv, id: string | undefined) => {
  if (!id) return '';
  // a few rows hold the name itself instead of an id
  return peopleNames(env).get(id) ?? (id === 'system' ? 'The app' : /^[0-9a-f-]{30,}$|^u-/i.test(id) ? 'Not in the activity log' : id);
};

/**
 * The name guard the question queue and the wait map use: a person's name in free text becomes their role in brackets.
 * It normally adds the app's account names from the users table. The chat may not read that table, so the names come
 * from this project's activity log instead. Built for every question, so a name typed a minute ago is hidden too.
 */
export function guardOf(env: AskEnv): NameGuard {
  const m = memo(env);
  if (m.guard) return m.guard;
  const s = snap(env);
  const accounts = { prepare: () => ({ all: () => [...peopleNames(env).values()].map((display_name) => ({ display_name })) }) } as unknown as DatabaseSync;
  return (m.guard = nameGuard({ ...s.g, stakeholders: () => stakeholderRegister(env.ctx, s.pid) }, accounts));
}

/** Mask blocks. The "by" column of a table says who did something in this app, as the Governance screen shows it, and stays. */
export function maskBlock(b: AskBlock, guard: NameGuard): AskBlock {
  if (b.type === 'mermaid') {
    // the guard writes a role in square brackets, which would end a Mermaid label: inside the quotes they are taken out
    const label = (t: string) => { const m = guard.mask(t); return m === t ? t : m.replace(/[[\]"|]/g, ' ').replace(/\s+/g, ' ').trim(); };
    return { ...b, ...(b.title ? { title: guard.mask(b.title) } : {}), code: b.code.replace(/"([^"\n]*)"/g, (_, t: string) => `"${label(t)}"`) };
  }
  const out = maskDeep(b, guard);
  if (b.type === 'table' && out.type === 'table') out.rows.forEach((r, i) => { if (typeof b.rows[i].by === 'string') r.by = b.rows[i].by; });
  return out;
}

// ---------------------------------------------------------------- datasets

export const MAX_TEXT = 15000;
type Def = Omit<Dataset, 'run' | 'available'> & {
  available?(s: Snap, env: AskEnv): boolean;
  run(s: Snap, p: AskParams, env: AskEnv): DatasetResult;
};
/** A dataset over a Snap. Every string it returns passes the name guard before a person or a model sees it. */
export function dataset(d: Def): Dataset {
  return {
    id: d.id, title: d.title, describe: d.describe,
    ...(d.available ? { available: (env: AskEnv) => d.available!(snap(env), env) } : {}),
    run(env, params) {
      const r = d.run(snap(env), params ?? {}, env);
      const guard = guardOf(env);
      let text = guard.mask(r.text);
      if (text.length > MAX_TEXT) text = `${text.slice(0, text.lastIndexOf('\n', MAX_TEXT))}\n(The list was cut short here. Ask for fewer rows or add a filter.)`;
      return {
        ...r, label: guard.mask(r.label), text,
        ...(r.visuals ? { visuals: Object.fromEntries(Object.entries(r.visuals).map(([k, b]) => [k, maskBlock(b, guard)])) } : {}),
        ...(r.refs ? { refs: maskDeep(r.refs, guard) } : {}),
      };
    },
  };
}
export const none = (label: string, text: string): DatasetResult => ({ label, text, empty: true });
/** Drop the visuals that were not made. */
export const pick = (v: Record<string, AskBlock | undefined | false>): Record<string, AskBlock> => Object.fromEntries(Object.entries(v).filter(([, b]) => !!b)) as Record<string, AskBlock>;
export const refsOf = (nodes: GraphNode[], max = 30): AskRef[] => nodes.slice(0, max).map(asRef);
export const route = (s: Snap, screen: string) => `/p/${encodeURIComponent(s.key)}/${screen}`;

/** Rows for the model, with how many were left out. */
export function rowsText(rows: string[], max: number, what = 'rows'): string {
  return rows.length > max ? `${rows.slice(0, max).join('\n')}\n(Showing ${max} of ${rows.length} ${what}.)` : rows.join('\n');
}
export const tallyText = (rows: { label: string; value: number }[]) => rows.map((r) => `${r.label}: ${r.value}`).join('; ');

// ---------------------------------------------------------------- reading AskParams

export const limitOf = (p: AskParams, def: number, max: number) => Math.max(1, Math.min(max, Math.floor(Number(p.limit)) || def));
export const norm = (v: string | undefined) => (v ?? '').toLowerCase().replace(/['’]/g, '').replace(/[\s_]+/g, '-').trim();
export const byId = (a: { id: string }, b: { id: string }) => naturalCompare(a.id, b.id);

/** Live items for the ids asked for: exact, any letter case, or with a different number of zeros (REQ-12 for REQ-012). */
export function findIds(s: Snap, ids: string[] | undefined): { found: GraphNode[]; missing: string[] } {
  const found: GraphNode[] = []; const missing: string[] = [];
  const loose = (id: string) => id.toLowerCase().replace(/-0+(?=\d)/g, '-');
  for (const raw of (Array.isArray(ids) ? ids : []).slice(0, 40)) {
    const id = String(raw).trim(); if (!id) continue;
    const n = s.g.get(id) ?? s.g.nodes.find((x) => loose(x.id) === loose(id));
    if (!n) missing.push(id); else if (!found.includes(n)) found.push(n);
  }
  return { found, missing };
}
export const missingText = (ids: string[]) => (ids.length ? `No live item in this project has the id ${ids.join(', ')}.` : '');

export function findDocs(s: Snap, name: string | undefined): DocInfo[] {
  const want = norm(name);
  if (!want) return s.docs;
  const exact = s.docs.filter((d) => d.doc.id.toLowerCase() === want || norm(d.doc.name) === want);
  if (exact.length) return exact;
  const part = s.docs.filter((d) => norm(d.doc.name).includes(want));
  if (part.length) return part;
  const type = s.docs.filter((d) => norm(d.doc.docType) === want || norm(DOC_TYPE_WORD[d.doc.docType]).includes(want));
  if (type.length) return type;
  const terms = want.split(/[^a-z0-9]+/).filter((t) => t.length > 1 && !['the', 'doc', 'document', 'file'].includes(t));
  return terms.length ? s.docs.filter((d) => terms.every((t) => norm(d.doc.name).includes(t) || d.doc.docType.includes(t))) : [];
}
export const DOC_TYPE_WORD: Record<string, string> = {
  brd: 'Business requirements (BRD)', frd: 'Functional requirements (FRD)', 'requirements-sheet': 'Requirements sheet', 'spec-template': 'Earlier specification',
  'file-layout': 'File layout', 'current-state-flow': 'Current state flow', 'companion-guide': 'Companion guide', 'meeting-notes': 'Meeting notes', other: 'Other',
};

export const KIND_MANY: Record<NodeKind, string> = {
  requirement: 'requirements', capability: 'capabilities', backlog: 'backlog items', component: 'components', test: 'test cases', risk: 'RAID entries', question: 'questions',
  interface: 'interfaces', 'data-element': 'data elements', mapping: 'field mappings', flow: 'process flows', term: 'glossary terms', section: 'document sections', defect: 'defects',
};
export const KIND_ONE: Record<NodeKind, string> = {
  requirement: 'requirement', capability: 'capability', backlog: 'backlog item', component: 'component', test: 'test case', risk: 'RAID entry', question: 'question',
  interface: 'interface', 'data-element': 'data element', mapping: 'field mapping', flow: 'process flow', term: 'glossary term', section: 'document section', defect: 'defect',
};
export const countOf = (n: number, k: NodeKind) => `${n} ${n === 1 ? KIND_ONE[k] : KIND_MANY[k]}`;
export const KIND_SCREEN: Record<NodeKind, string> = {
  requirement: 'understand', capability: 'design', backlog: 'backlog', component: 'design', test: 'tests', risk: 'design', question: 'quality', interface: 'design',
  'data-element': 'design', mapping: 'design', flow: 'design', term: 'design', section: 'documents', defect: 'progress',
};

const REQ_TYPES = ['functional', 'non-functional', 'business-rule', 'data-element', 'interface', 'error-handling', 'assumption', 'constraint'];
const LEVEL_WORDS: Record<string, number> = { 'parent-epic': 0, epic: 1, feature: 2, story: 3, 'user-story': 3, 'sub-task': 4, subtask: 4, task: 4 };
const KIND_ALIAS: Record<string, NodeKind> = {
  'test-case': 'test', raid: 'risk', 'backlog-item': 'backlog', field: 'data-element', 'field-mapping': 'mapping', 'process-flow': 'flow', 'glossary-term': 'term', glossary: 'term', bug: 'defect',
  'open-question': 'question', 'document-section': 'section',
};
export interface KindFilter { kind?: NodeKind; label: string; bad?: string; test(n: GraphNode): boolean }
/** "requirement", "stories", "epic", "functional", "negative test": an item kind, a backlog level or a type within a kind. */
export function kindFilter(raw: string | undefined): KindFilter {
  const all: KindFilter = { label: 'items', test: () => true };
  let k = norm(raw);
  if (!k || k === 'all' || k === 'item' || k === 'items') return all;
  const single = (x: string) => x.replace(/ies$/, 'y').replace(/([^s])s$/, '$1');
  const of = (kind: NodeKind, label = KIND_MANY[kind], extra: (n: GraphNode) => boolean = () => true): KindFilter => ({ kind, label, test: (n) => n.kind === kind && extra(n) });
  const known = (x: string) => ((NODE_KINDS as string[]).includes(x) ? (x as NodeKind) : KIND_ALIAS[x]);
  const direct = known(k) ?? known(single(k));
  if (direct) return of(direct);
  k = single(k);
  if (k in LEVEL_WORDS) return of('backlog', `${k.replace(/-/g, ' ')} items`, (n) => Number((n.data as BacklogData).level) === LEVEL_WORDS[k]);
  const type = (kind: NodeKind, t: string) => of(kind, `${t.replace(/-/g, ' ')} ${KIND_MANY[kind]}`, (n) => (n.data as Row).type === t);
  const m = /^(.*?)-(requirement|test|component)(?:-case)?$/.exec(k);
  if (m) return type(m[2] as NodeKind, m[1]);
  if (REQ_TYPES.includes(k)) return type('requirement', k);
  if (['positive', 'negative', 'boundary'].includes(k)) return type('test', k);
  if (['issue', 'dependency'].includes(k)) return of('risk', k === 'issue' ? 'issues' : 'dependencies', (n) => (n.data as Row).raidType === k);
  return { ...all, bad: `"${raw}" is not a kind of item in this app, so every kind was read. The kinds are ${NODE_KINDS.join(', ')}.` };
}

export const moscowWord: Record<string, string> = { must: 'Must have', should: 'Should have', could: 'Could have', wont: "Won't have" };
export const priorityOf = (g: Graph, n: GraphNode): string | undefined => (n.kind === 'backlog' ? (Number((n.data as BacklogData).level) === 3 ? storyPriority(g, n.id) : undefined) : (n.data as { priority?: string }).priority);
export const testState = (s: Snap, id: string): string => (s.runCount ? s.dash()?.testStatus?.[id] : undefined) ?? 'not-run';

/** An item for a list. A question shows whether it is answered, not that its wording was approved. */
export function itemOf(n: GraphNode, note?: string): AskItem {
  if (n.kind !== 'question') return asItem(n, note);
  const st = questionState(n as GraphNode<QuestionData>);
  return { ...asItem(n, note), status: ({ open: 'Open', assumed: 'Assumed, to confirm', answered: 'Answered' })[st], tone: ({ open: 'red', assumed: 'amber', answered: 'green' } as const)[st] };
}
/** One row for the model. A question carries whether it is answered instead of the approval of its wording. */
export const lineOf = (n: GraphNode, extra?: string) => (n.kind === 'question' ? line({ ...n, status: itemOf(n).status!.toLowerCase() as GraphNode['status'] }, extra) : line(n, extra));
/** "non-functional" keeps its hyphen; the other types read as plain words. */
export const typeWord = (t: string) => (t === 'non-functional' ? 'Non-functional' : plainWords(t));

const STATUS_ALIAS: Record<string, string> = {
  'must-have': 'must', 'should-have': 'should', 'could-have': 'could', 'wont-have': 'wont', assumptions: 'assumption', 'assumption-flag': 'assumption', edited: 'human-edited', 'edited-by-hand': 'human-edited',
  'changed-by-hand': 'human-edited', 'low-confidence': 'confidence:low', 'medium-confidence': 'confidence:medium', 'high-confidence': 'confidence:high', 'never-run': 'not-run', failing: 'failed', failure: 'failed', passing: 'passed', unanswered: 'open',
};
export const STATUS_HELP = 'draft, approved, stale; must, should, could, wont (requirements and stories); open, assumed, answered, blocking (questions); passed, failed, blocked, skipped, flaky, not-run (tests); open, fixed, closed (defects); critical, high, medium, low (test priority, defect severity, RAID impact); assumption, human-edited, low-confidence';
const STATUSES = new Set(['draft', 'approved', 'stale', 'must', 'should', 'could', 'wont', 'open', 'assumed', 'answered', 'blocking', 'passed', 'failed', 'blocked', 'skipped', 'flaky', 'not-run', 'fixed', 'closed', 'critical', 'high', 'medium', 'low', 'assumption', 'human-edited', 'confidence:low', 'confidence:medium', 'confidence:high']);
/** Said when a status is not one the app has, so nobody reads "0 matched" as "there are none". */
export const badStatus = (raw: string | undefined, also: string[] = []) => (!raw || also.includes(norm(raw)) || STATUSES.has(STATUS_ALIAS[norm(raw)] ?? norm(raw)) ? '' : `"${raw}" is not a status in this app, so finding nothing does not mean there is nothing. The statuses are: ${STATUS_HELP}.`);
/** Whether an item has a status, state, priority or flag, read by what the word means for its kind. */
export function hasStatus(s: Snap, n: GraphNode, raw: string): boolean {
  const st = STATUS_ALIAS[norm(raw)] ?? norm(raw);
  if (st === n.status) return true;
  if (st === 'assumption') return n.assumption || (n.kind === 'requirement' && (n.data as RequirementData).type === 'assumption') || (n.data as Row).raidType === 'assumption';
  if (st === 'human-edited') return n.humanEdited;
  if (st.startsWith('confidence:')) return n.confidence === st.slice(11);
  const d = n.data as Row;
  switch (n.kind) {
    case 'question': return st === questionState(n as GraphNode<QuestionData>) || (st === 'blocking' && !!d.blocking);
    case 'test': return testState(s, n.id) === st || (n.data as TestData).priority === st;
    case 'defect': return d.state === st || d.severity === st;
    case 'risk': return d.impact === st;
    case 'requirement': case 'backlog': return priorityOf(s.g, n) === st;
    default: return false;
  }
}

// ---------------------------------------------------------------- word search

const STOP = new Set(('a an and are as at about all any also be been being but by can could did do does each every for from give had has have he her how i if in into is it its just let list may me my more most much ' +
  'no not of on or our out please say says said show so some tell than that the their them then there these they this those to up us use was we were what when where which who whom why will with would you your find quote happen happens happened mean means meaning ' +
  'part parts anything something mention mentions mentioned related relate relates document documents project items item').split(' '));
export interface Term { text: string; stem: string }
export function termsOf(q: string | undefined): string[] {
  const all = words(q ?? '').trim().split(' ').filter((w) => w.length > 1 || /\d/.test(w));
  const kept = all.filter((w) => !STOP.has(w));
  const stem = (w: string) => (w.length > 5 && /(ing|ed)$/.test(w) ? w.replace(/(ing|ed)$/, '') : w.length > 4 && /ies$/.test(w) ? w.slice(0, -3) : w.length > 3 && /[^s]s$/.test(w) ? w.slice(0, -1) : w);
  return [...new Set((kept.length ? kept : all).map(stem))].slice(0, 12);
}
/** Short words match whole words only; longer ones match the start of a word. */
const inside = (hay: string, t: string) => hay.includes(t.length <= 3 || /^\d+$/.test(t) ? ` ${t} ` : ` ${t}`) || (t.length === 3 && hay.includes(` ${t}s `));
/** Best matches first: those holding most of the words, then by how rare the words are and whether they are in the title. */
export function search<T>(list: T[], q: string | undefined, hay: (x: T) => Hay): Hit<T>[] {
  const terms = termsOf(q);
  if (!terms.length) return [];
  const rows = list.map((item) => { const h = hay(item); return { item, h, at: terms.map((t) => (inside(h.head, t) ? 3 : inside(h.body, t) ? 1 : 0)) }; });
  const rare = terms.map((_, i) => Math.log(1 + list.length / (1 + rows.filter((r) => r.at[i]).length)));
  const phrase = words(q ?? '');
  return rows.map(({ item, h, at }) => ({ item, matched: at.filter(Boolean).length, score: at.reduce<number>((n, w, i) => n + w * rare[i], 0) + (terms.length > 1 && h.head.includes(phrase) ? 5 : 0) }))
    .filter((r) => r.matched).sort((a, b) => b.matched - a.matched || b.score - a.score);
}
/** The hits holding every word, or when there are none, the hits holding at least half of them. */
export function bestHits<T>(hits: Hit<T>[], q: string | undefined): { hits: Hit<T>[]; loose: boolean } {
  const n = termsOf(q).length;
  const all = hits.filter((h) => h.matched === n);
  if (all.length) return { hits: all, loose: false };
  const top = hits[0]?.matched ?? 0;
  return { hits: hits.filter((h) => h.matched >= Math.max(1, Math.min(top, Math.ceil(n / 2)))), loose: hits.length > 0 };
}
/** A section by its number ("3" is 3, 3.1 and 3.2 but not 4.3) or by words in its heading. */
export function inSectionNamed(path: string[], raw: string): boolean {
  const want = norm(raw).replace(/^(section|chapter|sec)-?/, '').replace(/\.$/, '');
  if (/^\d[\d.]*$/.test(want)) return path.some((h) => { const n = /^\s*(\d[\d.]*)/.exec(h)?.[1].replace(/\.$/, ''); return n === want || !!n?.startsWith(`${want}.`); });
  return norm(path.join(' > ')).includes(want);
}
export const LOOSE = 'No single entry holds all of those words, so these are the closest matches.';
export const sentenceTag = (s: Snap, x: Sentence) => `${s.docs.find((d) => d.doc.id === x.docId)?.doc.name ?? 'a source document'}, S-${x.idx}${x.sectionPath.length ? `, ${x.sectionPath.join(' > ')}` : ''}`;
export function quoteBlock(s: Snap, x: Sentence, max = 600): AskBlock {
  const t = x.text.replace(/\s+/g, ' ').trim();
  return {
    type: 'quote', text: t.length > max ? `${t.slice(0, max - 3).trimEnd()}...` : t, docName: s.docs.find((d) => d.doc.id === x.docId)?.doc.name ?? 'Source document',
    sentenceId: x.id, sentenceIdx: x.idx, ...(x.sectionPath.length ? { section: x.sectionPath.join(' > ') } : {}),
  };
}
