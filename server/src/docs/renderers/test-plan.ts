import type { Graph } from '../graph.ts';
import type { DocBuilder } from '../builder.ts';
import type { GraphNode, TestData } from '../../../../shared/types.ts';
import { purpose, PRODUCED_BY } from './common.ts';
import { plural, sentence } from '../builder.ts';
import {
  hintLastTable, resultView, resultKeyText, automationOf, automationLabel, automationNeed, layerLabel, typeLabel, priorityLabel, PRIORITY_ORDER,
  unconfirmedByQuestion, questionStateText, idsShort,
  runFiguresText, flakyTestIds, evidenceMode,
} from './testing-common.ts';
import { REFERENCE_RUN_NOTICE } from '../../results/dashboard.ts';

/** Ids of the requirements a test verifies, or "None". */
function reqIds(g: Graph, t: GraphNode<TestData>): string {
  return g.out(t.id, 'verifies').map((n) => n.id).join(', ') || 'None';
}
function storyIds(g: Graph, t: GraphNode<TestData>): string {
  return g.out(t.id, 'tests').map((n) => n.id).join(', ') || 'None';
}

export function render(b: DocBuilder, g: Graph): void {
  const tests = g.kind<TestData>('test');
  purpose(b, `This test plan lists every test case for ${g.project.name}: what it verifies, how to run it, the data it needs, the expected result, whether it is automated and its latest result. The register gives one row per test case; the detail section gives the preconditions, test data, steps and expected outcome of each case.`);
  if (!tests.length) {
    b.missing('tests', 'No test cases have been written yet.', PRODUCED_BY.test);
    return;
  }
  const views = new Map(tests.map((t) => [t.id, resultView(g, t)] as const));

  // ---------- summary ----------
  b.h('summary', 1, 'Summary');
  const byPrio = (['critical', 'high', 'medium', 'low'] as const).map((p) => `${tests.filter((t) => t.data?.priority === p).length} ${p}`).join(', ');
  const uat = tests.filter((t) => t.data?.uat).length;
  const auto = (k: string) => tests.filter((t) => automationOf(g, t) === k).length;
  const needs = new Map<string, number>();
  for (const t of tests) if (!['complete', 'manual'].includes(automationOf(g, t))) { const n = automationNeed(g, t); needs.set(n, (needs.get(n) ?? 0) + 1); }
  const needText = [...needs].sort((a, c) => c[1] - a[1]).map(([n, k]) => `${k} need ${n}`).join(', ');
  b.p('summary', `The plan holds ${plural(tests.length, 'test case')} (${byPrio} priority); ${uat} also support user acceptance testing. ${auto('complete')} are automated and run now${needText ? `; ${[...needs.values()].reduce((a, c) => a + c, 0)} are scripted but cannot run yet (${needText})` : ''}; ${auto('manual')} are run by hand.`);

  const vs = [...views.values()];
  const ran = vs.filter((v) => v.status);
  const refOnly = vs.filter((v) => !v.status && v.reference);
  const ignored = vs.filter((v) => !v.status && v.scriptNotReady);
  if (!ran.length && !refOnly.length && !ignored.length) {
    b.p('results', `No test results are recorded yet, so every test case shows "Not run". ${PRODUCED_BY.results}`);
  } else {
    const count = (s: string) => vs.filter((v) => v.status === s).length;
    const verified = vs.filter((v) => v.verified).length;
    const refCount = (s: string) => refOnly.filter((v) => v.recorded === s).length;
    const figures = runFiguresText(g);
    const flaky = flakyTestIds(g);
    const flakyText = flaky.length ? ` ${plural(flaky.length, 'test')} ${flaky.length === 1 ? 'is' : 'are'} flaky (${idsShort(flaky, 6)}).` : '';
    const manualRef = tests.filter((t) => automationOf(g, t) === 'manual' && g.dashboard?.()?.testStatus?.[t.id]).length;
    if (evidenceMode(g) === 'sample') {
      b.p('results', `${figures} ${REFERENCE_RUN_NOTICE} Every test case therefore shows "Not run"; ${refOnly.length} show the reference result beside it (${refCount('passed') + refCount('flaky')} passed, ${refCount('failed') + refCount('blocked')} failed or blocked). ${manualRef ? ` The reference run also holds results for ${plural(manualRef, 'manual test case')}; they are counted in the figures above but not shown against the test case, because only a tester can run a manual test.` : ''}${flaky.length ? ` In the reference run, ${plural(flaky.length, 'test')} ${flaky.length === 1 ? 'is' : 'are'} flaky (${idsShort(flaky, 6)}).` : ''}`);
    } else {
      b.p('results', `${figures ? `${figures} ` : ''}Results from real runs: ${count('passed')} passed, ${count('failed')} failed, ${flaky.length} flaky and ${count('blocked')} blocked; ${tests.length - ran.length} test cases have not been run. ${verified} ${verified === 1 ? 'test case is' : 'test cases are'} verified (passed with the expected value confirmed).${flaky.length ? flakyText : ''}${refOnly.length ? ` ${refOnly.length} of the not-run cases have only a reference result (${refCount('passed')} passed, ${refCount('failed') + refCount('blocked')} failed or blocked); these are shown as "Not run (reference result: ...)" and do not count as runs.` : ''}${ignored.length ? ` ${ignored.length} script results were recorded for tests that are manual or whose script cannot run yet; they are not counted.` : ''}`);
    }
  }
  const key = resultKeyText(g, tests);
  if (key) b.callout('result-key', 'info', key);

  // ---------- expected results still to be confirmed ----------
  const { unconfirmed, settling, noQuestion } = unconfirmedByQuestion(g, tests);
  b.h('unconfirmed', 1, 'Expected results still to be confirmed');
  if (!unconfirmed.length) {
    b.p('unconfirmed-none', 'Every test case states its expected result in full; none still holds a value marked [to be confirmed].');
  } else {
    b.p('unconfirmed', `${unconfirmed.length} of ${plural(tests.length, 'test case')} still hold a value marked [to be confirmed] in their steps, data or expected result. ${settling.length ? `Answering the ${plural(settling.length, 'question')} below would settle ${unconfirmed.length - noQuestion.length} of them.` : ''}${noQuestion.length ? ` ${noQuestion.length} rest on no recorded question yet: the test lead raises one for each with the business owner.` : ''}`);
    if (settling.length) {
      b.table('settling', ['Question', 'Addressed to', 'Status', 'Test cases it would settle'], settling.map((s) => ({
        cells: [`${s.question.id}: ${s.question.data?.question ?? s.question.title}`, s.question.data?.addressedTo ?? 'To be confirmed', questionStateText(s.question), `${s.tests.length}: ${idsShort(s.tests.map((t) => t.id))}`],
      })));
      hintLastTable(b, { sheet: 'Questions to settle' });
    }
    if (noQuestion.length) b.callout('no-question', 'question', `To be confirmed by the test lead: ${noQuestion.length === 1 ? 'this test case holds' : 'these test cases hold'} a [to be confirmed] value but no question has been raised for ${noQuestion.length === 1 ? 'it' : 'them'} yet: ${idsShort(noQuestion.map((t) => t.id), 20)}.`);
  }

  // ---------- register ----------
  b.h('cases', 1, 'Test case register');
  b.p('cases-intro', 'One row per test case, highest priority first. The result column uses the qualifiers explained in the summary.');
  const sorted = tests.slice().sort((a, c) => PRIORITY_ORDER[a.data?.priority ?? 'low'] - PRIORITY_ORDER[c.data?.priority ?? 'low'] || a.id.localeCompare(c.id, 'en', { numeric: true }));
  b.table('cases', ['ID', 'Title', 'Requirement', 'Story', 'Priority', 'Type', 'Layer', 'Automation', 'Latest result'], sorted.map((t) => ({
    cells: [t.id, t.title, reqIds(g, t), storyIds(g, t), priorityLabel(t), typeLabel(t), layerLabel(t), automationLabel(g, t), views.get(t.id)!.label],
    tag: t.status === 'stale' ? 'NEEDS REVIEW' : undefined,
  })));
  hintLastTable(b, { wide: true, sheet: 'Test cases' });
  // the Excel sheet also carries what a tester needs to run each case; the pages keep these in the detail section
  const cases = b.blocks[b.blocks.length - 1];
  if (cases?.t === 'table') {
    cases.xlsxExtra = {
      columns: ['Preconditions', 'Test data', 'Expected result'],
      byId: Object.fromEntries(sorted.map((t) => [t.id, [(t.data?.preconditions ?? []).join('\n'), t.data?.testData ?? '', t.data?.expected ?? '']])),
    };
  }

  // ---------- detail ----------
  b.h('detail', 1, 'Test case detail');
  for (const t of tests) {
    const d = t.data;
    const tn = [t as GraphNode];
    const own = { assumption: t.assumption || undefined };
    b.h(`case:${t.id}`, 2, `${t.id} ${t.title}`);
    const reqs = g.out(t.id, 'verifies');
    const stories = g.out(t.id, 'tests');
    b.p(`case:${t.id}:about`, `${typeLabel(t)} ${layerLabel(t) === 'UI' || layerLabel(t) === 'API' ? layerLabel(t) : layerLabel(t).toLowerCase()} test, ${priorityLabel(t).toLowerCase()} priority. Verifies ${reqs.map((r) => r.id).join(', ') || 'no requirement yet'}${stories.length ? `; tests ${stories.map((s) => s.id).join(', ')}` : ''}. Automation: ${automationLabel(g, t)}. Latest result: ${views.get(t.id)!.label}.`, { refs: [...reqs, ...stories].map((n) => n.id), assumption: ([...reqs, ...stories].length > 0 && [...reqs, ...stories].every((n) => n.assumption)) || undefined });
    if (d?.preconditions?.length) {
      b.p(`case:${t.id}:pre-h`, 'Preconditions:', own);
      b.list(`case:${t.id}:pre`, d.preconditions.map((p) => ({ text: sentence(p), ...own })));
    } else b.p(`case:${t.id}:pre-none`, 'Preconditions: none stated.', own);
    b.p(`case:${t.id}:data`, `Test data: ${sentence(d?.testData || 'Not specified; to be confirmed by the test lead')}`, own);
    if (d?.steps?.length) {
      b.p(`case:${t.id}:steps-h`, 'Steps:', own);
      b.list(`case:${t.id}:steps`, d.steps.map((s) => ({ text: `${sentence(s.action)} Expected: ${sentence(s.expected || 'as described in the expected outcome')}`, ...own })), true);
    }
    b.p(`case:${t.id}:expected`, `Expected outcome: ${sentence(d?.expected || 'Not specified; to be confirmed by the test lead')}`, own);
    if (t.status === 'stale') b.callout(`case:${t.id}:stale`, 'risk', `${t.id} needs review before it is run${t.staleReason ? `: ${t.staleReason}` : ''}.`, [t.id]);
  }

  // ---------- one table of every step, for spreadsheet use ----------
  const stepRows = tests.flatMap((t) => (t.data?.steps ?? []).map((s, i) => ({ cells: [t.id, String(i + 1), s.action, s.expected] })));
  if (stepRows.length) {
    b.h('steps', 1, 'Appendix: every test step in one table');
    b.p('steps-intro', 'The same steps as in the detail section, one row per step, so the plan can be filtered and tracked in a spreadsheet.');
    b.table('steps', ['Test case', 'Step', 'Action', 'Expected result'], stepRows);
    hintLastTable(b, { sheet: 'Steps' });
  }
}
