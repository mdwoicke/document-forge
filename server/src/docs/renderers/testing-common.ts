// Helpers shared by the testing documents (test strategy, test plan, RTM, UAT plan). Deterministic reads of the
// graph, its stored results and the stakeholder register; nothing here is sent to a model.
import type {
  GraphNode, TestData, QuestionData, RequirementData, InterfaceData, ComponentData, FlowData, ResultStatus, Stakeholder,
} from '../../../../shared/types.ts';
import type { Graph } from '../graph.ts';
import type { DocBuilder } from '../builder.ts';
import { hasUnconfirmedValue, resultEvidence } from '../../results/dashboard.ts';
import { testsOf, storiesOf } from './common.ts';
import { requirementsBehind, questionState, assumedValue, signalFor, signalQuestionIds, LOW_TESTABLE_SCORE } from '../signals.ts';

// ---------- table hints for the exporters ----------

/** Ask the exporters for a landscape page and/or a short Excel sheet name for the table just added. */
export function hintLastTable(b: DocBuilder, hints: { wide?: boolean; sheet?: string; amber?: string; amberMark?: string }): void {
  const last = b.blocks[b.blocks.length - 1];
  if (!last || last.t !== 'table') return;
  if (hints.wide) last.wide = true;
  if (hints.sheet) last.sheet = hints.sheet;
  if (hints.amber) last.amber = hints.amber;
  if (hints.amberMark) last.amberMark = hints.amberMark;
}

// ---------- labels ----------

export const LAYER_LABEL: Record<TestData['layer'], string> = { file: 'File', api: 'API', ui: 'UI', data: 'Data', manual: 'Manual' };
export const TYPE_LABEL: Record<TestData['type'], string> = { positive: 'Positive', negative: 'Negative', boundary: 'Boundary', 'non-functional': 'Non-functional' };
export const PRIORITY_LABEL: Record<TestData['priority'], string> = { critical: 'Critical', high: 'High', medium: 'Medium', low: 'Low' };
export const PRIORITY_ORDER: Record<TestData['priority'], number> = { critical: 0, high: 1, medium: 2, low: 3 };

export function layerLabel(t: GraphNode<TestData>): string { return LAYER_LABEL[t.data?.layer] ?? 'Manual'; }
export function typeLabel(t: GraphNode<TestData>): string { return TYPE_LABEL[t.data?.type] ?? 'Positive'; }
export function priorityLabel(t: GraphNode<TestData>): string { return PRIORITY_LABEL[t.data?.priority] ?? 'Medium'; }

// ---------- automation ----------

export type AutomationKey = 'complete' | 'needs-sample-file' | 'needs-endpoint' | 'needs-selector' | 'needs-confirmed-value' | 'manual';
export const AUTOMATION_LABEL: Record<AutomationKey, string> = {
  complete: 'Automated, runs now',
  'needs-sample-file': 'Scripted, needs a sample file',
  'needs-endpoint': 'Scripted, needs the endpoint',
  'needs-selector': 'Scripted, needs UI selectors',
  'needs-confirmed-value': 'Scripted, needs a confirmed expected value',
  manual: 'Manual',
};

/** How far the generated automation project gets with a test: the automation planner when available, else the stored status. */
export function automationOf(g: Graph, t: GraphNode<TestData>): AutomationKey {
  const p = g.automationPlan?.().get(t.id)?.completeness;
  const k = (p ?? t.data?.automation ?? 'manual') as AutomationKey;
  if (k in AUTOMATION_LABEL) return k;
  // A key the planner adds later is still a script that cannot run yet; only a test with no script is manual.
  return t.data?.layer === 'manual' ? 'manual' : 'needs-sample-file';
}

// ---------- results: the one rule every document that shows a result uses ----------

export interface ResultView {
  /** The latest result that counts as a real run of the test (delivered system, or recorded by a tester); undefined when there is none. */
  status?: ResultStatus;
  /** The latest stored result of any kind, including ones that do not count. */
  recorded?: ResultStatus;
  /** The only stored result comes from the shipped reference run or the generated reference validator, not the delivered system. */
  reference: boolean;
  /** A stored script result that cannot be real: the test is manual, or its script still needs UI selectors, an endpoint or test data. */
  scriptNotReady: boolean;
  /** The test still carries a "[... to be confirmed ...]" value. */
  unconfirmed: boolean;
  /** Passed in a real run and its expected value is confirmed: the one definition of "verified". */
  verified: boolean;
  /** "Passed", "Failed (expected value unconfirmed)", "Not run (reference result: passed)", ... */
  label: string;
}

const STATUS_LABEL: Record<ResultStatus, string> = { passed: 'Passed', failed: 'Failed', flaky: 'Flaky', blocked: 'Blocked', skipped: 'Skipped' };
const statusWord = (s: ResultStatus) => (STATUS_LABEL[s] ?? s).toLowerCase();

/** Whether a stored result came from a reference run: the shipped sample results, or the reference validator for file and data tests (the dashboard's rule). */
export function isReferenceResult(t: GraphNode<TestData>, r: { runOrigin?: string; runSource?: string } | undefined): boolean {
  if (!r) return false;
  return resultEvidence({ origin: r.runOrigin, source: r.runSource }, t.data?.layer) !== 'real';
}

/** What the run figures rest on, from the dashboard: 'real' (a run against the system), 'sample' (only the shipped reference run) or 'none'. */
export function evidenceMode(g: Graph): 'real' | 'sample' | 'none' | undefined {
  return g.dashboard?.()?.evidence;
}

/**
 * The latest result a document may show for a test, under the dashboard's rule: real results win over the shipped reference
 * run, and a manual test never shows a reference result.
 */
function shownResult(g: Graph, t: GraphNode<TestData>): { status: ResultStatus; runOrigin?: string; runSource?: string } | undefined {
  const r = g.results.get(t.id);
  const mode = evidenceMode(g);
  const dashStatus = g.dashboard?.()?.testStatus?.[t.id];
  const ev = r ? resultEvidence({ origin: r.runOrigin, source: r.runSource }, t.data?.layer) : undefined;
  if (ev === 'sample') {
    // a real result recorded earlier than the reference run: the dashboard's latest real status, by a tester for a manual test
    if (mode === 'real') return dashStatus ? { status: dashStatus, runSource: automationOf(g, t) === 'manual' ? 'manual' : 'post', runOrigin: 'system' } : undefined;
    if (t.data?.layer === 'manual' || automationOf(g, t) === 'manual') return undefined;
  }
  return r;
}

/**
 * The run figures every document states, the same as the dashboard and qualified the same way:
 * "Reference run: 240 of 245 executed, 235 passed; no real run recorded yet." Undefined when there is no dashboard.
 */
export function runFiguresText(g: Graph): string | undefined {
  const d = g.dashboard?.();
  if (!d) return undefined;
  const { planned, executed, passed } = d.totals;
  if (d.evidence === 'sample') return `Reference run: ${executed} of ${planned} executed, ${passed} passed; no real run recorded yet.`;
  if (d.evidence === 'none' || !executed) return `No test has been run against the system yet (0 of ${planned} executed).`;
  return `${executed} of ${planned} executed, ${passed} passed.`;
}

/** Flaky tests as the dashboard counts them (a run reported the test flaky, or its last results flip between pass and fail). */
export function flakyTestIds(g: Graph): string[] {
  const d = g.dashboard?.();
  if (d) return d.flaky.map((f) => f.testId);
  return [...g.results.values()].filter((r) => r.status === 'flaky').map((r) => r.testId).sort();
}

/** What a test still needs before its script can run, named for the kind of interface it exercises. */
export function automationNeed(g: Graph, t: GraphNode<TestData>): string {
  const k = automationOf(g, t);
  if (k === 'complete') return 'nothing';
  if (k === 'manual') return 'a tester';
  if (k === 'needs-selector') return 'UI selectors';
  if (k === 'needs-endpoint') return 'the test endpoint';
  if (k === 'needs-confirmed-value') return 'a confirmed expected value';
  const kinds = new Set(g.out(t.id, 'verifies').flatMap((r) => g.out<InterfaceData>(r.id, 'derives').filter((n) => n.kind === 'interface').map((i) => interfaceKind(i))));
  if (kinds.has('file') || kinds.has('report')) return 'a sample file';
  if (kinds.has('database')) return 'test rows in the source database';
  if (kinds.has('api')) return 'sample messages';
  if (t.data?.layer === 'data') return 'test rows in the source database';
  return 'test input data';
}

/** "Scripted, needs a sample file", "Scripted, needs test rows in the source database", ... */
export function automationLabel(g: Graph, t: GraphNode<TestData>): string {
  const k = automationOf(g, t);
  return k === 'complete' || k === 'manual' ? AUTOMATION_LABEL[k] : `Scripted, needs ${automationNeed(g, t)}`;
}

/**
 * The shared result rule. A result that exists only from the shipped reference run reads "Not run (reference result: passed)".
 * A manual test, or one whose script still needs UI selectors, an endpoint or input data, never shows a script result as a
 * run; only a result recorded by a tester counts for it.
 */
export function resultView(g: Graph, t: GraphNode<TestData>): ResultView {
  const r = shownResult(g, t);
  const unconfirmed = hasUnconfirmedValue(t);
  const auto = automationOf(g, t);
  const reference = isReferenceResult(t, r);
  const byTester = r?.runSource === 'manual';
  const scriptNotReady = !!r && !reference && auto !== 'complete' && !byTester;
  const real = r && !reference && !scriptNotReady && r.status !== 'skipped' ? r.status : undefined;
  const notes: string[] = [];
  if (r && reference) notes.push(`reference result: ${statusWord(r.status)}`);
  if (r && scriptNotReady) notes.push(auto === 'manual' ? `manual test; script result ignored: ${statusWord(r.status)}` : `script needs ${automationNeed(g, t)}; recorded result: ${statusWord(r.status)}`);
  if (unconfirmed) notes.push('expected value unconfirmed');
  const base = real ? STATUS_LABEL[real] : 'Not run';
  return {
    status: real, recorded: r?.status, reference, scriptNotReady, unconfirmed,
    verified: real === 'passed' && !unconfirmed,
    label: notes.length ? `${base} (${notes.join('; ')})` : base,
  };
}

/** The single definition of a verified test: it passed in a real run and its expected value is confirmed. */
export function isVerified(g: Graph, t: GraphNode<TestData>): boolean {
  return resultView(g, t).verified;
}

/** One sentence explaining the result qualifiers, shown once beside the tables that use them. */
export function resultKeyText(g: Graph, tests: GraphNode<TestData>[]): string | undefined {
  const views = tests.map((t) => resultView(g, t));
  const parts: string[] = [];
  if (views.some((v) => v.reference)) parts.push('"Not run (reference result: ...)" means the only result comes from the reference run shipped with the project or the generated reference validator, not from the delivered system, so the test still has to be run');
  if (views.some((v) => v.scriptNotReady)) parts.push('"script needs ..." or "manual test" means a script result was recorded for a test whose script cannot run yet, so it is not counted');
  if (views.some((v) => v.unconfirmed)) parts.push('"expected value unconfirmed" means the test still holds a value marked [to be confirmed], so even a pass does not prove the agreed rule');
  return parts.length ? `In the result column, ${parts.join('; ')}. A test counts as verified only when it passed in a real run and its expected value is confirmed.` : undefined;
}

// ---------- requirement-level status: the one trace status the RTM and the release documents use ----------

export type TraceKey = 'passing' | 'failing' | 'flaky' | 'not-run' | 'unconfirmed' | 'not-covered' | 'not-testable' | 'out-of-scope';

export const TRACE_MEANING: Record<TraceKey, [string, string]> = {
  passing: ['Verified', 'Every test of the requirement passed in a real run and its expected value is confirmed.'],
  failing: ['Covered, failing test', 'At least one test of the requirement failed or is blocked in a real run.'],
  flaky: ['Covered, flaky test', 'A test of the requirement passes and fails on the same build.'],
  'not-run': ['Not run', 'Tests exist but at least one has no real result yet (a reference result does not count).'],
  'not-testable': ['Not testable as written', `The requirement scores below ${LOW_TESTABLE_SCORE} for quality and needs rewording before a test can prove it.`],
  unconfirmed: ['Passed, expected value unconfirmed', 'Every test ran and passed, but the rule or figure they check is not agreed yet (an open or assumed question, a conflict, or a value marked [to be confirmed]).'],
  'not-covered': ['Not covered', 'No test verifies the requirement yet.'],
  'out-of-scope': ['Out of scope', "A Won't-have requirement for this release."],
};

export interface TraceStatus {
  key: TraceKey; label: string;
  /** Questions that leave the expected value unconfirmed. */
  questions: string[];
  /** Requirements this one is in open conflict with (with no settling question). */
  conflicts: string[];
  /** Tests whose only result is a failed or blocked reference result. */
  referenceFailures: string[];
  reference: boolean;
  /** Why the requirement is not testable as written, when it is not. */
  why?: string;
  /** Not testable as written, whatever its run status: the one source for every count of untestable requirements. */
  notTestable?: boolean;
}

/** The one rule for "not testable as written": an in-scope requirement whose quality score is below the threshold. */
export function isNotTestable(r: GraphNode<RequirementData>): boolean {
  const score = r.data?.quality?.overall;
  return r.data?.priority !== 'wont' && typeof score === 'number' && score < LOW_TESTABLE_SCORE;
}

/**
 * Coverage and results in one status. Checks in this order: out of scope, not covered, failing (real run), flaky,
 * not run (no real result), not testable, value unconfirmed, verified. The label carries every other finding, so a
 * not-testable or not-run requirement never hides a failing reference result or an unconfirmed value.
 */
export function traceStatus(g: Graph, r: GraphNode<RequirementData>, ts?: GraphNode<TestData>[], st?: GraphNode[]): TraceStatus {
  const tests = ts ?? (testsOf(g, r.id) as GraphNode<TestData>[]);
  const stories = st ?? storiesOf(g, r.id);
  const base = { questions: [] as string[], conflicts: [] as string[], referenceFailures: [] as string[], reference: false };
  if (r.data?.priority === 'wont') return { key: 'out-of-scope', label: TRACE_MEANING['out-of-scope'][0], ...base };
  if (!tests.length) {
    const nt = isNotTestable(r);
    const head = stories.length ? 'Not covered (no test)' : 'Not covered (no story or test)';
    return { key: 'not-covered', label: nt ? `${head}; not testable as written` : head, ...base, ...(nt ? { notTestable: true, why: `quality score ${r.data?.quality?.overall} is below ${LOW_TESTABLE_SCORE}` } : {}) };
  }
  const views = tests.map((t) => ({ t, v: resultView(g, t) }));
  const reference = views.some((x) => x.v.reference);
  const refFail = views.filter((x) => !x.v.status && x.v.reference && (x.v.recorded === 'failed' || x.v.recorded === 'blocked')).map((x) => x.t.id);
  const signal = signalFor(g, r.id);
  const qs = new Set<string>(signal ? signalQuestionIds(signal) : []);
  for (const x of views.filter((y) => y.v.unconfirmed)) for (const q of questionsBehindTest(g, x.t)) qs.add(q.id);
  const questions = sortById([...qs].map((id) => ({ id }))).map((x) => x.id);
  const conflicts = [...new Set((signal?.conflicts ?? []).filter((c) => !c.question).map((c) => c.other))].sort();
  const unconfirmed = !!signal || views.some((x) => x.v.unconfirmed);
  const score = r.data?.quality?.overall;
  const notTestable = isNotTestable(r);

  const failing = views.filter((x) => x.v.status === 'failed' || x.v.status === 'blocked');
  // flaky as the dashboard counts it: a run reported it flaky, or its last real results flip between pass and fail
  const dashFlaky = new Set(evidenceMode(g) === 'real' ? flakyTestIds(g) : []);
  const flaky = views.filter((x) => x.v.status === 'flaky' || (dashFlaky.has(x.t.id) && x.v.status === 'passed'));
  const notRun = views.filter((x) => !x.v.status);
  let key: TraceKey;
  let head: string;
  if (failing.length) { key = 'failing'; head = `Covered, failing test (${failing.map((x) => x.t.id).join(', ')})`; }
  else if (flaky.length) { key = 'flaky'; head = `Covered, flaky test (${flaky.map((x) => x.t.id).join(', ')})`; }
  else if (notRun.length) { key = 'not-run'; head = notRun.length === views.length ? 'Not run' : `Not run (${views.length - notRun.length} of ${views.length} run)`; }
  else if (notTestable) { key = 'not-testable'; head = TRACE_MEANING['not-testable'][0]; }
  else if (unconfirmed) { key = 'unconfirmed'; head = TRACE_MEANING.unconfirmed[0]; }
  else { key = 'passing'; head = TRACE_MEANING.passing[0]; }
  const notes: string[] = [];
  if (refFail.length) notes.push(`reference result failed: ${refFail.join(', ')}`);
  if (notTestable && key !== 'not-testable') notes.push('not testable as written');
  if (unconfirmed && key !== 'unconfirmed') notes.push(`expected value unconfirmed${questions.length ? ` (open question ${idsShort(questions, 4)})` : conflicts.length ? ` (conflicts with ${conflicts.join(', ')})` : ''}`);
  else if (key === 'unconfirmed' && (questions.length || conflicts.length)) notes.push(questions.length ? `open question ${idsShort(questions, 4)}` : `conflicts with ${conflicts.join(', ')}`);
  if (!stories.length) notes.push('no story');
  return { key, label: notes.length ? `${head}; ${notes.join('; ')}` : head, questions, conflicts, referenceFailures: refFail, reference, why: notTestable ? `quality score ${score} is below ${LOW_TESTABLE_SCORE}` : undefined, ...(notTestable ? { notTestable: true } : {}) };
}

/** The single requirement-level definition of verified: every test passed in a real run and nothing about the expected value is open. */
export function isRequirementVerified(g: Graph, r: GraphNode<RequirementData>): boolean {
  return traceStatus(g, r).key === 'passing';
}

// ---------- unconfirmed expected values and the questions that settle them ----------

export interface Settling { question: GraphNode<QuestionData>; tests: GraphNode<TestData>[] }

/** Open or assumed questions raised by the requirements behind a test. */
export function questionsBehindTest(g: Graph, t: GraphNode<TestData>): GraphNode<QuestionData>[] {
  const qs = new Map<string, GraphNode<QuestionData>>();
  for (const r of requirementsBehind(g, t.id)) for (const q of g.out<QuestionData>(r.id, 'raises')) {
    if (q.kind === 'question' && questionState(q) !== 'answered') qs.set(q.id, q);
  }
  return [...qs.values()].sort((a, b) => a.id.localeCompare(b.id, 'en', { numeric: true }));
}

/** Tests whose expected result is still "[to be confirmed]", grouped by the questions that would settle them. */
export function unconfirmedByQuestion(g: Graph, tests: GraphNode<TestData>[]): { unconfirmed: GraphNode<TestData>[]; settling: Settling[]; noQuestion: GraphNode<TestData>[] } {
  const unconfirmed = tests.filter((t) => hasUnconfirmedValue(t));
  const by = new Map<string, Settling>();
  const noQuestion: GraphNode<TestData>[] = [];
  for (const t of unconfirmed) {
    const qs = questionsBehindTest(g, t);
    if (!qs.length) noQuestion.push(t);
    for (const q of qs) (by.get(q.id) ?? by.set(q.id, { question: q, tests: [] }).get(q.id)!).tests.push(t);
  }
  const settling = [...by.values()].sort((a, b) => b.tests.length - a.tests.length || a.question.id.localeCompare(b.question.id, 'en', { numeric: true }));
  return { unconfirmed, settling, noQuestion };
}

export function questionStateText(q: GraphNode<QuestionData>): string {
  const st = questionState(q);
  if (st === 'open') return 'Open';
  const v = assumedValue(q);
  return v ? `Assumed: ${v}` : 'Assumed, no value stated';
}

/** "TC-0001, TC-0002 and 14 more". */
export function idsShort(ids: string[], max = 8): string {
  if (!ids.length) return 'None';
  return ids.length <= max ? ids.join(', ') : `${ids.slice(0, max).join(', ')} and ${ids.length - max} more`;
}

// ---------- people ----------

export interface Person {
  role: string;
  name?: string;
  /** 'named': a person is known; 'withheld': named in the documents but hidden by the scrubber; 'none': no person named. */
  nameStatus: 'named' | 'withheld' | 'none';
  organisation?: string;
  external: boolean;
  /** What the source documents say the role does (responsibilities column), when stated. */
  remit?: string;
}

const RESPONSIBILITY_HEADER = /interest|responsibilit|involvement|role in project|notes?/i;

/** Leading tokens of outside organisations: interface counterparties named with an acronym (NVCA PDS) that host none of the project's components. */
export function externalOrgTokens(g: Graph): Set<string> {
  const compSystems = g.kind<ComponentData>('component').map((c) => (c.data?.system ?? '').trim()).filter(Boolean);
  const firstWords = new Set(compSystems.map((s) => s.split(/\s+/)[0].toLowerCase()));
  const out = new Set<string>();
  for (const i of g.kind<InterfaceData>('interface')) {
    const other = i.data?.direction === 'inbound' ? i.data?.source : i.data?.target;
    const tok = (other ?? '').trim().split(/\s+/)[0] ?? '';
    if (/^[A-Z]{2,}[0-9]*$/.test(tok) && !firstWords.has(tok.toLowerCase()) && !compSystems.some((s) => s === other)) out.add(tok);
  }
  return out;
}

function remitOf(s: Stakeholder): string | undefined {
  for (const m of s.mentions) {
    const t = m.sentence?.table;
    if (!t) continue;
    const i = t.headers.findIndex((h) => RESPONSIBILITY_HEADER.test(h));
    if (i >= 0 && t.cells[i]?.trim()) return t.cells[i].trim();
  }
  for (const m of s.mentions) {
    const x = /(?:Interest(?: and Responsibilit(?:y|ies))?|Responsibilit(?:y|ies)):\s*([^;]+)/i.exec(m.sentence?.text ?? '');
    if (x) return x[1].trim();
  }
  return undefined;
}

/** Everyone in the stakeholder register with a role, marked internal or external. Empty when no register is available. */
export function people(g: Graph): Person[] {
  let reg: Stakeholder[] = [];
  try { reg = g.stakeholders?.().stakeholders ?? []; } catch { reg = []; }
  const ext = externalOrgTokens(g);
  return reg.filter((s) => s.role).map((s) => {
    const remit = remitOf(s);
    const words = `${s.role} ${s.organisation ?? ''}`;
    const external = /\bexternal\b/i.test(remit ?? '') || s.mentions.some((m) => /\bexternal\b/i.test(m.sentence?.text ?? ''))
      || [...ext].some((tok) => new RegExp(`\\b${tok}\\b`).test(words));
    return { role: s.role!, name: s.nameStatus === 'named' ? s.name : undefined, nameStatus: s.nameStatus, organisation: s.organisation, external, remit };
  });
}

/** The first person whose role (or organisation) matches; with several patterns, the first pattern that matches anyone wins. */
export function findPerson(list: Person[], re: RegExp | RegExp[], opts: { internal?: boolean } = {}): Person | undefined {
  for (const r of Array.isArray(re) ? re : [re]) {
    const p = list.find((x) => (!opts.internal || !x.external) && r.test(`${x.role}${x.organisation ? `, ${x.organisation}` : ''}`));
    if (p) return p;
  }
  return undefined;
}

export function roleText(p: Person): string {
  return p.organisation && !p.role.includes(p.organisation) ? `${p.role}, ${p.organisation}` : p.role;
}

/** The person's name for a document: the name, or why it is not shown. Never a scrubber placeholder. */
export function nameText(p: Person | undefined): string {
  if (!p) return 'To be confirmed';
  if (p.name) return p.name;
  return p.nameStatus === 'withheld' ? 'Named in the source documents; to be confirmed' : 'To be confirmed';
}

/** "Quality Assurance Lead (Ann Lee)" or "Quality Assurance Lead (name to be confirmed)". */
export function personLabel(p: Person): string {
  return p.name ? `${roleText(p)} (${p.name})` : `${roleText(p)} (name to be confirmed)`;
}

/** Lanes of the flows that are people (business roles), most used first. */
export function peopleLanes(g: Graph): { lane: string; flows: GraphNode<FlowData>[] }[] {
  const m = new Map<string, GraphNode<FlowData>[]>();
  for (const f of g.kind<FlowData>('flow')) for (const s of f.data?.steps ?? []) if (s.laneType === 'people') {
    const arr = m.get(s.lane) ?? m.set(s.lane, []).get(s.lane)!;
    if (!arr.includes(f)) arr.push(f);
  }
  return [...m].map(([lane, flows]) => ({ lane, flows })).sort((a, b) => b.flows.length - a.flows.length || a.lane.localeCompare(b.lane));
}

/** A stakeholder whose role or organisation shares a significant word with a flow lane ("Enrollment Operations" -> Enrollment Operations Manager). */
export function personForLane(list: Person[], lane: string): Person | undefined {
  const k = lane.toLowerCase().replace(/[^a-z0-9 ]+/g, ' ').replace(/\s+/g, ' ').trim();
  const exact = list.filter((p) => `${p.role} ${p.organisation ?? ''}`.toLowerCase().includes(k));
  const pick = (ps: Person[]) => ps.find((p) => /manager|lead|director|owner|head/i.test(p.role)) ?? ps[0];
  if (exact.length) return pick(exact);
  const words = k.split(' ').filter((w) => w.length > 3 && !/^(team|group|staff|users?|the|and|management|services?)$/.test(w));
  const partial = list.filter((p) => words.some((w) => new RegExp(`\\b${w}\\b`, 'i').test(`${p.role} ${p.organisation ?? ''}`)));
  return partial.length ? pick(partial) : undefined;
}

// ---------- systems and interfaces ----------

const PEOPLE_WORDS = /\b(?:analyst|analysts|contact|contacts|team|staff|manager|managers|officer|users?|committee|desk|person|people|clerk|reviewer|operator|on-call)\b/i;

/** The systems a test environment needs: system lanes, systems that host built components, and system-like interface endpoints. Never people or queues of people. */
export function testSystems(g: Graph): string[] {
  const out = new Set<string>();
  const peopleLaneNames = new Set(peopleLanes(g).map((l) => l.lane.toLowerCase()));
  for (const f of g.kind<FlowData>('flow')) for (const s of f.data?.steps ?? []) if (s.laneType === 'system') out.add(s.lane);
  const bySystem = new Map<string, GraphNode<ComponentData>[]>();
  for (const c of g.kind<ComponentData>('component')) {
    const sys = (c.data?.system ?? '').trim();
    if (sys) (bySystem.get(sys) ?? bySystem.set(sys, []).get(sys)!).push(c);
  }
  for (const [sys, cs] of bySystem) {
    const technical = cs.filter((c) => c.data?.changeType !== 'retired' && !['business-process', 'training'].includes(c.data?.type));
    if (technical.length) out.add(sys);
  }
  for (const i of g.kind<InterfaceData>('interface')) for (const e of [i.data?.source, i.data?.target]) {
    const v = (e ?? '').replace(/\s*\(\[to be confirmed\]\)\s*/gi, '').trim();
    if (!v || PEOPLE_WORDS.test(v) || peopleLaneNames.has(v.toLowerCase()) || /\b(?:queue|area|folder|mailbox)\b/i.test(v)) continue;
    out.add(v);
  }
  const clean = [...new Set([...out].map((s) => s.trim()).filter((s) => s && !peopleLaneNames.has(s.toLowerCase())))];
  // an organisation name that only prefixes a system already listed ("NVCA" beside "NVCA PDS") is not a system of its own
  return clean.filter((s) => !clean.some((o) => o !== s && o.startsWith(`${s} `))).sort((a, b) => a.localeCompare(b));
}

export type InterfaceKind = 'file' | 'api' | 'database' | 'report' | 'alert' | 'queue' | 'other';
export const INTERFACE_KIND_LABEL: Record<InterfaceKind, string> = {
  file: 'File transfers', api: 'API and event calls', database: 'Database reads', report: 'Reports and extracts', alert: 'Alerts and notices', queue: 'Work items and queues', other: 'Other interfaces',
};

export function interfaceKind(i: GraphNode<InterfaceData>): InterfaceKind {
  const t = `${i.title} ${i.data?.protocol ?? ''} ${i.data?.format ?? ''}`.toLowerCase();
  if (/\b(?:api|https?|rest|soap|event|webhook|endpoint|call)\b/.test(t)) return 'api';
  if (/\b(?:change log|database|db|table read|stored procedure|sql|jdbc|odbc)\b/.test(t)) return 'database';
  if (/\b(?:alert|notice|notification|e-?mail)\b/.test(t)) return 'alert';
  if (/\b(?:work item|queue)\b/.test(t)) return 'queue';
  if (/\b(?:report|extract|list)\b/.test(t)) return 'report';
  if (/\b(?:sftp|ftp|file|batch|snapshot|fixed-width|csv|delimited)\b/.test(t)) return 'file';
  return 'other';
}

export function interfacesByKind(g: Graph): { kind: InterfaceKind; ifs: GraphNode<InterfaceData>[] }[] {
  const m = new Map<InterfaceKind, GraphNode<InterfaceData>[]>();
  for (const i of g.kind<InterfaceData>('interface')) (m.get(interfaceKind(i)) ?? m.set(interfaceKind(i), []).get(interfaceKind(i))!).push(i);
  const order: InterfaceKind[] = ['file', 'api', 'database', 'report', 'alert', 'queue', 'other'];
  return order.filter((k) => m.has(k)).map((kind) => ({ kind, ifs: m.get(kind)! }));
}

/** Requirements that are statements of assumption in the source, not obligations to test. */
export function isStatedAssumption(r: GraphNode<RequirementData>): boolean {
  return r.data?.type === 'assumption' || /^\s*(?:it is assumed that\b|.{0,80}\bis assumed to\b|.{0,80}\bassumes?\b)/i.test(r.data?.statement ?? r.title);
}

export function sortById<T extends { id: string }>(xs: T[]): T[] {
  return xs.slice().sort((a, b) => a.id.localeCompare(b.id, 'en', { numeric: true }));
}
