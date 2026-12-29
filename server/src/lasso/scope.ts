// What a loop holds, read against the project: for each selected item, the requirements, stories and tests behind it.
// Built once per request from the same helpers the other screens use, so the numbers agree. No model, nothing written.
import type { Ctx } from '../context.ts';
import type { FlowData, FlowStep, GraphNode, NodeKind } from '../../../shared/types.ts';
import type { LinkRequirement, LinkStory, LinkTest, TraceLinks } from '../../../shared/tracelinks.ts';
import { stepOf } from '../../../shared/lasso.ts';
import { flowNodeId } from '../../../shared/flowmermaid.ts';
import { loadGraph, type Graph } from '../docs/graph.ts';
import { requirementsBehind } from '../docs/signals.ts';
import { flowPins, pinFlows } from '../flows/pins.ts';
import { listMoves } from '../flows/moves.ts';
import { buildLinks } from '../tracelinks/links.ts';

export interface Picked {
  /** As selected: an item id, or a step reference. */
  id: string; kind: NodeKind | 'step'; title: string;
  node?: GraphNode;
  step?: FlowStep; flow?: GraphNode<FlowData>;
  requirements: string[]; stories: string[];
  /** Everything a person or the matcher put on this step (Impact pins). */
  onStep: string[];
}
export interface Scope {
  g: Graph; links: TraceLinks;
  picked: Picked[];
  missing: string[];
  req: Map<string, LinkRequirement>; story: Map<string, LinkStory>; test: Map<string, LinkTest>;
  requirements: string[]; stories: string[];
  /** How the steps were read, when there are any. */
  notes: string[];
}

export const uniq = <T,>(xs: T[]) => [...new Set(xs)];
export const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** The stories under a backlog item: itself, the story above a sub-task, or every story below a feature or an epic. */
function storiesAt(g: Graph, id: string, known: Map<string, LinkStory>): string[] {
  if (known.has(id)) return [id];
  const up = g.in(id, 'parent').filter((n) => known.has(n.id)).map((n) => n.id);
  if (up.length) return up;
  const out: string[] = []; const seen = new Set([id]); const queue = [id];
  while (queue.length) for (const c of g.out(queue.shift()!, 'parent')) {
    if (seen.has(c.id)) continue;
    seen.add(c.id);
    if (known.has(c.id)) out.push(c.id); else queue.push(c.id);
  }
  return out;
}

export function readScope(ctx: Ctx, projectId: string, ids: string[], g: Graph = loadGraph(ctx, projectId), links: TraceLinks = buildLinks(ctx, projectId, g)): Scope {
  const req = new Map(links.requirements.map((r) => [r.id, r])), story = new Map(links.stories.map((s) => [s.id, s])), test = new Map(links.tests.map((t) => [t.id, t]));
  const storiesOf = (reqs: string[]) => uniq(reqs.flatMap((r) => req.get(r)?.stories ?? []));
  const picked: Picked[] = []; const missing: string[] = []; const notes: string[] = [];
  const pinsOf = new Map<string, ReturnType<typeof flowPins>>();
  const whole = new Set<string>(); const placed = { person: 0, suggested: 0 };

  for (const id of uniq(ids)) {
    const ref = stepOf(id);
    if (ref) {
      const flow = g.get<FlowData>(ref.flowId);
      const step = flow?.kind === 'flow' ? flow.data?.steps?.find((s) => flowNodeId(s.id) === ref.drawnId) : undefined;
      if (!flow || !step) { missing.push(id); continue; }
      if (!pinsOf.has(flow.id) && pinFlows(g).some((f) => f.id === flow.id)) pinsOf.set(flow.id, flowPins(g, flow, listMoves(ctx.db, projectId, flow.id)));
      const items = pinsOf.get(flow.id)?.pins.find((p) => p.stepId === step.id)?.items ?? [];
      for (const i of items) placed[i.placement === 'person' ? 'person' : 'suggested']++;
      const live = items.filter((i) => g.get(i.id));
      const reqs = live.length ? uniq(live.flatMap((i) => i.reqIds)).filter((r) => req.has(r)) : requirementsBehind(g, flow.id).map((r) => r.id);
      if (!live.length) whole.add(flow.id);
      const stories = live.length ? uniq(live.flatMap((i) => storiesAt(g, i.id, story))) : storiesOf(reqs);
      picked.push({ id, kind: 'step', title: step.label, step, flow, requirements: reqs, stories, onStep: live.map((i) => i.id) });
      continue;
    }
    const node = g.get(id);
    if (!node) { missing.push(id); continue; }
    let requirements: string[]; let stories: string[];
    if (node.kind === 'requirement') { requirements = [id]; stories = req.get(id)?.stories ?? []; }
    else if (node.kind === 'backlog') { stories = storiesAt(g, id, story); requirements = uniq([...stories.flatMap((s) => story.get(s)!.requirements), ...requirementsBehind(g, id).map((r) => r.id)]); }
    else if (node.kind === 'test') { requirements = requirementsBehind(g, id).map((r) => r.id); stories = test.get(id)?.stories.length ? test.get(id)!.stories : storiesOf(requirements); }
    else {
      requirements = node.kind === 'question' ? g.in(id, 'raises').filter((n) => n.kind === 'requirement').map((n) => n.id)
        : uniq([...requirementsBehind(g, id).map((r) => r.id), ...(node.kind === 'capability' ? links.requirements.filter((r) => r.capability?.id === id).map((r) => r.id) : [])]);
      const built = node.kind === 'component' ? g.in(id, 'implements').filter((n) => story.has(n.id)).map((n) => n.id) : [];
      stories = built.length ? built : storiesOf(requirements);
    }
    picked.push({ id, kind: node.kind, title: node.title, node, requirements, stories, onStep: [] });
  }

  const steps = picked.filter((p) => p.step);
  if (steps.length) {
    const on = steps.filter((p) => p.onStep.length).length;
    if (on) notes.push(`A step has no links of its own. ${on === steps.length ? (on === 1 ? 'This step is' : 'These steps are') : `${on} of the ${steps.length} steps are`} read through the items pinned on them: ${[placed.person && `${placed.person} placed by a person`, placed.suggested && `${placed.suggested} suggested by matching words, which can be wrong`].filter(Boolean).join(', ')}.`);
    if (whole.size) notes.push(`Nothing is pinned on ${steps.length - on === 1 ? 'one of the steps' : `${steps.length - on} of the steps`}, so ${steps.length - on === 1 ? 'it is' : 'they are'} read through every requirement of the whole flow ${[...whole].join(', ')}. That is wider than what you looped.`);
  }
  return { g, links, picked, missing, req, story, test, requirements: uniq(picked.flatMap((p) => p.requirements)), stories: uniq(picked.flatMap((p) => p.stories)), notes };
}
