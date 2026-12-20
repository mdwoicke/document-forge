// One-page status report: overall RAG with its reason, go-live and schedule position, scope, readiness, test progress
// described truthfully, the top risks and issues, the decisions needed and the next steps from the plan and RAID log.
import type { Graph } from '../graph.ts';
import type { DocBuilder } from '../builder.ts';
import type { GraphNode, NodeKind, RiskData, TestData } from '../../../../shared/types.ts';
import { purpose, PRODUCED_BY } from './common.ts';
import { plural, cap, listText } from '../builder.ts';
import { stories, requirementsOf } from '../graph.ts';
import { signalFor, MAX_STORY_POINTS } from '../signals.ts';
import { peopleOf, longDate } from '../people.ts';
import { planOf, todayIso, schedulePosition, decisionsNeeded, raidId, raidTitle, ownerText, neededText, raisedBy, neededBy, dueFromText, allAssumed, raidOwner, type DecisionNeeded } from './delivery.ts';

export const KIND_NAMES: [NodeKind, string, string][] = [
  ['requirement', 'Requirements', 'requirement'], ['capability', 'Capabilities', 'capability'], ['component', 'Components', 'component'],
  ['interface', 'Interfaces', 'interface'], ['data-element', 'Data elements', 'data element'], ['mapping', 'Mappings', 'mapping'],
  ['flow', 'Process flows', 'process flow'], ['backlog', 'Backlog items', 'backlog item'], ['test', 'Test cases', 'test case'],
  ['risk', 'RAID items', 'RAID item'], ['question', 'Questions', 'question'], ['term', 'Glossary terms', 'glossary term'], ['section', 'Specification sections', 'specification section'],
];

const SCORE = { low: 1, medium: 2, high: 3 } as const;

/** Risks, issues and dependencies by weight: an issue has already happened, so it counts as certain. */
export function topRisks(g: Graph, n: number): GraphNode<RiskData>[] {
  const w = (r: GraphNode<RiskData>) => (r.data?.raidType === 'issue' ? 3 : SCORE[r.data?.probability] ?? 1) * (SCORE[r.data?.impact] ?? 1);
  return g.kind<RiskData>('risk').filter((r) => r.data?.raidType !== 'assumption')
    .sort((a, c) => w(c) - w(a) || a.id.localeCompare(c.id, 'en', { numeric: true })).slice(0, n);
}

export function testProgress(g: Graph) {
  const tests = g.kind<TestData>('test');
  const st = (s: string) => tests.filter((t) => g.results.get(t.id)?.status === s).length;
  const executed = tests.filter((t) => g.results.has(t.id)).length;
  return { planned: tests.length, executed, passed: st('passed'), failed: st('failed'), blocked: st('blocked'), skipped: st('skipped'), flaky: st('flaky'), notRun: tests.length - executed };
}

/** One truthful sentence on test progress: how many have results, and whether those results can be from the system being built. */
export function testSentence(g: Graph): string {
  const tp = testProgress(g);
  if (!tp.planned) return 'No test cases have been written yet.';
  if (!g.hasResults || !tp.executed) return `${plural(tp.planned, 'test case')} written, none run yet.`;
  const plan = planOf(g);
  const start = plan.sprints[0]?.start;
  const dates = [...g.results.values()].map((r) => r.ranAt.slice(0, 10)).filter(Boolean).sort();
  const before = start ? dates.filter((d) => d < start).length : 0;
  const base = `${tp.executed} of ${tp.planned} test cases have a recorded result (${tp.passed} passed, ${tp.failed} failed${tp.blocked ? `, ${tp.blocked} blocked` : ''})`;
  const span = dates[0] === dates[dates.length - 1] ? `on ${longDate(dates[0], true)}` : `between ${longDate(dates[0], true)} and ${longDate(dates[dates.length - 1], true)}`;
  if (start && before === dates.length) return `${base}, but every result was recorded ${span}, before build sprint 1 starts on ${longDate(start, true)}. They are reference results, not runs against the build, which has not been tested yet.`;
  if (start && before) return `${base}. ${before} of these results were recorded before build sprint 1 started on ${longDate(start, true)} and are reference results; the rest come from runs during the build.`;
  return `${base}, from runs against the build.`;
}

export interface Rag { rag: 'Red' | 'Amber' | 'Green'; reason: string }

/**
 * The overall rating, by a stated rule: Red when a decision is overdue against the sprint that needs it, a story
 * cannot be placed in the plan, or there is no go-live date; Amber when any decision is still needed, a kickoff action is
 * past due, or a risk is rated high for both probability and impact; Green otherwise.
 */
export function overallRag(g: Graph, today = todayIso()): Rag {
  const plan = planOf(g);
  const ds = decisionsNeeded(g);
  const overdue = ds.filter((d) => d.needed && d.needed.date < today);
  const firstSprint = plan.sprints[0];
  const soon = firstSprint ? ds.filter((d) => d.needed && d.needed.date <= firstSprint.start && d.needed.date >= today) : [];
  const late = peopleOf(g).actions.filter((a) => a.due && a.due < today);
  const hh = g.kind<RiskData>('risk').filter((r) => r.data?.raidType === 'risk' && r.data?.probability === 'high' && r.data?.impact === 'high');
  if (!stories(g).length) return { rag: 'Amber', reason: 'The backlog has not been written yet, so there is no plan to report against.' };
  if (!plan.release.goLive) return { rag: 'Red', reason: 'No go-live date can be set: the stories are not estimated or cannot be placed in sprints.' };
  if (overdue.length) return { rag: 'Red', reason: `${plural(overdue.length, 'decision')} ${overdue.length === 1 ? 'was' : 'were'} needed before work already planned has started (${overdue.slice(0, 4).map((d) => d.id).join(', ')}${overdue.length > 4 ? ' and others' : ''}).` };
  if (plan.unplaceable.length) return { rag: 'Red', reason: `${plural(plan.unplaceable.length, 'story', 'stories')} cannot be placed in the plan.` };
  const parts: string[] = [];
  if (ds.length) parts.push(`${plural(ds.length, 'decision')} needed${soon.length && firstSprint ? ` (${soon.length} by ${longDate(firstSprint.start, true)})` : ''}`);
  if (late.length) parts.push(`${plural(late.length, 'meeting action')} past due`);
  if (hh.length) parts.push(`${plural(hh.length, 'risk')} rated high on probability and impact`);
  if (parts.length) return { rag: 'Amber', reason: `${cap(listText(parts))}.` };
  return { rag: 'Green', reason: 'No decision is outstanding, no action is past due and no risk is rated high for both probability and impact.' };
}

/** Next steps from the sprint plan and the RAID log, most urgent first. */
export function nextSteps(g: Graph, max = 5, today = todayIso(), short = false): { text: string; refs?: string[] }[] {
  const out: { text: string; refs?: string[] }[] = [];
  if (!g.nodes.length) return [{ text: 'Upload the business requirements document (BRD or FRD) so the analysis can start.' }];
  const plan = planOf(g);
  const ds = decisionsNeeded(g);
  const next = plan.sprints.find((s) => s.start >= today);
  const firstDue = short ? firstDecisions(ds).filter((d) => d.needed) : ds.filter((d) => d.needed).slice(0, 4);
  if (firstDue.length && short) {
    const rest = ds.length - firstDecisions(ds).length;
    const ids = firstDue.map((d) => d.id.replace(/ \(conflict: .*\)$/, ''));
    // the ids are in the text, so the step cites them without a separate sources line
    out.push({ text: `Settle ${listText(ids)} by ${longDate(firstDue[firstDue.length - 1].needed!.date, true)}${rest > 0 ? `; ${rest} more, due later, are in the ${g.settings.raidLabel || 'RAID'} log` : ''}.`, refs: ids.filter((x) => g.get(x)) });
  }
  else if (firstDue.length) out.push({ text: `Get the decisions needed first: ${firstDue.map((d) => `${d.id.replace(/ \(conflict: .*\)$/, '')} (${d.owner}, by ${longDate(d.needed!.date, true)})`).join('; ')}.`, refs: [...new Set(firstDue.flatMap((d) => d.refs))] });
  if (next) out.push({ text: `Hold sprint ${next.number} planning on ${longDate(next.start)}: ${plural(next.stories.length, 'story', 'stories')}, ${next.points} points.`, refs: short ? undefined : next.stories.map((s) => s.id).slice(0, 12) });
  const late = peopleOf(g).actions.filter((a) => a.due && a.due < today);
  if (late.length) out.push({ text: `Confirm with the owners whether the past-due meeting actions ${late.map((a) => a.ref).join(', ')} are done.` });
  const undated = g.kind<RiskData>('risk').filter((r) => r.data?.raidType === 'dependency' && !neededBy(g, raisedBy(g, r.id)) && !dueFromText(g, r));
  if (undated.length) out.push({ text: `Agree a dated milestone for ${listText(undated.map((r) => `${raidId(r)} (${raidTitle(r).toLowerCase()})`))} with the ${raidOwner(g, undated[0])}.`, refs: short ? undefined : undated.flatMap((r) => raisedBy(g, r.id)).slice(0, 8) });
  const notReady = stories(g).filter((s) => signalFor(g, s.id) && plan.sprints[0]?.stories.some((x) => x.id === s.id));
  if (notReady.length) out.push({ text: `Settle the questions behind the ${plural(notReady.length, 'sprint 1 story', 'sprint 1 stories')} that are not ready (${notReady.map((s) => s.id).join(', ')}), or swap them for ready stories.`, refs: notReady.map((s) => s.id) });
  if (!plan.sprints.length && stories(g).length) out.push({ text: 'Estimate the stories so the sprint plan and go-live date can be set.' });
  return out.slice(0, max);
}

/** The decisions to show: every one due by the earliest date any is due (never cut short), and at least three. */
export function firstDecisions(ds: DecisionNeeded[]): DecisionNeeded[] {
  const first = ds.find((d) => d.needed)?.needed?.date;
  const due = first ? ds.filter((d) => d.needed && d.needed.date <= first) : [];
  return due.length >= 3 ? due : ds.slice(0, 3);
}

const KIND_LABEL: Record<DecisionNeeded['kind'], string> = { conflict: 'Conflict', 'high issue': 'High issue', 'open question': 'Open question', 'accepted only as an assumption': 'Assumed, not decided' };

/** The decision itself: the question sentence, without the background or the working-assumption note. */
export function shortDecision(text: string): string {
  const t = text.replace(/\s*\(working assumption[^)]*\)\s*$/, '').trim();
  const parts = t.split(/(?<=[.!?])\s+/);
  const firstQ = parts.findIndex((x) => x.trim().endsWith('?'));
  let out = firstQ < 0 ? t : parts.slice(firstQ).filter((x) => x.trim().endsWith('?')).join(' ');
  // a short question ("Which period applies?") keeps the sentence before it, which says what it is about
  if (firstQ > 0 && out.length < 60) out = `${parts[firstQ - 1]} ${out}`;
  // figures quoted from the requirements in brackets are detail for the RAID log ("(30 in REQ-024, 120 in REQ-079)")
  return out.replace(/\s*\([^)]*\b[A-Z]{2,4}-\d+[^)]*\)/g, '').replace(/\s+/g, ' ').trim();
}

/** "2 conflicts, 1 high issue, 13 accepted only as an assumption". */
export function decisionMix(ds: DecisionNeeded[]): string {
  const label: [DecisionNeeded['kind'], string, string][] = [['conflict', 'conflict', 'conflicts'], ['high issue', 'high issue', 'high issues'], ['open question', 'open question', 'open questions'], ['accepted only as an assumption', 'question accepted only as an assumption', 'questions accepted only as an assumption']];
  return label.map(([k, one, many]) => { const n = ds.filter((d) => d.kind === k).length; return n ? `${n} ${n === 1 ? one : many}` : ''; }).filter(Boolean).join(', ');
}

export function render(b: DocBuilder, g: Graph): void {
  const today = todayIso();
  purpose(b, `Status of ${g.project.name} on ${longDate(today)}.`);
  if (!g.nodes.length) {
    b.h('overall', 1, 'Overall status');
    b.missing('produced', 'Nothing has been produced yet.', PRODUCED_BY.requirement);
    b.h('next', 1, 'Next steps');
    b.list('next', nextSteps(g), true);
    return;
  }
  const plan = planOf(g);
  const rag = overallRag(g, today);
  const sts = stories(g);
  const points = sts.reduce((n, s) => n + (s.data?.estimate?.points ?? 0), 0);
  const ready = sts.filter((s) => requirementsOf(g, s.id).length && (s.data?.acceptance ?? []).length && s.data?.estimate?.points && (s.data.estimate.points <= MAX_STORY_POINTS) && !signalFor(g, s.id)).length;
  const ds = decisionsNeeded(g);

  b.h('overall', 1, 'Overall status');
  b.callout('rag', rag.rag === 'Red' ? 'risk' : 'info', `Overall: ${rag.rag}. ${rag.reason}`);
  const ragBlock = b.blocks[b.blocks.length - 1];
  if (ragBlock.t === 'callout') ragBlock.rag = rag.rag.toLowerCase() as 'red' | 'amber' | 'green'; // drawn in the status colour
  const story = (g.settings.levelNames.l3 || 'Story').toLowerCase();
  const plural3 = /[^aeiou]y$/.test(story) ? `${story.slice(0, -1)}ies` : `${story}s`;
  const hyper = plan.release.milestones.find((m) => m.key === 'hypercare');
  const ran = g.hasResults && testProgress(g).executed > 0;
  // the sprint plan's view: no sprint 1 story can lead when each rests on, or waits for, an unsettled one
  const s1Blocked = !!plan.sprints[0]?.stories.length && plan.sprints[0].stories.every((x) => (x as { ready?: boolean }).ready === false);
  b.table('facts', ['Measure', 'Position'], [
    // one row: where the build is now, when it completes and when it goes live
    { cells: ['Schedule', plan.release.goLive ? `${schedulePosition(g, today).text.replace(/^Build is in /, 'In ')}${plan.release.buildComplete ? ` Build completes ${longDate(plan.release.buildComplete, true)};` : ''} go-live ${longDate(plan.release.goLive, true)}${hyper ? `, hypercare to ${longDate(hyper.end, true)}` : ''}.` : `${schedulePosition(g, today).text} Go-live not set: the stories are not yet estimated.`], assumption: !plan.release.goLive || undefined },
    // with no result recorded, test progress is one short sentence and shares the scope row
    { cells: [ran ? 'Scope' : 'Scope and tests', `${plural(sts.length, story, plural3)}, ${points} points${plan.totals.afterGoLive ? ` (${plan.totals.afterGoLive} after go-live)` : ''}${plan.unplaceable.length ? `, ${plan.unplaceable.length} not placeable` : ''}, from ${plural(g.kind('requirement').length, 'requirement')}; ${ready} meet the Definition of Ready${s1Blocked ? '; none can start until the stories they wait on clear' : ''}.${ran ? '' : ` ${testSentence(g)}`}`] },
    ...(ran ? [{ cells: ['Test progress', testSentence(g)] }] : []),
  ]);

  b.h('risks', 1, 'Top risks and issues');
  const top = topRisks(g, 5);
  if (top.length) b.table('risks', ['ID', 'Risk or issue', 'Rating', 'Owner'], top.map((r) => ({
    cells: [raidId(r), raidTitle(r), r.data.raidType === 'issue' ? `Issue, ${r.data.impact} severity` : `${cap(r.data.probability)} probability, ${r.data.impact} impact`, raidOwner(g, r).replace(/, per action [A-Z]*-?\d+$/, '')],
    assumption: allAssumed(g, raisedBy(g, r.id).slice(0, 2)), // the RAID id is the reference; the log carries the requirements
  })));
  else b.missing('risks', 'No risks have been recorded yet.', PRODUCED_BY.risk);

  b.h('decisions', 1, 'Decisions needed');
  const shown = firstDecisions(ds);
  if (shown.length) {
    b.table('decisions', ['ID', 'Decision', 'Owner', 'Needed by'], shown.map((d: DecisionNeeded) => ({ cells: [d.id.replace(/ \(conflict: .*\)$/, ''), shortDecision(d.text), d.owner.replace(/^(.+) \(([^)]+)\)$/, '$2, $1'), d.needed ? longDate(d.needed.date, true) : 'To be confirmed'], assumption: !d.needed || d.kind === 'accepted only as an assumption' || undefined }))); // the ID column is the source; the RAID log carries the requirements
  } else b.p('decisions-none', 'No decision is outstanding.');

  b.h('next', 1, 'Next steps');
  b.list('next', nextSteps(g, 3, today, true).map((x) => ({ ...x, assumption: allAssumed(g, x.refs) })), true);
}
