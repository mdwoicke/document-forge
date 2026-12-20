import type { Graph } from '../graph.ts';
import type { DocBuilder } from '../builder.ts';
import type {
  GraphNode, TestData, RequirementData, InterfaceData, DataElementData, ComponentData, FlowData, CapabilityData, QuestionData, RiskData,
} from '../../../../shared/types.ts';
import { purpose, PRODUCED_BY, testsOf } from './common.ts';
import { plural, listText, sentence } from '../builder.ts';
import { capabilityOf } from '../graph.ts';
import { questionState } from '../signals.ts';
import {
  hintLastTable, automationOf, automationLabel, automationNeed, AUTOMATION_LABEL, type AutomationKey, LAYER_LABEL, TYPE_LABEL, people, findPerson, personLabel, roleText, type Person,
  peopleLanes, personForLane, testSystems, interfacesByKind, INTERFACE_KIND_LABEL, type InterfaceKind, unconfirmedByQuestion, questionStateText,
  idsShort, resultView, isStatedAssumption, sortById, isNotTestable, evidenceMode, runFiguresText,
} from './testing-common.ts';
import { REFERENCE_RUN_NOTICE } from '../../results/dashboard.ts';
import { requirementGroup } from '../../graph/unsettled.ts';

const PERF = /\b(?:within|per (?:hour|minute|second|day)|an hour|a minute|volumes?|throughput|response time|availab\w*|capacity|concurrent|peak|load time|\d[\d,]*\s*(?:records|events|files|transactions|rows|mb|gb)|\d+(?:\.\d+)?\s*%)\b/i;
const SECURITY = /\b(?:encrypt\w*|tls|ssl|oauth|pgp|sftp|key-based|access control|authori[sz]\w*|authenti\w*|password|credentials?(?![\s-]+(?:expir\w*|renewal|renew\w*))|privacy|personal data|pii|mask\w*|least privilege|secure\w*|certificate|role-based)\b/i;
const OPERATIONAL = /\b(?:alert\w*|monitor\w*|restart\w*|retr(?:y|ies)|recover\w*|backup|archiv\w*|retention|retain\w*|purg\w*|audit\w*|log(?:s|ged|ging)?|on-call|runbook|dashboard|failover|resend|reprocess\w*)\b/i;

const reqText = (r: GraphNode<RequirementData>) => r.data?.statement ?? r.title;
const testText = (t: GraphNode<TestData>) => `${t.title} ${t.data?.expected ?? ''}`;

/** A person chosen for a testing role: matched directly by role or stated responsibility, or only proposed from a related title. */
interface Choice { p?: Person; proposed: boolean }
function choose(team: Person[], direct: RegExp, related: RegExp[] = []): Choice {
  const internal = team.filter((x) => !x.external);
  const d = internal.find((x) => direct.test(`${x.role}${x.organisation ? `, ${x.organisation}` : ''}`) || direct.test(x.remit ?? ''));
  if (d) return { p: d, proposed: false };
  const r = findPerson(internal, related);
  return { p: r, proposed: !!r };
}
function lbl(c: Choice): string {
  return c.p ? `${personLabel(c.p)}${c.proposed ? ' (proposed; to be confirmed by the project manager)' : ''}` : '';
}
function owner(c: Choice, fallback: string): string {
  return c.p ? lbl(c) : `${fallback} (to be confirmed by the project manager)`;
}

export function render(b: DocBuilder, g: Graph): void {
  const tests = g.kind<TestData>('test');
  const reqs = g.kind<RequirementData>('requirement');
  const ifs = g.kind<InterfaceData>('interface');
  const flows = g.kind<FlowData>('flow').filter((f) => f.data?.state !== 'current');
  const caps = g.kind<CapabilityData>('capability');
  const team = people(g);
  purpose(b, `This strategy sets out how ${g.project.name} will be tested: the test levels and who owns each, how each kind of interface is tested, the tools and how much is automated, the environments and test data, how defects are handled, the criteria for starting and finishing testing, and the risks to testing.`);

  // ---------- scope ----------
  b.h('scope', 1, 'Scope');
  if (!reqs.length) b.missing('scope', 'No requirements have been extracted yet, so the test scope cannot be stated.', PRODUCED_BY.requirement);
  else {
    const inScope = reqs.filter((r) => r.data?.priority !== 'wont');
    // The dashboard's must-have coverage rule: stated assumptions and obligations on other parties are left out.
    const mustAll = inScope.filter((r) => r.data?.priority === 'must');
    const musts = mustAll.filter((r) => !requirementGroup(r));
    const mustApart = mustAll.length - musts.length;
    const covered = inScope.filter((r) => testsOf(g, r.id).length);
    const leafCaps = caps.filter((c) => !g.out(c.id, 'parent').some((x) => x.kind === 'capability'))
      .sort((a, c) => (a.data?.number ?? '').localeCompare(c.data?.number ?? '', 'en', { numeric: true }));
    const parts = [leafCaps.length ? plural(leafCaps.length, 'capability', 'capabilities') : '', ifs.length ? plural(ifs.length, 'interface') : '', flows.length ? plural(flows.length, 'business process flow') : ''].filter(Boolean);
    b.p('scope', `Testing covers ${plural(inScope.length, 'requirement')} in scope (${musts.length} must-have${mustApart ? `, plus ${plural(mustApart, 'stated assumption or obligation on another party', 'stated assumptions and obligations on other parties')} that tests cannot prove` : ''})${parts.length ? `, across ${listText(parts)}` : ''}. ${covered.length} of them have at least one test case today. Every must-have requirement needs at least one positive and one negative test.`);
    if (leafCaps.length) b.list('scope-caps', leafCaps.map((c) => ({ text: `${c.data?.number ? `${c.data.number} ` : ''}${c.title}`, nodes: [c as GraphNode] })));
    const wont = sortById(reqs.filter((r) => r.data?.priority === 'wont'));
    if (wont.length) b.p('scope-out', `Out of scope and not tested: ${wont.map((r) => `${reqText(r).replace(/\.$/, '')} (${r.id})`).join('; ')}.`, { refs: wont.map((r) => r.id) });
  }

  if (!tests.length) {
    b.h('tests', 1, 'Test levels');
    b.missing('tests', 'No test cases have been written yet, so test levels, automation and exit criteria cannot be stated in numbers.', PRODUCED_BY.test);
  }

  // ---------- test levels ----------
  const codeSystems = [...new Set(g.kind<ComponentData>('component')
    .filter((c) => ['code', 'stored-procedure', 'configuration', 'data', 'report'].includes(c.data?.type) && c.data?.changeType !== 'retired' && c.data?.changeType !== 'reused')
    .map((c) => c.data?.system).filter(Boolean))] as string[];
  const codeComps = g.kind<ComponentData>('component').filter((c) => ['code', 'stored-procedure', 'configuration'].includes(c.data?.type) && (c.data?.changeType === 'new' || c.data?.changeType === 'changed'));
  const nfr = reqs.filter((r) => r.data?.priority !== 'wont' && ['non-functional', 'constraint'].includes(r.data?.type));
  const perfReqs = nfr.filter((r) => PERF.test(reqText(r)) && !SECURITY.test(reqText(r)));
  const secReqs = reqs.filter((r) => r.data?.priority !== 'wont' && SECURITY.test(reqText(r)));
  const opsReqs = reqs.filter((r) => r.data?.priority !== 'wont' && ['non-functional', 'error-handling', 'functional'].includes(r.data?.type) && OPERATIONAL.test(reqText(r)));
  const nfTests = tests.filter((t) => t.data?.type === 'non-functional');
  const testsFor = (rs: GraphNode<RequirementData>[]) => new Set(rs.flatMap((r) => testsOf(g, r.id).map((t) => t.id)));
  const perfTests = testsFor(perfReqs); const secTests = testsFor(secReqs); const opsTests = testsFor(opsReqs);
  for (const t of nfTests) { const x = testText(t); if (SECURITY.test(x)) secTests.add(t.id); else if (OPERATIONAL.test(x)) opsTests.add(t.id); else perfTests.add(t.id); }
  const autoCount = (k: AutomationKey) => tests.filter((t) => automationOf(g, t) === k).length;
  const runnable = autoCount('complete');
  const uat = tests.filter((t) => t.data?.uat);
  const fileData = tests.filter((t) => t.data?.layer === 'file' || t.data?.layer === 'data');
  const kindSum = interfacesByKind(g).reduce((a, k) => a + new Set(k.ifs.flatMap((i) => g.in<RequirementData>(i.id, 'derives').filter((r) => r.kind === 'requirement').flatMap((r) => testsOf(g, r.id).map((t) => t.id)))).size, 0);
  const ifTests = new Set(ifs.flatMap((i) => g.in<RequirementData>(i.id, 'derives').filter((r) => r.kind === 'requirement').flatMap((r) => testsOf(g, r.id).map((t) => t.id))));
  const flowTests = new Set(flows.flatMap((f) => g.in<RequirementData>(f.id, 'derives').flatMap((r) => testsOf(g, r.id).filter((t) => t.data?.uat || t.data?.layer === 'manual').map((t) => t.id))));
  const lanes = peopleLanes(g);
  const businessTesters = [...new Set(lanes.map((l) => personForLane(team.filter((p) => !p.external), l.lane)).filter((p): p is Person => !!p))];

  const devC = choose(team, /technical lead|tech lead|lead developer|development lead|development manager/i, [/developer|engineer/i, /integration lead/i, /architect/i]);
  const qaC = choose(team, /quality assurance|\bqa\b|test lead|test manager/i, [/tester/i]);
  const bizC = choose(team, /business owner|signs? off (?:the )?(?:business requirements|user acceptance|uat)/i, [/operations manager/i, /director/i, /product owner/i, /sponsor/i]);
  const secC = choose(team, /security/i);
  const opsC = choose(team, /support lead|service manager|operations lead|infrastructure|environments?/i, [/it director|technical lead/i]);
  const archC = choose(team, /architect/i, [/technical lead|it director/i]);
  const dev = devC.p; const qa = qaC.p; const bizOwner = bizC.p; const sec = secC.p; const ops = opsC.p; const arch = archC.p;
  const e = g.settings.exitCriteria;
  const critText = e.maxOpenCritical === 0 ? 'no open critical defects' : `no more than ${e.maxOpenCritical} open critical defects`;
  const highText = e.maxOpenHigh === 0 ? 'no open high-severity defects' : `no more than ${e.maxOpenHigh} open high-severity defects`;

  if (tests.length) {
    b.h('levels', 1, 'Test levels');
    b.p('levels-intro', 'Each level builds on the one before it. The test cases in the test plan cover the levels from component integration upwards; unit tests live with the code.');
    const sysList = codeSystems.length ? listText(codeSystems) : 'the components being built';
    const levels: { name: string; covers: string; who: string; entry: string; exit: string }[] = [
      { name: 'Unit', covers: `Developers test each new or changed code component of ${sysList}${codeComps.length ? ` (${plural(codeComps.length, 'component')})` : ''} in isolation. Not listed in the test plan.`,
        who: owner(devC, 'Development lead'), entry: 'Code complete for the story; builds cleanly.', exit: 'Unit tests pass in the CI build; code reviewed.' },
      { name: 'Component and integration', covers: `${plural(fileData.length, 'file and data test')} check the validation, transformation and load rules of each component against synthetic input${runnable ? `; ${runnable} of them run automatically` : ''}.`,
        who: owner(qa ? qaC : devC, 'Test lead'), entry: 'Unit tests pass; the build is deployed to the development or test environment.', exit: 'All component tests for the stories in the sprint pass or have a logged defect.' },
      { name: 'System integration', covers: `${plural(ifs.length, 'interface')} connected end to end${ifs.length ? ` (${listText(sortById(ifs).map((i) => i.id))})` : ''}; ${plural(ifTests.size, 'test case')} check the messages, files and responses that cross them (the same test cases as the approach by interface type below${kindSum !== ifTests.size ? `, where ${kindSum - ifTests.size} that cross two interface types are counted under each` : ''}).`,
        who: owner(qaC, 'Test lead'), entry: 'Component tests pass; every system in the test environment is connected and reachable; interface test data loaded.', exit: `At least ${e.minExecutedPct}% of system integration tests executed and ${e.minPassPct}% passed; ${critText}.` },
      { name: 'End to end', covers: `${flows.length ? `${plural(flows.length, 'business process flow')} (${listText(flows.map((f) => f.title.replace(/\s*\((?:future|current) state\)\s*$/i, '')))}) run from start to finish` : 'Each business process runs from start to finish'}${flowTests.size ? `; ${plural(flowTests.size, 'test case')} trace to these flows` : ''}.`,
        who: owner(qaC, 'Test lead'), entry: 'System integration exit criteria met.', exit: 'Every flow has run end to end at least once with its expected business outcome.' },
      { name: 'Regression', covers: runnable ? `The ${plural(runnable, 'automated test case')} ${runnable === 1 ? 'is' : 'are'} re-run on every build and before each release, plus a manual selection of critical cases where no script exists yet.` : 'No test case runs automatically yet, so regression is a manual selection of critical cases until the scripted tests get the inputs they need; each scripted test joins the regression run as soon as it can run.',
        who: owner(qaC, 'Test lead'), entry: 'A new build is deployed to a test environment.', exit: 'No automated test that passed on the previous build fails without a logged defect.' },
      { name: 'User acceptance', covers: `Business users confirm the business outcomes${businessTesters.length ? ` (${listText(businessTesters.map((p) => roleText(p)))})` : ''}; ${plural(uat.length, 'test case')} support the UAT scenarios in the UAT plan.`,
        who: owner(bizC, 'Business owner'), entry: 'System integration and end-to-end exit criteria met; UAT environment and data ready; testers briefed.', exit: 'Every UAT scenario accepted, or its failure accepted with a recorded decision, and signed off by the business owner.' },
      { name: 'Performance', covers: perfReqs.length ? `${plural(perfReqs.length, 'requirement')} set timing, volume or availability targets (${idsShort(sortById(perfReqs).map((r) => r.id), 6)}); ${plural(perfTests.size, 'test case')} check them at the stated volumes.` : 'No timing, volume or availability targets are stated. To be confirmed by the business owner whether performance testing is needed.',
        who: owner(arch ? archC : qaC, 'Solution architect'), entry: 'A production-sized environment and volume data are available.', exit: 'Every stated target is met at the stated volume, or the gap is accepted by the business owner.' },
      { name: 'Security', covers: secReqs.length ? `${plural(secReqs.length, 'requirement')} cover transport security, access control and personal data (${idsShort(sortById(secReqs).map((r) => r.id), 6)}); ${plural(secTests.size, 'test case')} check them.` : 'No security requirements are stated. To be confirmed by the security officer.',
        who: owner(secC, 'Information security officer'), entry: 'Security configuration (keys, certificates, accounts) is in place in the test environment.', exit: 'Every security test passes; no open critical or high security finding.' },
      { name: 'Operational', covers: opsReqs.length ? `${plural(opsReqs.length, 'requirement')} cover alerts, restarts, retries, retention and audit (${idsShort(sortById(opsReqs).map((r) => r.id), 6)}); ${plural(opsTests.size, 'test case')} check them, alongside a walk-through of the runbook.` : 'Alerting, restart and support procedures are walked through with the support team.',
        who: owner(opsC, 'Support lead'), entry: 'Runbook drafted; monitoring and alerts configured in the test environment.', exit: 'Support team has run each runbook procedure once; alerts reach the named recipients.' },
    ];
    b.table('levels', ['Level', 'What it covers in this project', 'Owner', 'Entry criteria', 'Exit criteria'], levels.map((l) => ({ cells: [l.name, l.covers, l.who, l.entry, l.exit], assumption: /to be confirmed by/i.test(`${l.covers} ${l.who}`) || undefined })));
    hintLastTable(b, { wide: true, sheet: 'Test levels', amber: 'the owner or scope is not stated in the source documents and is to be confirmed, as the row says', amberMark: 'to be confirmed' });

    // ---------- approach by interface type ----------
    b.h('interfaces', 1, 'Approach by interface type');
    const kinds = interfacesByKind(g);
    if (!kinds.length) b.p('interfaces-none', 'No interfaces have been designed yet, so tests are grouped by layer only.');
    else {
      const how: Record<InterfaceKind, (x: GraphNode<InterfaceData>[]) => string> = {
        file: (x) => `Synthetic files built from the agreed layout are delivered by ${listText([...new Set(x.map((i) => (i.data?.protocol ?? '').split(/[;,(]/)[0].trim()).filter((p) => p && !/to be confirmed/i.test(p)))]) || 'the agreed transfer method'}; the accepted records, rejects and acknowledgements are checked against the expected counts.`,
        api: () => 'Requests or events are sent to, or received from, a test endpoint; status codes, payload fields, sequencing and retries are checked, including the error responses.',
        database: () => 'Test rows are written to the source database (or its change log) in the test environment; what the system reads, and when, is checked against them.',
        report: () => 'The report or extract is produced from a known data set and compared with the expected rows and counts.',
        alert: () => 'The trigger condition is forced in the test environment; the recipient, timing and content of the alert are checked.',
        queue: () => 'Error cases are forced; the work item that reaches the queue is checked for content and routing.',
        other: () => 'Tested by the method agreed with the interface owner. To be confirmed by the integration lead.',
      };
      b.table('interfaces', ['Interface type', 'Interfaces', 'How it is tested', 'Test cases'], kinds.map(({ kind, ifs: xs }) => {
        const ts = new Set(xs.flatMap((i) => g.in<RequirementData>(i.id, 'derives').filter((r) => r.kind === 'requirement').flatMap((r) => testsOf(g, r.id).map((t) => t.id))));
        return { cells: [INTERFACE_KIND_LABEL[kind], xs.map((i) => `${i.id} ${i.title}`).join('; '), how[kind](xs), String(ts.size)], refs: xs.map((i) => i.id), assumption: kind === 'other' || undefined };
      }));
      hintLastTable(b, { sheet: 'By interface type', amber: 'interfaces of no recognised type; how they are tested is to be confirmed by the test lead', amberMark: 'type to be confirmed' });
    }
    const LAYER_WHAT: Record<TestData['layer'], string> = {
      file: 'Run through the generated file test project: a synthetic input is built, processed and the outputs checked.',
      data: 'Stored data and counts are checked with queries after processing.',
      api: 'A service endpoint is called directly and its response checked.',
      ui: 'Screens are driven through a browser.',
      manual: 'A tester follows written steps and records the result.',
    };
    b.p('layers-intro', 'Test cases by layer (the way each case is executed):');
    b.table('layers', ['Layer', 'Test cases', 'How it is executed'], (['file', 'data', 'api', 'ui', 'manual'] as const).map((k) => ({ cells: [LAYER_LABEL[k], String(tests.filter((t) => t.data?.layer === k).length), LAYER_WHAT[k]] })).filter((r) => r.cells[1] !== '0'));
    hintLastTable(b, { sheet: 'By layer' });

    b.h('types', 1, 'Test types');
    const TYPE_WHAT: Record<TestData['type'], string> = {
      positive: 'Valid input produces the expected outcome.', negative: 'Invalid input is rejected with the right reason.',
      boundary: 'Values at the edges of each rule behave correctly.', 'non-functional': 'Performance, security and operability targets are met.',
    };
    b.table('types', ['Type', 'Test cases', 'Purpose'], (['positive', 'negative', 'boundary', 'non-functional'] as const).map((k) => ({ cells: [TYPE_LABEL[k], String(tests.filter((t) => t.data?.type === k).length), TYPE_WHAT[k]] })));
    hintLastTable(b, { sheet: 'Test types' });

    // ---------- tools and automation ----------
    b.h('automation', 1, 'Tools and automation');
    const featureCaps = new Set(tests.map((t) => { const r = g.out<RequirementData>(t.id, 'verifies')[0]; return r ? capabilityOf(g, r)?.id ?? '_none' : '_none'; }));
    b.p('automation', `Document Forge generates an automation project for the test cases. Playwright runs the scripted tests in three projects (file, API and UI); Cucumber runs the same cases as business-readable scenarios, one feature file per capability (${featureCaps.size} feature files). File and data tests run first against a reference validator that applies the agreed layout and rules, then against the delivered system once its adapter is connected; results from the reference validator are labelled as reference runs and do not count towards exit. Results from both tools are pushed back to Document Forge, so the dashboard and these documents use the same figures.`);
    const NEED_TEXT: Record<string, string> = {
      nothing: 'Nothing: runs in the CI build on every change.', 'a tester': 'A tester runs the steps and records the result in Document Forge.',
      'UI selectors': 'The screen element selectors in each page object.', 'the test endpoint': 'The test endpoint address and the expected status of each call.',
      'a sample file': 'A sample file from the sender for each case.', 'test rows in the source database': 'Test rows written to the source database or its change log in the test environment.',
      'sample messages': 'Sample request or event messages agreed with the interface owner.', 'test input data': 'The input data set for each case.',
      'a confirmed expected value': 'The expected value, still marked [to be confirmed], agreed by the business owner.',
    };
    const byLabel = new Map<string, { n: number; need: string }>();
    for (const t of tests) { const l = automationLabel(g, t); const x = byLabel.get(l) ?? byLabel.set(l, { n: 0, need: NEED_TEXT[automationNeed(g, t)] ?? 'To be confirmed by the test lead.' }).get(l)!; x.n++; }
    const order = (l: string) => (l === AUTOMATION_LABEL.complete ? 0 : l === AUTOMATION_LABEL.manual ? 2 : 1);
    b.table('automation', ['Automation status', 'Test cases', 'What is still needed'], [...byLabel].sort((a, c) => order(a[0]) - order(c[0]) || c[1].n - a[1].n).map(([l, x]) => ({ cells: [l, String(x.n), x.need] })));
    hintLastTable(b, { sheet: 'Automation' });
    b.p('automation-share', `${runnable} of ${plural(tests.length, 'test case')} (${Math.round((runnable / tests.length) * 100)}%) run automatically today; ${tests.length - runnable - autoCount('manual')} more become automatic once the missing inputs above are supplied; ${autoCount('manual')} stay manual.`);
  }

  // ---------- roles ----------
  b.h('roles', 1, 'Roles and responsibilities');
  const roleRows: { role: string; who: string; does: string; tbc?: boolean }[] = [
    { role: 'Test lead', who: qa ? lbl(qaC) : 'To be confirmed by the project manager', does: 'Owns this strategy and the test plan, runs system integration and end-to-end testing, reports progress and chairs defect triage.', tbc: !qa || qaC.proposed },
    { role: 'Development lead', who: dev ? lbl(devC) : 'To be confirmed by the project manager', does: 'Owns unit and component testing, fixes defects and deploys fixed builds to the test environments.', tbc: !dev || devC.proposed },
    { role: 'Business owner', who: bizOwner ? lbl(bizC) : 'To be confirmed by the sponsor', does: 'Sets defect priority with the test lead, confirms expected results that are still [to be confirmed] and signs off user acceptance.', tbc: !bizOwner || bizC.proposed },
    ...businessTesters.filter((p) => p !== bizOwner).map((p) => ({ role: 'Business tester', who: personLabel(p), does: 'Runs the UAT scenarios for their process and records the outcome.' })),
    { role: 'Security reviewer', who: sec ? lbl(secC) : 'To be confirmed by the project manager', does: 'Approves the security tests and reviews their results.', tbc: !sec },
    { role: 'Environment owner', who: ops ? lbl(opsC) : arch ? lbl(archC) : 'To be confirmed by the project manager', does: 'Provides and maintains the test environments and their connections.', tbc: (!ops && !arch) || (ops ? opsC.proposed : archC.proposed) },
  ];
  const externals = team.filter((p) => p.external);
  for (const p of externals) roleRows.push({ role: 'External party', who: personLabel(p), does: 'Provides its side of the interfaces and test environment, and confirms interface test results. Kept informed; does not sign off.' });
  b.table('roles', ['Role', 'Person', 'Responsibility in testing'], roleRows.map((r) => ({ cells: [r.role, r.who, r.does], assumption: r.tbc || undefined })));
  hintLastTable(b, { sheet: 'Roles', amber: 'nobody in the source documents holds this role, or the person is only proposed; to be confirmed as the row says', amberMark: 'to be confirmed' });
  if (!team.length) b.callout('roles-gap', 'question', 'No stakeholder names or roles were found in the source documents. To be confirmed by the project manager: who fills each role above.');

  // ---------- environments ----------
  b.h('environments', 1, 'Environments');
  const systems = testSystems(g);
  const sysText = systems.length ? listText(systems) : 'the systems named in the design (to be confirmed by the solution architect)';
  const envRows = [
    { env: 'Development', purpose: 'Unit and component tests on every change; the automation project runs here against the reference validator.', systems: codeSystems.length ? listText(codeSystems) : 'The components being built', data: 'Generated synthetic data only.' },
    { env: 'System integration test', purpose: 'Interfaces connected end to end with production-like configuration; end-to-end and regression runs.', systems: sysText, data: 'Synthetic data covering every rule and boundary; no production data.' },
    { env: 'User acceptance test', purpose: 'Business users run the UAT scenarios on a stable build.', systems: sysText, data: 'Synthetic or masked business-realistic data agreed with the business owner.' },
  ];
  if (perfReqs.length) envRows.push({ env: 'Performance', purpose: 'Volume and timing tests at the stated targets.', systems: sysText, data: 'Generated data at production volumes.' });
  b.table('environments', ['Environment', 'Purpose', 'Systems needed', 'Test data'], envRows.map((r) => ({ cells: [r.env, r.purpose, r.systems, r.data] })));
  hintLastTable(b, { sheet: 'Environments' });
  const envNeeds = [
    ...reqs.filter((r) => /\btest\b[\w\s-]{0,20}?\b(?:environment|region|endpoint|instance|server)s?\b/i.test(reqText(r))),
    ...g.kind<RiskData>('risk').filter((r) => /\btest\b[\w\s-]{0,20}?\b(?:environment|region|endpoint|instance|server)s?\b/i.test(`${r.title} ${r.data?.description ?? ''}`)),
    ...g.kind<QuestionData>('question').filter((q) => questionState(q) !== 'answered' && /\btest\b[\w\s-]{0,20}?\b(?:environment|region|endpoint|instance|server)s?\b/i.test(q.data?.question ?? '')),
  ];
  if (envNeeds.length) b.list('env-deps', sortById(envNeeds).map((n) => ({ text: `Environment dependency (${n.id}): ${sentence(n.kind === 'question' ? (n.data as QuestionData).question : n.kind === 'requirement' ? reqText(n as GraphNode<RequirementData>) : `${n.title}. ${(n.data as RiskData).description ?? ''}`)}`, refs: [n.id], assumption: true })));

  // ---------- test data ----------
  b.h('data', 1, 'Test data');
  const des = g.kind<DataElementData>('data-element');
  const pii = des.filter((d) => d.data?.pii);
  const records = [...new Set(des.map((d) => d.data?.record).filter(Boolean))] as string[];
  const kindsPresent = new Set(interfacesByKind(g).map((k) => k.kind));
  const dataLines: string[] = ['No production data enters any test environment. Every value is synthetic, or masked by an approved process before it is used.'];
  if (kindsPresent.has('file')) dataLines.push(`For the file interfaces, test files are generated from the layout of ${plural(des.length, 'data element')}${records.length ? ` in ${plural(records.length, 'record type')} (${listText(records)})` : ''}, with one controlled change per negative or boundary case.`);
  if (kindsPresent.has('api')) dataLines.push(`For the API and event interfaces, request and event payloads are built from the same data definitions and sent to a test endpoint that records what it receives; error responses are simulated to test retries and error handling.`);
  if (kindsPresent.has('report') || kindsPresent.has('alert') || kindsPresent.has('queue')) dataLines.push('Reports, alerts and work items are checked against known data sets whose expected counts are written in each test case.');
  if (!kindsPresent.size && des.length) dataLines.push(`Test data is built from the ${plural(des.length, 'data element')} in the data dictionary.`);
  dataLines.push('The test data generators are seeded, so every run produces the same values and a failure can be reproduced.');
  b.p('data', dataLines.join(' '));
  if (pii.length) b.p('data-pii', `${plural(pii.length, 'data element')} hold personal data (${pii.map((d) => d.data?.name ?? d.title).join(', ')}). Test values for these use obviously fictitious names, identifiers and addresses so they cannot be mistaken for real people.`, { nodes: pii as GraphNode[] });

  // ---------- defects ----------
  b.h('defects', 1, 'Defect management');
  b.p('defects', 'Every defect is logged against the failing test case, with the steps, the evidence and the build it was found on. A failed test with no defect logged counts against the exit limits at the severity of its test priority until a defect is raised.');
  b.table('severity', ['Severity', 'Definition', 'Example in this project'], [
    { cells: ['Critical', 'Stops a business process or corrupts, loses or exposes data; no workaround.', ifs.length ? `Valid input on ${ifs[0].id} (${ifs[0].title}) is not processed, or personal data is exposed.` : 'Valid input is not processed, or data is lost.'] },
    { cells: ['High', 'A rule is wrong or a function fails, and the workaround is manual and costly.', 'A validation rule accepts what it should reject.'] },
    { cells: ['Medium', 'A function works with a minor error or an acceptable workaround.', 'A count on a report is wrong but the detail is right.'] },
    { cells: ['Low', 'Cosmetic or wording issue with no effect on the outcome.', 'An error message has a spelling mistake.'] },
  ]);
  hintLastTable(b, { sheet: 'Severity' });
  b.table('priority', ['Priority', 'Meaning'], [
    { cells: ['P1, fix now', 'Blocks testing or a critical business outcome; fixed and redeployed as soon as possible.'] },
    { cells: ['P2, fix this cycle', 'Must be fixed before the current test level can exit.'] },
    { cells: ['P3, fix before go-live', 'Must be fixed before release, but testing can continue.'] },
    { cells: ['P4, can wait', 'Can be deferred to a later release with the business owner\'s agreement.'] },
  ]);
  hintLastTable(b, { sheet: 'Priority' });
  b.list('triage', [
    { text: `The tester logs the defect and the ${qa && !qaC.proposed ? personLabel(qa) : 'test lead'} confirms it and sets the severity.` },
    { text: `Daily triage: the test lead, ${bizOwner && !bizC.proposed ? personLabel(bizOwner) : 'the business owner'} (sets the priority) and ${dev && !devC.proposed ? personLabel(dev) : 'the development lead'} (assigns the fix) review new and reopened defects.` },
    { text: 'The fix is deployed to the test environment; the tester re-runs the failing test and the related regression tests.' },
    { text: 'The defect is closed when the retest passes, or deferred with the business owner\'s recorded agreement.' },
  ], true);

  // ---------- entry and exit ----------
  b.h('entry-exit', 1, 'Entry and exit criteria');
  b.h('entry', 2, 'Entry criteria');
  b.list('entry', [
    { text: 'The build is deployed to the test environment and its smoke tests pass.' },
    { text: 'The test cases for the stories in scope are reviewed and approved.' },
    { text: 'The test environment, its connections and its test data are ready.' },
    { text: 'Expected results that are still [to be confirmed] are either confirmed or listed as known risks for this cycle.' },
  ]);
  b.h('exit', 2, 'Exit criteria');
  b.list('exit', [
    { text: `At least ${e.minExecutedPct}% of planned tests have been executed.` },
    { text: `At least ${e.minPassPct}% of executed tests have passed.` },
    { text: `${critText.charAt(0).toUpperCase()}${critText.slice(1)}.` },
    { text: `${highText.charAt(0).toUpperCase()}${highText.slice(1)}.` },
    { text: e.requireAllMustHaveCovered ? 'Every must-have requirement is covered by at least one passing test.' : 'Must-have coverage is reported but does not block exit.' },
    { text: e.maxFlaky === 0 ? 'No flaky tests.' : `No more than ${e.maxFlaky} flaky tests.` },
    { text: 'Results used for exit come from the delivered system, not from a reference run.' },
    { text: 'No passing test of a must-have requirement still rests on a value marked [to be confirmed].' },
  ]);

  // ---------- risks to testing ----------
  if (tests.length) {
    b.h('risks', 1, 'Risks to testing');
    const { unconfirmed, settling, noQuestion } = unconfirmedByQuestion(g, tests);
    const openQs = settling.filter((s) => questionState(s.question) === 'open').length;
    const risks: { risk: string; effect: string; who: string; refs?: string[] }[] = [];
    if (unconfirmed.length) risks.push({ risk: `${unconfirmed.length} of ${plural(tests.length, 'test case')} hold an expected value still marked [to be confirmed].`, effect: `A pass on these proves only the assumed value. ${settling.length ? `${plural(settling.length, 'question')} would settle ${unconfirmed.length - noQuestion.length} of them (${openQs} still open, ${settling.length - openQs} only assumed)` : 'No question has been raised for them yet'}${noQuestion.length ? `; ${noQuestion.length} rest on no recorded question` : ''}.`, who: bizOwner ? lbl(bizC) : 'Business owner (to be confirmed)', refs: sortById(settling.slice(0, 12).map((s) => s.question)).map((q) => q.id) });
    const pending = tests.length - runnable - autoCount('manual');
    if (pending) risks.push({ risk: `${pending} scripted tests cannot run yet (${[...tests.filter((t) => !['complete', 'manual'].includes(automationOf(g, t))).reduce((m, t) => m.set(automationNeed(g, t), (m.get(automationNeed(g, t)) ?? 0) + 1), new Map<string, number>())].sort((a, c) => c[1] - a[1]).map(([k, n]) => `${n} need ${k}`).join(', ')}).`, effect: 'Until the inputs arrive these run by hand or not at all, which slows regression.', who: qa ? lbl(qaC) : 'Test lead (to be confirmed)' });
    const refOnly = tests.filter((t) => resultView(g, t).reference).length;
    if (evidenceMode(g) === 'sample') risks.push({ risk: runFiguresText(g)!, effect: REFERENCE_RUN_NOTICE, who: qa ? lbl(qaC) : 'Test lead (to be confirmed)' });
    else if (refOnly) risks.push({ risk: `${refOnly} recorded results come from a reference run, not from the delivered system.`, effect: 'They show the tests behave as designed but are not evidence for exit or sign-off.', who: qa ? lbl(qaC) : 'Test lead (to be confirmed)' });
    const notTestable = reqs.filter((r) => isNotTestable(r));
    if (notTestable.length) risks.push({ risk: `${plural(notTestable.length, 'requirement')} ${notTestable.length === 1 ? 'is' : 'are'} not testable as written (${idsShort(sortById(notTestable).map((r) => r.id), 6)}).`, effect: 'Their tests check an interpretation that has not been agreed.', who: 'Business analyst (to be confirmed)', refs: notTestable.slice(0, 12).map((r) => r.id) });
    if (envNeeds.length) risks.push({ risk: `${plural(envNeeds.length, 'test environment dependency', 'test environment dependencies')} rest on another party or an open question.`, effect: 'System integration testing cannot start until they are in place.', who: ops ? lbl(opsC) : 'Environment owner (to be confirmed)', refs: envNeeds.map((n) => n.id) });
    if (!risks.length) b.p('risks-none', 'No specific risks to testing are recorded.');
    else {
      b.table('risks', ['Risk', 'Effect on testing', 'Owner'], risks.map((r) => ({ cells: [r.risk, r.effect, r.who], refs: r.refs, assumption: /\(to be confirmed\)$|to be confirmed by/i.test(r.who) || undefined })));
      hintLastTable(b, { sheet: 'Risks', amber: 'the owner is not named in the source documents and is to be confirmed', amberMark: 'owner to be confirmed' });
    }
    if (settling.length) {
      b.h('questions', 2, 'Questions that would settle unconfirmed expected results');
      b.table('questions', ['Question', 'Addressed to', 'Status', 'Test cases affected'], settling.map((s) => ({
        cells: [`${s.question.id}: ${s.question.data?.question ?? s.question.title}`, s.question.data?.addressedTo ?? 'To be confirmed', questionStateText(s.question), String(s.tests.length)],
      })));
      hintLastTable(b, { sheet: 'Questions' });
    }
  }
}

