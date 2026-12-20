// Which stories each question holds up (contract and wording in shared/holds.ts): the one source for the question
// queue, the map of who waits on whom and anything else that counts questions holding work. A pure read, no model.
// Nothing is worked out again here: the state comes from docs/signals.ts, the role from home/home.ts, the held stories
// from the planner's own rule (signalFor, as plan/longpoles.ts uses it), slack and the latest safe date from the long
// poles, and the wider "relates to" list from the trace links.
import type { Ctx } from '../context.ts';
import type { QuestionData } from '../../../shared/types.ts';
import type { HoldStory, QuestionHold, QuestionHolds } from '../../../shared/holds.ts';
import type { TraceLinks } from '../../../shared/tracelinks.ts';
import { byNodeId, loadGraph, stories, type Graph } from '../docs/graph.ts';
import { assumedValue, questionState, signalFor } from '../docs/signals.ts';
import { questionRole } from '../home/home.ts';
import { longPoles } from '../plan/longpoles.ts';
import { computePlan, type SprintPlan } from '../plan/planner.ts';
import { buildLinks } from '../tracelinks/links.ts';

/**
 * Every live question of a project, with the stories it holds up and what the plan says about them.
 * Pass `g`, `plan` or `links` when the caller already has them: they are what this function would load itself.
 */
export function buildHolds(
  ctx: Ctx, projectId: string, g: Graph = loadGraph(ctx, projectId), plan: SprintPlan = computePlan(g),
  links: TraceLinks = buildLinks(ctx, projectId, g),
): QuestionHolds {
  const lp = longPoles(g, plan);
  const poles = new Map(lp.poles.filter((p) => p.kind === 'question').map((p) => [p.id, p] as const));
  const notOnPlan = new Map(lp.notOnPlan.map((x) => [x.id, x.reason] as const));
  const sprintOf = new Map(plan.sprints.flatMap((s) => s.stories.map((x) => [x.id, s.number] as const)));
  const storiesOfRequirement = new Map(links.requirements.map((r) => [r.id, r.stories] as const));

  // the planner's rule, story by story
  const byStory: Record<string, string[]> = {};
  const held = new Map<string, HoldStory[]>();
  for (const s of stories(g)) {
    const ids = (signalFor(g, s.id)?.questions ?? []).map((q) => q.id);
    if (!ids.length) continue;
    byStory[s.id] = ids;
    const row: HoldStory = { id: s.id, title: s.title, points: s.data?.estimate?.points ?? 0, sprint: sprintOf.get(s.id) ?? null };
    for (const q of ids) (held.get(q) ?? held.set(q, []).get(q)!).push(row);
  }

  const questions = g.kind<QuestionData>('question').map((q): QuestionHold => {
    const state = questionState(q);
    const requirements = g.in(q.id, 'raises').filter((r) => r.kind === 'requirement').map((r) => ({ id: r.id, title: r.title }));
    const holds = held.get(q.id) ?? [];
    const pole = poles.get(q.id);
    const reason = notOnPlan.get(q.id);
    return {
      id: q.id, question: q.data?.question ?? q.title, why: q.data?.why ?? '', state,
      ...(state === 'assumed' && assumedValue(q) === undefined ? { assumedNoValue: true } : {}),
      blocking: !!q.data?.blocking, role: questionRole(q), firstRole: (q.data?.addressedTo ?? '').trim(),
      requirements, holds, holdsPlanned: holds.filter((s) => s.sprint !== null).map((s) => s.id),
      related: [...new Set(requirements.flatMap((r) => storiesOfRequirement.get(r.id) ?? []))].sort((a, b) => byNodeId({ id: a }, { id: b })),
      ...(pole ? { pole: { slack: pole.slack, firstSprint: pole.firstSprint, latestSafe: pole.latestSafe, dependents: pole.dependents, points: pole.points, sentence: pole.sentence } } : {}),
      ...(reason ? { notOnPlan: reason } : {}),
      createdAt: q.createdAt, rev: q.rev,
    };
  });

  const count = (pred: (q: QuestionHold) => boolean) => questions.filter(pred).length;
  const heldIds = Object.keys(byStory);
  return {
    projectKey: g.project.key, generatedAt: new Date().toISOString(), questions, byStory,
    totals: {
      questions: questions.length, open: count((q) => q.state === 'open'), assumed: count((q) => q.state === 'assumed'), answered: count((q) => q.state === 'answered'),
      blockingUnanswered: count((q) => q.blocking && q.state !== 'answered'), holding: count((q) => q.holds.length > 0),
      storiesHeld: heldIds.length, storiesHeldPlanned: heldIds.filter((id) => sprintOf.has(id)).length,
    },
  };
}
