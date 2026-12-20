import type { Graph } from '../graph.ts';
import type { DocBuilder } from '../builder.ts';
import type { QuestionData } from '../../../../shared/types.ts';
import { purpose } from './common.ts';
import { listText, plural, cap } from '../builder.ts';
import { addWorkingDays, fmtDate } from '../../plan/planner.ts';
import { isBusinessDay, HOLIDAY_CALENDAR } from '../../plan/holidays.ts';
import { keyOf } from '../../stakeholders/extract.ts';
import { longDate } from '../people.ts';
import { planOf, storiesUnder, raisedBy, holderOf, roleDisplay, externalLanes, GROUP_LABEL, allAssumed, type RoleGroup } from './delivery.ts';
import { projectRoles } from './raci.ts';
import { peopleLanes } from './training-change.ts';

function duration(min: number): string {
  const m = Math.max(15, Math.round(min / 15) * 15);
  const h = Math.floor(m / 60); const r = m % 60;
  if (!h) return `${r} minutes`;
  return r ? `${h} hours ${r} minutes`.replace(/^1 hours/, '1 hour') : `${h} ${h === 1 ? 'hour' : 'hours'}`;
}

const toDate = (iso: string) => { const [y, m, d] = iso.split('-').map(Number); return new Date(Date.UTC(y, m - 1, d)); };
/**
 * The working day `day` (1-based) of a sprint on the plan's holiday calendar (weekends, US federal holidays on their
 * observed dates and the year-end break): the day-th business day from the sprint start, kept inside the sprint so a
 * review never falls after the sprint ends.
 */
function sprintDay(start: string, day: number, end?: string): string {
  const days: string[] = [];
  for (let x = toDate(start); !end || fmtDate(x) <= end; x = new Date(x.getTime() + 86400000)) {
    if (isBusinessDay(x)) days.push(fmtDate(x));
    if (days.length >= day) break;
    if (days.length === 0 && end && fmtDate(x) > end) break;
  }
  if (days.length) return days[Math.min(day, days.length) - 1];
  return fmtDate(addWorkingDays(toDate(start), day - 1));
}

const WEEKDAY = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const weekday = (iso: string) => WEEKDAY[new Date(`${iso}T00:00:00Z`).getUTCDay()];

export function render(b: DocBuilder, g: Graph): void {
  const L = Math.max(1, Math.round(g.settings.sprintLengthDays || 10));
  const compressed = L <= 3;
  const plan = planOf(g);
  const roles = projectRoles(g);
  const inGroup = (gr: RoleGroup) => roles.filter((r) => r.group === gr);
  const named = (gr: RoleGroup[]) => roles.filter((r) => gr.includes(r.group) && r.people !== 'To be named' && !r.people.startsWith('Named in the source')).map((r) => `${r.people} (${r.role})`);
  purpose(b, `This document sets the Scrum events for ${g.project.name}: a calendar built from the sprint plan, who attends each event, how long it lasts and what it covers. Sprints are ${L} working days long. ${compressed ? 'Because the sprints are very short, the events are compressed and the review and retrospective are combined.' : 'Timeboxes are scaled from the Scrum Guide maximums for a one-month sprint in proportion to the sprint length.'}`);

  // ---------- the Scrum roles
  b.h('roles', 1, 'Product owner and Scrum master');
  const po = roles.find((r) => keyOf(r.role) === 'product owner');
  const sm = roles.find((r) => /\bscrum master\b/.test(keyOf(r.role)));
  const pm = inGroup('delivery').find((r) => !/scrum master/i.test(r.role));
  const who = (r: typeof po) => (!r ? 'To be named' : r.people === 'To be named' ? `${r.role}, person to be named` : r.people.startsWith('Named in the source') ? `${r.role}, name withheld in the source` : `${r.people} (${r.role})`);
  b.table('scrum-roles', ['Scrum role', 'Who', 'Where it comes from'], [
    { cells: ['Product owner', who(po), po ? po.where : 'No role called Product Owner is named in the source documents.'], assumption: !po || po.people === 'To be named' || undefined },
    { cells: ['Scrum master', who(sm), sm ? sm.where : `No Scrum master is named.${pm ? ` The ${pm.role} runs the events until one is appointed.` : ''}`], assumption: !sm || sm.people === 'To be named' || undefined },
    ...(pm ? [{ cells: ['Delivery lead', who(pm), pm.where] }] : []),
  ]);
  const ownerSystem = roles.find((r) => /product owner/i.test(r.role) && keyOf(r.role) !== 'product owner');
  if (ownerSystem) b.p('system-po', `${ownerSystem.role} owns a source system; that role is consulted at refinement for changes to that system, and is not the Scrum product owner.`);

  // ---------- event definitions
  const f = L / 20;
  const reviewGroups: RoleGroup[] = ['product-owner', 'sponsor', 'operations', 'analyst', 'build', 'test'];
  type C = { key: string; name: string; day: (start: string, end: string) => string; when: string; box: string; groups: RoleGroup[]; agenda: string[] };
  const cs: C[] = compressed ? [
    { key: 'planning', name: 'Sprint planning', when: 'Day 1, first thing', day: (s, e) => sprintDay(s, 1, e), box: L === 2 ? '30 minutes' : '45 minutes', groups: ['product-owner', 'delivery', 'build', 'test'],
      agenda: ['Confirm the sprint goal in one sentence.', 'Pull the top-ranked ready stories up to capacity.', 'Agree the first task for each story; detailed tasking happens during the sprint.'] },
    { key: 'standup', name: 'Daily Scrum', when: L === 2 ? 'Day 2, start of day' : 'Days 2 and 3, start of day', day: (s, e) => sprintDay(s, 2, e), box: '10 minutes', groups: ['delivery', 'build', 'test'],
      agenda: ['Progress towards the sprint goal.', 'Impediments, with an owner for each.'] },
    { key: 'refinement', name: 'Backlog refinement', when: L === 2 ? 'Day 1, afternoon' : 'Day 2, afternoon', day: (s, e) => sprintDay(s, L === 2 ? 1 : 2, e), box: '30 minutes', groups: ['product-owner', 'analyst', 'build'],
      agenda: ['Check the next sprint\'s stories against the Definition of Ready.', 'Estimate any unestimated stories.', 'Raise open questions with the named roles.'] },
    { key: 'review-retro', name: 'Combined review and retrospective', when: `Day ${L}, end of day`, day: (s2, e) => sprintDay(s2, L, e), box: L === 2 ? '45 minutes' : '1 hour', groups: reviewGroups,
      agenda: ['Demonstrate the completed stories against their acceptance criteria (about two thirds of the time).', 'Stakeholders leave; the team names one thing to keep and one thing to change.', 'Add the change to the next sprint plan.'] },
  ] : [
    { key: 'planning', name: 'Sprint planning', when: `Day 1, morning`, day: (s, e) => sprintDay(s, 1, e), box: duration(480 * f), groups: ['product-owner', 'delivery', 'build', 'test'],
      agenda: ['Why: agree the sprint goal.', 'What: the developers forecast which ready stories fit, in rank order, up to capacity.', 'How: break each story into tasks and confirm dependencies.', 'Confirm the plan fits the velocity assumption.'] },
    { key: 'standup', name: 'Daily Scrum', when: 'Every working day from day 2, same time', day: (s, e) => sprintDay(s, 2, e), box: '15 minutes', groups: ['delivery', 'build', 'test'],
      agenda: ['Progress towards the sprint goal since yesterday.', 'Plan for today.', 'Impediments, each with an owner.'] },
    { key: 'refinement', name: 'Backlog refinement', when: `Day ${Math.ceil(L / 2)}${L >= 10 ? `, plus a short session on day ${L - 2}` : ''}`, day: (s, e) => sprintDay(s, Math.ceil(L / 2), e), box: `${duration((60 * L) / 5 / (L >= 10 ? 2 : 1))}${L >= 10 ? ' per session' : ''}`, groups: ['product-owner', 'analyst', 'build', 'test'],
      agenda: ['Review stories for the next two sprints against the Definition of Ready.', 'Split stories larger than a sprint.', 'Estimate new stories.', 'Chase open questions with the named roles.'] },
    { key: 'review', name: 'Sprint review', when: `Day ${L}, morning`, day: (s2, e) => sprintDay(s2, L, e), box: duration(240 * f), groups: reviewGroups,
      agenda: ['Restate the sprint goal.', 'Demonstrate completed stories against their acceptance criteria.', 'Collect feedback and adjust the backlog.', 'Review the release plan and test progress.'] },
    { key: 'retro', name: 'Sprint retrospective', when: `Day ${L}, afternoon`, day: (s2, e) => sprintDay(s2, L, e), box: duration(180 * f), groups: ['delivery', 'product-owner', 'build', 'test'],
      agenda: ['What went well.', 'What to change.', 'Agree one or two improvements and put them in the next sprint.'] },
  ];

  b.h('cadence', 1, 'Calendar');
  const first = plan.sprints[0];
  if (first) b.p('cadence-intro', `Sprint 1 runs from ${weekday(first.start)} ${longDate(first.start)} to ${weekday(first.end)} ${longDate(first.end)}; every later sprint repeats the same pattern. Clock times are for the Scrum master to set with the team. Events are counted in working days on the plan's calendar (${HOLIDAY_CALENDAR}), so none falls on a holiday and each stays inside its sprint.`);
  else b.callout('no-plan', 'info', 'No sprint dates exist yet because no story has an estimate, so the first occurrence of each event cannot be dated. The pattern below applies from sprint 1.');
  b.table('cadence', ['Event', 'When in each sprint', 'Duration', 'First occurrence', 'Attendees', 'Named people'], cs.map((c) => {
    const attendees = [...c.groups.map((x) => GROUP_LABEL[x].toLowerCase()), ...(c.groups === reviewGroups ? ['outside parties whose work is shown (see the sprint calendar)'] : [])];
    const people = named(c.groups);
    const refs = c.groups === reviewGroups ? [...new Set(peopleLanes(g).flatMap((l) => l.flows.map((f) => f.id)))] : undefined;
    return { refs, assumption: allAssumed(g, refs), cells: [c.name, c.when, c.box, first ? `${weekday(c.day(first.start, first.end))} ${longDate(c.day(first.start, first.end), true)}` : 'When sprint 1 is dated', cap(listText(attendees)), people.length ? people.join('; ') : 'None named in the source documents'] };
  }));

  // ---------- which outside parties come to which review
  const parties = new Map<string, Set<number>>();
  const where = new Map<string, number>();
  for (const s of plan.sprints) for (const st of s.stories) where.set(st.id, s.number);
  const sprintsFor = (reqIds: string[]) => new Set(reqIds.flatMap((r) => storiesUnder(g, r)).map((x) => where.get(x)).filter((x): x is number => x !== undefined));
  for (const r of inGroup('external')) {
    if (parties.has(r.role)) continue;
    const qs = g.kind<QuestionData>('question').filter((q) => keyOf(holderOf(g, q.data?.addressedTo)?.role ?? roleDisplay(g, q.data?.addressedTo ?? '')) === keyOf(r.role));
    parties.set(r.role, sprintsFor(qs.flatMap((q) => raisedBy(g, q.id))));
  }

  if (plan.sprints.length) {
    b.h('sprints', 1, 'Sprint calendar');
    b.table('sprints', ['Sprint', 'Dates', 'Planning', 'Refinement', 'Review and retrospective', 'Stories', 'Outside parties at the review'], plan.sprints.map((s) => {
      const invited = [...parties.entries()].filter(([, set]) => set.has(s.number)).map(([p]) => p);
      const day = (k: string) => cs.find((c) => c.key === k)?.day(s.start, s.end);
      return { cells: [String(s.number), `${longDate(s.start, true)} to ${longDate(s.end, true)}`, longDate(day('planning'), true), longDate(day('refinement'), true), longDate(day(compressed ? 'review-retro' : 'review'), true),
        `${plural(s.stories.length, 'story', 'stories')}, ${s.points} points`, invited.length ? listText(invited) : 'None' ] };
    }));
    const never = [...parties.entries()].filter(([, set]) => !set.size).map(([p]) => p);
    if (parties.size) b.p('parties', `Outside parties are invited only to the reviews that show their work: the stories built on the requirements behind the questions addressed to them. Groups that only appear as people in the process flows (for example the members or practices served) are not invited.${never.length ? ` ${listText(never)} ${never.length === 1 ? 'has' : 'have'} no story in a planned sprint, so ${never.length === 1 ? 'it is' : 'they are'} kept informed through the stakeholder update instead.` : ''}`);
  }

  b.h('agendas', 1, 'Agendas');
  for (const c of cs) {
    b.h(`agenda:${c.key}`, 2, `${c.name} (${c.box})`);
    b.list(`agenda:${c.key}`, c.agenda.map((a) => ({ text: a })), true);
  }
  if (compressed) b.callout('compressed', 'info', `With ${L}-day sprints, the Scrum events take roughly ${L === 2 ? '2 hours' : '2.5 hours'} per sprint. Keep refinement ahead by at least two sprints so planning stays short.`);
}
