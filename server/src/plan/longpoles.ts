// The long pole simulator (contract in shared/longpole.ts): which open blocking questions, and which dated deliveries
// from other parties, hold the most schedule, and how far go-live moves if one lands later. Read only. Every figure
// comes from the planner (computePlan), the dependency view (dependencyView) and the same what-if the Dependencies tab
// runs (shared/depgraph.ts: shiftSprints, the moving part whatIf is built on), so the two screens can never disagree.
// Nothing here is saved.
import type { QuestionData } from '../../../shared/types.ts';
import type { LongPole, LongPoles, PolePoint, PoleStory } from '../../../shared/longpole.ts';
import { findCycles, shiftSprints } from '../../../shared/depgraph.ts';
import type { Graph } from '../docs/graph.ts';
import { stories, byNodeId } from '../docs/graph.ts';
import { signalFor, questionState } from '../docs/signals.ts';
import { externalMilestones } from '../docs/renderers/plan-facts.ts';
import { computePlan, sprintDates, goLiveAfterBuild, type PlannedStory, type SprintPlan } from './planner.ts';
import { dependencyView } from './dependencies.ts';

/** "12 Jan", written the way the rest of the app writes a short date (en-GB, so September is "Sept"). */
export const shortDate = (iso: string) => (iso ? new Date(`${iso.slice(0, 10)}T00:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' }) : '');
const collator = new Intl.Collator('en', { numeric: true });
const sprints = (n: number) => `${n} ${n === 1 ? 'sprint' : 'sprints'}`;

export const LONG_POLE_NOTES = [
  'Sprints, not days. This is what the plan says; nothing here changes it.',
  'A story that waits on a question starts no earlier than the sprint that begins on or after the answer date. Stories that depend on it move with it, the same way as the what-if on the Dependencies tab.',
  'Sprint capacity is checked and reported, never used to move other work: a sprint pushed over capacity is listed under the go-live line.',
  'Only blocking questions that are open or only accepted as an assumption are listed, and only when a story planned in a sprint rests on them; the others are under "Not on the plan".',
];

/** Story ids each open or assumed blocking question holds back directly (through the story's own requirements). */
function questionsByStory(g: Graph): Map<string, string[]> {
  const out = new Map<string, string[]>();
  for (const s of stories(g)) {
    let qs: string[] = [];
    try { qs = (signalFor(g, s.id)?.questions ?? []).map((q) => q.id); } catch { qs = []; }
    for (const q of qs) (out.get(q) ?? out.set(q, []).get(q)!).push(s.id);
  }
  return out;
}

export function longPoles(g: Graph, plan: SprintPlan = computePlan(g)): LongPoles {
  const view = dependencyView(g, plan);
  const len = plan.settings.sprintLengthDays;
  const start = plan.settings.sprintStartDate;
  const base = view.analysis.lastSprint || view.sprintCount;
  const range = view.sprints.length;
  const sprintStart = (n: number) => view.sprints[n - 1]?.start ?? sprintDates(start, len, n - 1).start;
  // a late answer can push work past the extended range: go-live there follows the planner's own rule
  const goLiveOf = (n: number) => (n <= 0 ? plan.release.goLive ?? '' : view.goLiveBySprint[n] ?? goLiveAfterBuild(sprintDates(start, len, n - 1).end, len));
  const baseGoLive = base ? (base === plan.sprints.length && plan.release.goLive ? plan.release.goLive : goLiveOf(base)) : plan.release.goLive ?? '';
  const caps = new Map(view.sprints.map((s) => [s.number, s.capacity] as const));
  const capOf = (n: number) => caps.get(n) ?? plan.settings.teamCapacityPerSprint;
  const planned = new Map<string, PlannedStory>();
  for (const sp of plan.sprints) for (const s of sp.stories) planned.set(s.id, s);

  // one what-if per distinct set of shifts, shared between poles that hold the same stories. shiftSprints is the
  // moving part of whatIf (whatIf is built on it), without the two chain analyses the curve does not need
  const onCycle = new Set(findCycles(view.nodes, view.edges).flat());
  const memo = new Map<string, { last: number; moved: string[]; overloaded: string[] }>();
  const run = (shifts: Record<string, number>) => {
    const key = Object.entries(shifts).sort((a, b) => collator.compare(a[0], b[0])).map(([id, n]) => `${id}:${n}`).join(',');
    const hit = memo.get(key);
    if (hit) return hit;
    const r = shiftSprints(view.nodes, view.edges, shifts, capOf, onCycle);
    const out = { last: r.lastSprint || base, moved: r.moved.map((m) => m.id), overloaded: r.overloaded.map((o) => `S${o.sprint} +${o.over} points`) };
    memo.set(key, out);
    return out;
  };

  const simulate = (direct: PoleStory[]) => {
    const first = Math.min(...direct.map((s) => s.sprint));
    const curve: PolePoint[] = [];
    let dependents = 0;
    for (let k = 1; k <= range; k++) {
      const date = sprintStart(k);
      if (k <= first) { curve.push({ bySprint: k, date, lastSprint: base, goLive: baseGoLive, slip: 0, moved: 0, overloaded: [] }); continue; }
      const shifts: Record<string, number> = {};
      for (const s of direct) if (k > s.sprint) shifts[s.id] = k - s.sprint;
      const r = run(shifts);
      curve.push({ bySprint: k, date, lastSprint: r.last, goLive: goLiveOf(r.last), slip: r.last - base, moved: r.moved.length, overloaded: r.overloaded });
      if (k === first + 1) { const own = new Set(direct.map((s) => s.id)); dependents = r.moved.filter((id) => !own.has(id)).length; }
    }
    const safe = curve.filter((p) => p.slip === 0);
    const latest = safe.length ? safe[safe.length - 1] : undefined;
    const latestSafe = latest ? { bySprint: latest.bySprint, date: latest.date } : { bySprint: 0, date: '' };
    return { first, curve, dependents, latestSafe, slack: Math.max(0, latestSafe.bySprint - first) };
  };

  const sentence = (kind: LongPole['kind'], sim: ReturnType<typeof simulate>): string => {
    const verb = kind === 'question' ? 'Answer by' : 'Needs to arrive by';
    const L = sim.latestSafe.bySprint;
    if (!L) return kind === 'question' ? 'Go-live moves even if it is answered today.' : 'Go-live moves even if it arrives today.';
    const at = `${shortDate(sim.latestSafe.date)} (sprint ${L})`;
    if (L >= range) return `Go-live does not move even if it ${kind === 'question' ? 'is answered' : 'arrives'} by ${at}, the last sprint shown.`;
    const s1 = sim.curve[L]?.slip ?? 0; // one sprint after the latest safe point
    const s2 = sim.curve[L + 1]?.slip;
    const cost = s1 === 1 && (s2 === undefined || s2 === 2) ? 'each sprint later costs one sprint' : `a sprint later costs ${sprints(s1)}${s2 !== undefined ? `, two sprints later ${sprints(s2)}` : ''}`;
    if (sim.slack === 0) return `${verb} ${at} or go-live moves; ${cost}.`;
    return `${verb} ${at} to keep go-live: ${sprints(sim.slack)} of slack. After that, ${cost}.`;
  };

  const storyOf = (id: string): PoleStory => { const s = planned.get(id)!; return { id, title: s.title, points: s.points, sprint: s.sprint }; };
  const poles: LongPole[] = [];
  const notOnPlan: LongPoles['notOnPlan'] = [];

  // ---------- questions ----------
  const byQuestion = questionsByStory(g);
  const afterGoLive = new Set((plan.afterGoLive ?? []).map((x) => x.id));
  const qs = g.kind<QuestionData>('question').filter((q) => q.data?.blocking && questionState(q) !== 'answered').sort(byNodeId);
  for (const q of qs) {
    const state = questionState(q) as 'open' | 'assumed';
    const text = q.data.question ?? q.title;
    const behind = (byQuestion.get(q.id) ?? []).sort((a, b) => collator.compare(a, b));
    const direct = behind.filter((id) => planned.has(id)).map(storyOf);
    if (!direct.length) {
      const lane = behind.filter((id) => afterGoLive.has(id)).length;
      const reason = !behind.length ? 'No story rests on it'
        : lane === behind.length ? 'Only behind stories after go-live'
          : lane ? 'Only behind stories after go-live or not placed in a sprint' : 'Only behind stories not placed in a sprint';
      notOnPlan.push({ id: q.id, text, reason });
      continue;
    }
    const sim = simulate(direct);
    poles.push({
      kind: 'question', id: q.id, text, owner: q.data.readdressedTo || q.data.addressedTo || undefined, state,
      stories: direct, dependents: sim.dependents, points: direct.reduce((a, s) => a + s.points, 0), firstSprint: sim.first,
      latestSafe: sim.latestSafe, slack: sim.slack, curve: sim.curve, sentence: sentence('question', sim),
    });
  }

  // ---------- dated deliveries from other parties ----------
  const groups = new Map<string, { notBefore: string; ids: string[] }>();
  for (const s of planned.values()) {
    if (!s.notBefore) continue;
    const key = s.waitsFor || s.id;
    const gr = groups.get(key) ?? groups.set(key, { notBefore: s.notBefore, ids: [] }).get(key)!;
    gr.ids.push(s.id);
    if (s.notBefore > gr.notBefore) gr.notBefore = s.notBefore;
  }
  if (groups.size) {
    let dated: ReturnType<typeof externalMilestones>['dated'] = [];
    try { dated = externalMilestones(g, sprintDates(start, len, 0).start).dated; } catch { dated = []; }
    for (const [key, gr] of groups) {
      const ids = gr.ids.sort((a, b) => collator.compare(a, b));
      const m = dated.find((x) => `${x.label} (${x.dateText})` === key);
      const label = m?.label ?? key;
      const own = /^([A-Z][A-Z0-9]*-\d+)\s+(.*)$/.exec(label);
      const direct = ids.map(storyOf);
      const sim = simulate(direct);
      poles.push({
        kind: 'delivery', id: own ? own[1] : ids[0], text: own ? own[2] : label, owner: m?.owner || undefined, plannedDate: gr.notBefore,
        stories: direct, dependents: sim.dependents, points: direct.reduce((a, s) => a + s.points, 0), firstSprint: sim.first,
        latestSafe: sim.latestSafe, slack: sim.slack, curve: sim.curve, sentence: sentence('delivery', sim),
      });
    }
  }

  poles.sort((a, b) => a.slack - b.slack || b.points - a.points || collator.compare(a.id, b.id));
  return {
    plan: { lastSprint: base, goLive: baseGoLive, sprintLengthDays: len, sprints: view.sprints.map((s) => ({ number: s.number, start: s.start, end: s.end })) },
    poles, notOnPlan, notes: LONG_POLE_NOTES,
  };
}
