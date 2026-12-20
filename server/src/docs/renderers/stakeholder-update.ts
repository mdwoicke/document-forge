// A two-minute update for the sponsor and business stakeholders: where the project stands, the decisions holding the
// team up (open blocking questions, questions accepted only as assumptions, conflicts and high issues: the same rule
// the Definition of Ready applies), the timeline by milestone, the main risks and what happens next. Plain words.
import type { Graph } from '../graph.ts';
import type { DocBuilder } from '../builder.ts';
import type { CapabilityData } from '../../../../shared/types.ts';
import { stories } from '../graph.ts';
import { purpose } from './common.ts';
import { plural, listText } from '../builder.ts';
import { longDate, peopleOf } from '../people.ts';
import { planOf, todayIso, schedulePosition, decisionsNeeded, allAssumed, ownerText } from './delivery.ts';
import { topRisks, testSentence, nextSteps, overallRag } from './status-report.ts';

export function render(b: DocBuilder, g: Graph): void {
  const today = todayIso();
  purpose(b, `A short update on ${g.project.name} for the sponsor and business stakeholders, as at ${longDate(today)}: where the project is, what needs a decision and what happens next.`);

  b.h('where', 1, 'In short');
  if (!g.nodes.length) {
    b.p('where', 'The project has been set up. The next step is to load the business requirements document so the team can start the analysis.');
    b.h('next', 1, 'Next');
    b.list('next', nextSteps(g, 3, today));
    return;
  }
  const plan = planOf(g);
  const ds = decisionsNeeded(g);
  const rag = overallRag(g, today);
  const pos = schedulePosition(g, today);
  // the top-level capabilities, or their children when there is only one top-level capability
  const allCaps = g.kind<CapabilityData>('capability');
  const tops = allCaps.filter((c) => !g.in(c.id, 'parent').some((p) => p.kind === 'capability'));
  const caps = tops.length === 1 ? (g.out<CapabilityData>(tops[0].id, 'parent').filter((c) => c.kind === 'capability').length ? g.out<CapabilityData>(tops[0].id, 'parent').filter((c) => c.kind === 'capability') : tops) : tops;
  const firstNeeded = ds.find((d) => d.needed)?.needed;
  const onPlan = rag.rag === 'Green' && pos.started;
  b.p('where', [
    plan.release.goLive ? `Go-live is planned for ${longDate(plan.release.goLive)}.` : 'A go-live date cannot be set yet because the work has not been sized.',
    pos.text,
    ds.length ? `${plural(ds.length, 'business decision')} ${ds.length === 1 ? 'is' : 'are'} holding the team up${firstNeeded ? `; the first ${firstNeeded.date < today ? 'was' : 'is'} needed by ${longDate(firstNeeded.date)}` : ''}.` : 'No decision is holding the team up.',
    onPlan ? 'The project is on plan.' : ds.length ? `Overall status: ${rag.rag}, mainly because of the decisions below.` : `Overall status: ${rag.rag}. ${rag.reason}`,
  ].join(' '));

  b.h('decisions', 1, 'Decisions needed');
  if (ds.length) {
    const shown = ds.slice(0, 8);
    b.p('decisions-intro', `The team cannot finish the work below until these are decided.${ds.some((d) => d.kind === 'accepted only as an assumption') ? ' Questions that were only accepted as working assumptions still need a real answer before the stories built on them are ready.' : ''}`);
    b.list('decisions', shown.map((d) => ({
      text: `${d.owner}: ${d.text.replace(/\s+/g, ' ')}${d.needed ? ` Needed by ${longDate(d.needed.date)}.` : ''}`, refs: d.refs, assumption: d.kind === 'accepted only as an assumption' || undefined,
    })));
    if (ds.length > shown.length) b.p('decisions-more', `${ds.length - shown.length} more decisions are listed in the ${g.settings.raidLabel || 'RAID'} log.`);
  } else b.p('decisions-none', 'No decision is holding the team up at the moment.');
  const late = peopleOf(g).actions.filter((a) => a.due && a.due < today);
  if (late.length) {
    b.p('actions-intro', `${plural(late.length, 'action')} from ${listText(peopleOf(g).meetingDocs)} ${late.length === 1 ? 'is' : 'are'} past due and not recorded as done:`);
    b.list('actions', late.map((a) => ({ text: `${ownerText(g, a.owner) || a.owner}: ${a.action.replace(/\.$/, '')} (${a.ref}, due ${longDate(a.due!)}).` })));
  }

  b.h('timeline', 1, 'Timeline');
  if (plan.release.goLive && plan.sprints.length) {
    const first = plan.sprints[0];
    const L = plan.settings.sprintLengthDays;
    const rows = [
      { cells: ['Build', `${longDate(first.start, true)} to ${longDate(plan.release.buildComplete, true)}`, `${plural(plan.release.sprintCount, L === 10 ? 'two-week sprint' : L === 5 ? 'one-week sprint' : `sprint of ${L} working days`, L === 10 ? 'two-week sprints' : L === 5 ? 'one-week sprints' : `sprints of ${L} working days`)}, each ending with a demonstration of the finished work`] },
      ...plan.release.milestones.filter((m) => m.key !== 'build-complete').map((m) => ({ cells: [m.name, m.start === m.end ? longDate(m.start, true) : `${longDate(m.start, true)} to ${longDate(m.end, true)}`, m.description] })),
    ];
    b.table('timeline', ['Milestone', 'Dates', 'What happens'], rows);
  } else b.p('timeline', stories(g).length ? 'Dates will be set once the work items are sized.' : 'Dates will be set once the work has been planned.');

  b.h('scope', 1, 'What the work covers');
  b.p('scope', `The business needs have been broken into ${plural(g.kind('requirement').length, 'requirement')}${caps.length ? ` across ${plural(caps.length, 'area')}: ${listText(caps.map((c) => c.title))}` : ''}.`, { refs: caps.map((c) => c.id), assumption: allAssumed(g, caps.map((c) => c.id)) });
  if (g.hasResults) b.p('testing', `Testing: ${testSentence(g)}`);

  const risks = topRisks(g, 3);
  if (risks.length) {
    b.h('risks', 1, 'Risks to watch');
    b.list('risks', risks.map((r) => ({ text: `${r.title}. What we are doing: ${r.data.mitigation}` })));
  }

  b.h('next', 1, 'Next');
  const steps = nextSteps(g, 3, today);
  b.list('next', steps.length ? steps.map((x) => ({ ...x, assumption: allAssumed(g, x.refs) })) : [{ text: 'Keep tracking testing until the release is ready.' }]);
}
