// The one classification of a project's tests: every count of "automated" tests (Automation, Test cases, Test progress,
// the stage rail and the documents) comes from planProject, so they cannot disagree.
import type { Repo } from '../context.ts';
import type { GraphNode, QuestionData, RequirementData, TestData } from '../../../shared/types.ts';
import { buildLayout, type Layout } from './layout.ts';
import { planTest, conflictCheck, type TestPlan } from './classify.ts';

const byId = (a: string, b: string) => a.localeCompare(b, 'en', { numeric: true });
const ACCEPTED = /^Accepted as (?:a working |an )?assumption/i;

/**
 * Whether a question settles a conflict: answered, or accepted as an assumption with a value stated. Mirrors
 * questionState and assumedValue in server/src/docs/signals.ts (not imported, to keep this module free of the docs graph).
 */
function settles(q: GraphNode<QuestionData>): boolean {
  const a = q.data?.answer?.trim();
  if (!a) return false;
  const assumed = q.assumption || ACCEPTED.test(a) || !!(q.data as { acceptedAsAssumption?: boolean }).acceptedAsAssumption;
  if (!assumed) return true;
  const m = /^Accepted as (?:a working |an )?assumption[^;.]*(?:;\s*still to be confirmed(?: with the [^.]*)?)?\.?\s*(.*)$/is.exec(a);
  return !!(m ? m[1] : a).trim().replace(/^(?:assumed|assumption)\s*:\s*/i, '').trim();
}

export interface ProjectPlan {
  layout: Layout;
  tests: GraphNode<TestData>[];
  reqsOf: Map<string, string[]>;
  plans: Map<string, TestPlan>;
}

/** Plan every live test of a project, then hold back tests that a conflict between their requirements leaves open. */
export function planProject(repo: Repo, projectId: string, projectKey: string): ProjectPlan {
  const live = (n: GraphNode) => n.status !== 'retired';
  const layout = buildLayout(repo, projectId, projectKey);
  const tests = repo.nodes<TestData>(projectId, { kind: 'test' }).filter(live).sort((a, b) => byId(a.id, b.id));
  const reqs = new Map(repo.nodes<RequirementData>(projectId, { kind: 'requirement' }).filter(live).map((r) => [r.id, r]));
  const edges = repo.edges(projectId, {});
  const reqsOf = new Map<string, string[]>();
  for (const e of edges) if (e.type === 'verifies' && reqs.has(e.to)) (reqsOf.get(e.from) ?? reqsOf.set(e.from, []).get(e.from)!).push(e.to);
  for (const v of reqsOf.values()) v.sort(byId);
  const questions = new Map(repo.nodes<QuestionData>(projectId, { kind: 'question' }).filter(live).map((q) => [q.id, q]));
  const raised = (r: string) => edges.filter((e) => e.type === 'raises' && e.from === r && questions.has(e.to)).map((e) => e.to);
  const conflicts: { a: string; b: string; question?: string }[] = [];
  for (const e of edges) {
    if (e.type !== 'conflicts' || !reqs.has(e.from) || !reqs.has(e.to)) continue;
    const shared = raised(e.from).filter((q) => raised(e.to).includes(q)).sort(byId);
    if (shared.some((q) => settles(questions.get(q)!))) continue;
    conflicts.push({ a: e.from, b: e.to, question: shared[0] });
  }
  // An open question about reject reasons or codes, raised by a test's requirements, is named when the reason is not asserted.
  const reasonQ = (testId: string) => (reqsOf.get(testId) ?? []).flatMap(raised).sort(byId)
    .find((q) => !settles(questions.get(q)!) && /\b(?:reject(?:ion)?|error|failure) (?:reason|code)s?\b|\breason codes?\b|\b(?:reject|error) wording\b/i.test(questions.get(q)!.data?.question ?? ''));
  const first = tests.map((t) => planTest(t, layout, (reqsOf.get(t.id) ?? []).map((id) => reqs.get(id)!.data.statement ?? '').join(' \n '), reasonQ(t.id)));
  const plans = conflictCheck(first, reqsOf, conflicts);
  return { layout, tests, reqsOf, plans: new Map(plans.map((p) => [p.testId, p])) };
}
