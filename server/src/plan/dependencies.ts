// The dependency view behind Plan > Dependencies: every story with its sprint, epic and links, the go-live date for
// each possible last sprint, and the chain analysis from the shared module (which the browser reruns for what-ifs).
import type { BacklogData } from '../../../shared/types.ts';
import type { Graph } from '../docs/graph.ts';
import { stories, byNodeId } from '../docs/graph.ts';
import { analyseDependencies, findCycles, type DependencyView, type DepEdge, type DepNode, type DepViewStory } from '../../../shared/depgraph.ts';
import { computePlan, sprintDates, goLiveAfterBuild, type SprintPlan } from './planner.ts';

/** Sprints past the end of the plan that a what-if may move work into. */
const EXTRA_SPRINTS = 12;

function epicOf(g: Graph, id: string): string | undefined {
  let cur = id;
  for (let hops = 0; hops < 6; hops++) {
    const up = g.in<BacklogData>(cur, 'parent').find((n) => n.kind === 'backlog');
    if (!up) return undefined;
    if ((up.data?.level ?? 9) <= 1) return up.id;
    cur = up.id;
  }
  return undefined;
}

export function dependencyView(g: Graph, plan: SprintPlan = computePlan(g)): DependencyView {
  const all = stories(g);
  const ids = new Set(all.map((n) => n.id));
  const sprintOf = new Map<string, number>();
  for (const sp of plan.sprints) for (const s of sp.stories) sprintOf.set(s.id, sp.number);
  const lane = new Set((plan.afterGoLive ?? []).map((x) => x.id));
  const prio = new Map<string, DepViewStory['priority']>();
  for (const sp of plan.sprints) for (const s of sp.stories) prio.set(s.id, s.priority);
  for (const x of plan.afterGoLive ?? []) prio.set(x.id, x.priority);

  const allEdges: DepEdge[] = [];
  for (const n of all) for (const d of g.out(n.id, 'depends-on')) if (ids.has(d.id)) allEdges.push({ before: d.id, after: n.id });
  const waitsOn = new Map<string, string[]>(); const waitedOnBy = new Map<string, string[]>();
  for (const e of allEdges) {
    (waitsOn.get(e.after) ?? waitsOn.set(e.after, []).get(e.after)!).push(e.before);
    (waitedOnBy.get(e.before) ?? waitedOnBy.set(e.before, []).get(e.before)!).push(e.after);
  }

  const epicIds = new Set<string>();
  const view: DepViewStory[] = all.map((n) => {
    const epic = epicOf(g, n.id);
    if (epic) epicIds.add(epic);
    const sprint = sprintOf.get(n.id) ?? null;
    return {
      id: n.id, title: n.title, points: n.data?.estimate?.points ?? 0, priority: prio.get(n.id) ?? 'should',
      sprint, lane: sprint !== null ? 'sprint' : lane.has(n.id) ? 'after-go-live' : 'not-placed', epic,
      waitsOn: (waitsOn.get(n.id) ?? []).sort((a, b) => byNodeId({ id: a }, { id: b })),
      waitedOnBy: (waitedOnBy.get(n.id) ?? []).sort((a, b) => byNodeId({ id: a }, { id: b })),
    };
  });
  const epics = [...epicIds].map((id) => ({ id, title: g.get(id)?.title ?? id })).sort(byNodeId);

  const nodes: DepNode[] = view.filter((s) => s.sprint !== null).map((s) => ({ id: s.id, points: s.points, sprint: s.sprint! }));
  const placed = new Set(nodes.map((n) => n.id));
  const edges = allEdges.filter((e) => placed.has(e.before) && placed.has(e.after));

  const length = plan.settings.sprintLengthDays;
  const sprints: DependencyView['sprints'] = [];
  const goLiveBySprint: Record<number, string> = {};
  for (let i = 0; i < plan.sprints.length + EXTRA_SPRINTS; i++) {
    const d = plan.sprints[i] ?? { number: i + 1, ...sprintDates(plan.settings.sprintStartDate, length, i) };
    const planned = plan.sprints[i];
    // sprints past the plan's end have no holiday check: they get the team capacity
    sprints.push({ number: i + 1, start: d.start, end: d.end, capacity: planned?.availableCapacity ?? planned?.capacity ?? plan.settings.teamCapacityPerSprint });
    // the same milestones as the planner: integration testing, acceptance testing, then cutover the next working day
    goLiveBySprint[i + 1] = goLiveAfterBuild(d.end, length);
  }

  return {
    stories: view, epics, sprints, sprintCount: plan.sprints.length, goLiveBySprint, nodes, edges,
    analysis: analyseDependencies(nodes, edges),
    unplacedCycles: findCycles(all.map((n) => ({ id: n.id, points: 0, sprint: 0 })), allEdges),
  };
}
