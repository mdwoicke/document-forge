// Tests, their results, defects and exit readiness. Every figure is the Test progress screen's own (buildDashboard).
import type { AskTone } from '../../../../../shared/ask.ts';
import type { DefectData, GraphNode, ResultStatus, TestData, TestResult, TestRunSummary } from '../../../../../shared/types.ts';
import { resultEvidence } from '../../../results/dashboard.ts';
import { listDefects } from '../../../results/defects.ts';
import { EXIT_DEFAULTS, EXIT_LABELS } from '../../../results/exit-criteria.ts';
import { listRuns, runResults, testHistory } from '../../../results/store.ts';
import { requirementsOf } from '../../../docs/graph.ts';
import { asItem, bars, callout, clip, day, items, pct, plural, ring, screenRef, stats, table, tally, words } from '../../lib.ts';
import type { AskEnv, Dataset } from '../../types.ts';
import { RESULT_WORD, gist, grouped } from './items.ts';
import { byId, countOf, dataset, findIds, hasStatus, lineOf, limitOf, missingText, none, norm, pick, refsOf, rowsText, tallyText, testState, typeWord, type Snap } from './snap.ts';

export const RESULT_TONE: Record<string, AskTone> = { passed: 'green', failed: 'red', blocked: 'amber', skipped: 'neutral', flaky: 'amber', 'not-run': 'neutral' };
export const NO_RUNS = 'No test results have been recorded in this project yet.';
/** Runs that count as evidence, newest first: your own when there are any, otherwise the sample's reference runs. */
export function evidenceRuns(s: Snap, env: AskEnv): TestRunSummary[] {
  if (!s.runCount) return [];
  const mode = s.dash()?.evidence;
  return listRuns(env.ctx.db, s.pid).filter((r) => resultEvidence({ origin: r.origin, source: r.source }) === (mode === 'sample' ? 'sample' : 'real'));
}
export const runRate = (r: TestRunSummary) => (r.passed + r.failed ? pct(r.passed, r.passed + r.failed) : null);
export interface FailFact { n: GraphNode<TestData>; message: string; requirements: string[]; at?: string }
/** Tests whose latest counted result is a fail, with the message that went with it. */
export function failing(s: Snap, env: AskEnv): FailFact[] {
  if (!s.runCount) return [];
  const st = s.dash()?.testStatus ?? {}; const runs = evidenceRuns(s, env); const res = new Map<string, TestResult[]>();
  const of = (id: string) => { if (!res.has(id)) res.set(id, runResults(env.ctx.db, id)); return res.get(id)!; };
  return Object.keys(st).filter((id) => st[id] === 'failed').map((id) => s.g.get(id) as GraphNode<TestData> | undefined).filter((n): n is GraphNode<TestData> => !!n).sort(byId).map((n) => {
    let hit: TestResult | undefined;
    for (const r of runs) { hit = of(r.id).find((x) => x.testId === n.id && x.status === 'failed'); if (hit) break; }
    return { n, message: hit?.message ?? '', requirements: s.g.out(n.id, 'verifies').map((r) => r.id), ...(hit ? { at: hit.ranAt } : {}) };
  });
}
export const neverRun = (s: Snap) => s.g.kind<TestData>('test').filter((n) => testState(s, n.id) === 'not-run').sort(byId);
export const notice = (s: Snap) => (s.runCount ? s.dash()?.notice : undefined);
export const runRing = (r: TestRunSummary) => ring(`Results of ${clip(r.label, 60)}`, (['passed', 'failed', 'blocked', 'skipped'] as const).map((k) => ({ label: RESULT_WORD[k], value: r[k], tone: RESULT_TONE[k] })).filter((x) => x.value), { value: String(r.total), label: 'tests' });
export function trendBlock(runs: TestRunSummary[]) {
  const l = [...runs].reverse().slice(-30);
  return { type: 'line' as const, title: 'Pass rate over the runs', unit: '%', x: l.map((r) => day(r.ranAt)), series: [{ label: 'Pass rate', tone: 'green' as const, values: l.map(runRate) }] };
}
const failTable = (f: FailFact[], max: number) => table([{ key: 'id', label: 'Test', ids: true }, { key: 'title', label: 'What it checks' }, { key: 'msg', label: 'Why it failed' }, { key: 'req', label: 'Requirement', ids: true }], f.map((x) => ({ id: x.n.id, title: clip(x.n.title, 120), msg: clip(x.message, 220) || 'No message was recorded', req: x.requirements.slice(0, 4).join(', ') || null })), { title: 'Tests that fail', max });
export const failBlock = failTable;

export const TESTS: Dataset[] = [
  dataset({
    id: 'tests.summary', title: 'Tests at a glance',
    describe: 'The test cases as a whole: by type (positive, negative, boundary, non-functional), priority, layer, automation, user acceptance, and latest result. Pick it for "how many tests", "tests by priority". Reads no params. Use items.list with kind = test to list them.',
    available: (s) => s.g.kind('test').length > 0,
    run(s) {
      const all = s.g.kind<TestData>('test'); const types = grouped(s, all, 'type').map((x) => x.label); const pri = (['critical', 'high', 'medium', 'low'] as const).filter((x) => all.some((n) => n.data.priority === x)); const tones = { critical: 'red', high: 'amber', medium: 'teal', low: 'neutral' } as const;
      const by = (d: string) => tallyText(grouped(s, all, d));
      return {
        label: `Tests at a glance (${countOf(all.length, 'test')})`,
        text: [`${countOf(all.length, 'test')}. ${all.filter((n) => n.data.uat).length} are for user acceptance.`, `By type: ${by('type')}.`, `By priority: ${by('priority')}.`, `By layer: ${by('layer')}.`, `By automation: ${by('automation')}.`, s.runCount ? `By latest result: ${by('result')}.` : NO_RUNS, notice(s) ?? ''].filter(Boolean).join('\n'),
        visuals: pick({ typeByPriority: { type: 'stacked', title: 'Tests by type and priority', categories: types, series: pri.map((x) => ({ label: words(x), tone: tones[x], values: types.map((t) => all.filter((n) => typeWord(n.data.type) === t && n.data.priority === x).length) })) }, byLayer: bars('Tests by layer', grouped(s, all, 'layer')), byAutomation: bars('Tests by how far automation got', grouped(s, all, 'automation')), byResult: s.runCount > 0 && bars('Tests by latest result', grouped(s, all, 'result')) }),
        refs: [screenRef(s.key, 'tests', 'Tests')],
      };
    },
  }),
  dataset({
    id: 'tests.latestRun', title: 'Latest test run',
    describe: 'The newest test run (passed, failed, blocked, skipped), what failed in it, and the latest result of every test across all runs. Reads no params.',
    available: (s) => s.runCount > 0,
    run(s, _p, env) {
      const r = evidenceRuns(s, env)[0]; if (!r) return none('Latest test run', NO_RUNS);
      const t = s.dash()!.totals; const bad = runResults(env.ctx.db, r.id).filter((x) => x.status === 'failed' || x.status === 'blocked');
      return {
        label: `Latest test run (${clip(r.label, 60)}, ${day(r.ranAt)})`,
        text: [notice(s) ?? '', `The newest run is "${r.label}" on ${day(r.ranAt)}: ${r.total} tests, ${r.passed} passed, ${r.failed} failed, ${r.blocked} blocked, ${r.skipped} skipped${r.unmatched ? `. ${r.unmatched} results match no test case` : ''}.`, `Across all runs, by each test's latest result: ${t.planned} tests planned, ${t.executed} run, ${t.passed} passed, ${t.failed} failed, ${t.blocked} blocked, ${t.notRun} not run.`, bad.length ? rowsText(bad.map((x) => `${x.testId ?? 'No test case'} ${x.status}: ${clip(x.name, 110)} | ${clip(x.message, 200) || 'no message'}`), 30, 'results') : ''].filter(Boolean).join('\n'),
        visuals: pick({ notice: !!notice(s) && callout('amber', notice(s)!), run: runRing(r), numbers: stats([{ label: 'Passed', value: r.passed, tone: 'green' }, { label: 'Failed', value: r.failed, tone: r.failed ? 'red' : 'green' }, { label: 'Blocked', value: r.blocked, tone: r.blocked ? 'amber' : 'neutral' }, { label: 'Skipped', value: r.skipped }]) }),
        refs: [screenRef(s.key, 'progress', 'Test progress'), ...refsOf(bad.map((x) => s.g.get(x.testId ?? '')).filter((n): n is GraphNode => !!n))],
      };
    },
  }),
  dataset({
    id: 'tests.failing', title: 'Failing tests',
    describe: 'Tests whose latest result is a fail, with the failure message, date and the requirements they check. Pick it for "what is failing". Params: status = critical | high | medium | low to keep one priority; limit (default 30, max 60). For one named test use tests.forItems.',
    available: (s) => s.runCount > 0,
    run(s, p, env) {
      const st = norm(p.status); const f = failing(s, env).filter((x) => !['critical', 'high', 'medium', 'low'].includes(st) || x.n.data.priority === st); const max = limitOf(p, 30, 60);
      return {
        label: `Failing tests (${f.length})`, text: [notice(s) ?? '', f.length ? `${countOf(f.length, 'test')} ${f.length === 1 ? 'fails' : 'fail'} on the latest result.` : 'No test fails on its latest result.', rowsText(f.map((x) => `${x.n.id} [${x.n.data.priority}] ${clip(x.n.title, 120)} | ${clip(x.message, 260) || 'No message was recorded'}${x.at ? ` | ${day(x.at)}` : ''}${x.requirements.length ? ` | Checks ${x.requirements.join(', ')}` : ''}`), max, 'tests')].filter(Boolean).join('\n'),
        visuals: f.length ? pick({ notice: !!notice(s) && callout('amber', notice(s)!), list: failTable(f, Math.min(max, 25)) }) : {}, refs: refsOf(f.map((x) => x.n)),
      };
    },
  }),
  dataset({
    id: 'tests.trend', title: 'Pass rate over time',
    describe: 'Every counted test run in date order with its pass rate (passed out of passed plus failed). Pick it for "is testing getting better". Reads no params.',
    available: (s) => s.runCount > 0,
    run(s, _p, env) {
      const runs = evidenceRuns(s, env); if (!runs.length) return none('Pass rate over time', NO_RUNS); const old = [...runs].reverse();
      return {
        label: `Pass rate over time (${plural(runs.length, 'run')})`, text: [notice(s) ?? '', `${plural(runs.length, 'run')}, oldest first. The pass rate counts only tests that passed or failed.`, ...old.slice(-40).map((r) => `${day(r.ranAt)} ${clip(r.label, 60)}: ${runRate(r) ?? 'no'}${runRate(r) === null ? ' tests finished' : '%'} (${r.passed} passed, ${r.failed} failed, ${r.blocked} blocked, ${r.skipped} skipped)`)].filter(Boolean).join('\n'),
        visuals: pick({ notice: !!notice(s) && callout('amber', notice(s)!), rate: trendBlock(runs), counts: { type: 'stacked', title: 'Results in each run', categories: old.slice(-15).map((r) => day(r.ranAt)), series: (['passed', 'failed', 'blocked', 'skipped'] as const).map((k) => ({ label: RESULT_WORD[k], tone: RESULT_TONE[k], values: old.slice(-15).map((r) => r[k]) })) } }),
        refs: [screenRef(s.key, 'progress', 'Test progress')],
      };
    },
  }),
  dataset({
    id: 'tests.unsteady', title: 'Flaky, blocked and never-run tests',
    describe: 'Tests that switch between pass and fail (flaky), tests that are blocked and why, and tests never run. Params: status = flaky | blocked | not-run (default all); limit (default 30, max 60).',
    available: (s) => s.runCount > 0,
    run(s, p) {
      const d = s.dash()!; const st = norm(p.status); const on = (k: string) => !st || st.includes(k) || !/flaky|blocked|run/.test(st); const never = neverRun(s); const max = limitOf(p, 30, 60); const get = (id: string) => s.g.get(id)!;
      return {
        label: `Flaky, blocked and never-run tests (${d.flaky.length}, ${d.blocked.length} and ${never.length})`,
        text: [notice(s) ?? '', on('flaky') ? `${d.flaky.length} tests are flaky.${d.flaky.map((x) => `\n${x.testId} ${clip(x.title, 110)}: last results ${x.lastStatuses.join(', ')}`).slice(0, max).join('')}` : '', on('blocked') ? `${d.blocked.length} tests are blocked.${d.blocked.map((x) => `\n${x.testId} ${clip(x.title, 110)}: ${clip(x.reason, 160)}`).slice(0, max).join('')}` : '', on('run') ? `${never.length} of ${s.g.kind('test').length} tests have never been run.\n${rowsText(never.map((n) => lineOf(n, gist(s, n))), max, 'tests')}` : ''].filter(Boolean).join('\n'),
        visuals: pick({ numbers: stats([{ label: 'Flaky', value: d.flaky.length, tone: d.flaky.length ? 'amber' : 'green' }, { label: 'Blocked', value: d.blocked.length, tone: d.blocked.length ? 'amber' : 'green' }, { label: 'Never run', value: never.length, tone: never.length ? 'amber' : 'green' }]), flaky: d.flaky.length > 0 && items(d.flaky.filter((x) => get(x.testId)).map((x) => asItem(get(x.testId), `Last results: ${x.lastStatuses.join(', ')}`)), { title: 'Flaky tests', max: 12 }), blocked: d.blocked.length > 0 && items(d.blocked.filter((x) => get(x.testId)).map((x) => asItem(get(x.testId), clip(x.reason, 120))), { title: 'Blocked tests', max: 12 }), neverRun: never.length > 0 && items(never.map((n) => asItem(n, `${words(n.data.priority)} priority`)), { title: 'Tests never run', max: 12 }) }),
        refs: refsOf([...d.flaky.map((x) => get(x.testId)), ...never].filter(Boolean)),
      };
    },
  }),
  dataset({
    id: 'tests.readiness', title: 'Ready to exit testing',
    describe: 'Whether the project meets its exit criteria for testing, each criterion with the figure behind it, the limits set for the project, and cautions on the evidence. Pick it for "are we ready", "can we sign off testing". Reads no params.',
    available: (s) => s.g.kind('test').length > 0,
    run(s, _p, env) {
      const c = { ...EXIT_DEFAULTS, ...(env.project.settings.exitCriteria ?? {}) }; const limits = `Limits for this project: ${(Object.keys(EXIT_LABELS) as (keyof typeof EXIT_LABELS)[]).map((k) => `${EXIT_LABELS[k]}: ${typeof c[k] === 'boolean' ? (c[k] ? 'yes' : 'no') : c[k]}`).join('; ')}.`;
      if (!s.runCount) return { label: 'Ready to exit testing (no results yet)', text: `Not ready: ${NO_RUNS.toLowerCase()} None of the ${s.g.kind('test').length} tests has been run, so the exit criteria cannot be met.\n${limits}`, empty: true, refs: [screenRef(s.key, 'progress', 'Test progress')] };
      const d = s.dash()!; const v = d.verdict; const sample = d.evidence === 'sample'; const met = v.reasons.filter((r) => r.ok).length;
      return {
        label: `Ready to exit testing (${met} of ${v.reasons.length} criteria met)`,
        text: [d.notice ? `${d.notice} So this says nothing about whether your own system is ready.` : '', v.sentence, ...v.reasons.map((r) => `${r.ok ? 'Met' : 'Not met'}: ${r.label}. ${r.evidence}${r.caution ? ` Caution: ${r.caution}` : ''}${!r.ok && r.nodeIds?.length ? ` (${r.nodeIds.slice(0, 12).join(', ')}${r.nodeIds.length > 12 ? ` and ${r.nodeIds.length - 12} more` : ''})` : ''}`), ...(d.caveats ?? []).map((x) => `Note: ${x.text}`), limits].filter(Boolean).join('\n'),
        visuals: pick({ notice: !!d.notice && callout('amber', d.notice), verdict: callout(v.ready && !sample ? 'green' : 'amber', v.sentence), criteria: table([{ key: 'what', label: 'Criterion' }, { key: 'met', label: 'Met' }, { key: 'why', label: 'Figure behind it' }], v.reasons.map((r) => ({ what: r.label, met: r.ok ? (r.caution ? 'Yes, with a caution' : 'Yes') : 'No', why: clip([r.evidence, r.caution].filter(Boolean).join(' '), 260) })), { title: 'Exit criteria' }) }),
        refs: [screenRef(s.key, 'progress', 'Test progress'), ...refsOf(v.reasons.filter((r) => !r.ok).flatMap((r) => r.nodeIds ?? []).map((id) => s.g.get(id)).filter((n): n is GraphNode => !!n), 15)],
      };
    },
  }),
  dataset({
    id: 'tests.forItems', title: 'Tests of an item, and a test in depth',
    describe: 'For a requirement, story or component id: the tests that cover it, with latest results. For a test id: its past results with messages, so it answers "why did TC-0104 fail". Pick it for "which tests cover REQ-012". Params: ids (up to 5); limit (tests per item, default 30, max 60).',
    available: (s) => s.g.kind('test').length > 0,
    run(s, p, env) {
      if (!p.ids?.length) return none('Tests of an item', 'No item id was given.');
      const { found, missing } = findIds(s, p.ids); if (!found.length) return none('Tests of an item', missingText(missing)); const max = limitOf(p, 30, 60);
      const testsOf = (n: GraphNode) => { const direct = [...s.g.in(n.id, 'tests'), ...s.g.in(n.id, 'verifies')]; const via = direct.length || n.kind === 'requirement' ? [] : requirementsOf(s.g, n.id).flatMap((r) => s.g.in(r.id, 'verifies')); return { list: [...new Set([...direct, ...via])].filter((x) => x.kind === 'test').sort(byId) as GraphNode<TestData>[], via: via.length > 0 }; };
      const shown = found.slice(0, 5); const cover = shown.filter((n) => n.kind !== 'test').map((n) => ({ n, ...testsOf(n) }));
      const past = shown.filter((n) => n.kind === 'test').map((n) => ({ n, h: s.runCount ? testHistory(env.ctx.db, s.pid, n.id) : [] }));
      const res = (st: ResultStatus) => RESULT_WORD[st] ?? st;
      return {
        label: `Tests for ${shown.map((n) => n.id).join(', ')}`,
        text: [missingText(missing), notice(s) ?? '', ...cover.map((c) => `${lineOf(c.n)}\n${c.list.length ? `${plural(c.list.length, 'test')} ${c.via ? 'check the requirements behind it' : 'cover it'}. Latest results: ${tallyText(grouped(s, c.list, 'result'))}.\n${rowsText(c.list.map((t) => `  ${t.id} ${clip(t.title, 120)} | ${gist(s, t)}`), max, 'tests')}` : 'No test covers it.'}`),
          ...past.map(({ n, h }) => `${lineOf(n, gist(s, n))}\nExpected: ${clip((n.data as TestData).expected, 260)}\nChecks: ${s.g.out(n.id, 'verifies').map((r) => `${r.id} ${clip(r.title, 80)}`).join('; ') || 'no requirement'}\n${h.length ? `Results, newest first:\n${h.slice(0, 12).map((r) => `  ${day(r.ranAt)} ${clip(r.runLabel, 50)}: ${res(r.status)}${r.message ? `, ${clip(r.message, 260)}` : ''}`).join('\n')}` : 'It has never been run.'}`)].filter(Boolean).join('\n'),
        visuals: Object.fromEntries([...cover.filter((c) => c.list.length).map((c, i) => [i ? `tests${i + 1}` : 'tests', items(c.list.map((t) => ({ ...asItem(t, `${words(t.data.priority)} priority, ${t.data.type}`), status: RESULT_WORD[testState(s, t.id)], tone: RESULT_TONE[testState(s, t.id)] })), { title: `Tests for ${c.n.id}`, max: 20 })] as const), ...past.filter((x) => x.h.length).map((x, i) => [i ? `history${i + 1}` : 'history', table([{ key: 'at', label: 'Date' }, { key: 'run', label: 'Run' }, { key: 'res', label: 'Result' }, { key: 'msg', label: 'Message' }], x.h.map((r) => ({ at: day(r.ranAt), run: clip(r.runLabel, 60), res: res(r.status), msg: clip(r.message, 220) || null })), { title: `Results of ${x.n.id}`, max: 15 })] as const)]),
        refs: refsOf([...shown, ...cover.flatMap((c) => c.list)]),
      };
    },
  }),
  dataset({
    id: 'defects.list', title: 'Defects',
    describe: 'Defects raised from failing tests: severity, state, test, dates. Pick it for "how many defects are open, by severity". Params: status = open | fixed | closed, or a severity (critical, high, medium, low); limit (default 30, max 60).',
    available: (s) => s.g.kind('defect').length > 0,
    run(s, p, env) {
      const all = listDefects(env.ctx, s.pid); if (!all.length) return none('Defects', 'No defect has been raised in this project.'); const max = limitOf(p, 30, 60); const sev = ['critical', 'high', 'medium', 'low'] as const; const states = ['open', 'fixed', 'closed'] as const;
      const list = all.filter((n) => !p.status || hasStatus(s, n, p.status)).sort((a, b) => sev.indexOf(a.data.severity) - sev.indexOf(b.data.severity) || byId(a, b)); const open = all.filter((n) => n.data.state === 'open');
      const word: Record<DefectData['state'], AskTone> = { open: 'red', fixed: 'amber', closed: 'green' };
      return {
        label: `Defects (${list.length} of ${all.length})`, text: [`${plural(all.length, 'defect')}: ${tallyText(tally(all, (n) => words(n.data.state)))}. Open by severity: ${open.length ? tallyText(grouped(s, open, 'severity')) : 'none open'}.`, rowsText(list.map((n) => `${n.id} [${n.data.severity}, ${n.data.state}] ${clip(n.title, 140)} | Opened ${day(n.data.openedAt)}${n.data.closedAt ? `, closed ${day(n.data.closedAt)}` : ''}${n.testId ? ` | Found by ${n.testId}` : ''}`), max, 'defects')].join('\n'),
        visuals: pick({ bySeverity: { type: 'stacked', title: 'Defects by severity', categories: sev.map(words), series: states.map((x) => ({ label: words(x), tone: word[x], values: sev.map((v) => all.filter((n) => n.data.severity === v && n.data.state === x).length) })) }, list: list.length > 0 && items(list.map((n) => ({ ...asItem(n, `${words(n.data.severity)} severity${n.testId ? `, found by ${n.testId}` : ''}`), status: words(n.data.state), tone: word[n.data.state] })), { max: 20 }) }),
        refs: refsOf(list),
      };
    },
  }),
];
