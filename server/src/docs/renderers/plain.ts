// Plain-English helpers for the specification documents (tech spec, NFR, security and privacy, glossary, gap
// analysis, open questions): empty-state sentences without tool words, question status as a reader needs it,
// "to be confirmed" detection, and the blocks-and-needed-by view of a question.
import type { GraphNode, QuestionData, RequirementData } from '../../../../shared/types.ts';
import type { Graph } from '../graph.ts';
import type { DocBuilder } from '../builder.ts';
import { listText } from '../builder.ts';
import { plainWords } from '../../pipeline/stages/techspec.ts';
import { questionState, unresolvedRequirements, SOURCE_ANSWERER } from '../signals.ts';
import { questionPosition, isBlockingQuestion } from '../facts.ts';
import { storiesOf } from './common.ts';
import { computePlan } from '../../plan/planner.ts';

export { plainWords };

/** Empty-state sentences: what is missing and what has to happen first, in words a reader knows. */
export const NEXT_STEP = {
  requirement: 'They appear once requirements have been extracted from the source documents.',
  quality: 'They appear once the requirements have been reviewed for quality.',
  question: 'They are raised once the requirements have been reviewed for quality.',
  design: 'They appear once the solution has been designed.',
  term: 'They appear once the solution has been designed and its terms collected.',
  backlog: 'They appear once the backlog has been built from the requirements.',
  test: 'They appear once test cases have been written.',
  section: 'It appears once the specification text has been drafted.',
} as const;

const TBC = /\[?\s*to be confirmed\s*\]?|\btbc\b|\btbd\b|\bunknown\b|\bnot (?:yet )?(?:specified|stated|known|defined)\b/i;

/** True when a stored value is empty or only says it is still to be confirmed. */
export function unconfirmed(v?: string): boolean {
  const t = (v ?? '').trim();
  if (!t) return true;
  return TBC.test(t) && t.replace(/\[[^\]]*\]/g, '').replace(TBC, '').replace(/[\s.;,()]+/g, '').length < 4;
}

/** Text with any "[to be confirmed]" placeholder kept but readable. */
export function shown(v?: string, fallback = 'Not stated'): string {
  const t = (v ?? '').trim();
  return t ? t.replace(/\[to be confirmed\]/gi, 'to be confirmed') : fallback;
}

export const SCOPE_OUT = /\b(?:out of scope|not in scope|outside (?:the )?scope|will not\b|shall not be (?:in|part of)|excluded from)/i;

/** Requirements that state something is out of scope: priority won't, or an explicit out-of-scope sentence. */
export function outOfScopeRequirements(g: Graph): GraphNode<RequirementData>[] {
  return g.kind<RequirementData>('requirement').filter((r) => r.data?.priority === 'wont'
    || (/\b(?:out of scope|not in scope|outside (?:the )?scope)\b/i.test(r.data?.statement ?? '') ));
}

// ---------- questions ----------

/**
 * "Open", "Answered: ...", "Assumed: <position>" or "Assumed: no position recorded". The position comes from the
 * shared facts module, so every document states the same working position for a question.
 */
export function questionStatus(q: GraphNode<QuestionData>, g: Graph): { text: string; amber: boolean; state: 'open' | 'assumed' | 'answered' } {
  const st = questionState(q);
  if (st === 'open') return { text: 'Open', amber: true, state: st };
  if (st === 'assumed') {
    const v = questionPosition(g, q);
    return { text: v ? `Assumed: ${plainWords(v.text)}${v.where === 'recorded when it was accepted' ? '' : ` (working position in ${v.where})`}` : 'Assumed: no position recorded', amber: true, state: st };
  }
  const by = q.data.answeredBy === SOURCE_ANSWERER ? 'Answered from the source documents' : 'Answered';
  return { text: `${by}: ${q.data.answer}`, amber: false, state: st };
}

/** Questions that are still open or only assumed (never "answered"). */
export function unsettledQuestions(g: Graph): GraphNode<QuestionData>[] {
  return g.kind<QuestionData>('question').filter((q) => questionState(q) !== 'answered');
}

/** Unsettled questions raised by any of the given requirement ids. */
export function unsettledFor(g: Graph, reqIds: Iterable<string>): GraphNode<QuestionData>[] {
  const ids = new Set(reqIds);
  return unsettledQuestions(g).filter((q) => g.in(q.id, 'raises').some((r) => ids.has(r.id)));
}

export interface QuestionImpact {
  requirements: GraphNode<RequirementData>[];
  stories: GraphNode[];
  mustHaves: GraphNode<RequirementData>[];
  conflicts: string[];
  blocking: boolean;
  reason: string;
  neededBy?: string;
}

const planMemo = new WeakMap<Graph, Map<string, { sprint: number; start: string }>>();

function storySprints(g: Graph): Map<string, { sprint: number; start: string }> {
  const hit = planMemo.get(g);
  if (hit) return hit;
  const m = new Map<string, { sprint: number; start: string }>();
  try {
    if (g.kind('backlog').length) for (const s of computePlan(g).sprints) for (const st of s.stories) m.set(st.id, { sprint: s.number, start: s.start });
  } catch { /* no plan: needed-by dates stay to be confirmed */ }
  planMemo.set(g, m);
  return m;
}

/**
 * What a question holds up: the requirements that raise it, the stories built from them, the must-haves among
 * them and any unresolved conflict it should settle. It blocks when it is unsettled and holds up a must-have
 * requirement, a planned story or an unresolved conflict, or when it was raised as blocking.
 */
export function questionImpact(g: Graph, q: GraphNode<QuestionData>): QuestionImpact {
  const requirements = g.in<RequirementData>(q.id, 'raises').filter((n) => n.kind === 'requirement');
  const stories = [...new Map(requirements.flatMap((r) => storiesOf(g, r.id)).map((s) => [s.id, s as GraphNode])).values()];
  const mustHaves = requirements.filter((r) => r.data?.priority === 'must');
  const unresolved = unresolvedRequirements(g);
  const conflicts = [...new Set(requirements.flatMap((r) => (unresolved.get(r.id)?.conflicts ?? []).filter((c) => c.question === q.id || requirements.some((x) => x.id === c.other)).map((c) => [r.id, c.other].sort().join(' and '))))];
  const settled = questionState(q) === 'answered';
  const sprints = storySprints(g);
  const planned = stories.map((s) => sprints.get(s.id)).filter((x): x is { sprint: number; start: string } => !!x).sort((a, b) => a.start.localeCompare(b.start));
  const reasons: string[] = [];
  if (q.data?.blocking) reasons.push('raised as blocking');
  if (mustHaves.length) reasons.push(`holds up ${mustHaves.length === 1 ? 'a must-have requirement' : `${mustHaves.length} must-have requirements`}`);
  if (conflicts.length) reasons.push(`settles an open conflict (${conflicts.join('; ')})`);
  if (planned.length) reasons.push(`holds up ${planned.length === 1 ? 'a planned story' : `${planned.length} planned stories`}`);
  const blocking = !settled && isBlockingQuestion(g, q); // the wider rule (facts.ts) used by the documents; story readiness in signals.ts uses only questions flagged blocking
  return {
    requirements, stories, mustHaves, conflicts, blocking,
    reason: listText(reasons),
    neededBy: planned.length ? `${planned[0].start} (start of sprint ${planned[0].sprint})` : undefined,
  };
}

/** One amber callout per unsettled question: who it is addressed to, whether it is open or only assumed, and what it holds up. */
export function questionCallouts(b: DocBuilder, key: string, g: Graph, qs: GraphNode<QuestionData>[]): void {
  for (const q of qs) {
    const st = questionStatus(q, g);
    if (st.state === 'answered') continue;
    const imp = questionImpact(g, q);
    const status = st.state === 'open' ? 'Open' : st.text.replace(/^Assumed: /, 'Accepted only as a working assumption: ');
    const holds = imp.blocking && imp.reason ? ` Blocking: it ${imp.reason.replace(/^raised as blocking(?:, | and )?/, '') || 'was raised as blocking'}.` : '';
    b.callout(`${key}:${q.id}`, 'question', `${q.id} (to ${roleOrUnassigned(q.data?.addressedTo)}): ${plainWords(q.data?.question ?? q.title)} ${status}.${holds}`.replace(/\.\./g, '.'), [q.id]);
  }
}

/** The display name of a person or role: never a raw user id. */
export function roleOrUnassigned(v?: string): string {
  const t = (v ?? '').trim();
  if (!t || /^[0-9a-f]{8}-[0-9a-f]{4}-/i.test(t)) return 'Unassigned role';
  return t;
}
