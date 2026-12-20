import type { Graph } from '../graph.ts';
import type { DocBuilder } from '../builder.ts';
import type {
  GraphNode, TestData, FlowData, FlowStep, RequirementData, CapabilityData, BacklogData, DataElementData, QuestionData,
} from '../../../../shared/types.ts';
import { purpose, PRODUCED_BY, testsOf, storiesOf } from './common.ts';
import { plural, sentence, listText } from '../builder.ts';
import { capabilityOf } from '../graph.ts';
import { computePlan } from '../../plan/planner.ts';
import { questionState } from '../signals.ts';
import { testText } from '../../automation/classify.ts';
import {
  hintLastTable, externalOrgTokens, people, findPerson, personLabel, roleText, nameText, personForLane, peopleLanes, testSystems, unconfirmedByQuestion,
  sortById, idsShort, isStatedAssumption, type Person,
} from './testing-common.ts';

interface Scenario {
  id: string;
  group: string;
  title: string;
  steps: string[];
  outcome: string[];
  runBy: string[];
  runByUnknown: boolean;
  data: string;
  reqs: GraphNode<RequirementData>[];
  tests: GraphNode<TestData>[];
  questions: GraphNode<QuestionData>[];
  refs: string[];
  assumption: boolean;
}

const BAD_BRANCH = /\b(?:no|not|fail\w*|invalid|reject\w*|error\w*|exception|declin\w*|missing|over|late|timeout|duplicate|mismatch)\b/i;
const GOOD_BRANCH = /\b(?:yes|valid|pass\w*|ok|accept\w*|success\w*|match\w*|approved?|complete\w*|on time|within)\b/i;
const STATE_SUFFIX = /\s*\((?:future|current) state\)\s*$/i;

/** The main path through a flow: from the start, preferring the branch that reads as the normal outcome. */
function mainPath(steps: FlowStep[]): FlowStep[] {
  if (!steps.length) return [];
  const byId = new Map(steps.map((s) => [s.id, s] as const));
  let cur: FlowStep | undefined = steps.find((s) => s.kind === 'start') ?? steps[0];
  const out: FlowStep[] = [];
  const seen = new Set<string>();
  while (cur && !seen.has(cur.id)) {
    seen.add(cur.id);
    out.push(cur);
    const nexts: { n: { to: string; label?: string }; s: FlowStep }[] = (cur.next ?? []).map((n: { to: string; label?: string }) => ({ n, s: byId.get(n.to) as FlowStep })).filter((x: { s?: FlowStep }) => x.s && !seen.has(x.s.id));
    if (!nexts.length) break;
    // the normal path is the branch that carries the process furthest before it ends, and is not an error branch
    const reach = (from: FlowStep) => longest(from, byId, new Set(seen));
    const ranked = [...nexts].sort((a, b) => score(b) - score(a));
    function score(x: { n: { to: string; label?: string }; s: FlowStep }): number {
      return reach(x.s) * 10 + (x.s.kind === 'error' || (x.n.label && BAD_BRANCH.test(x.n.label)) ? -5 : 0) + (x.n.label && GOOD_BRANCH.test(x.n.label) ? 1 : 0);
    }
    const pick = ranked[0];
    cur = pick.s;
  }
  return out;
}

/** The number of steps on the longest route from a step to the end of the flow, without revisiting a step. */
function longest(from: FlowStep, byId: Map<string, FlowStep>, seen: Set<string>, depth = 0): number {
  if (seen.has(from.id) || depth > 60) return 0;
  seen.add(from.id);
  let best = 0;
  for (const n of from.next ?? []) { const s = byId.get(n.to); if (s) best = Math.max(best, longest(s, byId, seen, depth + 1)); }
  seen.delete(from.id);
  return 1 + best;
}

/** Alternative paths: from each decision on the main path, the branches it does not take, followed to their end. */
function exceptionPaths(steps: FlowStep[], main: FlowStep[]): { decision: FlowStep; branch: string; path: FlowStep[] }[] {
  const byId = new Map(steps.map((s) => [s.id, s] as const));
  const onMain = new Set(main.map((s) => s.id));
  const out: { decision: FlowStep; branch: string; path: FlowStep[] }[] = [];
  main.forEach((d, i) => {
    if (d.kind !== 'decision') return;
    const taken = main[i + 1]?.id;
    for (const n of d.next ?? []) {
      if (n.to === taken || !byId.has(n.to)) continue;
      const path: FlowStep[] = [];
      const seen = new Set<string>(main.slice(0, i + 1).map((s) => s.id));
      let cur = byId.get(n.to);
      while (cur && !seen.has(cur.id) && path.length < 12) {
        seen.add(cur.id);
        path.push(cur);
        if (onMain.has(cur.id)) break; // rejoins the main path
        const nx: { to: string; label?: string } | undefined = (cur.next ?? []).find((x) => !seen.has(x.to));
        cur = nx ? byId.get(nx.to) : undefined;
      }
      if (path.length) out.push({ decision: d, branch: n.label ?? 'otherwise', path });
    }
  });
  return out;
}

const STOP = new Set('that this with from into when then than their there they them which will shall must should would could have been being were each every only also more most such some other after before about against within without where while what whether does done make made used uses using upon over under same send sent receives received system process step flow data value values record records file files message messages'.split(' '));
/** Significant words of a text, lightly stemmed, for matching a branch of a flow to the requirements and tests behind it. */
export function branchTokens(text: string): Set<string> {
  const out = new Set<string>();
  for (const m of text.matchAll(/\b[A-Z]\d{3}\b/g)) out.add(m[0].toLowerCase());
  for (const w of text.toLowerCase().match(/[a-z][a-z-]{3,}/g) ?? []) {
    if (STOP.has(w)) continue;
    out.add(w.replace(/(?:ies)$/, 'y').replace(/(?:ing|ed|es|s)$/, ''));
  }
  return out;
}

/**
 * The requirements and supporting test cases of one branch of a flow: those whose words overlap what is specific to the
 * branch (its decision, the answer and the steps it takes), not every requirement of the flow.
 */
export function branchSupport<R extends GraphNode, T extends GraphNode<TestData>>(branchText: string, reqs: R[], tests: T[], reqText: (r: R) => string, testText: (t: T) => string, testsOfReq: (r: R) => T[]): { reqs: R[]; tests: T[] } {
  const bt = branchTokens(branchText);
  // words shared by most of the flow's requirements say nothing about this branch
  const df = new Map<string, number>();
  for (const r of reqs) for (const w of branchTokens(reqText(r))) df.set(w, (df.get(w) ?? 0) + 1);
  const specific = new Set([...bt].filter((w) => (df.get(w) ?? 0) <= Math.max(1, Math.ceil(reqs.length * 0.6) - 1)));
  // three-word phrases ("more than one", "60 days before") tie a branch to the rule it exercises
  const tri = (text: string) => { const w = text.toLowerCase().match(/[a-z0-9]+/g) ?? []; const out = new Set<string>(); for (let i = 0; i + 2 < w.length; i++) out.add(`${w[i]} ${w[i + 1]} ${w[i + 2]}`); return out; };
  const bTri = tri(branchText);
  const score = (text: string) => {
    let n = 0;
    for (const w of branchTokens(text)) if (specific.has(w)) n += /^[a-z]\d{3}$/.test(w) ? 2 : 1;
    for (const t of tri(text)) if (bTri.has(t)) n += 2;
    return n;
  };
  const rs = reqs.filter((r) => score(reqText(r)) >= 2);
  const direct = tests.filter((t) => score(testText(t)) >= 2);
  const fromReqs = rs.flatMap((r) => testsOfReq(r)).filter((t) => tests.includes(t));
  let ts = [...new Map([...direct, ...fromReqs].map((t) => [t.id, t])).values()];
  const notPositive = ts.filter((t) => t.data?.type !== 'positive');
  if (notPositive.length) ts = notPositive;
  // when no requirement names the branch's steps, the requirements its supporting tests verify stand in for them
  const viaTests = rs.length ? [] : reqs.filter((r) => testsOfReq(r).some((t) => direct.includes(t) && ts.includes(t)));
  return { reqs: sortById([...rs, ...viaTests]), tests: sortById(ts) };
}

function stepText(s: FlowStep): string {
  const label = s.label.replace(/\s+/g, ' ').trim().replace(/\.$/, '');
  if (s.kind === 'decision') return `${s.lane} decides: ${label}${/\?$/.test(label) ? '' : '?'}`;
  if (s.kind === 'start') return `Starts when: ${label} (${s.lane}).`;
  if (s.kind === 'end') return `Ends with: ${label} (${s.lane}).`;
  return `${s.lane}: ${sentence(label)}`;
}

export function render(b: DocBuilder, g: Graph): void {
  const tests = g.kind<TestData>('test');
  const uat = tests.filter((t) => t.data?.uat);
  const reqs = g.kind<RequirementData>('requirement');
  const allFlows = g.kind<FlowData>('flow');
  const flows = allFlows.some((f) => f.data?.state !== 'current') ? allFlows.filter((f) => f.data?.state !== 'current') : allFlows;
  const team = people(g);
  const internal = team.filter((p) => !p.external);
  purpose(b, `This plan sets out how the business will accept ${g.project.name}: the business scenarios to run, grouped by process, the outcome each must show, who runs it, the data it needs, the entry and exit criteria, the defect route and the sign-off. Scenarios are end-to-end business stories; the system test cases behind each one are listed as evidence, not repeated.`);

  if (!flows.length && !uat.length && !reqs.length) {
    b.missing('uat', 'There are no process flows, requirements or user acceptance test cases yet, so no business scenarios can be written.', `${PRODUCED_BY.flow} ${PRODUCED_BY.test}`);
  }

  // ---------- scope ----------
  b.h('scope', 1, 'Scope');
  const caps = g.kind<CapabilityData>('capability').filter((c) => !g.out(c.id, 'parent').some((x) => x.kind === 'capability'))
    .sort((a, c) => (a.data?.number ?? '').localeCompare(c.data?.number ?? '', 'en', { numeric: true }));
  if (flows.length) {
    b.p('scope-flows-h', `Business processes in scope (${flows.length}):`);
    b.list('scope-flows', sortById(flows).map((f) => ({ text: `${f.id} ${f.title.replace(STATE_SUFFIX, '')}`, nodes: [f as GraphNode] })));
  } else b.missing('flows', 'No process flows have been drawn yet, so scenarios are grouped by capability instead.', PRODUCED_BY.flow);
  if (caps.length) {
    b.p('scope-caps-h', `Capabilities in scope (${caps.length}):`);
    b.list('scope-caps', caps.map((c) => ({ text: `${c.data?.number ? `${c.data.number} ` : ''}${c.title}`, nodes: [c as GraphNode] })));
  }
  const wont = sortById(reqs.filter((r) => r.data?.priority === 'wont'));
  b.p('scope-out', `Out of scope for UAT: performance, security and operational testing (run by the delivery team and reported in the test plan)${wont.length ? `, and the items the requirements exclude: ${wont.map((r) => `${(r.data?.statement ?? r.title).replace(/\.$/, '')} (${r.id})`).join('; ')}` : ''}.`, { refs: wont.map((r) => r.id) });

  // ---------- roles and testers ----------
  b.h('roles', 1, 'Roles and testers');
  const uatLead = findPerson(internal, [/quality assurance|\bqa\b|test lead|test manager/i, /business analyst/i]);
  const owners = internal.filter((p) => /\bsign(?:s|ed)? off\b|business owner|owns the (?:business|process|intake)|final decision|accept(?:s|ance)\b/i.test(p.remit ?? '') || /business owner|business sponsor|^director\b/i.test(p.role));
  const signers = owners.length ? owners : [findPerson(internal, [/business owner/i, /operations manager/i, /director/i, /sponsor/i, /product owner/i])].filter((p): p is Person => !!p);
  const po = findPerson(internal, [/product owner/i]);
  const lanes = peopleLanes(g);
  const INTERNAL_LANE = /\b(?:team|operations|management|support|staff|desk|department|office|unit|manager|managers|analysts?|officers?|lead|review|committee|relations)\b/i;
  // a people lane named like an internal team is played by a business tester; any other (a customer, a practice) is played by the UAT lead
  const extTokens = [...externalOrgTokens(g)];
  const isOutsideLane = (lane: string) => !INTERNAL_LANE.test(lane) || extTokens.some((tok) => new RegExp(`\\b${tok}\\b`).test(lane));
  const laneTesters = lanes.map((l) => ({ lane: l.lane, p: personForLane(internal, l.lane) }));
  const roleRows: { cells: string[]; assumption?: boolean }[] = [];
  roleRows.push({ cells: ['UAT lead', uatLead ? roleText(uatLead) : 'To be confirmed by the project manager', nameText(uatLead), 'Prepares the scenarios and data, runs the daily UAT check-in, logs and chases defects and reports progress.'], assumption: !uatLead || undefined });
  for (const lt of laneTesters) {
    if (!lt.p && isOutsideLane(lt.lane)) continue; // an outside party's lane: the UAT lead plays it with prepared data
    roleRows.push({ cells: [`Business tester, ${lt.lane}`, lt.p ? roleText(lt.p) : `To be confirmed by ${signers[0] ? roleText(signers[0]) : 'the business owner'}`, nameText(lt.p), `Runs the scenarios in which ${lt.lane} acts and records whether the business outcome is shown.`], assumption: !lt.p || undefined });
  }
  for (const s of signers) roleRows.push({ cells: ['Business owner (signs off)', roleText(s), nameText(s), 'Decides on failed scenarios, accepts or rejects outcomes, and signs off UAT.'] });
  if (po && !signers.includes(po)) roleRows.push({ cells: ['Product owner', roleText(po), nameText(po), 'Sets the priority of UAT defects and answers questions on expected outcomes.'] });
  b.table('roles', ['UAT role', 'Role in the organisation', 'Named person', 'What they do'], roleRows);
  hintLastTable(b, { sheet: 'Roles', amber: 'no person in the source documents fills this role yet; to be confirmed as the row says', amberMark: 'to be confirmed' });
  if (team.some((p) => p.nameStatus === 'withheld')) b.p('names-withheld', 'Where the source documents name a person but the name was hidden when they were uploaded, the plan says "Named in the source documents; to be confirmed". The UAT lead fills in the name before UAT starts.');

  // ---------- entry and exit ----------
  const e = g.settings.exitCriteria;
  b.h('criteria', 1, 'Entry and exit criteria');
  b.h('entry', 2, 'Entry criteria');
  b.list('entry', [
    { text: 'System integration and end-to-end testing are complete and their exit criteria are met.' },
    { text: e.maxOpenCritical === 0 ? 'No open critical defects.' : `No more than ${e.maxOpenCritical} open critical defects.` },
    { text: 'The UAT environment is connected and holds the agreed UAT data.' },
    { text: 'Each tester has access, has been briefed and has the scenarios for their process.' },
    { text: 'Every expected outcome a scenario depends on has been confirmed, or the scenario is listed below as one that cannot be accepted yet.' },
  ]);
  b.h('exit', 2, 'Exit criteria');
  b.list('exit', [
    { text: 'Every scenario has been run and its business outcome recorded as accepted, not accepted, or accepted with conditions.' },
    { text: 'No scenario is still waiting on an unanswered question about its expected outcome.' },
    { text: e.maxOpenCritical === 0 ? 'No open critical UAT defects.' : `No more than ${e.maxOpenCritical} open critical UAT defects.` },
    { text: e.maxOpenHigh === 0 ? 'No open high-severity UAT defects.' : `No more than ${e.maxOpenHigh} open high-severity UAT defects, each with an agreed workaround and fix date.` },
    { text: 'The business owner has signed off.' },
  ]);

  // ---------- environment, data and schedule ----------
  b.h('environment', 1, 'Environment and schedule');
  const systems = testSystems(g);
  b.p('environment', systems.length ? `UAT runs in the user acceptance test environment with ${listText(systems)} connected, on a stable build that does not change during a test day without the UAT lead's agreement.` : 'UAT runs in the user acceptance test environment on a stable build. To be confirmed by the solution architect: which systems it connects.', { assumption: !systems.length || undefined });
  b.p('data', 'Test data is synthetic, or masked business-realistic data agreed with the business owner; no real customer or member data is used. The data each scenario needs is listed with the scenario.');
  let plan: ReturnType<typeof computePlan> | undefined;
  try { plan = computePlan(g); } catch { plan = undefined; }
  const ms = (k: string) => plan?.release.milestones.find((m) => m.key === k);
  const uatMs = ms('uat');
  if (uatMs) {
    const sit = ms('sit'); const cut = ms('cutover');
    b.p('schedule', `From the sprint plan (${plural(plan!.release.sprintCount, 'sprint')}): ${sit ? `system integration testing runs ${sit.start} to ${sit.end}; ` : ''}user acceptance testing runs ${uatMs.start} to ${uatMs.end}${cut ? `; cutover is planned for ${cut.start}` : ''}. The UAT lead schedules the scenarios below across the window, process by process.`);
  } else b.callout('schedule', 'question', 'To be confirmed by the project manager: the UAT window. It is set once the sprint plan exists and follows system integration testing.');

  // ---------- scenarios ----------
  const scenarios: Scenario[] = [];
  const uatOf = (rs: GraphNode<RequirementData>[]) => sortById([...new Map(rs.flatMap((r) => testsOf(g, r.id)).filter((t) => t.data?.uat).map((t) => [t.id, t])).values()]);
  const questionsOf = (_rs: GraphNode<RequirementData>[], ts: GraphNode<TestData>[]) =>
    sortById(unconfirmedByQuestion(g, ts).settling.map((x) => x.question).filter((q) => questionState(q) !== 'answered'));
  const unsettled = (ts: GraphNode<TestData>[]) => unconfirmedByQuestion(g, ts).noQuestion;
  const dataOf = (rs: GraphNode<RequirementData>[], ts: GraphNode<TestData>[]) => {
    const des = [...new Map(rs.flatMap((r) => g.out<DataElementData>(r.id, 'derives').filter((n) => n.kind === 'data-element')).map((d) => [d.id, d])).values()];
    const records = [...new Set(des.map((d) => d.data?.record).filter(Boolean))] as string[];
    const parts: string[] = [];
    if (records.length) parts.push(`${listText(records)} records`);
    else if (des.length) parts.push(`values for ${listText(des.slice(0, 6).map((d) => d.data?.name ?? d.title))}${des.length > 6 ? ' and others' : ''}`);
    const withData = ts.filter((t) => t.data?.testData && !/^not specified/i.test(t.data.testData));
    if (withData.length) parts.push(`the synthetic data set prepared for ${idsShort(withData.map((t) => t.id), 4)}`);
    return parts.length ? `${sentence(parts.join(', using '))}`.replace(/^\w/, (c) => c.toUpperCase()) : 'To be confirmed by the UAT lead.';
  };
  const runByOf = (lanesOnPath: string[]) => {
    const who: string[] = [];
    const played: string[] = [];
    let unknown = false;
    for (const lane of lanesOnPath) {
      const p = personForLane(internal, lane);
      if (p) { const t = personLabel(p); if (!who.includes(t)) who.push(t); continue; }
      if (isOutsideLane(lane)) { if (!played.includes(lane)) played.push(lane); continue; }
      unknown = true; who.push(`a business tester for ${lane} (to be confirmed by the business owner)`);
    }
    if (played.length) who.push(`the UAT lead, acting for ${listText(played)} with prepared data`);
    if (!who.length) {
      const fallback = signers[0];
      if (fallback) who.push(personLabel(fallback)); else { unknown = true; who.push('a business tester (to be confirmed by the business owner)'); }
    }
    return { who, unknown };
  };

  const TECHNICAL = /\b(?:[A-Z]\d{3}|error code|http|retry|retries|resend|sequence|schema|acknowledg\w*|timeout|unavailable|queue)\b/;
  const techPerson = findPerson(internal, [/integration support|support lead/i, /operations lead|service desk|on-call|support team/i, /integration lead/i, /integration architect/i, /technical lead|developer/i]);
  const techRunner = () => ({ who: [techPerson ? personLabel(techPerson) : 'an integration or operations tester (to be confirmed by the project manager)'], unknown: !techPerson });
  let n = 0;
  const nextId = () => `UAT-${String(++n).padStart(2, '0')}`;
  const flowReqIds = new Set<string>();
  for (const f of sortById(flows)) {
    const steps = f.data?.steps ?? [];
    const rs = sortById(g.in<RequirementData>(f.id, 'derives').filter((r) => r.kind === 'requirement' && r.data?.priority !== 'wont'));
    rs.forEach((r) => flowReqIds.add(r.id));
    const ts = uatOf(rs);
    const main = mainPath(steps);
    const group = f.title.replace(STATE_SUFFIX, '');
    const peopleOn = (path: FlowStep[]) => [...new Set(path.filter((s) => s.laneType === 'people').map((s) => s.lane))];
    const end = [...main].reverse().find((s) => s.kind === 'end') ?? main[main.length - 1];
    const rb = !peopleOn(main).length && TECHNICAL.test(`${f.title} ${main.map((x) => x.label).join(' ')}`) ? techRunner() : runByOf(peopleOn(main));
    const qs = questionsOf(rs, ts);
    scenarios.push({
      id: nextId(), group, title: `${group}: normal path`, steps: main.map(stepText),
      outcome: [end ? `${sentence(end.label.replace(/\.$/, ''))}` : 'The process completes.', ...(f.data?.description ? [sentence(f.data.description)] : [])],
      runBy: rb.who, runByUnknown: rb.unknown, data: dataOf(rs, ts), reqs: rs, tests: ts, questions: qs, refs: [f.id, ...rs.map((r) => r.id)], assumption: f.assumption,
    });
    for (const ex of exceptionPaths(steps, main).slice(0, 3)) {
      const pathSteps = [...main.slice(0, main.indexOf(ex.decision) + 1), ...ex.path];
      const last = ex.path[ex.path.length - 1];
      const technical = TECHNICAL.test(`${ex.decision.label} ${ex.branch}`);
      const rb2 = technical ? techRunner() : runByOf(peopleOn(pathSteps));
      // what this branch proves: the requirements and tests behind its own steps, not the whole flow
      // the branch's own words: the question, its answer and the steps only it takes; for a "yes" also the step the question
      // asks about (the step where the branch rejoins is shared with the normal path, so it is left out)
      const negative = /^(?:no|none|not?\b|otherwise|fail\w*|reject\w*|invalid|false)/i.test(ex.branch.trim());
      const before = main[main.indexOf(ex.decision) - 1];
      const own = ex.path.filter((x) => !main.includes(x));
      const branchText = [negative || !(before?.kind === 'step' || before?.kind === 'start') ? '' : before.label, ex.decision.label, ex.branch, ...own.map((x) => x.label)].join(' ');
      const sup = branchSupport(branchText, rs, ts,
        (r) => `${r.title} ${r.data?.statement ?? ''}`, (t) => testText(t), (r) => testsOf(g, r.id) as GraphNode<TestData>[]);
      scenarios.push({
        id: nextId(), group, title: `${group}: ${ex.decision.label.replace(/\?$/, '')}? ${ex.branch}`,
        steps: pathSteps.map(stepText),
        outcome: [`When the answer is "${ex.branch}", the process ${last.kind === 'end' || last.kind === 'error' ? 'ends with' : 'reaches'}: ${last.label.replace(/\.$/, '')}.`],
        runBy: rb2.who, runByUnknown: rb2.unknown, data: sup.reqs.length || sup.tests.length ? dataOf(sup.reqs, sup.tests) : 'To be confirmed by the UAT lead.',
        reqs: sup.reqs, tests: sup.tests, questions: questionsOf(sup.reqs, sup.tests), refs: [f.id, ...sup.reqs.map((r) => r.id)], assumption: f.assumption,
      });
    }
  }
  // requirements that no flow reaches are covered by the system test levels, not by UAT scenarios
  const notInFlows = sortById(reqs.filter((r) => !flowReqIds.has(r.id) && r.data?.priority !== 'wont' && !isStatedAssumption(r) && testsOf(g, r.id).some((t) => t.data?.uat)));

  b.h('scenarios', 1, 'Business scenarios');
  if (!scenarios.length) b.missing('scenarios', 'No business scenarios can be written yet: there are no process flows and no requirements with user acceptance test cases.', `${PRODUCED_BY.flow} ${PRODUCED_BY.test}`);
  else b.p('scenarios-intro', `${plural(scenarios.length, 'scenario')} in ${plural(new Set(scenarios.map((s) => s.group)).size, 'group')}. Each is run as one end-to-end business story; the tester confirms the business outcome, not the individual system checks. ${scenarios.filter((s) => s.questions.length).length} cannot be accepted until a question about the expected outcome is answered.`);
  if (scenarios.length && notInFlows.length) b.callout('not-in-flows', 'question', `${plural(notInFlows.length, 'requirement')} with user acceptance test cases ${notInFlows.length === 1 ? 'is' : 'are'} not reached by any process flow (${idsShort(notInFlows.map((r) => r.id), 12)}). ${notInFlows.length === 1 ? 'It is' : 'They are'} checked in system testing; to be confirmed by the business owner whether any needs its own business scenario.`);
  let lastGroup = '';
  for (const s of scenarios) {
    if (s.group !== lastGroup) { b.h(`group:${s.group}`, 2, s.group); lastGroup = s.group; }
    b.h(`sc:${s.id}`, 3, `${s.id} ${s.title}`);
    const flag = { assumption: s.assumption || undefined };
    b.p(`sc:${s.id}:story`, 'Business story:', flag);
    b.list(`sc:${s.id}:steps`, s.steps.map((t) => ({ text: t, ...flag })), true);
    b.p(`sc:${s.id}:outcome`, `Business outcome to confirm: ${s.outcome.join(' ')}`, flag);
    b.p(`sc:${s.id}:who`, `Run by: ${listText(s.runBy)}.`, { assumption: s.runByUnknown || undefined });
    b.p(`sc:${s.id}:data`, `Data needed: ${s.data}`);
    if (!s.reqs.length && !s.tests.length) b.p(`sc:${s.id}:links`, 'To be confirmed by the UAT lead: which requirements and system test cases this branch proves. No requirement or test case of the flow names its steps.', { assumption: true });
    else b.p(`sc:${s.id}:links`, `Linked requirements: ${s.reqs.map((r) => r.id).join(', ') || 'none'}. Supporting system test cases: ${s.tests.length ? idsShort(s.tests.map((t) => t.id), 10) : 'none yet'}.`, { refs: s.refs, assumption: s.assumption || undefined });
    if (s.questions.length) b.callout(`sc:${s.id}:blocked`, 'question', `Cannot be accepted until ${listText(s.questions.map((q) => `${q.id} (${q.data?.addressedTo ?? 'owner to be confirmed'})`))} ${s.questions.length === 1 ? 'is' : 'are'} answered. ${(() => { const u = s.tests.filter((t) => unconfirmedByQuestion(g, [t]).unconfirmed.length).length; return `${plural(u, 'supporting test case')} still ${u === 1 ? 'holds' : 'hold'}`; })()} an expected value marked [to be confirmed]. The questions are listed in full under "Outcomes that cannot be accepted yet".`, s.questions.map((q) => q.id));
    const loose = unsettled(s.tests);
    if (loose.length) b.callout(`sc:${s.id}:loose`, 'question', `To be confirmed by the business owner: the expected values in ${idsShort(loose.map((t) => t.id), 6)} are not agreed and no question has been raised for them yet.`);
  }

  // ---------- blocked outcomes ----------
  const blocked = scenarios.filter((s) => s.questions.length);
  if (blocked.length) {
    b.h('blocked', 1, 'Outcomes that cannot be accepted yet');
    b.p('blocked', 'These scenarios can be run, but their business outcome cannot be accepted until the question is answered, because the expected result is not agreed.');
    const byQ = new Map<string, { q: GraphNode<QuestionData>; sc: Scenario[] }>();
    for (const s of blocked) for (const q of s.questions) (byQ.get(q.id) ?? byQ.set(q.id, { q, sc: [] }).get(q.id)!).sc.push(s);
    b.table('blocked', ['Question', 'Addressed to', 'Status', 'Scenarios that cannot be accepted until it is answered'], sortById([...byQ.values()].map((x) => ({ ...x, id: x.q.id }))).map(({ q, sc }) => ({
      cells: [`${q.id}: ${q.data?.question ?? q.title}`, q.data?.addressedTo ?? 'To be confirmed', questionState(q) === 'open' ? 'Open' : 'Assumed, not confirmed', sc.map((x) => x.id).join(', ')],
      refs: [q.id],
    })));
    hintLastTable(b, { sheet: 'Blocked outcomes' });
  }

  // ---------- defects ----------
  b.h('defects', 1, 'Defect route');
  b.list('defects', [
    { text: 'The tester records the scenario as not accepted and logs a defect with the scenario id, what was expected, what happened and the evidence.' },
    { text: `The ${uatLead ? roleText(uatLead) : 'UAT lead'} confirms the defect, links it to the failing system test case and sets the severity (critical, high, medium or low, as defined in the test strategy).` },
    { text: `At the daily UAT check-in the ${po ? roleText(po) : signers[0] ? roleText(signers[0]) : 'business owner'} sets the priority and the delivery team agrees a fix date.` },
    { text: 'The fix is retested in system testing first, then the tester re-runs the whole scenario in UAT.' },
    { text: 'A defect the business owner agrees to live with is recorded as an accepted condition on the sign-off.' },
  ], true);

  // ---------- record ----------
  if (scenarios.length) {
    b.h('record', 1, 'Scenario record');
    b.table('record', ['Scenario', 'Business outcome', 'Run by', 'Accepted?', 'Tester', 'Date'], scenarios.map((s) => ({
      cells: [`${s.id} ${s.title}`, s.outcome[0] ?? '', listText(s.runBy), s.questions.length ? `Not until ${s.questions.map((q) => q.id).join(', ')} answered` : '', '', ''],
      refs: s.refs.slice(0, 1), assumption: s.assumption || undefined,
    })));
    hintLastTable(b, { wide: true, sheet: 'Scenario record', amber: 'the process flow behind the scenario was inferred and is not drawn in the source documents', amberMark: 'inferred flow' });
  }

  // ---------- sign-off ----------
  b.h('signoff', 1, 'Sign-off');
  b.p('signoff', 'Acceptance is signed by the organisation\'s own business owners once every scenario is accepted, or its failure is accepted with a recorded decision. Outside parties are informed of the result; they do not sign off.');
  const signRows = signers.length
    ? signers.map((p) => ({ cells: [roleText(p), nameText(p), '', '', ''] }))
    : [{ cells: ['Business owner (to be confirmed by the sponsor)', 'To be confirmed', '', '', ''], assumption: true }];
  b.table('signoff', ['Role', 'Name', 'Decision', 'Signature', 'Date'], signRows);
  hintLastTable(b, { sheet: 'Sign-off', amber: 'the signer is not named in the source documents and is to be confirmed by the sponsor', amberMark: 'to be confirmed' });
  const informed = team.filter((p) => p.external);
  if (informed.length) b.p('informed', `Informed of the result (outside parties): ${listText(informed.map((p) => personLabel(p)))}.`);
}
