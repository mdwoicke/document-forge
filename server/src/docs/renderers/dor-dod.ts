import type { Graph } from '../graph.ts';
import type { DocBuilder } from '../builder.ts';
import type { GraphNode, BacklogData, RequirementData, DataElementData, ComponentData, QuestionData } from '../../../../shared/types.ts';
import { stories, requirementsOf } from '../graph.ts';
import { purpose, PRODUCED_BY } from './common.ts';
import { plural, listText } from '../builder.ts';
import { nfrCategory, NFR_CATEGORIES, targetOf } from './nfr.ts';
import { unresolvedRequirements } from '../signals.ts';
import { decisionsNeeded, ownerText, neededText, allAssumed } from './delivery.ts';
import { projectRoles } from './raci.ts';
import { resultLabel } from './rtm.ts';
import { signalFor, signalQuestionIds, duplicatesByStory, MAX_STORY_POINTS } from '../signals.ts';

export function render(b: DocBuilder, g: Graph): void {
  const story = g.settings.levelNames.l3 || 'Story';
  const s = story.toLowerCase();
  const scale = g.settings.estimateScale === 'tshirt' ? 'T-shirt sizes (S, M, L, XL)' : 'story points on the Fibonacci scale';
  // a story must fit what the team actually completes in a sprint: the velocity, never more than the capacity
  const capacity = Math.min(g.settings.velocityAssumption || g.settings.teamCapacityPerSprint, g.settings.teamCapacityPerSprint || g.settings.velocityAssumption);
  purpose(b, `These checklists set when a ${s} of ${g.project.name} is ready to enter a sprint and when it can be called done. The readiness and done tables apply them to the current backlog.`);

  b.h('dor', 1, 'Definition of Ready');
  b.list('dor', [
    { text: `The ${s} traces to at least one approved requirement.` },
    { text: `It is written as "As a ..., I want ..., so that ..." and has at least one Given/When/Then acceptance criterion.` },
    { text: `It is estimated in ${scale}, is no larger than ${MAX_STORY_POINTS} points (larger stories are split before sprint planning), and so fits well inside one sprint at the planned velocity of ${capacity} points.` },
    { text: 'Its dependencies are known and either done or planned earlier.' },
    { text: 'No blocking question is open against its requirements, none is only accepted as an assumption, and no conflict between its requirements is unresolved.' },
    { text: 'Test cases for its acceptance criteria exist or are planned.' },
  ]);

  const sts = stories(g);
  b.h('ready', 1, 'Readiness of the current backlog');
  if (!sts.length) b.missing('ready', 'No stories have been written yet.', PRODUCED_BY.backlog);
  else {
    const dups = duplicatesByStory(g);
    const rows = sts.map((n) => {
      const reqs = requirementsOf(g, n.id);
      const ac = (n.data?.acceptance ?? []).length > 0;
      const est = !!n.data?.estimate?.points;
      const pts = n.data?.estimate?.points ?? 0;
      const fits = est && pts <= capacity;
      const oversize = est && pts > MAX_STORY_POINTS;
      const signal = signalFor(g, n.id);
      const qids = signal ? signalQuestionIds(signal) : [];
      const invest = (n.data?.invest?.failures ?? []).filter((f) => !(oversize && /^Small:/.test(f)));
      const dup = dups.get(n.id) ?? [];
      const ready = reqs.length > 0 && ac && fits && !oversize && !signal && !invest.length;
      const questionText = signal
        ? [...[...new Map(signal.conflicts.map((c) => { const [x, y] = [c.requirement, c.other].sort((p, q) => p.localeCompare(q, 'en', { numeric: true })); return [`${x}|${y}`, `unresolved conflict ${x} / ${y}${c.question ? ` (${c.question})` : ''}`] as const; })).values()],
          ...signal.questions.map((q) => `${q.id} "${q.question}" is ${q.state === 'open' || !q.assumed ? 'still open' : `only accepted as an assumption (${q.assumed})`}`)]
        : [];
      const issues = [!reqs.length && 'no requirement', !ac && 'no acceptance criteria', !est && 'not estimated', oversize && `${pts} points is more than ${MAX_STORY_POINTS}: split before sprint planning`,
        est && !fits && 'larger than a sprint', ...questionText, ...invest, dup.length && `possible duplicate of ${dup.join(', ')}`].filter(Boolean).join('; ');
      const status = ready ? 'Ready' : signal ? `Not ready: open question ${qids.join(', ') || signal.conflicts.map((c) => `conflict with ${c.other}`).join(', ')}` : 'Not ready';
      return { cells: [n.id, n.title, reqs.length ? 'Yes' : 'No', ac ? 'Yes' : 'No', est ? `${pts}` : 'No', status, issues || 'None'],
        refs: [...reqs.map((x) => x.id), ...qids, ...dup], assumption: signal?.questions.some((q) => q.state === 'assumed') || undefined,
        tag: ready ? (dup.length ? 'POSSIBLE DUPLICATE' : undefined) : signal ? 'OPEN QUESTION' : 'NOT READY' };
    });
    const readyCount = rows.filter((r) => r.cells[5] === 'Ready').length;
    const resting = rows.filter((r) => r.tag === 'OPEN QUESTION').length;
    const dupCount = sts.filter((x) => dups.has(x.id)).length;
    b.p('ready-summary', `${readyCount} of ${plural(sts.length, s, /[^aeiou]y$/i.test(s) ? `${s.slice(0, -1)}ies` : `${s}s`)} meet the Definition of Ready.${resting ? ` ${resting} rest on a blocking question that is open or only accepted as an assumption, or on an unresolved conflict, and are not ready until it is answered.` : ''}${dupCount ? ` ${dupCount} may duplicate a ${s} in another epic; check them at refinement before both are built.` : ''}`, { refs: sts.map((x) => x.id) });
    b.table('ready', [story, 'Title', 'Requirement', 'Acceptance criteria', 'Estimate', 'Ready', 'What is missing'], rows);
  }

  definitionOfDone(b, g, s);
  conflictsOnce(b, g);

  if (sts.length) {
    b.h('done', 1, 'Done check for the current backlog');
    b.table('done', [story, 'Title', 'Tests', 'Latest results', 'Done by tests'], sts.map((n: GraphNode<BacklogData>) => {
      const ts = g.in(n.id, 'tests').filter((t) => t.kind === 'test');
      const allPass = ts.length > 0 && ts.every((t) => g.results.get(t.id)?.status === 'passed');
      const signal = signalFor(g, n.id);
      const qids = signal ? signalQuestionIds(signal) : [];
      const done = !allPass ? 'No' : signal ? `Not done: tests pass, but ${qids.length ? `open question ${qids.join(', ')}` : 'a conflict'} is unresolved` : 'Yes';
      return { cells: [n.id, n.title, ts.map((t) => t.id).join(', ') || 'None', ts.map((t) => `${t.id}: ${resultLabel(g, t.id)}`).join('; ') || 'No tests', done], refs: [...ts.map((t) => t.id), ...qids],
        tag: signal ? 'OPEN QUESTION' : undefined, assumption: signal ? true : undefined };
    }));
  }
}

/** Story-level Definition of Done, made specific from the project's security, quality and deployment data, then the release-level rules. */
function definitionOfDone(b: DocBuilder, g: Graph, s: string): void {
  const e = g.settings.exitCriteria;
  const reqs = g.kind<RequirementData>('requirement').filter((r) => r.data?.priority !== 'wont');
  const nfrs = reqs.filter((r) => r.data?.type === 'non-functional' || r.data?.type === 'constraint');
  const byCat = new Map<string, GraphNode<RequirementData>[]>();
  for (const r of nfrs) { const c = nfrCategory(r); if (c === 'other' || c === 'dependency') continue; (byCat.get(c) ?? byCat.set(c, []).get(c)!).push(r); }
  const pii = g.kind<DataElementData>('data-element').filter((d) => d.data?.pii);
  const comps = g.kind<ComponentData>('component').filter((c) => c.data?.changeType === 'new' || c.data?.changeType === 'changed');
  const systems = [...new Set(comps.map((c) => c.data?.system).filter((x): x is string => !!x))];
  const ids = (list: GraphNode[], n = 6) => `${list.slice(0, n).map((r) => r.id).join(', ')}${list.length > n ? ` and ${list.length - n} more in the Non-Functional Requirements document` : ''}`;
  const sample = (list: GraphNode<RequirementData>[]) => [...new Set(list.map((r) => targetOf(r.data?.statement ?? r.title)).filter((x): x is string => !!x).flatMap((t) => t.split('; ')))].slice(0, 5);

  b.h('dod', 1, 'Definition of Done');
  b.p('dod-intro', `A ${s} is done when every item below is true. The items in the second half come from this project's own requirements and design, and apply when the ${s} touches what they name.`);
  const items: { text: string; refs?: string[]; assumption?: boolean }[] = [
    { text: 'Code and configuration are reviewed by another team member and merged.' },
    { text: 'Every acceptance criterion is demonstrated.' },
    { text: 'The linked test cases are run and pass, and the evidence (the result file or screenshots of each run) is attached to the story; automated tests run in the build.' },
    { text: `No critical or high defect is open against the ${s}; a medium or low defect left open is accepted by the product owner and logged.` },
  ];
  const sec = (byCat.get('security') ?? []).filter((r) => !unresolvedRequirements(g).has(r.id));
  if (sec.length || pii.length) {
    const t = sample(sec);
    items.push({ text: `Security and privacy: where the ${s} handles personal data${pii.length ? ` (${plural(pii.length, 'field')} are marked personal in the data dictionary, for example ${listText(pii.slice(0, 3).map((d) => d.data?.name ?? d.title))})` : ''}, the security requirements it touches are met and checked${sec.length ? `: ${ids(sec)}${t.length ? ` (${t.join(', ')})` : ''}` : ''}. No personal data appears in logs, test evidence, screenshots or e-mails; test data is masked or synthetic.`, refs: sec.slice(0, 6).map((r) => r.id) });
  } else items.push({ text: 'Security and privacy: no security requirement or personal data field is recorded yet. To be confirmed by the Information Security Officer before the first sprint.', assumption: true });
  // a target on either side of an unresolved conflict, or behind an unanswered blocking question, is not a check yet
  const open = unresolvedRequirements(g);
  const why = (r: GraphNode) => { const u = open.get(r.id)!; return [...u.conflicts.map((c) => `conflicts with ${c.other}${c.question ? `, ${c.question}` : ''}`), ...u.questions.filter((q) => !u.conflicts.some((c) => c.question === q.id)).map((q) => `${q.id} open`)].join('; '); };
  for (const c of NFR_CATEGORIES.filter((x) => x.key !== 'security' && x.key !== 'usability' && x.key !== 'outcome')) {
    const all = byCat.get(c.key) ?? [];
    const list = all.filter((r) => !open.has(r.id));
    const held = all.filter((r) => open.has(r.id));
    if (list.length) {
      const t = sample(list);
      items.push({ text: `${c.title}: the checks for ${ids(list, 4)}${t.length ? ` (${t.join(', ')})` : ''} pass for the parts of the solution the ${s} changes, measured in the integrated test environment.`, refs: list.slice(0, 4).map((r) => r.id) });
    }
    if (held.length) items.push({ text: `${c.title}, not yet a check: ${held.slice(0, 4).map((r) => `${r.id} (${why(r)})`).join('; ')}${held.length > 4 ? ` and ${held.length - 4} more` : ''}. The target is unsettled, so none of its figures is used here until the decision is made.`, refs: held.slice(0, 4).map((r) => r.id), assumption: true });
  }
  items.push(comps.length
    ? { text: `Deployment: the deployment steps and configuration for the components the ${s} changes are scripted and kept in source control${systems.length ? ` (${plural(comps.length, 'new or changed component')} across ${listText(systems)})` : ''}, and the Operations Runbook and the Cutover and Rollback Plan are updated for any new job, alert, file or manual step.` }
    : { text: 'Deployment: the deployment steps are scripted and the Operations Runbook is updated for any new job, alert or manual step.' });
  items.push({ text: 'The design documents affected by the change are updated, and edits to generated documents are accepted.' });
  items.push({ text: `No blocking question behind the ${s} is still open or only accepted as an assumption.` });
  items.push({ text: 'The product owner accepts the work during the sprint. The sprint review is for feedback, not a gate for acceptance.' });
  b.list('dod', items.map((i) => ({ ...i, assumption: i.assumption || allAssumed(g, i.refs) })));

  b.h('release-dod', 1, 'Definition of Done for a release');
  const roles = projectRoles(g);
  const sponsor = roles.find((r) => r.group === 'sponsor');
  const support = roles.find((r) => r.group === 'support');
  b.list('release-dod', [
    { text: `At least ${e.minExecutedPct}% of the planned test cases are executed and at least ${e.minPassPct}% of those pass.` },
    { text: `No more than ${e.maxOpenCritical} critical and ${e.maxOpenHigh} high defects are open across the release, each with an agreed workaround.` },
    { text: `No more than ${e.maxFlaky} tests are flaky (passing and failing on the same build).` },
    ...(e.requireAllMustHaveCovered ? [{ text: 'Every Must-have requirement is covered by at least one passing test.' }] : []),
    { text: `User acceptance testing is signed off by the ${sponsor ? ownerText(g, sponsor.role) : 'business sponsor (to be named)'}.`, assumption: !sponsor || undefined },
    { text: 'The cutover and rollback steps have been rehearsed, and the go/no-go decision is recorded.' },
    { text: `The Operations Runbook is handed over to ${support ? ownerText(g, support.role) : 'the support team (to be named)'}, and hypercare is staffed.`, assumption: !support || undefined },
    { text: 'Every blocking question is answered by a person; none is left only as an accepted assumption.' },
  ]);
}

/** Each unresolved conflict once, by requirement ids, with the question that settles it and the stories it holds up. */
function conflictsOnce(b: DocBuilder, g: Graph): void {
  const conflicts = decisionsNeeded(g).filter((d) => d.kind === 'conflict');
  if (!conflicts.length) return;
  b.h('conflicts', 1, 'Conflicts to settle before the stories are ready');
  b.table('conflicts', ['Conflict', 'Question that settles it', 'Owner', 'Needed by', 'Stories held up'], conflicts.map((c) => {
    const held = stories(g).filter((st) => { const sig = signalFor(g, st.id); return !!sig?.conflicts.some((x) => c.refs.includes(x.requirement) && c.refs.includes(x.other)); }).map((x) => x.id);
    const q = c.refs.find((r) => g.get(r)?.kind === 'question');
    return { cells: [c.id, q ? `${q}: ${g.get<QuestionData>(q)!.data.question}` : c.text, c.owner, neededText(c.needed) || 'Not in a planned sprint', held.join(', ') || 'None'], refs: c.refs, assumption: true };
  }));
}
