// Test progress dashboard and the readiness verdict. Pure maths over the graph and stored results.
import type { Ctx } from '../context.ts';
import type {
  Dashboard, DashboardCaveat, ReadinessReason, ResultStatus, TestData, RequirementData, CapabilityData, DefectData, GraphNode, ExitCriteria, TestResult,
} from '../../../shared/types.ts';
import { ensureResultTables, listRuns, projectResultsWithOrigin } from './store.ts';
import { automatedTestIds } from '../automation/generate.ts';
import { testText } from '../automation/classify.ts';
import { requirementGroup, unsettledRequirements } from '../graph/unsettled.ts';
import { assumedValue, questionState } from '../docs/signals.ts';
import type { QuestionData } from '../../../shared/types.ts';

export const DEFAULT_EXIT: ExitCriteria = { minExecutedPct: 95, minPassPct: 95, maxOpenCritical: 0, maxOpenHigh: 2, requireAllMustHaveCovered: true, maxFlaky: 3 };

const EXECUTED: ResultStatus[] = ['passed', 'failed', 'flaky'];
const PASSING: ResultStatus[] = ['passed', 'flaky'];
const day = (iso: string) => iso.slice(0, 10);
const byId = (a: { id: string }, b: { id: string }) => a.id.localeCompare(b.id, 'en', { numeric: true });

/** One status per test per run: failed beats flaky beats passed beats blocked beats skipped. */
const RANK: Record<ResultStatus, number> = { failed: 5, flaky: 4, passed: 3, blocked: 2, skipped: 1 };
export interface Point { runId: string; ranAt: string; status: ResultStatus; message?: string; order: number }

/** Exported for the test wall (results/wall.ts), which states each test by the same rules. */
export function perRun(results: TestResult[], planned: Set<string>): Map<string, Point[]> {
  const map = new Map<string, Map<string, Point>>();
  results.forEach((r, order) => {
    if (!r.testId || !planned.has(r.testId)) return;
    if (!map.has(r.testId)) map.set(r.testId, new Map());
    const runs = map.get(r.testId)!;
    const prev = runs.get(r.runId);
    if (!prev || RANK[r.status] > RANK[prev.status]) runs.set(r.runId, { runId: r.runId, ranAt: r.ranAt, status: r.status, message: r.message ?? prev?.message, order: prev?.order ?? order });
  });
  const out = new Map<string, Point[]>();
  for (const [testId, runs] of map) out.set(testId, [...runs.values()].sort((a, b) => a.ranAt.localeCompare(b.ranAt) || a.order - b.order));
  return out;
}

/** Latest status: the most recent result that is not 'skipped' (a skip says nothing new), else skipped. */
export function latest(points: Point[] | undefined, until?: string): Point | undefined {
  if (!points) return undefined;
  const upTo = until ? points.filter((p) => day(p.ranAt) <= until) : points;
  for (let i = upTo.length - 1; i >= 0; i--) if (upTo[i].status !== 'skipped') return upTo[i];
  return upTo[upTo.length - 1];
}

/**
 * Latest status per test case from runs against the system under test, by the same rules as the
 * verdict (one status per test per run, a later skip says nothing new). Reference validator runs are
 * left out. Shared with the coverage map so the map and the verdict never disagree.
 */
/**
 * Split results into evidence about the system under test and reference validator results. In a run
 * marked 'reference' only file and data layer tests went through src/sut.ts (the reference validator);
 * API and screen tests in the same report called the real BASE_URL, so they stay system evidence.
 */
export function splitByOrigin(all: (TestResult & { origin: string })[], layerOf: (testId: string) => TestData['layer'] | undefined): { system: TestResult[]; reference: TestResult[] } {
  const system: TestResult[] = []; const reference: TestResult[] = [];
  for (const { origin, ...r } of all) {
    const layer = r.testId ? layerOf(r.testId) : undefined;
    if (resultEvidence({ origin }, layer) === 'validator') reference.push(r); else system.push(r);
  }
  return { system, reference };
}

/**
 * The one rule for what a stored result is evidence of, used by the dashboard and every document:
 * - 'sample': the shipped reference run of the sample project (run source 'sample'). It demonstrates the dashboard; it is
 *   not a run against the user's system and never evidence for sign-off.
 * - 'validator': a file or data test in a run marked 'reference' went through the generated reference validator.
 * - 'real': anything else, posted through the ingest token or recorded by a tester.
 */
export type ResultEvidence = 'real' | 'sample' | 'validator';
export function resultEvidence(run: { origin?: string; source?: string } | undefined, layer?: TestData['layer']): ResultEvidence {
  if (run?.source === 'sample') return 'sample';
  if (run?.origin === 'reference' && (!layer || layer === 'file' || layer === 'data')) return 'validator';
  return 'real';
}

/** The plain statement shown at the top of the progress screen and in the documents when only the reference run exists. */
export const REFERENCE_RUN_NOTICE = 'These results are the shipped reference run of the sample, not a run against your system. They show how the dashboard works and are not evidence for sign-off.';

/**
 * Which results the dashboard and the documents use: real results when there are any for planned tests; otherwise the
 * shipped reference run (mode 'sample'), counted in the figures but never shown against a manual test case in the documents; otherwise none. Validator results are always apart.
 */
export function selectEvidence(db: Ctx['db'], projectId: string, testOf: (testId: string) => { layer?: TestData['layer'] } | undefined):
  { mode: 'real' | 'sample' | 'none'; results: TestResult[]; validator: TestResult[]; sampleSetAside: number } {
  ensureResultTables(db);
  const sourceOf = new Map(listRuns(db, projectId).map((r) => [r.id, r.source as string] as const));
  const real: TestResult[] = []; const sample: TestResult[] = []; const validator: TestResult[] = [];
  for (const { origin, ...r } of projectResultsWithOrigin(db, projectId)) {
    const t = r.testId ? testOf(r.testId) : undefined;
    const ev = resultEvidence({ origin, source: sourceOf.get(r.runId) }, t?.layer);
    if (ev === 'validator') validator.push(r);
    else if (ev === 'sample') sample.push(r);
    else real.push(r);
  }
  const planned = (rs: TestResult[]) => rs.some((r) => r.testId && testOf(r.testId));
  if (planned(real)) return { mode: 'real', results: real, validator, sampleSetAside: new Set(sample.map((r) => r.testId)).size };
  if (planned(sample)) return { mode: 'sample', results: sample, validator, sampleSetAside: 0 };
  return { mode: 'none', results: real, validator, sampleSetAside: 0 };
}

export function latestSystemStatus(db: Ctx['db'], projectId: string, layerOf: (testId: string) => TestData['layer'] | undefined): Map<string, { status: ResultStatus; ranAt: string }> {
  ensureResultTables(db);
  const results = selectEvidence(db, projectId, (id) => (layerOf(id) ? { layer: layerOf(id) } : undefined)).results;
  const ids = new Set(results.map((r) => r.testId).filter((x): x is string => !!x));
  const out = new Map<string, { status: ResultStatus; ranAt: string }>();
  for (const [testId, pts] of perRun(results, ids)) {
    const p = latest(pts);
    if (p) out.set(testId, { status: p.status, ranAt: p.ranAt });
  }
  return out;
}

/** Flaky: the last 5 executed results flip at least twice, or a run reported the test flaky. Undefined when not flaky. */
export function flakiness(points: Point[] | undefined): { flips: number; lastStatuses: ResultStatus[] } | undefined {
  const last = (points ?? []).filter((p) => EXECUTED.includes(p.status)).slice(-5).map((p) => p.status);
  if (!last.length) return undefined;
  let flips = last.filter((s) => s === 'flaky').length;
  const pf = last.map((s) => (s === 'failed' ? 'F' : 'P'));
  for (let i = 1; i < pf.length; i++) if (pf[i] !== pf[i - 1]) flips++;
  return flips >= 2 || last.includes('flaky') ? { flips, lastStatuses: last } : undefined;
}

function eachDay(from: string, to: string): string[] {
  const out: string[] = [];
  const d = new Date(`${from}T00:00:00Z`); const end = new Date(`${to}T00:00:00Z`);
  while (d <= end && out.length < 3660) { out.push(d.toISOString().slice(0, 10)); d.setUTCDate(d.getUTCDate() + 1); }
  return out;
}

const pct = (n: number, d: number) => (d === 0 ? 0 : (n / d) * 100);
/** Whole percent, unless rounding would make a miss look like a pass (94.6 against 95 shows 94.6). */
function fmtPct(value: number, target?: number): string {
  const r = Math.round(value);
  if (target !== undefined && value < target && r >= target) return `${(Math.floor(value * 10) / 10).toFixed(1)}%`;
  return `${r}%`;
}
const plural = (n: number, one: string, many = one + 's') => `${n} ${n === 1 ? one : many}`;
/** A capability title short enough for a sentence: cut at a word boundary, never mid-word. */
function shortTitle(t: string, max = 48): string {
  const clean = t.replace(/\s+/g, ' ').trim().replace(/[.:;,]+$/, '');
  if (clean.length <= max) return clean;
  const cut = clean.slice(0, max);
  return `${cut.slice(0, cut.lastIndexOf(' ') > 20 ? cut.lastIndexOf(' ') : max).replace(/[\s,;:-]+$/, '')}...`;
}
function idList(ids: string[], max = 5): string {
  return ids.length <= max ? ids.join(', ') : `${ids.slice(0, max).join(', ')} and ${ids.length - max} more`;
}
/** An id list for the verdict sentence: no " and ", so the sentence still splits into its two phrases. */
function idListInSentence(ids: string[], max = 5): string {
  return ids.length <= max ? ids.join(', ') : `${ids.slice(0, max).join(', ')}, plus ${ids.length - max} more`;
}
const joinWords = (parts: string[]) => (parts.length <= 1 ? parts.join('') : `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}`);

/** Derived, never stored: the test case still carries a bracketed "[... to be confirmed ...]" value. */
export const UNCONFIRMED_MARK = /\[[^\]]*\bto be confirmed\b[^\]]*\]/i;
export function hasUnconfirmedValue(t: GraphNode<TestData>): boolean {
  return UNCONFIRMED_MARK.test(testText(t));
}

/** Defect severity a failed test would get (the same mapping as the prefilled defect draft). */
const severityOf = (t: GraphNode<TestData> | undefined): DefectData['severity'] => t?.data.priority ?? 'medium';

export function buildDashboard(ctx: Ctx, projectId: string): Dashboard {
  ensureResultTables(ctx.db);
  const repo = ctx.repo;
  const project = repo.getProject(projectId);
  const exit: ExitCriteria = { ...DEFAULT_EXIT, ...(project?.settings?.exitCriteria ?? {}) };
  const active = (n: GraphNode) => n.status !== 'retired';
  const tests = repo.nodes<TestData>(projectId, { kind: 'test' }).filter(active).sort(byId);
  const reqs = repo.nodes<RequirementData>(projectId, { kind: 'requirement' }).filter(active).sort(byId);
  const caps = repo.nodes<CapabilityData>(projectId, { kind: 'capability' }).filter(active)
    .sort((a, b) => a.data.number.localeCompare(b.data.number, 'en', { numeric: true }));
  const defects = repo.nodes<DefectData>(projectId, { kind: 'defect' }).filter(active);
  const testById = new Map(tests.map((t) => [t.id, t]));
  const reqById = new Map(reqs.map((r) => [r.id, r]));
  const planned = new Set(tests.map((t) => t.id));
  // Read-time doubts: open questions, value-less blocking acceptances and unsettled conflicts behind a requirement.
  const unsettled = unsettledRequirements(repo.nodes(projectId).filter(active), repo.edges(projectId, { type: ['raises', 'conflicts'] }));
  const blockingQs = repo.nodes<QuestionData>(projectId, { kind: 'question' }).filter((q) => active(q) && q.data?.blocking);
  const noValueQs = blockingQs.filter((q) => questionState(q) === 'assumed' && !assumedValue(q)).map((q) => q.id).sort((a, b) => a.localeCompare(b, 'en', { numeric: true }));
  const openBlockingQs = blockingQs.filter((q) => questionState(q) === 'open').map((q) => q.id).sort((a, b) => a.localeCompare(b, 'en', { numeric: true }));

  const verifies = repo.edges(projectId, { type: 'verifies' }).filter((e) => planned.has(e.from) && reqById.has(e.to));
  const testsOfReq = new Map<string, string[]>();
  const reqsOfTest = new Map<string, string[]>();
  for (const e of verifies) {
    if (!testsOfReq.has(e.to)) testsOfReq.set(e.to, []);
    if (!testsOfReq.get(e.to)!.includes(e.from)) testsOfReq.get(e.to)!.push(e.from);
    if (!reqsOfTest.has(e.from)) reqsOfTest.set(e.from, []);
    if (!reqsOfTest.get(e.from)!.includes(e.to)) reqsOfTest.get(e.from)!.push(e.to);
  }

  const runs = listRuns(ctx.db, projectId);
  // Only runs against the system under test are evidence. Runs pushed from the generated project's
  // reference validator are listed, and counted separately, but never feed the verdict.
  const evidence = selectEvidence(ctx.db, projectId, (id) => (testById.has(id) ? { layer: testById.get(id)!.data.layer } : undefined));
  const results = evidence.results;
  const points = perRun(results, planned);
  const refPoints = perRun(evidence.validator, planned);
  const status = new Map<string, Point | undefined>(tests.map((t) => [t.id, latest(points.get(t.id))]));
  const st = (id: string) => status.get(id)?.status;

  // ---- totals
  const executedIds = tests.filter((t) => EXECUTED.includes(st(t.id)!)).map((t) => t.id);
  const passedIds = tests.filter((t) => PASSING.includes(st(t.id)!)).map((t) => t.id);
  const failedIds = tests.filter((t) => st(t.id) === 'failed').map((t) => t.id);
  const blockedIds = tests.filter((t) => st(t.id) === 'blocked').map((t) => t.id);
  const automated = automatedTestIds(ctx, projectId);
  const totals: Dashboard['totals'] = {
    planned: tests.length, executed: executedIds.length, passed: passedIds.length, failed: failedIds.length, blocked: blockedIds.length,
    notRun: tests.length - executedIds.length - blockedIds.length, automated: tests.filter((t) => automated.has(t.id)).length,
  };

  const referenceOnly = tests.filter((t) => !EXECUTED.includes(st(t.id)!) && PASSING.includes(latest(refPoints.get(t.id))?.status as ResultStatus)).map((t) => t.id);
  const unconfirmedPassed = passedIds.filter((id) => hasUnconfirmedValue(testById.get(id)!));

  // ---- failed tests nobody has logged a defect for: they count against the defect limits
  const openDefectOn = new Set(repo.edges(projectId, { type: 'defect-of' })
    .filter((e) => defects.some((d) => d.id === e.from && d.data.state === 'open')).map((e) => e.to));
  const untriaged = failedIds.filter((id) => !openDefectOn.has(id));
  const untriagedOf = (sev: DefectData['severity']) => untriaged.filter((id) => severityOf(testById.get(id)) === sev);

  // ---- burn-up by day, from the first run to the last
  const runDays = [...new Set(results.map((r) => day(r.ranAt)))].sort();
  const burnup: Dashboard['burnup'] = runDays.length ? eachDay(runDays[0], runDays[runDays.length - 1]).map((d) => {
    let executed = 0; let passed = 0;
    for (const t of tests) {
      const s = latest(points.get(t.id), d)?.status;
      if (s && EXECUTED.includes(s)) executed++;
      if (s && PASSING.includes(s)) passed++;
    }
    return { date: d, planned: tests.length, executed, passed, target: Math.round((tests.length * exit.minPassPct) / 100) };
  }) : [];

  // ---- by capability and requirement
  const capOfReq = (r: GraphNode<RequirementData>) => r.data.capabilityRef;
  const inCap = (ref: string | undefined, number: string) => !!ref && (ref === number || ref.startsWith(number + '.'));
  const storyEdges = repo.edges(projectId, { type: 'derives' });
  const hasStory = (reqId: string) => storyEdges.some((e) => { if (e.from !== reqId) return false; const s = repo.node(projectId, e.to); return s?.kind === 'backlog' && active(s); });
  const testsFor = (reqIds: string[]) => [...new Set(reqIds.flatMap((r) => testsOfReq.get(r) ?? []))];
  const byCapability: Dashboard['byCapability'] = caps.map((c) => {
    const rs = reqs.filter((r) => inCap(capOfReq(r), c.data.number));
    const ts = testsFor(rs.map((r) => r.id));
    return {
      capability: c.data.number, title: c.title, requirements: rs.length,
      withStories: rs.filter((r) => hasStory(r.id)).length,
      withTests: rs.filter((r) => (testsOfReq.get(r.id) ?? []).length > 0).length,
      executed: ts.filter((t) => EXECUTED.includes(st(t)!)).length,
      passed: ts.filter((t) => PASSING.includes(st(t)!)).length,
      failed: ts.filter((t) => st(t) === 'failed').length,
    };
  });
  const byRequirement: Dashboard['byRequirement'] = reqs.map((r) => {
    const ts = testsOfReq.get(r.id) ?? [];
    const passed = ts.filter((t) => PASSING.includes(st(t)!)).length;
    const failed = ts.filter((t) => st(t) === 'failed').length;
    const u = unsettled.get(r.id); const group = requirementGroup(r);
    return { reqId: r.id, title: r.title, priority: r.data.priority, tests: ts.length, passed, failed, notRun: ts.length - passed - failed, ...(u ? { unconfirmed: u.why } : {}), ...(group ? { group } : {}) };
  });

  // ---- defect trend
  const defectDays = defects.flatMap((d) => [d.data.openedAt, d.data.closedAt].filter(Boolean).map((x) => day(x!)));
  const trendEnd = [...defectDays, ...runDays].sort().pop();
  const defectTrend: Dashboard['defects'] = defectDays.length ? eachDay([...defectDays].sort()[0], trendEnd!).map((d) => ({
    date: d,
    opened: defects.filter((x) => day(x.data.openedAt) === d).length,
    closed: defects.filter((x) => x.data.closedAt && day(x.data.closedAt) === d).length,
    open: defects.filter((x) => day(x.data.openedAt) <= d && (!x.data.closedAt || day(x.data.closedAt) > d)).length,
  })) : [];

  // ---- flaky: last 5 executed results flip at least twice, or a run reported the test flaky
  const flaky: Dashboard['flaky'] = [];
  for (const t of tests) {
    const f = flakiness(points.get(t.id));
    if (f) flaky.push({ testId: t.id, title: t.title, ...f });
  }

  const blocked = blockedIds.map((id) => ({ testId: id, title: testById.get(id)!.title, reason: status.get(id)?.message || 'No reason was recorded.' }));
  const orphans = {
    requirementsWithoutTests: reqs.filter((r) => r.data.priority !== 'wont' && !(testsOfReq.get(r.id) ?? []).length).map((r) => r.id),
    testsWithoutRequirement: tests.filter((t) => !(reqsOfTest.get(t.id) ?? []).length).map((t) => t.id),
  };

  // ---- readiness verdict
  type Blocker = { score: number; phrase: string };
  const reasons: ReadinessReason[] = [];
  const blockers: Blocker[] = [];

  const execPct = pct(executedIds.length, tests.length);
  const execOk = tests.length > 0 && execPct >= exit.minExecutedPct;
  const notRunIds = tests.filter((t) => !EXECUTED.includes(st(t.id)!)).map((t) => t.id);
  const refNote = referenceOnly.length ? ` ${plural(referenceOnly.length, 'more test')} passed only against the reference validator and ${referenceOnly.length === 1 ? 'is' : 'are'} not counted.` : '';
  reasons.push({
    ok: execOk, label: 'Tests executed',
    evidence: tests.length === 0 ? 'No test cases are planned yet.' : `${executedIds.length} of ${tests.length} planned tests executed (${fmtPct(execPct, exit.minExecutedPct)}), target ${exit.minExecutedPct}%.${refNote}`,
    nodeIds: execOk ? undefined : notRunIds,
  });
  if (!execOk) {
    // Name the capability that is furthest behind, when there is one.
    const capPct = byCapability.map((c) => {
      const ts = testsFor(reqs.filter((r) => inCap(capOfReq(r), c.capability)).map((r) => r.id));
      return { number: c.capability, title: c.title, total: ts.length, pct: pct(c.executed, ts.length) };
    }).filter((c) => c.total > 0).sort((a, b) => a.pct - b.pct)[0];
    const phrase = tests.length === 0 ? 'no test cases are planned'
      : capPct && capPct.pct < exit.minExecutedPct ? `only ${fmtPct(capPct.pct, exit.minExecutedPct)} of the tests for capability ${capPct.number} (${shortTitle(capPct.title)}) are executed`
        : `only ${fmtPct(execPct, exit.minExecutedPct)} of planned tests are executed`;
    blockers.push({ score: 500 + (exit.minExecutedPct - execPct), phrase });
  }

  const passPct = pct(passedIds.length, executedIds.length);
  const passOk = executedIds.length > 0 && passPct >= exit.minPassPct;
  // Passes on requirements that rest on an open question, a value-less assumption or a conflict prove less than they look.
  const passedOnUnsettled = passedIds.filter((id) => (reqsOfTest.get(id) ?? []).some((r) => unsettled.has(r)) || unconfirmedPassed.includes(id));
  reasons.push({
    ...(passedOnUnsettled.length ? { caution: `${plural(passedOnUnsettled.length, 'pass', 'passes')} ${passedOnUnsettled.length === 1 ? 'rests' : 'rest'} on an unconfirmed value, an open question or an unsettled conflict` } : {}),
    ok: passOk, label: 'Pass rate',
    evidence: executedIds.length === 0 ? 'No tests have been executed, so there is no pass rate.' : `${passedIds.length} of ${executedIds.length} executed tests passed (${fmtPct(passPct, exit.minPassPct)}), target ${exit.minPassPct}%.${unconfirmedPassed.length ? ` ${unconfirmedPassed.length} of those passes ${unconfirmedPassed.length === 1 ? 'rests' : 'rest'} on a value still marked "to be confirmed".` : ''}`,
    nodeIds: passOk ? undefined : failedIds,
  });
  if (!passOk && executedIds.length > 0) blockers.push({ score: 500 + (exit.minPassPct - passPct), phrase: `only ${fmtPct(passPct, exit.minPassPct)} of executed tests pass` });

  const openOf = (sev: DefectData['severity']) => defects.filter((d) => d.data.state === 'open' && d.data.severity === sev).map((d) => d.id).sort();
  // A failed test with no open defect is an untriaged failure: it counts against the limit for the
  // severity its priority maps to, exactly as if the defect had been logged.
  const untriagedNote = (ids: string[], sev: string) => (ids.length
    ? `; ${plural(ids.length, 'failed test')} with ${sev} priority ${ids.length === 1 ? 'has' : 'have'} no defect logged (${idList(ids)}) and ${ids.length === 1 ? 'counts' : 'count'} as ${sev}` : '');
  const crit = openOf('critical');
  const critUntriaged = untriagedOf('critical');
  const critOk = crit.length + critUntriaged.length <= exit.maxOpenCritical;
  reasons.push({ ok: critOk, label: 'Open critical defects', evidence: `${plural(crit.length, 'critical defect')} open${crit.length ? ` (${idList(crit)})` : ''}${untriagedNote(critUntriaged, 'critical')}; the limit is ${exit.maxOpenCritical}.`, nodeIds: crit.length + critUntriaged.length ? [...crit, ...critUntriaged] : undefined });
  if (!critOk && crit.length) blockers.push({ score: 1000 + crit.length, phrase: `${plural(crit.length, 'critical defect')} ${crit.length === 1 ? 'is' : 'are'} open` });

  const high = openOf('high');
  const highUntriaged = untriagedOf('high');
  const highOk = high.length + highUntriaged.length <= exit.maxOpenHigh;
  reasons.push({ ok: highOk, label: 'Open high defects', evidence: `${plural(high.length, 'high-severity defect')} open${high.length ? ` (${idList(high)})` : ''}${untriagedNote(highUntriaged, 'high')}; the limit is ${exit.maxOpenHigh}.`, nodeIds: high.length + highUntriaged.length ? [...high, ...highUntriaged] : undefined });
  if (!highOk && high.length > exit.maxOpenHigh) blockers.push({ score: 300 + high.length, phrase: `${plural(high.length, 'high-severity defect')} ${high.length === 1 ? 'is' : 'are'} open against a limit of ${exit.maxOpenHigh}` });
  const untriagedBreaks = (!critOk && critUntriaged.length > 0) || (!highOk && highUntriaged.length > 0);
  const untriagedPhrase = `${plural(untriaged.length, 'failed test')} ${untriaged.length === 1 ? 'has' : 'have'} no defect logged`;
  if (untriagedBreaks) blockers.push({ score: 700 + untriaged.length, phrase: untriagedPhrase });

  // A must-have is covered only when it has a test, at least one passes, and the latest result of every
  // executed test passes. Tests not run yet are named but do not block on their own.
  // Stated assumptions and obligations on other parties cannot be proven by our tests: they are left out of the count.
  const mustAll = reqs.filter((r) => r.data.priority === 'must');
  const must = mustAll.filter((r) => !requirementGroup(r));
  const mustApart = mustAll.filter((r) => requirementGroup(r)).map((r) => r.id);
  const testsOf = (r: GraphNode<RequirementData>) => testsOfReq.get(r.id) ?? [];
  const mustNoTest = must.filter((r) => !testsOf(r).length).map((r) => r.id);
  const mustFailing = must.filter((r) => testsOf(r).some((t) => st(t) === 'failed')).map((r) => r.id);
  const mustNotPassing = must.filter((r) => testsOf(r).length && !mustFailing.includes(r.id) && !testsOf(r).some((t) => PASSING.includes(st(t)!))).map((r) => r.id);
  // Passing, but unconfirmed: not proven while a question behind it is open or a conflict is unsettled.
  const mustUnconfirmed = must.filter((r) => testsOf(r).length && !mustFailing.includes(r.id) && !mustNotPassing.includes(r.id) && unsettled.has(r.id)).map((r) => r.id);
  const mustUnrun = [...new Set(must.flatMap((r) => testsOf(r).filter((t) => !EXECUTED.includes(st(t)!))))].sort((a, b) => a.localeCompare(b, 'en', { numeric: true }));
  const failingPhrase = `${plural(mustFailing.length, 'must-have requirement')} ${mustFailing.length === 1 ? 'has' : 'have'} a failing test (${idListInSentence(mustFailing)})`;
  if (exit.requireAllMustHaveCovered) {
    const uncovered = [...mustNoTest, ...mustFailing, ...mustNotPassing, ...mustUnconfirmed].sort((a, b) => a.localeCompare(b, 'en', { numeric: true }));
    const ok = uncovered.length === 0;
    const parts: string[] = [];
    if (mustFailing.length) parts.push(`${idList(mustFailing)} ${mustFailing.length === 1 ? 'has' : 'have'} a failing test`);
    if (mustNoTest.length) parts.push(`${idList(mustNoTest)} ${mustNoTest.length === 1 ? 'has' : 'have'} no test`);
    if (mustNotPassing.length) parts.push(`${idList(mustNotPassing)} ${mustNotPassing.length === 1 ? 'has' : 'have'} no passing test yet`);
    if (mustUnconfirmed.length) parts.push(`${idList(mustUnconfirmed)} ${mustUnconfirmed.length === 1 ? 'passes' : 'pass'} but ${mustUnconfirmed.length === 1 ? 'rests' : 'rest'} on an open question or an unsettled conflict, so ${mustUnconfirmed.length === 1 ? 'it is' : 'they are'} not counted as proven`);
    if (mustApart.length) parts.push(`${plural(mustApart.length, 'stated assumption or obligation on another party', 'stated assumptions and obligations on other parties')} ${mustApart.length === 1 ? 'is' : 'are'} left out (${idList(mustApart)})`);
    if (mustUnrun.length) parts.push(`${plural(mustUnrun.length, 'test')} on must-have requirements ${mustUnrun.length === 1 ? 'has' : 'have'} not run (${idList(mustUnrun)})`);
    reasons.push({
      ok, label: 'Must-have coverage',
      evidence: must.length === 0 ? 'There are no must-have requirements.' : `${must.length - uncovered.length} of ${must.length} must-have requirements have a passing test, no failing one and nothing unsettled${parts.length ? `; ${parts.join('; ')}` : ''}.`,
      nodeIds: ok ? (mustUnrun.length ? mustUnrun : undefined) : [...uncovered, ...mustUnrun],
    });
    if (mustFailing.length) {
      const rest = mustNoTest.length + mustNotPassing.length;
      const more = [rest ? `${rest} more with no passing test` : '', mustUnconfirmed.length ? `${mustUnconfirmed.length} passing only on unconfirmed questions or conflicts` : ''].filter(Boolean);
      blockers.push({ score: 900 + uncovered.length, phrase: `${failingPhrase}${more.length ? `, plus ${more.join(', ')}` : ''}` });
    } else if (mustNoTest.length + mustNotPassing.length) blockers.push({ score: 800 + uncovered.length, phrase: `${plural(mustNoTest.length + mustNotPassing.length, 'must-have requirement')} ${mustNoTest.length + mustNotPassing.length === 1 ? 'has' : 'have'} no passing test${mustUnconfirmed.length ? `, plus ${mustUnconfirmed.length} passing only on unconfirmed questions or conflicts` : ''}` });
    else if (mustUnconfirmed.length) blockers.push({ score: 750 + mustUnconfirmed.length, phrase: `${plural(mustUnconfirmed.length, 'must-have requirement')} ${mustUnconfirmed.length === 1 ? 'passes' : 'pass'} only on an open question or an unsettled conflict (${idListInSentence(mustUnconfirmed)})` });
  } else if (mustFailing.length) {
    // Even when full must-have coverage is not an exit criterion, a failing must-have is never "ready".
    blockers.push({ score: 50 + mustFailing.length, phrase: failingPhrase });
  }

  const flakyIds = flaky.map((f) => f.testId);
  const flakyOk = flaky.length <= exit.maxFlaky;
  reasons.push({ ok: flakyOk, label: 'Flaky tests', evidence: `${plural(flaky.length, 'flaky test')}${flaky.length ? ` (${idList(flakyIds)})` : ''}; the limit is ${exit.maxFlaky}.`, nodeIds: flaky.length ? flakyIds : undefined });
  if (!flakyOk) blockers.push({ score: 100 + flaky.length, phrase: `${plural(flaky.length, 'test')} ${flaky.length === 1 ? 'is' : 'are'} flaky against a limit of ${exit.maxFlaky}` });

  // Blocking questions: never a clean tick while one is open or accepted with no stated assumption. A caution, not a
  // blocker: whether to ship on an assumption is the person's call, but the verdict says what it rests on.
  if (blockingQs.length) {
    const bits: string[] = [];
    if (openBlockingQs.length) bits.push(`${plural(openBlockingQs.length, 'blocking question')} open (${idList(openBlockingQs)})`);
    if (noValueQs.length) bits.push(`${plural(noValueQs.length, 'blocking question')} accepted without a stated assumption (${idList(noValueQs)})`);
    reasons.push({
      ok: true, label: 'Blocking questions',
      evidence: bits.length ? `${bits.join('; ')}.` : `All ${plural(blockingQs.length, 'blocking question')} answered or accepted with a stated assumption.`,
      ...(bits.length ? { caution: bits.map((b) => b.replace(/ \(.*\)$/, '')).join('; '), nodeIds: [...openBlockingQs, ...noValueQs] } : {}),
    });
  }

  const anyResults = results.some((r) => r.testId && planned.has(r.testId));
  const ready = anyResults && reasons.every((r) => r.ok) && mustFailing.length === 0;
  // Caveats are said in the sentence even when every criterion is met.
  const caveatWords: string[] = [];
  if (notRunIds.length) caveatWords.push(`${plural(notRunIds.length, 'test')} not run`);
  if (untriaged.length) caveatWords.push(`${plural(untriaged.length, 'failed test')} with no defect logged`);
  if (mustUnconfirmed.length && ready) caveatWords.push(`${plural(mustUnconfirmed.length, 'must-have requirement')} passing only on unconfirmed questions`);
  if (noValueQs.length) caveatWords.push(`${plural(noValueQs.length, 'blocking question')} accepted without a stated assumption`);
  if (unconfirmedPassed.length) caveatWords.push(`${plural(unconfirmedPassed.length, 'pass', 'passes')} resting on a value still to be confirmed`);
  let sentence: string;
  if (!anyResults) sentence = referenceOnly.length
    ? 'Nothing has been executed against the system under test yet, so there is no evidence to judge readiness.'
    : 'Nothing has been executed yet, so there is no evidence to judge readiness.';
  else if (ready && evidence.mode === 'sample') sentence = `Reference run: every exit criterion would be met${caveatWords.length ? `, with ${joinWords(caveatWords)}` : ''}, but this is not your system.`;
  else if (ready) sentence = `Ready to ship: every exit criterion is met${caveatWords.length ? `, with ${joinWords(caveatWords)}` : ''}.`;
  else {
    if (!untriagedBreaks && untriaged.length) blockers.push({ score: 40 + untriaged.length, phrase: untriagedPhrase });
    const top = blockers.sort((a, b) => b.score - a.score).slice(0, 2).map((b) => b.phrase);
    sentence = evidence.mode === 'sample' ? `Reference run: not yet ready, because ${top.join(' and ')}.` : `Not yet: ${top.join(' and ')}.`;
  }

  // The shipped reference run demonstrates the dashboard; it never makes a project ready.
  const caveats: DashboardCaveat[] = [];
  if (evidence.sampleSetAside) caveats.push({ key: 'sample', text: `Results from your system have been recorded, so the shipped reference run of the sample (${plural(evidence.sampleSetAside, 'test')}) is set aside.` });
  if (referenceOnly.length) caveats.push({ key: 'reference', text: `${plural(referenceOnly.length, 'pass', 'passes')} ${referenceOnly.length === 1 ? 'comes' : 'come'} from the reference validator, not the system under test, so the verdict leaves ${referenceOnly.length === 1 ? 'it' : 'them'} out.`, nodeIds: referenceOnly });
  if (untriaged.length) caveats.push({ key: 'untriaged', text: `${untriagedPhrase}. Each counts against the defect limit for its priority until a defect is raised or it passes.`, nodeIds: untriaged });
  if (unconfirmedPassed.length) caveats.push({ key: 'unconfirmed', text: `${unconfirmedPassed.length} of ${plural(passedIds.length, 'passed test')} ${unconfirmedPassed.length === 1 ? 'rests' : 'rest'} on a value still marked "to be confirmed", so ${unconfirmedPassed.length === 1 ? 'that pass proves' : 'those passes prove'} less than ${unconfirmedPassed.length === 1 ? 'it looks' : 'they look'}.`, nodeIds: unconfirmedPassed });
  const unsettledReqs = reqs.filter((r) => unsettled.has(r.id) && (testsOfReq.get(r.id) ?? []).some((t) => PASSING.includes(st(t)!))).map((r) => r.id);
  if (unsettledReqs.length) caveats.push({ key: 'unsettled', text: `${plural(unsettledReqs.length, 'requirement')} ${unsettledReqs.length === 1 ? 'passes' : 'pass'} while a question behind ${unsettledReqs.length === 1 ? 'it' : 'them'} is open or a conflict is unsettled, so ${unsettledReqs.length === 1 ? 'it shows' : 'they show'} as passing, but unconfirmed.`, nodeIds: unsettledReqs });
  if (noValueQs.length) caveats.push({ key: 'no-value', text: `${plural(noValueQs.length, 'blocking question')} ${noValueQs.length === 1 ? 'was' : 'were'} accepted without a stated assumption, so nobody has said what the tests should assume.`, nodeIds: noValueQs });
  if (mustApart.length) caveats.push({ key: 'not-ours', text: `${plural(mustApart.length, 'must-have', 'must-haves')} ${mustApart.length === 1 ? 'is a stated assumption or an obligation' : 'are stated assumptions or obligations'} on other parties, which our tests cannot prove; ${mustApart.length === 1 ? 'it is' : 'they are'} left out of must-have coverage.`, nodeIds: mustApart });
  if (anyResults && notRunIds.length) caveats.push({ key: 'not-run', text: `${plural(notRunIds.length, 'test')} ${notRunIds.length === 1 ? 'has' : 'have'} not run.`, nodeIds: notRunIds });

  const testStatus: Record<string, ResultStatus> = {};
  for (const [id, p] of status) if (p) testStatus[id] = p.status;
  return {
    evidence: evidence.mode, ...(evidence.mode === 'sample' ? { notice: REFERENCE_RUN_NOTICE } : {}), testStatus,
    verdict: { ready: ready && evidence.mode !== 'sample', sentence, reasons },
    totals, burnup, byCapability, byRequirement, defects: defectTrend, flaky, blocked, orphans, runs, caveats,
  };
}
