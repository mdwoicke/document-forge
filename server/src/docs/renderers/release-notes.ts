// Release notes: the release and its planned date, what is delivered (counted honestly against test results and open
// items), what changes for users and for operations, interfaces changed, what is retired, and the known limitations.
import type { Graph } from '../graph.ts';
import type { DocBuilder } from '../builder.ts';
import type { GraphNode, ComponentData, FlowData, MappingData, RequirementData, InterfaceData, TestData, CapabilityData, QuestionData } from '../../../../shared/types.ts';
import { purpose, PRODUCED_BY, storiesOf, moscow } from './common.ts';
import { plural, listText } from '../builder.ts';
import { provenanceOf, questionState, LOW_TESTABLE_SCORE } from '../signals.ts';
import { resultView, traceStatus, type TraceStatus, isNotTestable, flakyTestIds, runFiguresText } from './testing-common.ts';
import {
  endSentence, longDate, releaseDates, people, findPerson, roleText, ROLE, requirementIssue, testsFor, statusOfTests, resultText,
  interfaceKind, KIND_TEXT, partnerOf, replacesText, legacyName, jobSchedule, flowsOf, known, isTestOnly,
} from './release-common.ts';

export type Delivery = 'verified' | 'reference-only' | 'after-go-live' | 'open' | 'not-run' | 'out-of-scope';
export interface ReqStatus { req: GraphNode<RequirementData>; delivery: Delivery; trace: TraceStatus; items: string[]; askRole?: string }

/** Measured only once the solution is live ("within six months of go-live"), so it cannot be verified before go-live. */
export function measuredAfterGoLive(r: GraphNode<RequirementData>): boolean {
  return /\b(?:after|of|following|post[- ]?)\s*go[- ]live\b|\bin (?:live|production) (?:use|running)\b/i.test(r.data?.statement ?? '');
}

/**
 * Where each requirement stands, using the same trace status as the Requirements Traceability Matrix: verified only
 * when every test passed in a real run (not a reference run) and its values are confirmed; reference-only passes,
 * failing, unconfirmed and untested requirements are open items; Won't-haves are out of scope.
 */
export function requirementStatus(g: Graph): ReqStatus[] {
  return g.kind<RequirementData>('requirement').map((r) => {
    const tests = testsFor(g, r.id) as GraphNode<TestData>[];
    const stories = storiesOf(g, r.id);
    const trace = traceStatus(g, r, tests, stories);
    const items: string[] = [];
    let askRole: string | undefined;
    if (trace.key === 'out-of-scope') return { req: r, delivery: 'out-of-scope' as Delivery, trace, items: ["Won't have in this release"] };
    const issue = requirementIssue(g, r);
    if (issue) { items.push(`${issue.why[0].toUpperCase()}${issue.why.slice(1)}${issue.questions.length ? ` (${issue.questions.join(', ')})` : ''}`); askRole = issue.askRole; }
    else if (trace.questions.length || trace.conflicts.length || tests.some((t) => resultView(g, t).unconfirmed)) {
      // a test still holds a value marked [to be confirmed], or a question or conflict sits behind the expected value
      const why = trace.conflicts.length && !trace.questions.length ? `Conflicts with ${trace.conflicts.join(', ')}` : trace.questions.length ? 'Expected value not agreed yet' : 'A test still checks a value marked to be confirmed';
      items.push(`${why}${trace.questions.length ? ` (${trace.questions.join(', ')})` : ''}`);
    }
    const prov = provenanceOf(g, r);
    if (prov === 'stated-assumption') items.push('Stated as an assumption in the source document');
    if (prov === 'not-in-primary') items.push('Found only in a supporting document: scope to be confirmed');
    for (const t of tests.filter((x) => ['failed', 'flaky', 'blocked'].includes(resultView(g, x).status ?? ''))) items.push(resultText(g, t));
    for (const id of trace.referenceFailures) items.push(`${id} failed in the reference run (not yet run against the delivered system)`);
    // the one rule the RTM and dashboard use
    if (isNotTestable(r)) items.push(`Not testable as written (quality score ${r.data.quality?.overall} is below ${LOW_TESTABLE_SCORE})`);
    if (!tests.length) items.push('No test covers it');
    // a story may deliver the requirement through a component it builds, without a direct link
    const viaComponent = stories.length ? [] : g.out(r.id, 'derives').filter((c) => c.kind === 'component').flatMap((c) => g.in(c.id, 'implements').filter((n) => n.kind === 'backlog'));
    if (!stories.length && !viaComponent.length && tests.length) items.push('No story is linked to it in the backlog');
    let delivery: Delivery;
    if (measuredAfterGoLive(r)) { delivery = 'after-go-live'; items.unshift('Can only be measured after go-live'); }
    else if (items.length) delivery = 'open';
    else if (trace.key === 'passing') delivery = 'verified';
    else if (tests.length && tests.every((t) => { const v = resultView(g, t); return !v.status && v.reference && v.recorded === 'passed'; })) delivery = 'reference-only';
    else delivery = 'not-run';
    return { req: r, delivery, trace, items, askRole };
  });
}

/** Open items by reason; a requirement with several reasons is counted under each, so each figure matches the RTM's own count. */
function traceBreakdown(ss: ReqStatus[]): string {
  const CATS: [RegExp, string][] = [
    [/failed in the latest run|could not be run|different results/, 'with a failing or flaky test'],
    [/failed in the reference run/, 'with a test that failed in the reference run'],
    [/Not testable/, 'not testable as written'],
    [/conflict|working assumption|open question|not agreed|measurable target|to be confirmed/i, 'with a rule or value not agreed'],
    [/No test covers/, 'with no test'],
    [/No story/, 'with no story'],
    [/supporting document|assumption in the source/, 'with scope to be confirmed'],
  ];
  const m = new Map<string, number>();
  for (const s of ss) {
    const text = s.items.join(' ');
    const cats = CATS.filter(([re]) => re.test(text)).map(([, c]) => c);
    for (const cat of cats.length ? cats : ['with another open item']) m.set(cat, (m.get(cat) ?? 0) + 1);
  }
  const parts = CATS.map(([, c]) => c).concat('with another open item').filter((c) => m.has(c)).map((c) => `${m.get(c)} ${c}`);
  return parts.length ? `${parts.join(', ')}; a requirement can have more than one` : 'none';
}

export function render(b: DocBuilder, g: Graph): void {
  const comps = g.kind<ComponentData>('component');
  const maps = g.kind<MappingData>('mapping');
  const reqs = g.kind<RequirementData>('requirement');
  const ifs = g.kind<InterfaceData>('interface');
  const ps = people(g);
  const pm = findPerson(ps, ...ROLE.delivery);
  const dates = releaseDates(g);
  purpose(b, `These notes describe the ${g.project.name} release: what it delivers and how much of that is proven by tests, what changes for users and for operations, which interfaces change, what is retired and what is still open.`);

  b.h('summary', 1, 'Release summary');
  if (!comps.length && !reqs.length) {
    b.missing('summary', 'Nothing has been designed yet, so there is nothing to release.', PRODUCED_BY.component);
    return;
  }
  const status = requirementStatus(g);
  const by = (d: Delivery) => status.filter((s) => s.delivery === d);
  const verified = by('verified'), refOnly = by('reference-only'), afterLive = by('after-go-live'), open = by('open'), notRun = by('not-run'), notDelivered = by('out-of-scope');
  const tests = g.kind<TestData>('test');
  const views = tests.map((t) => resultView(g, t));
  const real = views.filter((v) => v.status), ref = views.filter((v) => !v.status && v.recorded);
  const count = (vs: typeof views) => { const c = (k: string) => vs.filter((v) => (v.status ?? v.recorded) === k).length; return `${c('passed')} passed, ${c('failed')} failed, ${c('flaky')} flaky, ${c('blocked')} blocked`; };
  const lastRun = [...g.results.values()].map((r) => r.ranAt).sort().pop();
  // leaf capabilities, counted the way the Test Strategy counts them
  const caps = g.kind<CapabilityData>('capability').filter((c) => !g.out(c.id, 'parent').some((x) => x.kind === 'capability'));
  const inScope = reqs.length - notDelivered.length;
  b.table('summary', ['Item', 'Detail'], [
    { cells: ['Release', `${g.project.key} Release 1, the first production release of ${g.project.name} (working name; the release number is to be confirmed by ${pm ? roleText(pm) : 'the project manager'})`], assumption: true },
    { cells: ['Planned go-live', dates.goLive ? `${longDate(dates.goLive)} (release plan)` : 'Not planned yet'] },
    { cells: ['Scope', `${plural(inScope, 'requirement')} in scope${caps.length ? ` across ${plural(caps.length, 'capability', 'capabilities')}` : ''}; ${notDelivered.length} more are Won't have for this release`] },
    { cells: ['Verified', `${verified.length} of ${inScope}: every test passed in a run against the delivered system and every value is confirmed`] },
    { cells: ['Passing in a reference run only', `${refOnly.length} of ${inScope}: tests passed only against the sample results or the reference validator, which is not evidence for sign-off`] },
    { cells: ['Open items', `${open.length} of ${inScope}: ${traceBreakdown(open)} (listed under Known limitations)`] },
    { cells: ['Not testable as written', `${reqs.filter(isNotTestable).length} of ${inScope}: the quality score is below ${LOW_TESTABLE_SCORE}, so the requirement needs rewording before a test can prove it (the same count as the Requirements Traceability Matrix)`] },
    { cells: ['Not run yet', `${notRun.length} of ${inScope}: tests written, no result yet`] },
    ...(afterLive.length ? [{ cells: ['Measured after go-live', `${afterLive.length} of ${inScope}: can only be shown once the solution is live`] }] : []),
    { cells: ['Flaky tests', (() => { const f = flakyTestIds(g); return f.length ? `${f.length} (${f.join(', ')}), as the test results dashboard counts them${real.some((v) => v.status === 'flaky') ? '' : '; from the reference run only, not the delivered system'}` : 'None'; })()] },
    { cells: ['Test results', runFiguresText(g) ? `${runFiguresText(g)}${lastRun ? ` Latest result ${longDate(lastRun).replace(/^\w+, /, '')}.` : ''}` : [real.length ? `Against the delivered system: ${count(real)}` : 'No results from the delivered system yet', ref.length ? `reference run only (sample results or reference validator, not evidence for sign-off): ${count(ref)}` : '', `${views.filter((v) => !v.status && !v.recorded).length} with no result at all, of ${plural(tests.length, 'test')}${lastRun ? `; latest result ${longDate(lastRun).replace(/^\w+, /, '')}` : ''}`].filter(Boolean).join('; ')] },
  ]);

  // ----- changes for users
  b.h('users', 1, 'Changes for users');
  const flows = flowsOf(g);
  const lanes = new Map<string, { flow: GraphNode<FlowData>; label: string; change: string }[]>();
  for (const f of flows) for (const s of f.data?.steps ?? []) {
    if (s.laneType !== 'people' || s.change === 'unchanged' || s.kind === 'decision') continue;
    (lanes.get(s.lane) ?? lanes.set(s.lane, []).get(s.lane)!).push({ flow: f, label: s.label, change: s.change });
  }
  const retired = comps.filter((c) => c.data?.changeType === 'retired');
  const userComps = comps.filter((c) => c.data?.changeType !== 'retired' && c.data?.changeType !== 'reused' && (['report', 'business-process', 'training'].includes(c.data?.type) || /screen|dashboard|work queue|notice|report|list\b/i.test(c.title)));
  if (lanes.size) {
    b.table('users', ['Who', 'What is new or different', 'Flow'], [...lanes.entries()].sort((a, c) => a[0].localeCompare(c[0])).map(([lane, steps]) => ({
      cells: [lane, steps.map((s) => `${s.change === 'new' ? 'New' : 'Changed'}: ${endSentence(s.label)}`).join(' '), [...new Set(steps.map((s) => s.flow.id))].join(', ')],
      nodes: [...new Set(steps.map((s) => s.flow))] as GraphNode[],
    })));
  }
  if (userComps.length) b.list('users-items', userComps.map((c) => ({ text: `${c.title} (${c.data.changeType === 'new' ? 'new' : 'changed'}): ${endSentence((c.data.description ?? '').split(/(?<=\.)\s+/)[0])}`, nodes: [c as GraphNode] })));
  if (!lanes.size && !userComps.length) b.p('users-none', 'No change that users will see is recorded; the change is inside the systems.');
  const goneForUsers = [...retired.filter((c) => ['business-process', 'report', 'training'].includes(c.data.type)).map((c) => ({ text: `No longer needed: ${legacyName(c)}.`, nodes: [c as GraphNode] })),
    ...comps.filter((c) => c.data?.changeType !== 'retired' && ['business-process', 'report', 'code'].includes(c.data?.type) && replacesText(c) && /report|e-?mail|spreadsheet|manual|mailbox|roster|procedure|review/i.test(replacesText(c)!)).map((c) => ({ text: `Replaced: ${replacesText(c)} (now ${c.title}).`, nodes: [c as GraphNode] }))];
  if (goneForUsers.length) {
    b.h('users-gone', 2, 'What users stop doing');
    b.list('users-gone', goneForUsers);
  }

  // ----- changes for operations
  b.h('operations', 1, 'Changes for operations');
  const opsRows: { cells: string[]; nodes: GraphNode[] }[] = [];
  for (const c of comps.filter((x) => x.data?.changeType !== 'retired' && x.data?.changeType !== 'reused' && !userComps.includes(x) && !isTestOnly(x))) {
    const sched = jobSchedule(c.title, c.data.description ?? '');
    let what = '';
    if (['infrastructure'].includes(c.data.type)) what = 'New platform or storage to run and monitor';
    else if (c.data.type === 'access') what = 'Keys, certificates or roles to manage and renew';
    else if (c.data.type === 'configuration') what = 'Settings to maintain';
    else if (sched) what = `Scheduled: ${sched}`;
    else if (/queue|alert|monitor|audit/i.test(c.title)) what = 'Watched or worked by operations';
    else continue;
    opsRows.push({ cells: [c.title, c.data.system, what], nodes: [c as GraphNode] });
  }
  if (opsRows.length) b.table('operations', ['Item', 'System', 'What operations must do'], opsRows);
  const internal = comps.filter((c) => c.data?.changeType !== 'retired' && c.data?.changeType !== 'reused' && !userComps.includes(c) && !isTestOnly(c) && !opsRows.some((r) => r.nodes[0].id === c.id));
  if (internal.length) b.p('operations-internal', `${plural(internal.length, 'further component')} change processing inside the systems without a new task for operations: ${internal.map((c) => c.title).join('; ')}.`, { nodes: internal as GraphNode[] });
  b.p('operations-runbook', 'The Operations Runbook sets out schedules, checks, restart steps, alerts and contacts.');

  // ----- interfaces
  b.h('interfaces', 1, 'Interfaces changed');
  if (ifs.length) {
    b.table('interfaces', ['Interface', 'Direction', 'Other party', 'Kind', 'Format and timing'], ifs.map((i) => ({
      cells: [`${i.id} ${i.title}`, i.data.direction === 'inbound' ? 'Inbound' : 'Outbound', partnerOf(i), KIND_TEXT[interfaceKind(i)], `${known(i.data.format, 'Format to be confirmed')}; ${known(i.data.frequency, 'timing to be confirmed')}`],
      nodes: [i as GraphNode], assumption: !!i.assumption || /\[to be confirmed\]/i.test(`${i.data.format} ${i.data.protocol} ${i.data.frequency}`),
    })));
  } else b.p('interfaces-none', 'No interface changes.');
  if (maps.length) {
    const count = (k: string) => maps.filter((m) => (m.data?.changeFromCurrent ?? 'unchanged') === k).length;
    const targets = [...new Set(maps.map((m) => m.data?.targetSystem).filter(Boolean))];
    b.p('mappings', `Field mappings${targets.length ? ` into ${listText(targets as string[])}` : ''}: ${count('new')} new, ${count('changed')} changed, ${count('unchanged')} unchanged and ${count('dropped')} no longer populated. The Source-to-Target Mapping lists each field.`, { refs: maps.map((m) => m.id) });
  }

  // ----- retired
  b.h('retired', 1, 'What is retired');
  const replaced = comps.filter((c) => c.data?.changeType !== 'retired' && replacesText(c));
  const dropped = maps.filter((m) => m.data?.changeFromCurrent === 'dropped');
  const gone = [
    ...retired.map((c) => ({ text: `${legacyName(c)} (${c.data.system}): ${endSentence(c.data.description ?? '')}`, nodes: [c as GraphNode] })),
    ...replaced.map((c) => ({ text: `${replacesText(c)!.replace(/^./, (x) => x.toUpperCase())}, replaced by ${c.title}.`, nodes: [c as GraphNode] })),
    ...(dropped.length ? [{ text: `${plural(dropped.length, 'field')} from the previous layout no longer populated: ${dropped.map((m) => m.data.sourceField).join(', ')}.`, refs: dropped.map((m) => m.id) }] : []),
  ];
  if (gone.length) b.list('retired', gone);
  else b.p('retired-none', 'Nothing is retired by this release.');

  // ----- delivered
  b.h('delivered', 1, 'Verified requirements');
  const tester = roleText(findPerson(ps, ...ROLE.test)) || 'the test lead';
  if (verified.length) b.table('delivered', ['ID', 'Requirement', 'Priority', 'Tests passed'], verified.map((s) => ({ cells: [s.req.id, s.req.data.statement, moscow(s.req.data.priority), String(testsFor(g, s.req.id).length)], nodes: [s.req as GraphNode] })));
  else b.callout('delivered-none', 'question', `No requirement is verified yet: none has passed every test in a run against the delivered system with its values confirmed. Results from the delivered system are to be recorded by ${tester} before go-live.`);
  if (refOnly.length) b.p('reference-only', `${plural(refOnly.length, 'requirement has', 'requirements have')} passed only in a reference run (sample results or the reference validator), which is not evidence for sign-off: ${refOnly.map((s) => s.req.id).join(', ')}.`, { refs: refOnly.map((s) => s.req.id) });

  // ----- limitations
  b.h('limitations', 1, 'Known limitations and open items');
  const withItems = open;
  if (withItems.length) {
    b.table('limitations', ['ID', 'Requirement', 'Open item', 'To be confirmed by'], withItems.map((s) => ({
      cells: [s.req.id, s.req.data.statement, s.items.join('; '), s.askRole ?? (s.items.some((x) => /latest run|not run|test covers|story/.test(x)) ? roleText(findPerson(ps, ...ROLE.test)) || 'Test lead' : roleText(findPerson(ps, ...ROLE.business)) || 'Business owner')],
      nodes: [s.req as GraphNode], assumption: true,
    })));
  }
  if (afterLive.length) {
    b.h('after-go-live', 2, 'Measured after go-live');
    b.table('after-go-live', ['ID', 'Requirement', 'Other open items'], afterLive.map((s) => ({ cells: [s.req.id, s.req.data.statement, s.items.slice(1).join('; ') || 'None'], nodes: [s.req as GraphNode], assumption: s.items.length > 1 })));
  }
  const awaiting = notRun;
  if (awaiting.length) b.p('awaiting', `${plural(awaiting.length, 'further requirement is', 'further requirements are')} built but not yet proven, because their tests have no result yet: ${awaiting.map((s) => s.req.id).join(', ')}.`, { refs: awaiting.map((s) => s.req.id) });
  if (notDelivered.length) {
    b.h('not-delivered', 2, "Won't have in this release");
    b.table('not-delivered', ['ID', 'Requirement', 'Priority', 'Reason'], notDelivered.map((s) => ({ cells: [s.req.id, s.req.data.statement, moscow(s.req.data.priority), s.items.join('; ')], nodes: [s.req as GraphNode] })));
  }
  const qs = g.kind<QuestionData>('question').filter((q) => questionState(q) !== 'answered');
  if (qs.length) b.p('questions', `${plural(qs.length, 'question is', 'questions are')} still open or only accepted as working assumptions: ${qs.map((q) => q.id).join(', ')}. The Open Questions Log gives each one and who must answer it.`, { refs: qs.map((q) => q.id) });
  if (!withItems.length && !awaiting.length && !notDelivered.length && !qs.length) b.p('limitations-none', 'No limitations or open items are recorded.');
}
