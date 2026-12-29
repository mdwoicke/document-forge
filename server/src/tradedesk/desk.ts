// Builds the desk (shared/tradedesk.ts) from the plan and the trace links, so its dates, sprints and counts are the ones
// the Plan and Traceability screens show. A pure read, no model.
import type { Ctx } from '../context.ts';
import { byId, count, fillOf, indexDesk, longDay, MIN_SAMPLES, type Desk, type DeskCard, type DeskDate, type DeskSprint, type DeskStory, type OddsBasis, type PlanCheck } from '../../../shared/tradedesk.ts';
import { loadGraph, type Graph } from '../docs/graph.ts';
import { computePlan, goLiveAfterBuild, holidayWorkingDays, sprintDates, type SprintPlan } from '../plan/planner.ts';
import { buildLinks } from '../tracelinks/links.ts';
import { heldStories, tradeStore } from './store.ts';

/** Sprints shown past the plan's end, so that a later date can be tried too. */
const EXTRA_SPRINTS = 13;
const MAX_SPRINTS = 160;

/**
 * Points finished in each finished sprint, oldest first. The app stores no such history today: Jira is read for a story's
 * present status (objective_jira_status) and due date (waitmap_jira_due) only, and neither says in which sprint it was
 * finished. So this is empty, and the desk says that its spread is assumed. When finished sprints are stored, return them
 * here and everything after this line already uses them.
 */
export function finishedSprints(_ctx: Ctx, _projectId: string): number[] { return []; }

export function basisFor(samples: number[], plan: SprintPlan): OddsBasis {
  const perSprint = Math.min(plan.settings.velocityAssumption, plan.settings.teamCapacityPerSprint);
  const real = samples.filter((n) => Number.isFinite(n) && n >= 0);
  if (real.length >= MIN_SAMPLES) return { kind: 'throughput', samples: real, perSprint };
  return { kind: 'estimate', perSprint, fill: fillOf(plan.sprints) };
}

/** The plan's sprints and a few after them, each with the go-live that follows if the build ends there. */
export function calendarFor(plan: SprintPlan, until: string): DeskSprint[] {
  const { sprintLengthDays: length, sprintStartDate: start } = plan.settings;
  const perSprint = Math.min(plan.settings.velocityAssumption, plan.settings.teamCapacityPerSprint);
  const out: DeskSprint[] = [];
  for (let i = 0; i < MAX_SPRINTS; i++) {
    const d = plan.sprints[i] ?? sprintDates(start, length, i);
    const goLive = goLiveAfterBuild(d.end, length);
    if (i >= plan.sprints.length + EXTRA_SPRINTS && goLive > until) break;
    // past the plan's end: the planner's own rule for a sprint with holidays
    const target = plan.sprints[i]?.target ?? Math.max(0, Math.floor((perSprint * Math.max(0, length - holidayWorkingDays(d.start, d.end))) / length));
    out.push({ number: i + 1, end: d.end, target, goLive });
  }
  return out;
}

const KIND: Record<string, string> = { 'go-live': 'Go-live', cutover: 'Cutover', 'parallel run': 'Parallel run', deadline: 'Deadline' };

/** The dates a trade can be about. A switch-off date is not one of them: it is about the old route, not about go-live. */
export function datesFor(plan: SprintPlan): { dates: DeskDate[]; openOn: string; notes: string[] } {
  const dates: DeskDate[] = plan.targets.filter((t) => KIND[t.kind]).map((t) => ({
    key: t.kind, date: t.date, basis: 'committed', label: `${longDay(t.date)}, committed for ${KIND[t.kind].toLowerCase()}`, source: t.source, sentence: t.sentence, met: t.met, weeksLate: t.weeksLate,
  }));
  const notes: string[] = [];
  const goLive = plan.release.goLive;
  if (goLive) dates.push({ key: 'plan', date: goLive, basis: 'plan', label: `${longDay(goLive)}, the plan's own go-live` });
  const committed = dates.filter((d) => d.basis === 'committed');
  // the earliest missed date is the one the Plan screen's gap is about
  const open = committed.filter((d) => !d.met).sort((a, b) => a.date.localeCompare(b.date))[0] ?? committed.find((d) => d.key === 'go-live') ?? committed[0] ?? dates[0];
  if (!committed.length && goLive) {
    const off = plan.targets.find((t) => t.kind === 'switch-off');
    notes.push(`The sources commit to no go-live date, so the desk opens on the plan's own, ${longDay(goLive)}. The plan reaches it only if every sprint finishes what is planned.${off ? ` The one date the sources do name is switching off the old route by ${longDay(off.date)}, which the plan ${off.met ? 'meets' : 'misses'}.` : ''}`);
  } else if (open?.basis === 'committed') {
    notes.push(open.met ? `The plan meets this date at the planned velocity.` : `The plan misses this date by ${count(open.weeksLate ?? 0, 'week')} at the planned velocity.`);
  }
  return { dates, openOn: open?.key ?? '', notes };
}

export function buildDesk(ctx: Ctx, projectId: string, viewer?: string, g: Graph = loadGraph(ctx, projectId)): Desk {
  const pid = g.project.id;
  const plan = computePlan(g);
  const links = buildLinks(ctx, pid, g);
  const held = heldStories(ctx.db, pid, (id) => g.get(id)?.createdAt);
  const lane = new Map(plan.afterGoLive.map((s) => [s.id, s.reason]));
  const sprintOf = new Map(plan.sprints.flatMap((s) => s.stories.map((x) => [x.id, s.number] as const)));

  const withStories = links.requirements.filter((r) => r.stories.length && !r.outOfScope);
  const needs = new Map<string, string[]>();
  for (const d of plan.dependencies) if (d.kind === 'story') (needs.get(d.from) ?? needs.set(d.from, []).get(d.from)!).push(d.to);
  const owners = new Map<string, string[]>(); const testOwners = new Map<string, Set<string>>();
  for (const r of withStories) {
    for (const s of r.stories) (owners.get(s) ?? owners.set(s, []).get(s)!).push(r.id);
    for (const t of r.tests) (testOwners.get(t) ?? testOwners.set(t, new Set()).get(t)!).add(r.id);
  }
  const stories: DeskStory[] = links.stories.map((s) => ({
    id: s.id, title: s.title, points: s.points ?? 0, ...(sprintOf.has(s.id) ? { sprint: sprintOf.get(s.id)! } : {}),
    side: lane.has(s.id) ? 'after' : 'before', counted: sprintOf.has(s.id), owners: owners.get(s.id) ?? [], needs: needs.get(s.id) ?? [],
  }));

  const sections = new Map<string, { key: string; doc: string; section: string }>();
  const cards: DeskCard[] = withStories.map((r) => {
    const keys = r.sources.map((s) => { const key = `${s.docId}|${s.section}`; if (!sections.has(key)) sections.set(key, { key, doc: s.docName, section: s.section }); return key; });
    const fixed = r.stories.every((s) => lane.has(s));
    const trade = fixed ? r.stories.map((s) => held.get(s)).find((h) => h && r.stories.some((s) => lane.get(s) === h.why)) : undefined;
    return {
      id: r.id, title: r.title, statement: r.statement, ...(r.priority ? { priority: r.priority } : {}),
      group: r.capability ? { id: r.capability.id, title: r.capability.title } : { id: '', title: 'Not in a capability' },
      ...(r.group ? { aside: r.group } : {}), side: fixed ? 'after' : 'before',
      ...(fixed ? { fixed: { why: trade ? trade.why : lane.get(r.stories[0])!, ...(trade ? { tradeNumber: trade.number } : {}) } } : {}),
      stories: r.stories, tests: r.tests, sections: [...new Set(keys)],
    };
  });
  const ids = new Set(stories.map((s) => s.id));
  const tests = links.tests.filter((t) => testOwners.has(t.id)).map((t) => ({ id: t.id, owners: [...new Set([...testOwners.get(t.id)!, ...t.requirements])].sort(byId), stories: t.stories.filter((s) => ids.has(s)) }));

  const { dates, openOn, notes } = datesFor(plan);
  if (plan.unplaceable.length) notes.push(`${count(plan.unplaceable.length, 'story is', 'stories are')} not in any sprint yet, so the odds leave ${plan.unplaceable.length === 1 ? 'it' : 'them'} out. With ${plan.unplaceable.length === 1 ? 'it' : 'them'} in, the odds would be lower.`);
  const desk: Desk = {
    projectKey: g.project.key, generatedAt: new Date().toISOString(),
    plan: { ...(plan.release.goLive ? { goLive: plan.release.goLive } : {}), sprintCount: plan.sprints.length, points: 0, notPlaced: plan.unplaceable.length },
    cards, stories, tests, sections: [...sections.values()],
    calendar: calendarFor(plan, dates.reduce((a, d) => (d.date > a ? d.date : a), '')), basis: basisFor(finishedSprints(ctx, pid), plan),
    dates, openOn, notes, trades: tradeStore(ctx.db, pid).list(viewer),
  };
  desk.plan.points = indexDesk(desk).points;
  return desk;
}

/** The planner's own dates if these stories were after go-live as well. Nothing is saved. */
export function planWith(g: Graph, storyIds: Iterable<string>): PlanCheck {
  const held = new Map(g.heldAfterGoLive?.() ?? []);
  for (const id of storyIds) if (!held.has(id)) held.set(id, 'Moved after go-live on the desk.');
  const plan = computePlan({ ...g, heldAfterGoLive: () => held });
  return { ...(plan.release.goLive ? { goLive: plan.release.goLive } : {}), sprintCount: plan.sprints.length, points: plan.totals.placedPoints };
}
