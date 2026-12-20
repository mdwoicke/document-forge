// Fixed evaluation cases scored over a project's current graph. Pure functions: they take the graph
// and return a score with notes, so they are easy to test and to re-run after a prompt change.
import type {
  BacklogData, EvalCase, GraphEdge, GraphNode, QuestionData, RequirementData, Sentence, TestData,
} from '../../../shared/types.ts';
import { similarity } from '../pipeline/common.ts';
import { vagueWordsIn } from '../pipeline/heuristics.ts';

export interface GraphView {
  nodes: GraphNode[];
  edges: GraphEdge[];
  sentence(id: string): Sentence | undefined;
}
export interface CaseScore { caseId: string; score: number; max: number; notes: string[] }
export interface EvalDef extends EvalCase { score(g: GraphView): CaseScore }

const ONE_BUSINESS_DAY = /\b(one|1)\s+business\s+day\b/i;
const DURATION = /\bwithin\b[^.]*\b(\d+|one|two|three|four|five)\s+(business\s+)?(days?|hours?|minutes?)\b|\b(one|1)\s+business\s+day\b/i;

const reqs = (g: GraphView) => g.nodes.filter((n) => n.kind === 'requirement' && n.status !== 'retired') as GraphNode<RequirementData>[];
const stories = (g: GraphView) => g.nodes.filter((n) => n.kind === 'backlog' && (n.data as BacklogData).level === 3) as GraphNode<BacklogData>[];
const storiesOf = (g: GraphView, reqId: string) => {
  const ids = new Set(g.edges.filter((e) => e.type === 'derives' && e.from === reqId).map((e) => e.to));
  return stories(g).filter((s) => ids.has(s.id));
};
const testsOf = (g: GraphView, reqId: string) => {
  const ids = new Set(g.edges.filter((e) => e.type === 'verifies' && e.to === reqId).map((e) => e.from));
  return g.nodes.filter((n) => n.kind === 'test' && ids.has(n.id)) as GraphNode<TestData>[];
};
const ratio = (caseId: string, ok: number, total: number, max: number, notes: string[], none: string): CaseScore =>
  total === 0 ? { caseId, score: 0, max, notes: [none] } : { caseId, score: Math.round((ok / total) * max * 10) / 10, max, notes };

export const EVAL_CASES: EvalDef[] = [
  {
    id: 'extract-one-business-day', stage: 'understand', name: 'Finds the one-business-day requirement',
    description: 'Extraction produces a requirement about processing within one business day, cited to a source sentence that says it.',
    score(g) {
      const hits = reqs(g).filter((r) => ONE_BUSINESS_DAY.test(r.data.statement));
      if (!hits.length) return { caseId: this.id, score: 0, max: 2, notes: ['No requirement mentions one business day.'] };
      const cited = hits.filter((r) => r.citations.some((c) => ONE_BUSINESS_DAY.test(g.sentence(c.sentenceId)?.text ?? c.quote ?? '')));
      return { caseId: this.id, score: 1 + (cited.length ? 1 : 0), max: 2, notes: [cited.length ? `${cited[0].id} cites the right sentence.` : `${hits[0].id} exists but does not cite a sentence about one business day.`] };
    },
  },
  {
    id: 'cited-or-flagged', stage: 'understand', name: 'Every generated item is cited or flagged',
    description: 'No generated item is left without a citation, a requirement link, or an amber assumption flag.',
    score(g) {
      const generated = g.nodes.filter((n) => (n.origin === 'generated' || n.origin === 'heuristic') && n.kind !== 'defect');
      const linked = new Set<string>();
      for (const e of g.edges) {
        if (e.type === 'derives' || e.type === 'raises' || e.type === 'parent') linked.add(e.to); // derived from, raised by, or child of
        if (e.type === 'verifies') linked.add(e.from);                                            // a test verifying a requirement
      }
      const bad = generated.filter((n) => !n.assumption && !n.citations.length && !linked.has(n.id) && !(n.kind === 'backlog' && (n.data as BacklogData).level === 0));
      return ratio(this.id, generated.length - bad.length, generated.length, 10, bad.length ? [`Unmarked without support: ${bad.slice(0, 10).map((n) => n.id).join(', ')}${bad.length > 10 ? ' ...' : ''}.`] : ['Every generated item is supported or flagged.'], 'Nothing has been generated yet.');
    },
  },
  {
    id: 'no-duplicate-requirements', stage: 'understand', name: 'No duplicate requirement statements',
    description: 'No two requirements state the same obligation (token similarity 0.92 or more).',
    score(g) {
      const rs = reqs(g);
      const dups: string[] = [];
      for (let i = 0; i < rs.length; i++) for (let j = i + 1; j < rs.length; j++) if (similarity(rs[i].data.statement, rs[j].data.statement) >= 0.92) dups.push(`${rs[i].id}/${rs[j].id}`);
      if (!rs.length) return { caseId: this.id, score: 0, max: 5, notes: ['There are no requirements.'] };
      return { caseId: this.id, score: Math.max(0, 5 - dups.length), max: 5, notes: dups.length ? [`Near-duplicates: ${dups.slice(0, 8).join(', ')}.`] : ['No duplicates.'] };
    },
  },
  {
    id: 'vague-raises-question', stage: 'quality', name: 'Quality gate questions a vague requirement',
    description: 'At least one requirement using a vague word (timely, appropriate, user-friendly ...) has a question raised against it.',
    score(g) {
      const vague = reqs(g).filter((r) => vagueWordsIn(r.data.statement).length);
      if (!vague.length) return { caseId: this.id, score: 1, max: 1, notes: ['Not applicable: no requirement uses a known vague word.'] };
      const qIds = new Set(g.nodes.filter((n) => n.kind === 'question').map((n) => n.id));
      const raised = vague.filter((r) => g.edges.some((e) => e.type === 'raises' && e.from === r.id && qIds.has(e.to)));
      return { caseId: this.id, score: raised.length ? 1 : 0, max: 1, notes: [raised.length ? `${raised.map((r) => r.id).join(', ')} have questions raised.` : `Vague but unquestioned: ${vague.map((r) => r.id).join(', ')}.`] };
    },
  },
  {
    id: 'questions-addressed', stage: 'quality', name: 'Open questions go to named roles with a reason',
    description: 'Every question names the role it is addressed to and why it matters.',
    score(g) {
      const qs = g.nodes.filter((n) => n.kind === 'question') as GraphNode<QuestionData>[];
      const bad = qs.filter((q) => !q.data.addressedTo?.trim() || !q.data.why?.trim() || /^(user|someone|tbd)$/i.test(q.data.addressedTo.trim()));
      return ratio(this.id, qs.length - bad.length, qs.length, 3, bad.length ? [`Missing role or reason: ${bad.map((q) => q.id).join(', ')}.`] : ['All questions are addressed.'], 'No questions were raised.');
    },
  },
  {
    id: 'stories-gwt', stage: 'backlog', name: 'Every story has given/when/then criteria',
    description: 'Each story has at least two acceptance criteria with non-empty given, when and then.',
    score(g) {
      const ss = stories(g);
      const bad = ss.filter((s) => (s.data.acceptance ?? []).filter((a) => a.given?.trim() && a.when?.trim() && a.then?.trim()).length < 2);
      return ratio(this.id, ss.length - bad.length, ss.length, 10, bad.length ? [`Incomplete criteria: ${bad.slice(0, 10).map((s) => s.id).join(', ')}.`] : ['All stories pass.'], 'There are no stories yet.');
    },
  },
  {
    id: 'duration-splits', stage: 'backlog', name: 'A requirement with a duration splits into three or more stories',
    description: 'Every requirement with a time limit produces three or more stories with distinct work types.',
    score(g) {
      const timed = reqs(g).filter((r) => DURATION.test(r.data.statement));
      const notes: string[] = [];
      let ok = 0;
      for (const r of timed) {
        const ss = storiesOf(g, r.id);
        const types = new Set(ss.map((s) => s.data.workType).filter(Boolean));
        if (ss.length >= 3 && types.size >= 3) ok++; else notes.push(`${r.id}: ${ss.length} stories, ${types.size} work types.`);
      }
      return ratio(this.id, ok, timed.length, 10, notes.length ? notes : ['Every timed requirement is decomposed.'], 'No requirement states a duration.');
    },
  },
  {
    id: 'one-business-day-decomposed', stage: 'backlog', name: 'The one-business-day requirement is decomposed',
    description: 'The one-business-day requirement produced three or more stories with distinct work types.',
    score(g) {
      const r = reqs(g).find((x) => ONE_BUSINESS_DAY.test(x.data.statement));
      if (!r) return { caseId: this.id, score: 0, max: 3, notes: ['No one-business-day requirement exists.'] };
      const ss = storiesOf(g, r.id);
      const types = [...new Set(ss.map((s) => s.data.workType).filter(Boolean))];
      return { caseId: this.id, score: Math.min(3, types.length), max: 3, notes: [`${r.id} has ${ss.length} stories across ${types.length} work types (${types.join(', ') || 'none'}).`] };
    },
  },
  {
    id: 'must-negative-test', stage: 'tests', name: 'Every must-have requirement has a negative test',
    description: 'Each requirement with priority must is verified by at least one negative test case.',
    score(g) {
      const must = reqs(g).filter((r) => r.data.priority === 'must');
      const missing = must.filter((r) => !testsOf(g, r.id).some((t) => t.data.type === 'negative'));
      return ratio(this.id, must.length - missing.length, must.length, 10, missing.length ? [`No negative test: ${missing.slice(0, 10).map((r) => r.id).join(', ')}.`] : ['All must-haves have a negative test.'], 'No must-have requirements.');
    },
  },
  {
    id: 'numbers-get-boundaries', stage: 'tests', name: 'Requirements with numbers get boundary tests',
    description: 'A requirement that states a number, length or threshold is verified by at least one boundary case.',
    score(g) {
      const numeric = reqs(g).filter((r) => /\d/.test(r.data.statement));
      const missing = numeric.filter((r) => !testsOf(g, r.id).some((t) => t.data.type === 'boundary'));
      return ratio(this.id, numeric.length - missing.length, numeric.length, 5, missing.length ? [`No boundary test: ${missing.slice(0, 10).map((r) => r.id).join(', ')}.`] : ['All numeric requirements have boundaries.'], 'No requirement states a number.');
    },
  },
  {
    id: 'invest-pass-rate', stage: 'backlog', name: 'Stories pass the INVEST rules',
    description: 'Share of stories with no INVEST failures.',
    score(g) {
      const ss = stories(g);
      const checked = ss.filter((s) => s.data.invest);
      const failing = checked.filter((s) => s.data.invest!.failures.length);
      return ratio(this.id, checked.length - failing.length, checked.length, 5, failing.length ? [`${failing.length} of ${checked.length} stories fail at least one rule.`] : ['All checked stories pass.'], 'No story has been INVEST-checked.');
    },
  },
];
