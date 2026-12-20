// Signals derived from the graph at read time, never stored and never sent to a model:
//  - which requirements rest on an unresolved conflict or a blocking question that is open or only assumed,
//    inherited by the stories, sub-tasks and tests derived from them;
//  - where a requirement comes from (its source id and section, an "It is assumed that" statement, or a
//    citation only in a supporting document);
//  - stories that look like duplicates of a story in another epic, and stories too large to plan;
//  - sub-tasks with the same title as a sub-task under another story (the same work planned twice).
import { isBlockingQuestion } from './facts.ts';
import type { GraphNode, QuestionData, RequirementData, BacklogData, TestData } from '../../../shared/types.ts';
import type { Graph } from './graph.ts';
import { requirementsOf, stories } from './graph.ts';
import { similarity } from '../pipeline/common.ts';

// ---------- questions ----------

export type QuestionState = 'open' | 'assumed' | 'answered';
/** answeredBy value the quality stage writes when a context document answers a question. */
export const SOURCE_ANSWERER = 'source-documents';
const ACCEPTED = /^Accepted as (?:a working |an )?assumption/i;

/** Open (no answer), assumed (accepted as a working assumption) or answered (by a person or the source documents). */
export function questionState(q: GraphNode<QuestionData>): QuestionState {
  const a = q.data?.answer?.trim();
  if (!a) return 'open';
  if (q.assumption || ACCEPTED.test(a) || (q.data as { acceptedAsAssumption?: boolean }).acceptedAsAssumption) return 'assumed';
  return 'answered';
}

/**
 * What a person said is assumed when they accepted the question as an assumption, or undefined when no value was
 * stated (the quality gate's bulk acceptance, or a per-question acceptance without a note).
 */
export function assumedValue(q: GraphNode<QuestionData>): string | undefined {
  if (questionState(q) !== 'assumed') return undefined;
  const a = (q.data?.answer ?? '').trim();
  const m = /^Accepted as (?:a working |an )?assumption[^;.]*(?:;\s*still to be confirmed(?: with the [^.]*)?)?\.?\s*(.*)$/is.exec(a);
  const rest = (m ? m[1] : a).trim().replace(/^(?:assumed|assumption)\s*:\s*/i, '').trim();
  return rest || undefined;
}

/** One sentence for a question's resolution, as documents and screens show it. */
export function resolutionText(q: GraphNode<QuestionData>): string {
  const st = questionState(q);
  if (st === 'open') return 'Open, not answered yet.';
  if (st === 'assumed') {
    const v = assumedValue(q);
    return v ? `Accepted as an assumption: ${v}` : 'Accepted as an assumption, no value stated.';
  }
  return q.data.answeredBy === SOURCE_ANSWERER ? `Answered from the source documents: ${q.data.answer}` : `Answered: ${q.data.answer}`;
}

// ---------- requirements resting on an open question or an unresolved conflict ----------

export interface RestingQuestion { id: string; question: string; state: 'open' | 'assumed'; assumed?: string; addressedTo?: string }
export interface UnresolvedConflict { other: string; note?: string; question?: string }
export interface Unresolved {
  /** Blocking questions raised by the requirement that are open or only accepted as an assumption. */
  questions: RestingQuestion[];
  /** Conflicts with another requirement that no answered question settles. */
  conflicts: UnresolvedConflict[];
}

const memo = new WeakMap<Graph, Map<string, Unresolved>>();

/** Requirement id -> what it rests on. Only requirements with something unresolved are in the map. */
export function unresolvedRequirements(g: Graph): Map<string, Unresolved> {
  const hit = memo.get(g);
  if (hit) return hit;
  const out = new Map<string, Unresolved>();
  const get = (id: string) => out.get(id) ?? out.set(id, { questions: [], conflicts: [] }).get(id)!;
  const reqIds = new Set(g.kind('requirement').map((r) => r.id));
  const raisedBy = (reqId: string) => g.out<QuestionData>(reqId, 'raises').filter((n) => n.kind === 'question');
  for (const q of g.kind<QuestionData>('question')) {
    // Story readiness and the plan rest on questions the analyst raised as blocking. The wider rule in facts.ts
    // (any unsettled question on a must-have) is for the gap analysis; using it here would mark most stories not ready.
    if (!q.data?.blocking) continue;
    const st = questionState(q);
    if (st === 'answered') continue;
    for (const r of g.in(q.id, 'raises').filter((n) => reqIds.has(n.id))) {
      get(r.id).questions.push({ id: q.id, question: q.data.question ?? q.title, state: st, assumed: assumedValue(q), addressedTo: q.data.addressedTo });
    }
  }
  for (const e of g.edges.filter((x) => x.type === 'conflicts' && reqIds.has(x.from) && reqIds.has(x.to))) {
    // a question raised by both sides settles the conflict once a person (or the sources) answers it, or once
    // it is accepted with a stated value; accepted with no value stated leaves the conflict open.
    const shared = raisedBy(e.from).filter((q) => raisedBy(e.to).some((x) => x.id === q.id));
    const settles = shared.find((q) => questionState(q) === 'answered' || (questionState(q) === 'assumed' && !!assumedValue(q)));
    if (settles) continue;
    const q = shared[0]?.id;
    get(e.from).conflicts.push({ other: e.to, note: e.note, question: q });
    get(e.to).conflicts.push({ other: e.from, note: e.note, question: q });
  }
  for (const u of out.values()) u.questions.sort((a, b) => a.id.localeCompare(b.id, 'en', { numeric: true }));
  memo.set(g, out);
  return out;
}

export interface NodeSignal { requirements: string[]; questions: RestingQuestion[]; conflicts: (UnresolvedConflict & { requirement: string })[] }

/** The requirements behind any node: itself, the requirements of a story or sub-task, or those a test verifies (directly or through its stories). */
export function requirementsBehind(g: Graph, id: string): GraphNode<RequirementData>[] {
  const n = g.get(id);
  if (!n) return [];
  if (n.kind === 'requirement') return [n as GraphNode<RequirementData>];
  if (n.kind === 'backlog') return requirementsOf(g, id);
  if (n.kind === 'test') {
    const direct = g.out<RequirementData>(id, 'verifies').filter((x) => x.kind === 'requirement');
    const viaStories = g.out(id, 'tests').filter((x) => x.kind === 'backlog').flatMap((s) => requirementsOf(g, s.id));
    return [...new Map([...direct, ...viaStories].map((r) => [r.id, r])).values()];
  }
  return g.in<RequirementData>(id, 'derives').filter((x) => x.kind === 'requirement');
}

/** What a node rests on through its requirements; undefined when nothing is unresolved. */
export function signalFor(g: Graph, id: string): NodeSignal | undefined {
  const all = unresolvedRequirements(g);
  const reqs = requirementsBehind(g, id).filter((r) => all.has(r.id));
  if (!reqs.length) return undefined;
  const questions = new Map<string, RestingQuestion>();
  const conflicts: NodeSignal['conflicts'] = [];
  for (const r of reqs) {
    const u = all.get(r.id)!;
    for (const q of u.questions) questions.set(q.id, q);
    for (const c of u.conflicts) conflicts.push({ ...c, requirement: r.id });
  }
  return { requirements: reqs.map((r) => r.id), questions: [...questions.values()].sort((a, b) => a.id.localeCompare(b.id, 'en', { numeric: true })), conflicts };
}

/** A short label: "Conflict unresolved (Q-01)", "Rests on assumption Q-01" or "Open question Q-03". */
export function signalLabel(s: NodeSignal): string {
  if (s.conflicts.length) {
    const q = s.conflicts.find((c) => c.question)?.question;
    return `Conflict unresolved${q ? ` (${q})` : ''}`;
  }
  const open = s.questions.filter((q) => q.state === 'open');
  if (open.length) return `Open question ${open.map((q) => q.id).join(', ')}`;
  return `Rests on assumption ${s.questions.map((q) => q.id).join(', ')}`;
}

/** The question ids a signal names (from its questions and its conflicts). */
export function signalQuestionIds(s: NodeSignal): string[] {
  return [...new Set([...s.questions.map((q) => q.id), ...s.conflicts.map((c) => c.question).filter((x): x is string => !!x)])];
}

// ---------- provenance of a requirement ----------

export type Provenance = 'stated-assumption' | 'not-in-primary' | undefined;

/** "It is assumed that ..." statements, and requirements cited only from a supporting document. */
export function provenanceOf(g: Graph, r: GraphNode<RequirementData>): Provenance {
  if (/^\s*it is assumed that\b/i.test(r.data?.statement ?? r.title)) return 'stated-assumption';
  const ids = g.sources.primaryVersionIds;
  if (ids.size && r.citations.length && !r.citations.some((c) => ids.has(c.sentenceId.slice(0, c.sentenceId.lastIndexOf(':'))))) return 'not-in-primary';
  return undefined;
}

export const PROVENANCE_TEXT: Record<'stated-assumption' | 'not-in-primary', string> = {
  'stated-assumption': 'Assumption stated in the BRD',
  'not-in-primary': 'Not in the BRD: confirm scope',
};

/** The heading a requirement's first primary-document citation sits under, e.g. "2.1 File-Level Validation". */
export function sourceSection(g: Graph, r: GraphNode): string | undefined {
  const ids = g.sources.primaryVersionIds;
  // only the primary document's headings: a supporting sheet's tab name is not a section of the BRD
  for (const c of r.citations.filter((x) => ids.has(x.sentenceId.slice(0, x.sentenceId.lastIndexOf(':'))))) {
    const path = g.sources.sentence(c.sentenceId)?.sectionPath;
    if (path?.length) return path[path.length - 1];
  }
  return undefined;
}

/** The business's own id and section for a requirement: "BR-011, section 2.1 File-Level Validation". */
export function sourceIdText(g: Graph, r: GraphNode<RequirementData>): string {
  const ref = r.data?.sourceRef?.trim();
  const sec = sourceSection(g, r);
  const where = sec ? `section ${sec.replace(/^section\s+/i, '')}` : '';
  if (ref && where) return `${ref}, ${where}`;
  return ref || (where ? cap1(where) : 'No source id');
}

function cap1(s: string): string { return s ? s[0].toUpperCase() + s.slice(1) : s; }

// ---------- testability ----------

export const LOW_TESTABLE_SCORE = 50;
const TBC = /\[to be confirmed\]/i;

/** Why a requirement is not testable as written, or undefined: a quality score below 50, or tests whose preconditions are still "[to be confirmed]". */
export function notTestableReason(g: Graph, r: GraphNode<RequirementData>): string | undefined {
  const score = r.data?.quality?.overall;
  if (typeof score === 'number' && score < LOW_TESTABLE_SCORE) return `quality score ${score} is below ${LOW_TESTABLE_SCORE}`;
  const tests = g.in<TestData>(r.id, 'verifies').filter((t) => t.kind === 'test');
  const tbc = tests.filter((t) => (t.data?.preconditions ?? []).some((p) => TBC.test(p)));
  if (tbc.length) return `${tbc.map((t) => t.id).join(', ')} ${tbc.length === 1 ? 'has a precondition' : 'have preconditions'} still "[to be confirmed]"`;
  return undefined;
}

// ---------- stories: size and duplicates ----------

export const MAX_STORY_POINTS = 8;
export const DUPLICATE_THRESHOLD = 0.4;

/** Stories estimated above 8 points: split before sprint planning (the S of INVEST). */
export function oversizeStories(g: Graph): GraphNode<BacklogData>[] {
  return stories(g).filter((s) => (s.data?.estimate?.points ?? 0) > MAX_STORY_POINTS);
}

/** The top of a backlog item's parent chain at epic level or above (or the item itself). */
export function epicOf(g: Graph, id: string): string {
  let cur = id;
  const seen = new Set<string>();
  while (!seen.has(cur)) {
    seen.add(cur);
    const p = g.in<BacklogData>(cur, 'parent').find((n) => n.kind === 'backlog');
    if (!p) return cur;
    if ((p.data?.level ?? 9) <= 1) return p.id;
    cur = p.id;
  }
  return cur;
}

export interface DuplicatePair { a: string; b: string; similarity: number }

const dupMemo = new WeakMap<Graph, DuplicatePair[]>();

/** Story pairs in different epics whose title, or title and description, are at least 40% alike (token overlap). */
export function duplicateStories(g: Graph): DuplicatePair[] {
  const hit = dupMemo.get(g);
  if (hit) return hit;
  const sts = stories(g);
  const epic = new Map(sts.map((s) => [s.id, epicOf(g, s.id)] as const));
  const text = new Map(sts.map((s) => [s.id, `${s.title} ${s.data?.description ?? ''}`] as const));
  const out: DuplicatePair[] = [];
  for (let i = 0; i < sts.length; i++) {
    for (let j = i + 1; j < sts.length; j++) {
      const a = sts[i];
      const b = sts[j];
      if (epic.get(a.id) === epic.get(b.id)) continue;
      const sim = Math.max(similarity(a.title, b.title), similarity(text.get(a.id)!, text.get(b.id)!));
      if (sim >= DUPLICATE_THRESHOLD) out.push({ a: a.id, b: b.id, similarity: Math.round(sim * 100) / 100 });
    }
  }
  dupMemo.set(g, out);
  return out;
}

/** Story id -> the stories it may duplicate. */
export function duplicatesByStory(g: Graph): Map<string, string[]> {
  const m = new Map<string, string[]>();
  for (const p of duplicateStories(g)) {
    (m.get(p.a) ?? m.set(p.a, []).get(p.a)!).push(p.b);
    (m.get(p.b) ?? m.set(p.b, []).get(p.b)!).push(p.a);
  }
  return m;
}

// ---------- duplicate sub-tasks ----------

/** A sub-task title in a form that compares equal across small differences of case, punctuation and spacing. */
export function normaliseSubtaskTitle(title: string): string {
  return title.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
}

/**
 * Titles that recur under every story by design (a unit test, a code review). They are not duplicates, but their Jira
 * summary must carry the story name to be told apart.
 */
export const GENERIC_SUBTASK =
  /^(?:(?:write |run |add )?(?:unit|integration|system|regression|end to end|e2e|unit and integration|integration and unit)(?: tests?| testing)|code review|peer review|review code|update (?:the )?(?:documentation|docs|readme)|deploy(?: to [a-z]+)?|demo|definition of done)$/;

export interface SubtaskDuplicate { id: string; story: string; sameAs: string; sameAsStory: string; text: string }

/**
 * Sub-tasks whose normalised title matches a sub-task under a different story: the same work planned twice. The first by
 * id is the original; each later one points at it ("Same work as SUB-012 under STO-004"). Generic titles are exempt.
 * Deterministic, no model. `items` is every live sub-task with the story it sits under.
 */
export function subtaskDuplicatesOf(items: { id: string; title: string; story: string | undefined }[]): Map<string, SubtaskDuplicate> {
  const byTitle = new Map<string, typeof items>();
  const order = (a: { id: string }, b: { id: string }) => a.id.localeCompare(b.id, 'en', { numeric: true });
  for (const i of [...items].sort(order)) {
    const k = normaliseSubtaskTitle(i.title);
    if (!k || !i.story || GENERIC_SUBTASK.test(k)) continue;
    (byTitle.get(k) ?? byTitle.set(k, []).get(k)!).push(i);
  }
  const out = new Map<string, SubtaskDuplicate>();
  for (const group of byTitle.values()) {
    const first = group[0];
    for (const i of group.slice(1)) {
      if (i.story === first.story) continue; // two sub-tasks of one story with one title are that story's own business
      out.set(i.id, { id: i.id, story: i.story!, sameAs: first.id, sameAsStory: first.story!, text: `Same work as ${first.id} under ${first.story}` });
    }
  }
  return out;
}

/** Sub-task id -> its duplicate under another story, from the graph (for definition-of-ready data). */
export function duplicateSubtasks(g: Graph): Map<string, SubtaskDuplicate> {
  const subs = g.kind<BacklogData>('backlog').filter((n) => n.data?.level === 4);
  return subtaskDuplicatesOf(subs.map((s) => ({
    id: s.id, title: s.title,
    story: g.in<BacklogData>(s.id, 'parent').find((p) => p.kind === 'backlog' && p.data?.level === 3)?.id,
  })));
}

/** Story id -> its sub-tasks that repeat work planned under another story. */
export function duplicateSubtasksByStory(g: Graph): Map<string, SubtaskDuplicate[]> {
  const m = new Map<string, SubtaskDuplicate[]>();
  for (const d of duplicateSubtasks(g).values()) (m.get(d.story) ?? m.set(d.story, []).get(d.story)!).push(d);
  return m;
}

// ---------- source glossary ----------

/** The source glossary's definition for a term (case-insensitive, singular or plural), if the BRD defines it. */
export function sourceDefinition(g: Graph, term: string): { term: string; definition: string } | undefined {
  const t = term.trim().toLowerCase().replace(/s$/, '');
  return g.sources.glossary.find((x) => x.term.toLowerCase().replace(/s$/, '') === t);
}

/** Source glossary terms an issue note calls undefined, e.g. '"Business day" is undefined'. */
export function definedTermsInNote(g: Graph, note: string): { term: string; definition: string }[] {
  if (!/\b(undefined|not defined|no definition)\b/i.test(note)) return [];
  const quoted = [...note.matchAll(/["“]([^"”]{1,60})["”]/g)].map((m) => m[1].trim().toLowerCase());
  return g.sources.glossary.filter((x) => {
    const t = x.term.toLowerCase();
    if (quoted.some((q) => q === t || q === `${t}s`)) return true;
    const esc = t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return new RegExp(`(^|[^a-z])${esc}s?\\s+(?:is|are)\\s+(?:not defined|undefined)`, 'i').test(note);
  });
}
