import type { Graph } from '../graph.ts';
import type { DocBuilder } from '../builder.ts';
import { stories } from '../graph.ts';
import { purpose, PRODUCED_BY, moscow } from './common.ts';
import { plural, listText } from '../builder.ts';
import { computePlan, type SprintPlan } from '../../plan/planner.ts';
import { planChain, sprintTimelineDiagrams, epicSpans } from './plan-diagrams.ts';
import { sprintGoal, readinessBlocker, datedGates, externalMilestones, afterGoLiveWindows, dateCell } from './plan-facts.ts';

const WEEKDAY = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
export const weekday = (iso: string) => WEEKDAY[new Date(`${iso}T00:00:00Z`).getUTCDay()];

/** One sentence on the go-live date and the calendar behind it, shared with the release plan. */
export function goLiveSentence(plan: SprintPlan): string {
  const r = plan.release;
  if (!r.goLive) return '';
  const avoided = r.goLiveAvoided ? ` The next weekday after acceptance testing, ${weekday(r.goLiveAvoided.date)} ${r.goLiveAvoided.date}, is ${r.goLiveAvoided.holiday}, so go-live moves to the next working day.` : '';
  return `Go-live is planned for ${weekday(r.goLive)} ${r.goLive}, a working day: not a weekend and not a holiday in the assumed calendar (${r.calendar ?? 'Monday to Friday'}).${avoided}`;
}

/** Story id -> what it waits for (a question, a conflict, an external date), for stories placed before it is settled. */
export function atRiskStories(g: Graph, plan: SprintPlan): Map<string, { text: string; refs: string[]; waits?: boolean }> {
  const gates = datedGates(g, plan);
  const out = new Map<string, { text: string; refs: string[]; waits?: boolean }>();
  for (const sp of plan.sprints) for (const s of sp.stories) {
    const parts: string[] = [];
    const refs: string[] = [];
    const r = readinessBlocker(g, s.id);
    if (r) { parts.push(r.text); refs.push(...r.ids); }
    for (const m of gates.get(s.id) ?? []) {
      parts.push(`${parts.length ? 'and not' : 'Cannot start'} before ${m.dateText} (${m.label})`);
      refs.push(...m.refs.filter((x) => x.startsWith('REQ-')).slice(0, 4));
    }
    if (parts.length) out.set(s.id, { text: `${parts.join(', ')}.`, refs: [...new Set(refs)] });
  }
  // stories that wait on an at-risk story inherit the risk
  for (const sp of plan.sprints) for (const s of sp.stories) {
    if (out.has(s.id)) continue;
    const up = s.dependsOn.filter((d) => out.has(d));
    if (up.length) out.set(s.id, { text: `Waits for ${up.join(', ')}, which ${up.length === 1 ? 'is' : 'are'} at risk.`, refs: [], waits: true });
  }
  return out;
}

export function render(b: DocBuilder, g: Graph): void {
  const plan = computePlan(g);
  const st = g.settings.levelNames.l3 || 'Story';
  const sts = (w: string) => (/[^aeiou]y$/i.test(w) ? `${w.slice(0, -1)}ies` : `${w}s`);
  const one = st.toLowerCase();
  const many = sts(one);
  purpose(b, `This sprint plan places the estimated ${many} of ${g.project.name} into sprints in dependency order, must-have work first, filling each sprint up to the velocity assumption rather than the full capacity. It is a forecast, not a commitment: it is redrawn when the backlog, the velocity or the dates change. Each sprint has a goal. ${sts(st)} that are not ready, or that wait for a dated delivery from another party, are marked in amber. Cutover work comes last, and work whose acceptance needs time after go-live sits in a separate after-go-live lane.`);

  if (stories(g).length && plan.sprints.length) timeline(b, g, plan);

  b.h('capacity', 1, 'Capacity and assumptions');
  b.p('capacity', `Sprints are ${plan.settings.sprintLengthDays} working days long, starting ${plan.settings.sprintStartDate}. Capacity is ${plan.settings.teamCapacityPerSprint} points per sprint, less in a sprint with holidays, and the velocity assumption is ${plan.settings.velocityAssumption} points; each sprint is planned to the velocity, so dates follow the pace the team is expected to reach. The holiday calendar assumed is ${plan.release.calendar ?? 'Monday to Friday'}.`);
  b.list('assumptions', plan.assumptions.map((a) => ({ text: a, assumption: true })));

  if (!stories(g).length) {
    b.missing('sprints', 'No stories have been written yet, so no sprint can be planned.', PRODUCED_BY.backlog);
    return;
  }

  const atRisk = atRiskStories(g, plan);
  const placed = plan.sprints.flatMap((s) => s.stories);
  const directIds = placed.filter((x) => atRisk.has(x.id) && !atRisk.get(x.id)!.waits);
  const waitIds = placed.filter((x) => atRisk.get(x.id)?.waits);
  const riskPts = directIds.reduce((a, x) => a + x.points, 0);
  b.h('summary', 1, 'Summary');
  if (plan.sprints.length) {
    const lane = plan.afterGoLive.length ? ` ${plural(plan.afterGoLive.length, one, many)} (${plan.totals.afterGoLivePoints} points) ${plan.afterGoLive.length === 1 ? 'runs' : 'run'} after go-live.` : '';
    const nd = directIds.length; const nw = waitIds.length;
    const risk = nd ? ` ${plural(nd, one, many)} (${riskPts} points) ${nd === 1 ? 'is' : 'are'} placed but at risk: ${nd === 1 ? 'it starts' : 'they start'} only when a blocking question is answered, a conflict is resolved or a dated delivery arrives.${nw ? ` A further ${plural(nw, one, many)} (${waitIds.reduce((a, x) => a + x.points, 0)} points) ${nw === 1 ? 'waits' : 'wait'} for one of them.` : ''} All are marked in amber in the sprint tables.` : ` Every placed ${one} is ready to start.`;
    b.p('summary', `${plan.totals.placed} of ${plural(plan.totals.stories, one, many)} (${plan.totals.placedPoints} of ${plan.totals.points} points) fit into ${plural(plan.sprints.length, 'sprint')} at the velocity of ${plan.settings.velocityAssumption} points, from ${plan.sprints[0].start} to ${plan.sprints[plan.sprints.length - 1].end}.${lane}${risk} ${goLiveSentence(plan)}`,
      { refs: [...atRisk.values()].flatMap((x) => x.refs) });
    const s1 = plan.sprints[0];
    if (s1.stories.length && s1.stories.every((x) => x.ready === false)) {
      const qs = [...new Set(s1.stories.flatMap((x) => readinessBlocker(g, x.id)?.ids ?? []))].sort((a, c) => a.localeCompare(c, 'en', { numeric: true }));
      const own = placed.filter((x) => !readinessBlocker(g, x.id));
      const ownText = own.length ? ` ${plural(own.length, one, many)} ${own.length === 1 ? 'has' : 'have'} no blocking question of ${own.length === 1 ? 'its' : 'their'} own, but each depends on a ${one} that does, so none can lead.` : '';
      b.callout('sprint1-not-ready', 'risk', `No ${one} is ready to start in sprint 1: every placed ${one} rests on an open question, an assumption not yet confirmed or a conflict, or depends on one that does.${ownText} Sprint 1 takes the highest-priority work in dependency order, and it can start on ${s1.start} only if ${qs.length ? listText(qs.slice(0, 8)) + (qs.length > 8 ? ` and ${qs.length - 8} more` : '') : 'its questions'} ${qs.length === 1 ? 'is' : 'are'} settled by then. Otherwise every date in this plan moves.`, qs.slice(0, 12));
    }
    if (plan.gap) b.callout('committed-gap', 'risk', plan.gap, plan.targets.flatMap((t) => t.refs).filter((x) => !x.startsWith('RSK-')));
    b.table('summary', ['Sprint', 'Start', 'End', sts(st), 'Points', 'Planned to', 'Capacity', 'Load', 'At risk'], plan.sprints.map((s) => {
      const avail = s.availableCapacity ?? s.capacity;
      const risky = s.stories.filter((x) => atRisk.has(x.id)).length;
      return {
        cells: [s.name, s.start, s.end, String(s.stories.length), String(s.points), String(s.target), avail === s.capacity ? String(avail) : `${avail} of ${s.capacity} (holidays)`, `${avail ? Math.round((s.points / avail) * 100) : 0}%`, risky ? String(risky) : 'None'],
        tag: s.holidayNote ? 'HOLIDAY' : s.points > plan.settings.velocityAssumption ? 'ABOVE VELOCITY' : undefined,
        assumption: s.points > plan.settings.velocityAssumption || s.points > avail || undefined,
      };
    }));
    const sum = b.blocks[b.blocks.length - 1];
    if (sum?.t === 'table') { sum.amber = 'sprints planned above the velocity assumption or above the capacity left after holidays'; sum.amberMark = 'over the planned load'; }
  } else b.p('summary', 'No story could be placed yet; the reasons are listed below.');

  if (plan.sprints.length) b.h('sprints', 1, 'Sprints');
  for (const s of plan.sprints) {
    const avail = s.availableCapacity ?? s.capacity;
    b.h(`sprint:${s.number}`, 2, `${s.name}: ${s.start} to ${s.end}`);
    b.p(`sprint:${s.number}:goal`, `Sprint goal: ${sprintGoal(g, s, atRisk)}`);
    const risky = s.stories.filter((x) => atRisk.has(x.id));
    b.p(`sprint:${s.number}:load`, `${s.points} points planned against a target of ${s.target} and a capacity of ${avail} (${avail ? Math.round((s.points / avail) * 100) : 0}% of capacity).${s.holidayNote ? ` ${s.holidayNote}` : ''}${risky.length ? ` ${plural(risky.length, one, many)} (${risky.reduce((a, x) => a + x.points, 0)} points) ${risky.length === 1 ? 'is' : 'are'} at risk.` : ''}`);
    b.table(`sprint:${s.number}`, ['Rank', st, 'Title', 'Priority', 'Points', 'Depends on', 'Can start'], s.stories.map((x) => {
      const r = atRisk.get(x.id);
      return {
        cells: [String(x.rank), x.id, x.title, moscow(x.priority), String(x.points), x.dependsOn.join(', ') || 'None', `${r ? r.text : 'Ready.'}${x.notBefore ? ` Placed after ${x.waitsFor ?? 'a delivery from another party'} arrives on ${x.notBefore}.` : ''}`.replace(/^Ready\.$/, 'Ready')],
        refs: r?.refs, assumption: r ? true : x.assumption || undefined, tag: r ? 'AT RISK' : undefined,
      };
    }));
  }

  const ext = externalMilestones(g, plan.sprints[0]?.start).dated;
  if (ext.length) {
    b.h('external', 1, 'Dated deliveries from other parties');
    b.p('external', `These dates come from the RAID log and the source documents. A ${one} that needs a delivery is placed in the first sprint that starts on or after the date it arrives. The Release Plan lists the same dates as milestones.`);
    const sprintOf = new Map(placed.map((x) => [x.id, x.sprint] as const));
    b.table('external', ['Date', 'What', 'Kind', 'Owner', `${sts(st)} that need it`], ext.map((m) => {
      const early = m.kind === 'available' ? m.stories.filter((id) => atRisk.get(id)?.text.includes(m.dateText)) : [];
      const need = m.stories.map((id) => `${id}${sprintOf.has(id) ? ` (sprint ${sprintOf.get(id)})` : ''}`);
      return {
        cells: [dateCell(m), m.what, m.kind === 'available' ? 'Arrives' : 'Deadline', m.owner || 'To be confirmed by the project manager', need.length ? need.join(', ') : 'None linked'],
        refs: m.refs.filter((x) => x.startsWith('REQ-')).slice(0, 6), assumption: early.length ? true : undefined, tag: early.length ? 'STARTS EARLIER' : undefined,
      };
    }));
  }

  if (plan.afterGoLive.length) {
    const windows = new Map(afterGoLiveWindows(g, plan).map((w) => [w.id, w] as const));
    b.h('after-go-live', 1, 'After go-live / hypercare');
    b.p('after-go-live', `These ${many} are not built in a numbered sprint: either their acceptance needs time after go-live (they start at go-live${plan.release.goLive ? ` on ${plan.release.goLive}` : ''}, run through hypercare and beyond it where their stated period is longer, and are accepted at the end of that period), or they retire or switch off the old route, which happens only after go-live and hypercare have shown the new route works.`);
    b.table('after-go-live', [st, 'Title', 'Priority', 'Points', 'Runs until', 'Why it is after go-live', 'Can start'], plan.afterGoLive.map((x) => {
      const w = windows.get(x.id);
      const r = readinessBlocker(g, x.id);
      return {
        cells: [x.id, x.title, moscow(x.priority), String(x.points), w?.end ? `${w.end} (${w.period})` : 'End of hypercare, or as the acceptance criteria state', x.reason, r ? `${r.text}.` : 'Ready'],
        refs: r?.ids, assumption: r || x.assumption ? true : undefined, tag: r ? 'AT RISK' : 'AFTER GO-LIVE',
      };
    }));
  }

  if (plan.oversize.length) {
    b.h('oversize', 1, 'Stories to split before sprint planning');
    b.table('oversize', [st, 'Title', 'Points'], plan.oversize.map((x) => ({ cells: [x.id, x.title, `${x.points} (more than 8: split before sprint planning)`], tag: 'SPLIT' })));
  }

  if (plan.unplaceable.length) {
    b.h('unplaceable', 1, 'Stories that could not be placed');
    b.table('unplaceable', [st, 'Title', 'Reason'], plan.unplaceable.map((u) => ({ cells: [u.id, u.title, u.reason], tag: 'UNPLACED' })));
  }

  const cs = chainSection(plan);
  if (cs) {
    b.h('critical', 1, cs.title);
    b.p('critical', criticalPathText(plan), { refs: cs.ids });
  }
}

/** The longest dependency chain and its real slack against the end of the build (the same analysis as the Plan screen). */
export function criticalPathText(plan: SprintPlan): string {
  const c = planChain(plan);
  if (!c) return 'No story waits on another, so there is no dependency chain.';
  const total = plan.sprints.length;
  const len = plan.settings.sprintLengthDays;
  if (c.slack <= 0) {
    const last = c.ids[c.ids.length - 1]; const before = c.ids[c.ids.length - 2];
    return `The critical path is ${c.ids.join(' then ')}: ${c.points} points from sprint ${c.firstSprint} to sprint ${c.lastSprint} of ${total}. Go-live is set by ${last} in sprint ${c.lastSprint}, which waits on ${before}. No story on it has slack: a slip on any of them moves the last build sprint, and with it the build-complete date and go-live.`;
  }
  return `No dependency chain without slack reaches the last sprint, so go-live is not set by a chain. The heaviest dependency chain is ${c.ids.join(' then ')}: ${c.points} points from sprint ${c.firstSprint} to sprint ${c.lastSprint} of ${total}. By dependencies alone its first story can slip ${plural(c.slack, 'sprint')} (${c.slack * len} working days), with everything after it, before the last build sprint moves; later stories on it have at least that much room. Sprints are filled to the velocity, though: a slipped story pushes other work into later sprints, so in practice the room is smaller and any slip should be re-planned at once.`;
}

/** Heading and story ids for the chain section. */
export function chainSection(plan: SprintPlan): { title: string; ids: string[] } | undefined {
  const c = planChain(plan);
  return c ? { title: c.slack <= 0 ? 'Critical path' : 'Longest dependency chain', ids: c.ids } : undefined;
}

/** The timeline at the top of the plan: epics across sprints, dated deliveries and go-live, a page per range of sprints. */
function timeline(b: DocBuilder, g: Graph, plan: SprintPlan): void {
  const pics = sprintTimelineDiagrams(g, plan);
  if (!pics.length) return;
  const chain = planChain(plan);
  const code = pics.map((p) => p.code).join('\n');
  const cols = (p: { code: string }) => p.code.split('\n').filter((l) => /^\s+subgraph c\d+\[/.test(l)).length;
  b.h('timeline', 1, 'Timeline');
  b.p('timeline', [
    `The timeline reads left to right, one column per sprint. The grey box at the top of each column gives the sprint's dates and its planned points against its capacity. Below it is one box per epic with work in that sprint: in the sprint where an epic starts, its box gives its name, its first and last sprint, its total points and the points in that sprint ("S2 to S5, 34 pts; 8 here"); later boxes give its points in that sprint, and the first one on a later page also repeats its span. Epics keep the same order in every column. An arrow leads from one sprint to the next.`,
    chain ? `Boxes with a thick red outline hold a story on the ${chain.slack <= 0 ? 'critical path' : 'longest dependency chain'} (${chain.ids.join(', ')}), named in the box.` : '',
    /class [\w,]+ ext$/m.test(code) ? 'A blue flag is a dated delivery from another party, in the sprint it arrives.' : '',
    /Committed /.test(code) ? 'A white flag with a red outline is a date the sources commit to, with how the plan compares.' : '',
    plan.release.goLive ? `The last page ends with go-live on ${plan.release.goLive}.` : '',
    pics.length > 1 ? `The plan has ${plan.sprints.length} sprints, so the timeline is drawn on ${pics.length} pages of ${Math.min(...pics.map(cols))} to ${Math.max(...pics.map(cols))} sprints, few enough for the text to stay legible in print. The table after the pictures names every epic.` : '',
  ].filter(Boolean).join(' '), { refs: [...new Set(pics.flatMap((p) => p.refs))] });
  pics.forEach((p, i) => {
    if (pics.length > 1) b.h(`timeline:${i + 1}`, 2, p.title);
    b.mermaid(pics.length > 1 ? `timeline:${i + 1}` : 'timeline', p.code, { refs: p.refs });
  });
  // the epics the timeline names by id, so a later page can be read without turning back
  if (pics.length > 1) {
    const { spans } = epicSpans(g, plan);
    b.table('timeline-epics', ['Epic', 'Name', 'Sprints', 'Points'], spans.map((e) => ({
      cells: [e.id === 'none' ? 'No epic' : e.id, e.title, e.first === e.last ? `Sprint ${e.first}` : `Sprints ${e.first} to ${e.last}`, String(e.points)],
      refs: e.id === 'none' ? [] : [e.id],
    })));
    const t = b.blocks[b.blocks.length - 1];
    if (t?.t === 'table') t.units = [undefined, undefined, undefined, 'points'] as typeof t.units;
  }
}
