// Cutover and rollback plan: readiness checklist, ordered cutover steps with owner, time window, proof and go/no-go
// points, a short smoke-test set, parallel running or phasing when the sources ask for it, rollback per item type,
// rollback decision criteria with the point of no return, and hypercare.
import type { Graph } from '../graph.ts';
import type { DocBuilder } from '../builder.ts';
import type { GraphNode, ComponentData, InterfaceData, TestData, RiskData, RequirementData, QuestionData } from '../../../../shared/types.ts';
import { resultView } from './testing-common.ts';
import { purpose, PRODUCED_BY } from './common.ts';
import { listText, plural } from '../builder.ts';
import { questionState } from '../signals.ts';
import {
  endSentence, longDate, addWorkingDays, releaseDates, people, findPerson, ownerOfSystem, roleText, ROLE, interfaceKind,
  partnerOf, hubSystem, uatSigners, signerText, cutoverChecks, firstRunChecks, type CutoverCheck, statusOfTests, resultText, sourceSentences, legacyName, replacesText, measure,
  requirementIssue, isTestOnly, known, type Person,
} from './release-common.ts';
import { cutoverTimeline, rollbackTree, stepRange, type CutoverPhase, type CutoverGate, type RollbackCondition, type TimelineStep } from './release-diagrams.ts';

type Comp = GraphNode<ComponentData>;
type Row = { cells: string[]; nodes?: GraphNode[]; refs?: string[]; assumption?: boolean };
/** A cutover step row with where it sits on the timeline (not shown in the table). */
type StepRow = Row & { phase?: CutoverPhase; gate?: CutoverGate };

/** Deployment phases in the order they are cut over. */
const PHASE: Record<string, { order: number; window: string; verb: string; part: CutoverPhase }> = {
  infrastructure: { order: 1, window: 'Cutover day minus 5 working days', verb: 'Provision', part: 'prepare' },
  access: { order: 2, window: 'Cutover day minus 5 working days', verb: 'Put in place', part: 'prepare' },
  data: { order: 3, window: 'Cutover day minus 1 working day', verb: 'Load or set up', part: 'prepare' },
  configuration: { order: 4, window: 'Cutover day, first', verb: 'Apply the production configuration for', part: 'deploy' },
  'stored-procedure': { order: 5, window: 'Cutover day', verb: 'Run the database changes for', part: 'deploy' },
  code: { order: 6, window: 'Cutover day', verb: 'Deploy', part: 'deploy' },
  // connections open before any initial load into the receiving system, and before the smoke tests that use them
  interface: { order: 7, window: 'Cutover day, after the deployment checks', verb: 'Open the connection for', part: 'deploy' },
  report: { order: 8, window: 'Cutover day', verb: 'Publish', part: 'deploy' },
  'business-process': { order: 9, window: 'Go-live', verb: 'Switch the team to the new procedure for', part: 'open' },
};

const PROOF: Record<string, string> = {
  infrastructure: 'Connection test from every system that uses it passes in production.',
  access: 'A test connection with the new keys, certificates or roles succeeds, and only the named roles have access.',
  data: 'Record counts and a sample of entries match the approved source.',
  configuration: 'A read-only check shows the production values match the approved list.',
  'stored-procedure': 'The database objects exist with the approved version.',
  code: 'The deployed version matches the approved build and the smoke tests below pass.',
  report: 'The first report is produced on its schedule and its totals agree with the run record.',
  interface: 'The first exchange in production completes and both sides confirm the counts.',
  'business-process': 'The team lead confirms the team is working from the new procedure.',
};

/** Who owns a step: a person whose role or organisation names the system, else by kind of work, else undefined. */
export function stepOwner(ps: Person[], c: Comp): Person | undefined {
  const type = c.data?.type;
  if (type === 'access') return findPerson(ps, ...ROLE.security) ?? ownerOfSystem(ps, c.data.system);
  if (type === 'business-process' || type === 'training') return ownerOfSystem(ps, c.data.system) ?? findPerson(ps, /operations manager|operations lead|network management lead/i);
  return ownerOfSystem(ps, c.data?.system ?? '') ?? findPerson(ps, ...ROLE.technical);
}

/** The rollback action that makes sense for one item, by what it is and whether it is new, changed or retired. */
export function rollbackAction(c: Comp, ifsOf: (c: Comp) => GraphNode<InterfaceData>[]): string | undefined {
  const d = c.data;
  const text = `${c.title} ${d.description ?? ''}`;
  const security = /encrypt|security|audit|residency|firewall|key|certificate|credential|role-based|access/i.test(text);
  if (d.changeType === 'retired') return `Bring back ${legacyName(c)} as it ran before go-live; it must not be dismantled until the point of no return.`;
  if (d.changeType === 'reused') return undefined;
  if (d.changeType === 'changed') return d.type === 'business-process' || d.type === 'training' ? `Return the team to the procedure used before go-live for ${c.title}.` : `Redeploy the previous version of ${c.title}.`;
  const replaced = replacesText(c);
  switch (d.type) {
    case 'infrastructure': case 'access':
      return security || d.type === 'access' ? `Leave ${c.title} in place: it does not change behaviour on its own and removing it would weaken security.` : `Leave ${c.title} in place; nothing routes to it once the jobs are stopped.`;
    case 'configuration':
      if (security) return `Leave ${c.title} in place: it protects data and does not affect the old route.`;
      return replaced ? `Stop ${c.title} and restart ${replaced}.` : `Leave ${c.title} in place but unused once the new jobs are stopped.`;
    case 'code': case 'stored-procedure': {
      const out = ifsOf(c).filter((i) => i.data.direction === 'outbound');
      if (replaced) return `Stop ${c.title} and restart ${replaced}.`;
      if (out.length) return `Stop ${c.title}; anything it already sent to ${listText([...new Set(out.map(partnerOf))])} is handled in the correction step.`;
      return `Stop ${c.title}; keep what it recorded for the reconciliation.`;
    }
    case 'data': return `Keep ${c.title}; it is used to reconcile what was processed after go-live.`;
    case 'report': return replaced ? `Stop ${c.title} and go back to ${replaced}.` : `Stop publishing ${c.title}.`;
    case 'interface': return replaced ? `Stop ${c.title} and restart ${replaced}.` : `Stop ${c.title}; what was already exchanged is handled in the correction step.`;
    case 'business-process': return replaced ? `Return the team to the previous procedure (${replaced}).` : `Return the team to the procedure used before go-live for ${c.title}.`;
    case 'training': return undefined;
    default: return `Stop ${c.title}.`;
  }
}

const PERIODIC = /\b(?:quarter(?:ly)?|month(?:ly)?|annual(?:ly)?|year(?:ly)?)\b/i;

/**
 * Master data, configuration and initial data loads the requirements, design or open questions call for: a component
 * whose description says a team loads confirmed data into a configuration, and any question or requirement about how
 * data is first loaded (flagged with that question).
 */
export function dataLoadSteps(g: Graph, ps: Person[], comps: Comp[]): StepRow[] {
  const out: StepRow[] = [];
  for (const c of comps) {
    const m = /(?:^|\.\s+)([A-Z][\w ]+?) (?:then )?loads? (?:the )?(confirmed [^.]+?|[^.]+?) into (?:the )?([^.]+?)\./.exec(c.data?.description ?? '');
    if (!m) continue;
    const target = comps.find((x) => x !== c && new RegExp(m[3].split(/\s+/).slice(-1)[0], 'i').test(x.title) && /configuration|table|register|set-?up/i.test(x.title));
    const owner = findPerson(ps, new RegExp(`^${m[1].trim()}`, 'i'), new RegExp(m[1].trim(), 'i')) ?? stepOwner(ps, c);
    out.push({ cells: [`Load the production master data: ${m[1].trim()} loads the ${m[2].trim()} into ${target ? target.title : `the ${m[3].trim()}`}, from ${c.title}.`, owner ? roleText(owner) : 'To be confirmed', 'Cutover day, after deployment', 'A read-only check shows every expected entry is present and matches the confirmed list.', ''], nodes: [c as GraphNode, ...(target ? [target as GraphNode] : [])], assumption: !owner });
  }
  const INITIAL = /\b(?:first|initial(?:ly)?)\s+(?:data\s+)?(?:load(?:ed)?|populat\w+|full (?:load|snapshot))\b|\bfirst loaded\b|\bbackfill\b|\bdata migration\b/i;
  const asks = [...g.kind<QuestionData>('question').filter((q) => INITIAL.test(q.data?.question ?? '') && questionState(q) !== 'answered'),
    ...g.kind<RequirementData>('requirement').filter((r) => INITIAL.test(r.data?.statement ?? ''))];
  if (asks.length) {
    const text = asks.map((n) => (n.data as { question?: string; statement?: string }).question ?? (n.data as { statement?: string }).statement ?? '').join(' ');
    const into = /\binto ([A-Z][\w-]*(?: [A-Z][\w-]*)*)/.exec(text)?.[1];
    const qIds = asks.filter((n) => n.kind === 'question').map((n) => n.id);
    const tech = findPerson(ps, ...ROLE.technical);
    out.push({ cells: [`Initial data load${into ? ` into ${into}` : ''}: load the full current data set before live changes start, so the receiving side begins complete. How the first load is done is ${qIds.length ? `not agreed yet (${qIds.join(', ')})` : 'to be confirmed'}.`, tech ? roleText(tech) : 'To be confirmed', 'Cutover day, before live changes start', 'Record counts on both sides agree and a sample of entries matches the source.', 'Go/no-go: initial load accepted'], refs: asks.map((n) => n.id), assumption: true, gate: 'load' });
  }
  return out;
}

export function render(b: DocBuilder, g: Graph): void {
  const comps = g.kind<ComponentData>('component');
  const ifs = g.kind<InterfaceData>('interface');
  const reqs = g.kind<RequirementData>('requirement');
  const ps = people(g);
  const dates = releaseDates(g);
  const hub = hubSystem(g);
  const pm = findPerson(ps, ...ROLE.delivery);
  const sponsor = findPerson(ps, ...ROLE.business);
  const tech = findPerson(ps, ...ROLE.technical);
  const testLead = findPerson(ps, ...ROLE.test);
  const sec = findPerson(ps, ...ROLE.security);
  const who = (p?: Person, fallback = 'To be confirmed by the project manager') => (p ? roleText(p) : fallback);
  purpose(b, `This plan sets out how ${g.project.name} goes live: what must be ready first, the ordered cutover steps with their owners, checks and go/no-go points, the checks that prove production works, how to roll back and when rollback is no longer possible, and the hypercare period after go-live.`);

  if (!comps.length && !reqs.length) {
    b.h('dates', 1, 'Dates and decision makers');
    b.missing('dates', 'Nothing has been designed yet, so there is nothing to cut over.', PRODUCED_BY.component);
    return;
  }

  // ----- dates
  b.h('dates', 1, 'Dates and decision makers');
  if (dates.goLive) {
    b.table('dates', ['Milestone', 'Date'], [
      ...(dates.uatStart ? [{ cells: ['User acceptance testing', `${longDate(dates.uatStart)} to ${longDate(dates.uatEnd)}`] }] : []),
      { cells: ['Final go/no-go meeting', longDate(addWorkingDays(dates.goLive, -1))] },
      { cells: ['Cutover and go-live', longDate(dates.goLive)] },
      ...(dates.hypercareStart ? [{ cells: ['Hypercare', `${longDate(dates.hypercareStart)} to ${longDate(dates.hypercareEnd)}`] }] : []),
    ]);
    b.p('dates-source', 'Dates come from the release plan; if the plan moves, these dates move with it.');
  } else b.missing('dates', 'No go-live date can be derived yet.', PRODUCED_BY.plan);
  b.table('roles', ['Decision or role', 'Who'], [
    { cells: ['Go/no-go decision', who(sponsor, 'To be confirmed')], assumption: !sponsor },
    { cells: ['Cutover lead (runs the steps and the checklist)', who(pm, 'To be confirmed')], assumption: !pm },
    { cells: ['Technical lead (deployment and rollback)', who(tech)], assumption: !tech },
    { cells: ['Test lead (smoke tests)', who(testLead)], assumption: !testLead },
  ]);
  if (!sponsor || !pm || !tech || !testLead) b.callout('roles-tbc', 'question', `Highlighted roles are not named in the source documents. To be confirmed by ${who(pm ?? sponsor, 'the project sponsor')}.`);

  // ----- readiness
  b.h('readiness', 1, 'Pre-cutover readiness checklist');
  const ready: Row[] = [];
  const tests = g.kind<TestData>('test');
  const st = statusOfTests(g, tests);
  const e = g.settings.exitCriteria;
  // only runs against the delivered system count towards exit; reference runs (sample results, reference validator) do not
  const realRuns = tests.filter((t) => { const v = resultView(g, t as GraphNode<TestData>); return !!v.status; });
  const refRuns = tests.filter((t) => { const v = resultView(g, t as GraphNode<TestData>); return !v.status && !!v.recorded; });
  const failing = realRuns.filter((t) => ['failed', 'flaky', 'blocked'].includes(resultView(g, t as GraphNode<TestData>).status ?? ''));
  const execPct = st.total ? Math.round((realRuns.length / st.total) * 100) : 0;
  const refNote = refRuns.length ? ` The ${plural(refRuns.length, 'result')} on record ${refRuns.length === 1 ? 'comes' : 'come'} from a reference run (sample results or reference validator) and ${refRuns.length === 1 ? 'does' : 'do'} not count.` : '';
  ready.push({ cells: ['Test exit criteria met', `${e.minExecutedPct}% executed, ${e.minPassPct}% passed, at most ${e.maxOpenCritical} open critical and ${e.maxOpenHigh} open high defects, in runs against the delivered system.`, who(testLead),
    realRuns.length ? `Not yet: ${execPct}% executed against the delivered system; ${failing.length ? failing.map((t) => resultText(g, t as GraphNode<TestData>)).join('; ') : 'no failures'}.${refNote}` : `Not yet: no results from the delivered system.${refNote}`], nodes: failing as GraphNode[], assumption: true });
  const signers = uatSigners(g);
  ready.push({ cells: ['User acceptance testing signed off', `Sign-off of the UAT scripts${dates.uatEnd ? ` by ${longDate(dates.uatEnd)}` : ''}, by the business owners named in the UAT Plan.`, signers.length ? signerText(signers) : 'To be confirmed by the project sponsor', 'Open'], assumption: !signers.length });
  const blocking = g.kind<QuestionData>('question').filter((q) => q.data?.blocking && questionState(q) !== 'answered');
  if (blocking.length) ready.push({ cells: ['Blocking questions answered', `${plural(blocking.length, 'blocking question')} still open or only assumed: ${blocking.map((q) => `${q.id} (${q.data.addressedTo})`).join(', ')}.`, who(pm), 'Not yet'], nodes: blocking as GraphNode[], assumption: true });
  for (const r of g.kind<RiskData>('risk').filter((x) => x.data?.raidType === 'dependency')) ready.push({ cells: [`Dependency: ${r.title}`, endSentence(r.data.mitigation || r.data.description), r.data.owner || who(pm), 'Open'], nodes: [r as GraphNode] });
  for (const c of comps.filter((x) => x.data?.changeType === 'reused')) ready.push({ cells: [`Available: ${c.title}`, `${c.title} in ${c.data.system} is in place and unchanged.`, who(stepOwner(ps, c)), 'Open'], nodes: [c as GraphNode] });
  for (const c of comps.filter((x) => x.data?.type === 'training' && x.data.changeType !== 'retired')) ready.push({ cells: [`Training delivered: ${c.title}`, 'Attendance shows every named user trained.', who(stepOwner(ps, c)), 'Open'], nodes: [c as GraphNode] });
  for (const p of [...new Set(ifs.map(partnerOf).filter((x) => x && x !== hub))]) {
    const partnerIfs = ifs.filter((i) => partnerOf(i) === p && ['file', 'event', 'load', 'service', 'poll'].includes(interfaceKind(i)));
    if (!partnerIfs.length) continue;
    ready.push({ cells: [`Ready: ${p}`, `${p} has tested ${listText(partnerIfs.map((i) => i.title))} with the test environment and confirms the go-live date.`, who(ownerOfSystem(ps, p), `${p} contact (to be confirmed)`), 'Open'], nodes: partnerIfs as GraphNode[], assumption: !ownerOfSystem(ps, p) });
  }
  ready.push({ cells: ['Backups taken', 'Backups of every changed configuration and database are taken and a restore has been tested.', who(tech), 'Open'] });
  ready.push({ cells: ['Release window agreed', `The cutover window is approved and everyone affected has been told the date.`, who(pm), 'Open'] });
  b.table('readiness', ['Item', 'Ready when', 'Owner', 'Status today'], ready);

  // ----- parallel run or phasing
  b.h('approach', 1, 'Go-live approach');
  const phasedText = /parallel run|parallel running|run in parallel|in parallel with|phased|in phases|\bpilot\b|\bwaves?\b|one group at a time/i;
  const hits = sourceSentences(g, phasedText, 6);
  const phasedNodes = [...reqs, ...comps, ...g.kind<RiskData>('risk')].filter((n) => phasedText.test(`${n.title} ${JSON.stringify(n.data ?? {})}`));
  const legacyKept = comps.filter((c) => c.data?.changeType === 'retired');
  if (hits.length || phasedNodes.length) {
    b.p('approach', 'The source documents point to a phased go-live or a period of parallel running rather than a single switch-over:');
    b.list('approach-sources', [
      ...hits.map((h) => ({ text: `${endSentence(h.text)} (${h.where})` })),
      ...phasedNodes.slice(0, 6).map((n) => ({ text: `${n.id} ${n.title}`, nodes: [n] })),
    ]);
    b.callout('approach-tbc', 'question', `The phases (which parties or groups move first and for how long the old route runs alongside) are not set out in the source documents. To be confirmed by ${who(sponsor, 'the project sponsor')}.`);
  } else {
    b.p('approach', 'The source documents do not ask for parallel running or a phased go-live, so a single cutover is planned.');
  }
  if (legacyKept.length) b.p('approach-legacy', `The old route stays available until the point of no return: ${listText(legacyKept.map((c) => legacyName(c)))}.`, { nodes: legacyKept as GraphNode[] });

  // ----- rollback steps are worked out first: the timeline and the decision tree name their step numbers
  const ifsOf = (c: Comp) => ifs.filter((i) => i.data.source === c.data.system || i.data.target === c.data.system);
  const firstOut = ifs.filter((i) => i.data.direction === 'outbound' && ['file', 'event', 'load'].includes(interfaceKind(i)));
  const back: Row[] = [];
  let m = 0;
  back.push({ cells: [String(++m), `Announce the rollback decision to everyone in the cutover contact list and to ${listText([...new Set(ifs.filter((i) => ['file', 'event', 'load', 'service', 'poll'].includes(interfaceKind(i))).map(partnerOf).filter((x) => x && x !== hub))]) || 'the affected parties'}.`, who(pm)] });
  for (const i of ifs.filter((x) => x.data.direction === 'inbound' && ['file', 'event', 'poll'].includes(interfaceKind(x)))) {
    back.push({ cells: [String(++m), interfaceKind(i) === 'poll' ? `Stop the new read of ${i.data.source} (${i.title}); ${i.data.source} itself is unchanged.` : `Switch ${i.title} back: ${i.data.source} sends to the previous route again; stop the new pickup.`, // the read is ours to stop; only a source that pushes to us switches its own route
      interfaceKind(i) === 'poll' ? who(tech) : who(ownerOfSystem(ps, i.data.source) ?? tech)], nodes: [i as GraphNode] });
  }
  // one row per kind of action, newest work first, so the plan reads as a procedure rather than a parts list
  const live = [...comps].reverse().filter((c) => !isTestOnly(c as Comp));
  const actions = live.map((c) => ({ c: c as Comp, a: rollbackAction(c as Comp, ifsOf) })).filter((x): x is { c: Comp; a: string } => !!x.a);
  const stopNew = actions.filter((x) => /^Stop /.test(x.a) && !replacesText(x.c) && !/^Stop publishing/.test(x.a));
  const bySystem = new Map<string, Comp[]>();
  for (const x of stopNew) (bySystem.get(x.c.data.system) ?? bySystem.set(x.c.data.system, []).get(x.c.data.system)!).push(x.c);
  for (const [sys, cs] of bySystem) {
    const owner = stepOwner(ps, cs[0]);
    back.push({ cells: [String(++m), `Stop the new jobs and services in ${sys} so nothing new is processed: ${cs.map((c) => c.title).join('; ')}. Keep what they recorded for the reconciliation.`, owner ? roleText(owner) : 'To be confirmed'], nodes: cs as GraphNode[], assumption: !owner });
  }
  const leave = actions.filter((x) => /^Leave |^Keep /.test(x.a));
  for (const x of actions.filter((y) => !stopNew.includes(y) && !leave.includes(y))) {
    const owner = stepOwner(ps, x.c);
    back.push({ cells: [String(++m), x.a, owner ? roleText(owner) : 'To be confirmed'], nodes: [x.c as GraphNode], assumption: !owner });
  }
  if (leave.length) back.push({ cells: [String(++m), `Leave in place: ${leave.map((x) => x.c.title).join('; ')}. They do not change how the old route works, and removing security items would weaken protection.`, who(tech)], nodes: leave.map((x) => x.c as GraphNode) });
  const correction: number[] = [];
  for (const i of firstOut) {
    correction.push(m + 1);
    back.push({ cells: [String(++m), `Correct what was already sent: list every ${interfaceKind(i) === 'event' ? 'event' : 'file or record'} delivered through ${i.title} since go-live, agree with ${partnerOf(i)} whether each is kept, reversed or replaced, and send the corrections from the previous process.`, who(ownerOfSystem(ps, partnerOf(i)) ?? tech)], nodes: [i as GraphNode] });
  }
  back.push({ cells: [String(++m), 'Restore the backups taken before cutover only where data was changed incorrectly, and reconcile counts with each party.', who(tech)] });
  const plainBack = back.map((_, i) => i + 1).filter((n) => !correction.includes(n));
  const rollbackText = `rollback steps ${stepRange(plainBack)}`;

  // ----- cutover steps
  b.h('cutover', 1, 'Cutover steps');
  const deploy = comps.filter((c) => c.data && c.data.changeType !== 'reused' && c.data.changeType !== 'retired' && c.data.type !== 'training' && !isTestOnly(c as Comp));
  if (!deploy.length && !ifs.length) {
    b.missing('cutover', 'No components have been identified yet, so there are no deployment steps.', PRODUCED_BY.component);
  } else {
    const groups = new Map<string, Comp[]>();
    for (const c of deploy) {
      const k = `${PHASE[c.data.type]?.order ?? 6}|${c.data.type}|${c.data.system}`;
      (groups.get(k) ?? groups.set(k, []).get(k)!).push(c as Comp);
    }
    const rows: StepRow[] = [];
    let n = 0;
    rows.push({ cells: [String(++n), 'Go/no-go 1: confirm every item of the readiness checklist is met or has an agreed workaround.', who(pm), 'Cutover day minus 5 working days', 'Checklist signed by the owners.', 'Go/no-go 1'], phase: 'prepare', gate: 'gate1' });
    const sorted = [...groups.entries()].sort((a, c) => a[0].localeCompare(c[0], 'en', { numeric: true }));
    let gng2 = false;
    let loaded = false;
    const loads = dataLoadSteps(g, ps, comps as Comp[]);
    for (const [, cs] of sorted) {
      const c0 = cs[0];
      const ph = PHASE[c0.data.type] ?? PHASE.code;
      if (!loaded && ph.order >= 8) { for (const l of loads) rows.push({ ...l, cells: [String(++n), ...l.cells], phase: 'deploy' }); loaded = true; }
      if (!gng2 && ph.order >= 9) {
        rows.push({ cells: [String(++n), 'Run the smoke tests below against production.', who(testLead), 'Cutover day, after deployment', 'Every smoke test passes.', 'Go/no-go 2: open to live traffic'], phase: 'deploy', gate: 'gate2' });
        gng2 = true;
      }
      const owner = stepOwner(ps, c0);
      const what = cs.length === 1 ? cs[0].title : `${plural(cs.length, 'item')}: ${cs.map((c) => c.title).join('; ')}`;
      rows.push({ cells: [String(++n), `${ph.verb} ${what} in ${c0.data.system}${c0.data.changeType === 'changed' ? ' (changed version)' : ''}.`, owner ? roleText(owner) : 'To be confirmed', ph.window, PROOF[c0.data.type] ?? PROOF.code, ''], nodes: cs as GraphNode[], assumption: !owner, phase: ph.part });
    }
    if (!loaded) for (const l of loads) rows.push({ ...l, cells: [String(++n), ...l.cells], phase: 'deploy' });
    if (!gng2) rows.push({ cells: [String(++n), 'Run the smoke tests below against production.', who(testLead), 'Cutover day, after deployment', 'Every smoke test passes.', 'Go/no-go 2: open to live traffic'], phase: 'deploy', gate: 'gate2' });
    for (const i of ifs.filter((x) => x.data.direction === 'inbound' && !['service'].includes(interfaceKind(x)))) {
      // a source our system polls or reads is not asked to do anything: we start the read
      if (interfaceKind(i) === 'poll') rows.push({ cells: [String(++n), `Start the scheduled read of ${i.data.source} (${i.title}) in production.`, who(tech), 'Go-live', `The first scheduled read completes and the changes it picks up are processed; counts agree with ${i.data.source}.`, ''], nodes: [i as GraphNode], phase: 'open' });
      else rows.push({ cells: [String(++n), `Ask ${i.data.source} to start sending ${i.title} to production.`, who(ownerOfSystem(ps, i.data.source) ?? tech), 'Go-live', `The first live ${interfaceKind(i) === 'file' ? 'file' : 'change'} is received and processed; counts agree with ${i.data.source}.`, ''], nodes: [i as GraphNode], phase: 'open' });
    }
    const outbound = ifs.filter((i) => i.data.direction === 'outbound' && ['file', 'event', 'load'].includes(interfaceKind(i)));
    const periodic = outbound.filter((i) => PERIODIC.test(i.data.frequency ?? ''));
    const firstDay = outbound.filter((i) => !periodic.includes(i));
    if (firstDay.length) rows.push({ cells: [String(++n), `Confirm the first live deliveries: ${listText(firstDay.map((i) => i.title))}.`, who(tech), 'Go-live, first run', 'Each receiving party confirms it received and accepted the first delivery.', 'Point of no return once accepted'], nodes: firstDay as GraphNode[], phase: 'first', gate: 'ponr' });
    for (const i of periodic) rows.push({ cells: [String(++n), `Check the first production run of ${i.title} on its first due date (${endSentence(known(i.data.frequency, '')).replace(/\.$/, '').replace(/^./, (x) => x.toLowerCase())}); it is not due on go-live day.`, who(ownerOfSystem(ps, partnerOf(i)) ?? tech), 'First due date after go-live', `${partnerOf(i)} confirms it received and accepted the first delivery.`, ''], nodes: [i as GraphNode], phase: 'periodic' });
    for (const c of comps.filter((x) => x.data?.changeType === 'retired')) {
      const owner = stepOwner(ps, c as Comp);
      rows.push({ cells: [String(++n), `Retire ${legacyName(c as Comp)} in ${c.data.system}.`, owner ? roleText(owner) : 'To be confirmed', dates.hypercareEnd ? `After hypercare ends (${longDate(dates.hypercareEnd)}) or the date the source documents set` : 'After hypercare ends', `${legacyName(c as Comp)} is no longer used by anyone and its owner agrees it can be switched off.`, 'Go/no-go 3: retire the old route'], nodes: [c as GraphNode], assumption: !owner, phase: 'retire', gate: 'retire' });
    }
    // the timeline: phases in time order, go/no-go points as decisions, the point of no return marked
    const ponrRow = rows.find((r) => r.gate === 'ponr');
    const ponrParties = ponrRow ? [...new Set(firstDay.map(partnerOf))] : [];
    const timeline = cutoverTimeline({
      rows: rows.map((r): TimelineStep => ({ n: Number(r.cells[0]), phase: r.phase ?? 'deploy', window: r.cells[3], gate: r.gate })),
      ponrParties, retired: legacyKept.map((c) => legacyName(c as Comp)), rollbackText,
    });
    if (timeline.length) {
      const gates = rows.filter((r) => r.gate && r.gate !== 'ponr' && r.gate !== 'retire').length + (rows.some((r) => r.gate === 'retire') ? 1 : 0);
      b.p('cutover-timeline-intro', `The timeline shows the ${plural(rows.length, 'step')} below as phases, left to right in time order. Each box names a phase, its step numbers and its time window. Amber diamonds are the ${plural(gates, 'go/no-go point')}: "Go" continues and "No go" leads to the rollback steps (or, at go/no-go 1, means the cutover does not start${rows.some((r) => r.gate === 'retire') ? '; at go/no-go 3, that the old route is kept' : ''}). ${ponrRow ? `The dark marker after step ${ponrRow.cells[0]} is the point of no return: once ${listText(ponrParties)} ${ponrParties.length === 1 ? 'accepts' : 'accept'} live data, a rollback no longer undoes it and changes are corrected at the receiving side.` : 'Nothing is sent outside the solution at go-live, so no point of no return is marked at go-live.'}${legacyKept.length ? ' The last dark marker is the final point of no return, after which the old route cannot be brought back.' : ''} The red box is the rollback procedure${timeline.length > 1 ? `. The timeline is in ${timeline.length} parts so that each fits a page; the first split is at go/no-go 2, before go-live` : ''}.`);
      timeline.forEach((code, i) => b.mermaid(timeline.length > 1 ? `cutover-timeline:${i + 1}` : 'cutover-timeline', code, { refs: rows.flatMap((r) => (r.nodes ?? []).map((x) => x.id)) }));
    }
    b.table('cutover', ['Step', 'What to do', 'Owner', 'When', 'Check that proves it worked', 'Go/no-go point'], rows);
    if (rows.some((r) => r.assumption)) b.callout('cutover-owner', 'question', `Highlighted steps have no owner named in the source documents. To be confirmed by ${who(pm)}.`);
    b.p('cutover-times', 'Times are given as windows relative to the cutover day; exact start times and durations are set at the go/no-go 1 meeting.');
  }
  const windows = reqs.filter((r) => /\b(?:never|not|outside|no)\b[^.]*\bbetween\s+\d{1,2}:\d{2}\s+and\s+\d{1,2}:\d{2}/i.test(r.data?.statement ?? ''));
  if (windows.length) b.list('windows', windows.map((r) => {
    const issue = requirementIssue(g, r);
    return { text: `Respect this window during cutover: ${endSentence(r.data.statement)} (${r.id}${issue ? `; to be confirmed by ${issue.askRole ?? 'the business owner'}, ${issue.questions.join(', ') || 'no question raised yet'}` : ''})`, refs: [r.id] };
  }));

  // ----- smoke tests: only what can be run on demand in the cutover window without loading business data
  b.h('verify', 1, 'Post-deployment smoke tests');
  const checks = cutoverChecks(g);
  const KIND_WHY: Record<CutoverCheck['kind'], string> = { connection: 'Connection and sign-in', 'bad-file': 'A deliberately bad test file is refused and nothing is loaded', 'empty-poll': 'A read that finds nothing new' };
  const verifyRows: Row[] = checks.map((c, i) => ({
    cells: [String(i + 1), c.t.title, KIND_WHY[c.kind], endSentence(c.t.data.expected || c.t.data.steps?.[c.t.data.steps.length - 1]?.expected || ''), c.t.id, 'To be recorded'],
    nodes: [c.t as GraphNode],
  }));
  // every connection the release opens gets a check, written here when no test covers it yet
  const connText = checks.filter((c) => c.kind === 'connection').map((c) => `${c.t.title} ${c.t.data.expected ?? ''}`.toLowerCase()).join(' ');
  for (const i of ifs.filter((x) => ['file', 'event', 'load', 'service', 'poll'].includes(interfaceKind(x)))) {
    const other = partnerOf(i);
    if (!other || other === hub) continue;
    const tok = other.split(/\s+/)[0].toLowerCase();
    // an inbound route is proven by the connection tests that name its transport ("connects over SFTP")
    const transport = /^\s*(SFTP|FTPS?|HTTPS|MQ|AS2)\b/i.exec(i.data.protocol ?? '')?.[1]?.toLowerCase();
    if (connText.includes(tok) || (i.data.direction === 'inbound' && transport && connText.includes(transport))) continue;
    verifyRows.push({ cells: [String(verifyRows.length + 1), `Open the ${i.data.direction === 'inbound' ? 'connection from' : 'connection to'} ${other} for ${i.title} with the production credentials, without sending business data`, KIND_WHY.connection, 'The connection opens and signs in; nothing is sent or loaded.', 'No test yet', 'To be recorded'], nodes: [i as GraphNode], assumption: true });
  }
  if (verifyRows.length) {
    b.p('verify-intro', `These ${plural(verifyRows.length, 'check')} are run against production at cutover, after deployment and before go/no-go 2. Each can be run on demand in the cutover window and none loads business data: they open connections, sign in, send a deliberately bad test file that must be refused, or read when there is nothing new. Record each result on the day; earlier test results do not count.`);
    b.table('verify', ['#', 'Check', 'What it proves', 'Expected result', 'Test', 'Result at cutover'], verifyRows);
    if (verifyRows.some((r) => r.assumption)) b.callout('verify-tbc', 'question', `Highlighted checks have no test written yet. To be written by ${who(testLead)} before go/no-go 1.`);
  } else b.missing('verify', 'No test is yet safe to run on demand in production at cutover.', PRODUCED_BY.test);
  const firstRuns = firstRunChecks(g);
  if (firstRuns.length) {
    b.h('first-run', 2, 'First-run checks after go-live');
    b.p('first-run-intro', 'These checks depend on a schedule, a time of day or live business data, so they cannot be run at cutover. Each is checked when it first falls due after go-live, during hypercare.');
    b.table('first-run', ['#', 'Check', 'Due', 'Expected result', 'Test', 'Checked by'], firstRuns.map((c, i) => ({
      cells: [String(i + 1), c.t.title, c.due, endSentence(c.t.data.expected || c.t.data.steps?.[c.t.data.steps.length - 1]?.expected || ''), c.t.id, who(testLead)],
      nodes: [c.t as GraphNode],
    })));
  }

  // ----- rollback
  b.h('rollback', 1, 'Rollback');
  b.h('rollback-criteria', 2, 'When to roll back');
  // each row also says what kind of check it is and whether it is checked after the point of no return (for the tree)
  type CritRow = Row & { cond: Omit<RollbackCondition, 'text' | 'decidedBy'> };
  const crit: CritRow[] = [
    { cells: ['A smoke test fails and cannot be fixed within the cutover window.', 'Smoke test results', who(sponsor, 'To be confirmed')], cond: { kind: 'smoke', after: false } },
    { cells: ['Data is processed or loaded incorrectly, or a load stops part way and cannot be restarted.', 'Run record and reconciliation counts', who(sponsor, 'To be confirmed')], cond: { kind: 'data', after: false } },
  ];
  for (const p of [...new Set(ifs.filter((i) => ['file', 'event', 'load'].includes(interfaceKind(i))).map(partnerOf).filter((x) => x && x !== hub))]) {
    crit.push({ cells: [`${p} cannot send or receive in production and no fix is possible the same day.`, 'Connection test and the partner\'s confirmation', who(sponsor, 'To be confirmed')], cond: { kind: 'partner', party: p, after: false } });
  }
  for (const r of reqs.filter((x) => x.data?.type === 'non-functional' && /within|minutes|hours|available/i.test(x.data.statement) && measure(x.data.statement) && !/\breduce\b|\bimprove\b/i.test(x.data.statement)).slice(0, 4)) {
    const issue = requirementIssue(g, r);
    crit.push({ cells: [`The first live runs miss the target in ${r.id} (${measure(r.data.statement)}).`, issue ? `Threshold to be confirmed by ${issue.askRole ?? 'the business owner'} (${issue.questions.join(', ') || 'no question raised yet'})` : 'Run timings', who(sponsor, 'To be confirmed')], nodes: [r as GraphNode], assumption: !!issue, cond: { kind: 'target', target: `${r.id} (${measure(r.data.statement)})`, after: true } });
  }
  b.table('rollback-criteria', ['Roll back when', 'Measured by', 'Decided by'], crit);
  b.h('ponr', 2, 'Point of no return');
  const ponr: string[] = [];
  if (firstOut.length) ponr.push(`Once ${listText([...new Set(firstOut.map(partnerOf))])} ${firstOut.length === 1 ? 'has' : 'have'} accepted live data from the new route, rolling back no longer undoes those changes: they have to be corrected at the receiving side (see the correction step below).`);
  if (legacyKept.length) ponr.push(`Retiring ${listText(legacyKept.map((c) => legacyName(c)))} is the final point of no return; until then the old route can be brought back.`);
  if (ponr.length) b.list('ponr', ponr.map((t) => ({ text: t })));
  else b.p('ponr', 'Nothing is sent outside the solution and nothing is retired, so rollback stays possible throughout hypercare.');

  // ----- the decision tree: the rows of "when to roll back" as questions, before and after the point of no return
  b.h('rollback-decision', 2, 'Deciding to roll back');
  const tree = rollbackTree({
    conditions: crit.map((r) => ({ ...r.cond, text: r.cells[0], decidedBy: r.cells[2] })),
    correctionSteps: correction, allSteps: back.map((_, i) => i + 1), ponrParties: [...new Set(firstOut.map(partnerOf))],
  });
  if (tree) {
    const after = correction.length && firstOut.length ? crit.filter((r) => r.cond.after) : [];
    const deciders = [...new Set(crit.map((r) => r.cells[2]))];
    b.p('rollback-tree-intro', `The decision tree asks the ${plural(crit.length, 'condition')} of the "when to roll back" table as yes/no questions, in the order they are checked. Conditions of the same kind are asked together and each is named. "No" leads to the next check and, after the last, to continuing the cutover. "Yes" leads to a red rollback box that names the rollback steps below. ${after.length ? `The dark marker is the point of no return: the ${plural(after.length, 'condition')} after it ${after.length === 1 ? 'is' : 'are'} checked once live data has been accepted, so a rollback then also corrects what was sent at the receiving side.` : 'Nothing has to be corrected at a receiving side, so every "Yes" leads to the same rollback steps.'} ${deciders.length === 1 ? `Every rollback decision is made by ${deciders[0]}.` : 'Each question names who decides.'}`);
    b.mermaid('rollback-tree', tree, { refs: crit.flatMap((r) => (r.nodes ?? []).map((x) => x.id)) });
  } else b.p('rollback-tree-none', 'There are no rollback conditions or steps yet, so there is no rollback decision to draw.');

  b.h('rollback-steps', 2, 'Rollback steps');
  b.table('rollback-steps', ['Step', 'Action', 'Owner'], back);

  // ----- hypercare
  b.h('hypercare', 1, 'Hypercare');
  if (dates.hypercareStart) b.p('hypercare', `Hypercare runs from ${longDate(dates.hypercareStart)} to ${longDate(dates.hypercareEnd)}.${dates.hypercareNote && /start here/i.test(dates.hypercareNote) ? ` ${dates.hypercareNote.replace(/^Close support[^.]*\.\s*/, '')}` : ''}`);
  else b.missing('hypercare', 'Hypercare dates are set once the release plan exists.', PRODUCED_BY.plan);
  b.list('hypercare-list', [
    { text: `Daily check-in led by ${who(pm)} with ${listText([who(tech), ...[...new Set(ifs.map(partnerOf).filter((x) => x && x !== hub))].slice(0, 2)])}: review the run record, the work queues and any alerts.` },
    { text: 'Every issue is logged with a severity; critical issues are worked the same day and reviewed for a rollback decision until the point of no return.' },
    { text: `Hypercare ends when ${who(sponsor, 'the sponsor')} agrees that there are no open critical issues and the runs during hypercare met their targets; support then passes to the operations team named in the runbook.` },
  ]);
  if (sec) b.p('hypercare-security', `Security incidents during hypercare go straight to the ${roleText(sec)}.`);
}
