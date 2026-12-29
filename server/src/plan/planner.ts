// Sprint and release planner. `computePlan` is pure (documents use it); `buildPlan` also writes the sprint and rank
// onto story nodes (a system update, not a human edit).
import type { Ctx } from '../context.ts';
import type { BacklogData, ComponentData, Moscow } from '../../../shared/types.ts';
import { loadGraph, stories, storyPriority, MOSCOW_RANK, byNodeId, type Graph } from '../docs/graph.ts';
import { federalHoliday, addBusinessDays, nonWorkingReason, holidaysBetween, HOLIDAY_CALENDAR } from './holidays.ts';
import { storyConstraints, committedDates, type CommittedDate } from '../docs/renderers/plan-facts.ts';
import { longDate } from '../docs/people.ts';

export interface PlannedStory {
  id: string; title: string; points: number; priority: Moscow; sprint: number; rank: number;
  dependsOn: string[]; assumption: boolean;
  /** False when a blocking question or conflict behind the story (or a story it depends on) is still open. */
  ready?: boolean;
  /** The date a delivery from another party arrives; the story is placed in a sprint that starts on or after it. */
  notBefore?: string;
  /** What that delivery is, for display. */
  waitsFor?: string;
}
export interface PlannedSprint {
  number: number; name: string; start: string; end: string;
  stories: PlannedStory[]; points: number; capacity: number; loadPct: number;
  /** Points the sprint is planned to: the velocity, less any year-end holiday days. */
  target: number;
  /** Set when the sprint includes year-end holiday days. */
  holidayNote?: string;
  /** Capacity left after holidays: the capacity scaled by the working days actually available. */
  availableCapacity?: number;
  /** The holidays (US federal and the year-end break) that fall on weekdays of the sprint. */
  holidays?: { date: string; name: string }[];
}
export interface PlanTarget extends CommittedDate {
  /** The plan's matching date: go-live for a go-live, cutover, parallel run or deadline; the end of hypercare for a switch-off. */
  planDate?: string;
  /** Whole weeks the plan is later than the committed date (0 when it meets it). */
  weeksLate: number;
  met: boolean;
}
export interface UnplaceableStory { id: string; title: string; reason: string }
/** A story whose acceptance needs time after go-live: it runs in hypercare, not in a numbered sprint. */
export interface AfterGoLiveStory { id: string; title: string; points: number; priority: Moscow; reason: string; assumption: boolean; /** False while a blocking question or conflict behind it is open. */ ready?: boolean }
export interface OversizeStory { id: string; title: string; points: number }
export interface Milestone { key: 'build-complete' | 'sit' | 'uat' | 'cutover' | 'hypercare'; name: string; start: string; end: string; description: string }
export interface DependencyLink { from: string; fromTitle: string; to: string; toTitle: string; kind: 'story' | 'component' }
export interface SprintPlan {
  projectId: string;
  settings: { sprintLengthDays: number; teamCapacityPerSprint: number; velocityAssumption: number; sprintStartDate: string };
  sprints: PlannedSprint[];
  unplaceable: UnplaceableStory[];
  /** The "After go-live / hypercare" lane. */
  afterGoLive: AfterGoLiveStory[];
  /** Stories above 8 points: split before sprint planning. */
  oversize: OversizeStory[];
  release: {
    milestones: Milestone[]; sprintCount: number; buildComplete?: string; goLive?: string;
    /** The working-day calendar testing and go-live dates follow. */
    calendar?: string;
    /** Set when the plain weekday count would have put go-live on a holiday: that date and the holiday's name. */
    goLiveAvoided?: { date: string; holiday: string };
  };
  dependencies: DependencyLink[];
  /** Dates the sources commit to (go-live, cutover, parallel run, switch-off, deadline), compared with the plan. */
  targets: PlanTarget[];
  /** Set when the plan misses a committed date: the gap and the options, in one plain paragraph. The plan is not moved to fit. */
  gap?: string;
  criticalPath: { ids: string[]; points: number; sprintSpan: number };
  totals: { stories: number; placed: number; points: number; placedPoints: number; sprintsAtVelocity: number; afterGoLive: number; afterGoLivePoints: number };
  assumptions: string[];
}

export const SUPPORTED_SPRINT_LENGTHS = [2, 3, 5, 10, 15];

// ---------- working-day calendar (Monday to Friday, UTC dates) ----------

function parseDate(iso: string): Date {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso ?? '');
  if (!m) return new Date(Date.UTC(2027, 0, 4));
  return new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
}
export function fmtDate(d: Date): string { return d.toISOString().slice(0, 10); }
function isWeekend(d: Date): boolean { const w = d.getUTCDay(); return w === 0 || w === 6; }
function addDays(d: Date, n: number): Date { const x = new Date(d.getTime()); x.setUTCDate(x.getUTCDate() + n); return x; }
/** The same day when it is a working day, otherwise the next Monday. */
export function nextWorkingDay(d: Date): Date { let x = d; while (isWeekend(x)) x = addDays(x, 1); return x; }
/** Move `n` working days forward from a working day (n = 0 returns the day itself). */
export function addWorkingDays(d: Date, n: number): Date {
  let x = nextWorkingDay(d);
  let left = n;
  while (left > 0) { x = addDays(x, 1); if (!isWeekend(x)) left--; }
  return x;
}

export function sprintDates(startIso: string, lengthDays: number, index: number): { start: string; end: string } {
  const first = nextWorkingDay(parseDate(startIso));
  const start = addWorkingDays(first, index * lengthDays);
  const end = addWorkingDays(start, Math.max(1, lengthDays) - 1);
  return { start: fmtDate(start), end: fmtDate(end) };
}

// ---------- year-end holiday ----------

/** Working days from 24 December to 1 January inclusive are the year-end holiday (a simple, stated rule). */
export function isYearEndHoliday(d: Date): boolean {
  const m = d.getUTCMonth();
  const day = d.getUTCDate();
  return (m === 11 && day >= 24) || (m === 0 && day <= 1);
}

/** Holiday weekdays between two ISO dates, inclusive: the year-end holiday and US federal holidays (observed dates). */
export function holidayWorkingDays(startIso: string, endIso: string): number {
  let n = 0;
  for (let d = parseDate(startIso); fmtDate(d) <= endIso; d = addDays(d, 1)) if (!isWeekend(d) && (isYearEndHoliday(d) || federalHoliday(d))) n++;
  return n;
}

/**
 * Go-live after a build that ends on `buildEndIso`: integration testing and acceptance testing (each
 * max(5, sprint length) business days), then cutover on the next business day. Weekends, US federal holidays and the
 * year-end break are skipped. The Plan screen and the documents both use this.
 */
export function goLiveAfterBuild(buildEndIso: string, sprintLengthDays: number): string {
  const phase = Math.max(5, sprintLengthDays);
  return fmtDate(addBusinessDays(parseDate(buildEndIso), 2 * phase + 1));
}

// ---------- story lanes ----------

const AFTER_GO_LIVE = /after go[- ]?live|side by side for|\bfor (?:one|two|three|four|five|six|seven|eight|nine|ten|twelve|\d+) (?:week|month|year)s?\b|\bhypercare\b|\b(?:a|one|the first) (?:clean|full) (?:week|month|quarter)\b|\bafter a (?:clean|full) (?:week|month|quarter)\b/i;
const CUTOVER_TITLE = /^(?:retire|decommission|switch off|turn off|shut down|cut over)\b|\bcut-?over\b/i;
const CUTOVER_TEXT = /\ball (?:employer )?groups have (?:moved|delivered|migrated)|\bevery (?:employer )?group has (?:moved|delivered|migrated)/i;

function storyText(n: { title: string; data: BacklogData }): string {
  return [n.title, n.data?.description ?? '', ...(n.data?.acceptance ?? []).flatMap((a) => [a.given, a.when, a.then])].join(' \n ');
}

const RETIRE_TITLE = /^(?:retire|decommission|switch off|turn off|shut down|close down)\b/i;

/** Why a story belongs after go-live, or undefined: its acceptance needs elapsed time after go-live or longer than a
 * sprint, or it retires or switches off the old system, which happens only once the new route has gone live. */
export function afterGoLiveReason(n: { title: string; data: BacklogData }): string | undefined {
  const m = AFTER_GO_LIVE.exec(storyText(n));
  if (m) return `Its acceptance needs time after go-live ("${m[0].trim()}"), so it runs in hypercare rather than in a sprint.`;
  if (RETIRE_TITLE.test(n.title.trim())) return 'It retires or switches off the old route, which can only happen after go-live and hypercare have shown the new route works.';
  return undefined;
}

/** Cutover work (retire, decommission, switch off, or "once all groups have moved") is planned in the last sprint. */
export function isCutoverStory(n: { title: string; data: BacklogData }): boolean {
  return CUTOVER_TITLE.test(n.title) || CUTOVER_TEXT.test(storyText(n));
}

// ---------- graph helpers ----------

/** Strongly connected components with more than one member (or a self loop): the dependency cycles. */
function cycles(ids: string[], deps: Map<string, string[]>): string[][] {
  let index = 0;
  const idx = new Map<string, number>(); const low = new Map<string, number>(); const onStack = new Set<string>();
  const stack: string[] = []; const out: string[][] = [];
  const strong = (v: string) => {
    idx.set(v, index); low.set(v, index); index++; stack.push(v); onStack.add(v);
    for (const w of deps.get(v) ?? []) {
      if (!idx.has(w)) { strong(w); low.set(v, Math.min(low.get(v)!, low.get(w)!)); }
      else if (onStack.has(w)) low.set(v, Math.min(low.get(v)!, idx.get(w)!));
    }
    if (low.get(v) === idx.get(v)) {
      const comp: string[] = [];
      let w: string;
      do { w = stack.pop()!; onStack.delete(w); comp.push(w); } while (w !== v);
      if (comp.length > 1 || (deps.get(v) ?? []).includes(v)) out.push(comp.sort());
    }
  };
  for (const v of ids) if (!idx.has(v)) strong(v);
  return out;
}

export function computePlan(g: Graph): SprintPlan {
  const s = g.settings;
  const length = Math.max(1, Math.round(s.sprintLengthDays || 10));
  const capacity = Math.max(1, s.teamCapacityPerSprint || 1);
  const velocity = Math.max(1, s.velocityAssumption || capacity);
  /** Points a sprint is planned to: the velocity, but never above the capacity. */
  const perSprint = Math.min(velocity, capacity);
  const all = stories(g);
  const storyIds = new Set(all.map((n) => n.id));
  const deps = new Map<string, string[]>();
  for (const n of all) deps.set(n.id, g.out(n.id, 'depends-on').filter((d) => storyIds.has(d.id)).map((d) => d.id));

  const unplaceable = new Map<string, string>();
  for (const comp of cycles(all.map((n) => n.id), deps)) {
    for (const id of comp) {
      const others = comp.filter((x) => x !== id);
      unplaceable.set(id, others.length
        ? `It is part of a dependency cycle with ${others.join(', ')}. Remove one of the dependencies to plan it.`
        : 'It depends on itself. Remove the self-dependency to plan it.');
    }
  }
  // the after-go-live lane: acceptance that needs time after go-live (and anything depending on such a story)
  const lane = new Map<string, string>();
  for (const n of all) { const why = afterGoLiveReason(n); if (why && !unplaceable.has(n.id)) lane.set(n.id, why); }
  // stories an applied scope trade holds after go-live (tradedesk/store.ts); without one this adds nothing
  const traded = new Set<string>();
  for (const [id, why] of g.heldAfterGoLive?.() ?? []) if (storyIds.has(id) && !unplaceable.has(id) && !lane.has(id)) { lane.set(id, why); traded.add(id); }
  for (let changedLane = true; changedLane;) {
    changedLane = false;
    for (const n of all) {
      if (lane.has(n.id) || unplaceable.has(n.id)) continue;
      const d = (deps.get(n.id) ?? []).find((x) => lane.has(x));
      if (d) { lane.set(n.id, `It depends on ${d}, which runs after go-live.`); changedLane = true; }
    }
  }
  for (const n of all) {
    if (unplaceable.has(n.id) || lane.has(n.id)) continue;
    const pts = n.data?.estimate?.points;
    if (pts === undefined || pts === null || !(pts > 0)) unplaceable.set(n.id, 'It has no estimate. Estimate it in the Backlog stage to plan it.');
    else if (pts > perSprint) unplaceable.set(n.id, capacity <= velocity
      ? `Its estimate of ${pts} points is larger than the sprint capacity of ${capacity} points. Split it into smaller stories.`
      : `Its estimate of ${pts} points is larger than the velocity of ${velocity} points per sprint. Split it into smaller stories.`);
  }
  // anything depending (transitively) on an unplaceable story cannot be placed either
  let changed = true;
  while (changed) {
    changed = false;
    for (const n of all) {
      if (unplaceable.has(n.id) || lane.has(n.id)) continue;
      const bad = (deps.get(n.id) ?? []).find((d) => unplaceable.has(d));
      if (bad) { unplaceable.set(n.id, `It depends on ${bad}, which cannot be placed yet.`); changed = true; }
    }
  }

  // cutover work goes last, with anything that depends on it
  const cutover = new Set(all.filter((n) => !unplaceable.has(n.id) && !lane.has(n.id) && isCutoverStory(n)).map((n) => n.id));
  for (let grew = true; grew;) {
    grew = false;
    for (const n of all) {
      if (cutover.has(n.id) || unplaceable.has(n.id) || lane.has(n.id)) continue;
      if ((deps.get(n.id) ?? []).some((d) => cutover.has(d))) { cutover.add(n.id); grew = true; }
    }
  }

  // readiness and dated deliveries: a story waiting on an open question or conflict (or on a story that is) is
  // sequenced after ready work; a story needing a delivery from another party starts no earlier than it arrives
  const firstStart = sprintDates(s.sprintStartDate, length, 0).start;
  let cons: ReturnType<typeof storyConstraints>;
  try { cons = storyConstraints(g, firstStart); } catch { cons = new Map(); }
  const notReady = new Set(all.filter((n) => cons.get(n.id)?.ready === false).map((n) => n.id));
  const notBefore = new Map<string, string>();
  for (const n of all) { const d = cons.get(n.id)?.notBefore; if (d) notBefore.set(n.id, d); }
  for (let grew = true; grew;) {
    grew = false;
    for (const n of all) {
      if (notReady.has(n.id)) continue;
      if ((deps.get(n.id) ?? []).some((d) => notReady.has(d))) { notReady.add(n.id); grew = true; }
    }
  }

  // topological order: cutover stories after all other work, ready work before work that is not ready, then
  // priority (must before should ...), then id
  const placeable = all.filter((n) => !unplaceable.has(n.id) && !lane.has(n.id));
  const anyReady = placeable.some((n) => !notReady.has(n.id));
  const prio = new Map(all.map((n) => [n.id, storyPriority(g, n.id)] as const));
  const indeg = new Map(placeable.map((n) => [n.id, (deps.get(n.id) ?? []).filter((d) => !lane.has(d)).length] as const));
  const dependents = new Map<string, string[]>();
  for (const n of placeable) for (const d of deps.get(n.id) ?? []) (dependents.get(d) ?? dependents.set(d, []).get(d)!).push(n.id);
  const cmp = (a: string, b: string) => (Number(cutover.has(a)) - Number(cutover.has(b))) || (Number(notReady.has(a)) - Number(notReady.has(b))) || (MOSCOW_RANK[prio.get(a)!] - MOSCOW_RANK[prio.get(b)!]) || byNodeId({ id: a }, { id: b });
  const ready = placeable.filter((n) => indeg.get(n.id) === 0).map((n) => n.id).sort(cmp);
  const order: string[] = [];
  while (ready.length) {
    const id = ready.shift()!;
    order.push(id);
    for (const d of dependents.get(id) ?? []) {
      if (!indeg.has(d)) continue;
      indeg.set(d, indeg.get(d)! - 1);
      if (indeg.get(d) === 0) { ready.push(d); ready.sort(cmp); }
    }
  }

  // pack to the velocity (not the capacity): earliest sprint not before any dependency's sprint, not before the first
  // sprint that starts on or after a dated delivery the story needs, and (for work that is not ready, when ready work
  // exists) not in sprint 1; first fit. A sprint with holidays is planned to proportionally fewer points.
  const firstSprintFrom = (iso: string) => { let i = 0; while (sprintDates(s.sprintStartDate, length, i).start < iso && i < 520) i++; return i + 1; };
  const targets: number[] = [];
  const targetOf = (sp: number) => {
    while (targets.length < sp) {
      const i = targets.length;
      const d = sprintDates(s.sprintStartDate, length, i);
      const lost = holidayWorkingDays(d.start, d.end);
      targets.push(Math.max(0, Math.floor((perSprint * Math.max(0, length - lost)) / length)));
    }
    return targets[sp - 1];
  };
  const loads: number[] = [];
  const sprintOf = new Map<string, number>();
  const placed: PlannedStory[] = [];
  const byId = new Map(all.map((n) => [n.id, n] as const));
  let mainLast = 0;
  order.forEach((id, i) => {
    const n = byId.get(id)!;
    const pts = n.data.estimate!.points;
    const floor = Math.max(cutover.has(id) ? Math.max(1, mainLast) : 1, notReady.has(id) && anyReady ? 2 : 1, notBefore.has(id) ? firstSprintFrom(notBefore.get(id)!) : 1);
    let sp = Math.max(floor, ...(deps.get(id) ?? []).map((d) => sprintOf.get(d) ?? 1));
    while ((loads[sp - 1] ?? 0) + pts > targetOf(sp)) sp++;
    loads[sp - 1] = (loads[sp - 1] ?? 0) + pts;
    sprintOf.set(id, sp);
    if (!cutover.has(id)) mainLast = Math.max(mainLast, sp);
    const c = cons.get(id);
    placed.push({ id, title: n.title, points: pts, priority: prio.get(id)!, sprint: sp, rank: i + 1, dependsOn: deps.get(id) ?? [], assumption: n.assumption, ready: !notReady.has(id), ...(c?.notBefore ? { notBefore: c.notBefore, waitsFor: c.waitsFor } : {}) });
  });
  // a sprint can be empty when dated deliveries hold work back; it still counts as a sprint of the plan
  const sprintCount = loads.length;
  for (let i = 0; i < sprintCount; i++) loads[i] = loads[i] ?? 0;
  const sprints: PlannedSprint[] = [];
  for (let i = 0; i < sprintCount; i++) {
    const st = placed.filter((p) => p.sprint === i + 1);
    const points = st.reduce((a, p) => a + p.points, 0);
    const dates = sprintDates(s.sprintStartDate, length, i);
    const lost = holidayWorkingDays(dates.start, dates.end);
    const sp: PlannedSprint = { number: i + 1, name: `Sprint ${i + 1}`, ...dates, stories: st, points, capacity, loadPct: Math.round((points / capacity) * 100), target: targetOf(i + 1) };
    if (lost) {
      const hols = holidaysBetween(dates.start, dates.end);
      const yearEnd = hols.filter((h) => isYearEndHoliday(parseDate(h.date)));
      const names = [...new Set(hols.filter((h) => !isYearEndHoliday(parseDate(h.date))).map((h) => h.name))];
      if (yearEnd.length) names.push('the year-end break, 24 December to 1 January');
      sp.holidays = hols;
      sp.availableCapacity = Math.floor((capacity * Math.max(0, length - lost)) / length);
      // load is measured against the capacity actually available, as the documents show it
      sp.loadPct = sp.availableCapacity ? Math.round((points / sp.availableCapacity) * 100) : 0;
      sp.holidayNote = `${lost} of its ${length} working days ${lost === 1 ? 'is a holiday' : 'are holidays'} (${names.join(', ')}), so capacity is ${sp.availableCapacity} points instead of ${capacity} and it is planned to ${sp.target} points instead of ${perSprint}.`;
    }
    sprints.push(sp);
  }
  const afterGoLive: AfterGoLiveStory[] = all.filter((n) => lane.has(n.id)).map((n) => ({
    id: n.id, title: n.title, points: n.data?.estimate?.points ?? 0, priority: prio.get(n.id) ?? 'should', reason: lane.get(n.id)!, assumption: n.assumption, ready: cons.get(n.id)?.ready !== false,
  }));
  const own = afterGoLive.filter((x) => !traded.has(x.id));
  const oversize: OversizeStory[] = all.filter((n) => (n.data?.estimate?.points ?? 0) > 8).map((n) => ({ id: n.id, title: n.title, points: n.data.estimate!.points }));

  // release milestones derived from the sprint count
  const milestones: Milestone[] = [];
  let buildComplete: string | undefined;
  let goLive: string | undefined;
  let goLiveAvoided: { date: string; holiday: string } | undefined;
  if (sprintCount > 0) {
    buildComplete = sprints[sprintCount - 1].end;
    const phase = Math.max(5, length);
    // testing, cutover and hypercare follow business days: weekends, US federal holidays and the year-end break are skipped
    const sitStart = addBusinessDays(parseDate(buildComplete), 1);
    const sitEnd = addBusinessDays(sitStart, phase - 1);
    const uatStart = addBusinessDays(sitEnd, 1);
    const uatEnd = addBusinessDays(uatStart, phase - 1);
    const cut = addBusinessDays(uatEnd, 1);
    const hyperEnd = addBusinessDays(cut, 10);
    goLive = fmtDate(cut);
    const plainNext = addWorkingDays(addDays(uatEnd, 1), 0);
    const why = nonWorkingReason(plainNext);
    if (fmtDate(plainNext) !== goLive && why) goLiveAvoided = { date: fmtDate(plainNext), holiday: why };
    milestones.push(
      { key: 'build-complete', name: 'Build complete', start: sprints[0].start, end: buildComplete, description: `All ${placed.length} placed stories are done at the end of sprint ${sprintCount}.` },
      { key: 'sit', name: 'System integration testing', start: fmtDate(sitStart), end: fmtDate(sitEnd), description: `End-to-end testing of the interfaces and loads, ${phase} working days.` },
      { key: 'uat', name: 'User acceptance testing', start: fmtDate(uatStart), end: fmtDate(uatEnd), description: `Business users run the UAT scripts and sign off, ${phase} working days.` },
      { key: 'cutover', name: 'Cutover and go-live', start: fmtDate(cut), end: fmtDate(cut), description: 'Production deployment following the cutover and rollback plan.' },
      { key: 'hypercare', name: 'Hypercare', start: fmtDate(addBusinessDays(cut, 1)), end: fmtDate(hyperEnd), description: `Close support for the first 10 working days after go-live.${own.length ? ` ${own.length === 1 ? 'One story starts' : `${own.length} stories start`} here, because ${own.length === 1 ? 'its' : 'their'} acceptance needs time after go-live or ${own.length === 1 ? 'it retires' : 'they retire'} the old route: ${own.map((x) => x.id).join(', ')}.` : ''}${traded.size ? ` ${traded.size === 1 ? 'One story was' : `${traded.size} stories were`} moved after go-live by an agreed scope trade: ${[...traded].join(', ')}.` : ''}` },
    );
  }

  // dependency list (stories and components)
  const dependencies: DependencyLink[] = [];
  for (const n of all) for (const d of deps.get(n.id) ?? []) dependencies.push({ from: n.id, fromTitle: n.title, to: d, toTitle: byId.get(d)!.title, kind: 'story' });
  for (const c of g.kind<ComponentData>('component')) {
    for (const d of g.out(c.id, 'depends-on').filter((x) => x.kind === 'component')) dependencies.push({ from: c.id, fromTitle: c.title, to: d.id, toTitle: d.title, kind: 'component' });
  }

  // critical path: the heaviest dependency chain by points among placed stories
  const best = new Map<string, { pts: number; prev?: string }>();
  for (const id of order) {
    const own = byId.get(id)!.data.estimate!.points;
    let top: { pts: number; prev?: string } = { pts: own };
    for (const d of deps.get(id) ?? []) {
      const b = best.get(d);
      if (b && b.pts + own > top.pts) top = { pts: b.pts + own, prev: d };
    }
    best.set(id, top);
  }
  let endId: string | undefined;
  for (const [id, b] of best) if (!endId || b.pts > best.get(endId)!.pts) endId = id;
  const path: string[] = [];
  for (let cur = endId; cur; cur = best.get(cur)!.prev) path.unshift(cur);
  const pathSprints = path.map((id) => sprintOf.get(id)!);

  // committed dates from the sources, against the plan; the plan is not moved to fit them
  let committed: CommittedDate[] = [];
  try { committed = committedDates(g, firstStart); } catch { committed = []; }
  const hyperEnd = milestones.find((m) => m.key === 'hypercare')?.end;
  const dayMs = 86400000;
  const planTargets: PlanTarget[] = committed.map((c) => {
    const planDate = c.kind === 'switch-off' ? hyperEnd : goLive;
    const late = planDate && planDate > c.date ? Math.max(1, Math.round((Date.parse(planDate) - Date.parse(c.date)) / dayMs / 7)) : 0;
    return { ...c, planDate, weeksLate: late, met: !!planDate && planDate <= c.date };
  });
  let gap: string | undefined;
  const missed = planTargets.filter((t) => !t.met && t.planDate).sort((a, b) => a.date.localeCompare(b.date))[0];
  if (missed && buildComplete) {
    const phase = Math.max(5, length);
    const what = missed.kind === 'deadline' ? `a deadline of ${longDate(missed.date)}` : missed.kind === 'parallel run' ? `a parallel run from ${longDate(missed.date)}` : missed.kind === 'switch-off' ? `switching off the old route by ${longDate(missed.date)}` : `${missed.kind} on ${longDate(missed.date)}`;
    const planWhat = missed.kind === 'switch-off' ? `hypercare ends on ${longDate(missed.planDate)}` : `go-live is ${longDate(missed.planDate)}`;
    // velocity that would finish the placed work in the sprints that end in time for testing before the committed date
    const opts: string[] = [];
    const needGoLive = missed.kind === 'switch-off' ? fmtDate(addDays(parseDate(missed.date), -15)) /* go-live about three weeks before, leaving hypercare */ : missed.date;
    let usable = 0;
    for (let i = 0; i < 520; i++) {
      const d = sprintDates(s.sprintStartDate, length, i);
      if (goLiveAfterBuild(d.end, length) > needGoLive) break;
      usable += Math.max(0, length - holidayWorkingDays(d.start, d.end)) / length;
    }
    const placedPts = placed.reduce((a, p) => a + p.points, 0);
    if (usable >= 0.5) {
      const v = Math.ceil(placedPts / usable);
      opts.push(`raise velocity to ${v} points per sprint (from ${perSprint})${v > capacity ? `, above the team capacity of ${capacity}, so it also needs more people` : ''}`);
    } else opts.push(`no velocity meets it: ${longDate(missed.date)} leaves too little time for even one sprint plus ${phase * 2} working days of integration and acceptance testing`);
    const mustPts = placed.filter((p) => p.priority === 'must').reduce((a, p) => a + p.points, 0);
    if (mustPts && mustPts < placedPts) {
      let acc = 0; let k = 0;
      while (acc < mustPts && k < 520) { k++; acc += targetOf(k); }
      const end = sprintDates(s.sprintStartDate, length, k - 1).end;
      const gl = goLiveAfterBuild(end, length);
      opts.push(`cut scope to the must-haves (${mustPts} of ${placedPts} points), which at ${perSprint} points per sprint finishes the build about ${longDate(end)} for go-live about ${longDate(gl)}${gl <= needGoLive ? ', in time' : ', still later than the committed date'}`);
    }
    opts.push(`or move the committed date to ${longDate(missed.planDate)}`);
    gap = `The sources commit to ${what} (${missed.source}: "${missed.sentence.length > 160 ? `${missed.sentence.slice(0, missed.sentence.lastIndexOf(' ', 157))}...` : missed.sentence}"). At the planned velocity the build completes on ${longDate(buildComplete)} and ${planWhat}, ${missed.weeksLate} ${missed.weeksLate === 1 ? 'week' : 'weeks'} later. Options: ${opts.join('; ')}.`;
  }

  const totalPoints = all.reduce((a, n) => a + (n.data?.estimate?.points ?? 0), 0);
  const placedPoints = placed.reduce((a, p) => a + p.points, 0);
  const lanePoints = afterGoLive.reduce((a, x) => a + x.points, 0);
  const sprintsAtVelocity = Math.ceil((totalPoints - lanePoints) / perSprint);
  const assumptions = [
    `Each sprint is ${length} working days, Monday to Friday. The holiday calendar assumed is ${HOLIDAY_CALENDAR}; a sprint that includes holidays has proportionally less capacity and is planned to proportionally fewer points. Testing, go-live and hypercare dates skip the same holidays, so go-live never falls on a weekend or a holiday. Confirm the calendar with the project manager if the team or the systems it depends on keep other holidays.`,
    velocity <= capacity
      ? `Sprints are filled to the velocity assumption of ${velocity} points, not to the team capacity of ${capacity} points, so the build-complete and go-live dates follow the velocity.`
      : `Sprints are filled to the team capacity of ${capacity} points, which is below the velocity assumption of ${velocity} points.`,
    `The estimated backlog of ${totalPoints} points${lanePoints ? ` (${lanePoints} of them after go-live)` : ''} would need ${sprintsAtVelocity} ${sprintsAtVelocity === 1 ? 'sprint' : 'sprints'} at ${perSprint} points per sprint if every sprint could be filled. ${sprintCount === sprintsAtVelocity ? `The plan uses ${sprintCount}.` : `The plan uses ${sprintCount}, because holidays reduce some sprints, dependencies and dated deliveries hold some work back, and cutover work waits for the last sprint, so not every sprint is full.`}`,
    `A story that waits on an open question, an assumption not yet confirmed or an unresolved conflict (or on a story that does) is sequenced after the ready work${anyReady ? ' and starts no earlier than sprint 2, so sprint 1 holds only work that is ready' : ''}. It stays marked as at risk until the answer arrives.`,
    'A story that needs a dated delivery from another party is placed no earlier than the first sprint that starts on or after that date.',
    'A story can share a sprint with a story it depends on only when it is sequenced after it (a lower rank number goes first).',
    'Must-have work is sequenced before should-have and could-have work whenever dependencies allow.',
    'Cutover work (cutting over, or work that waits until every group has moved) is placed in the last sprint, after the work it depends on. Retiring or switching off the old route happens after go-live and hypercare, in the After go-live / hypercare lane.',
    'Stories whose acceptance needs time after go-live (for example "for six months after go-live" or "side by side for one month") are in the After go-live / hypercare lane, not in a numbered sprint.',
  ];
  if (velocity < capacity) assumptions.push(`Capacity (${capacity}) is higher than the velocity assumption (${velocity}); loads above ${Math.round((velocity / capacity) * 100)}% of capacity carry delivery risk, so no sprint is planned above the velocity.`);
  if (oversize.length) assumptions.push(`${oversize.length === 1 ? 'One story is' : `${oversize.length} stories are`} larger than 8 points and should be split before sprint planning: ${oversize.map((x) => x.id).join(', ')}.`);
  if (sprintCount) assumptions.push(`System integration and user acceptance testing each take ${Math.max(5, length)} working days after the last sprint.`);

  return {
    projectId: g.project.id,
    settings: { sprintLengthDays: length, teamCapacityPerSprint: capacity, velocityAssumption: velocity, sprintStartDate: s.sprintStartDate },
    sprints,
    unplaceable: all.filter((n) => unplaceable.has(n.id)).map((n) => ({ id: n.id, title: n.title, reason: unplaceable.get(n.id)! })),
    afterGoLive,
    oversize,
    release: { milestones, sprintCount, buildComplete, goLive, calendar: HOLIDAY_CALENDAR, ...(goLiveAvoided ? { goLiveAvoided } : {}) },
    dependencies,
    targets: planTargets,
    ...(gap ? { gap } : {}),
    criticalPath: { ids: path, points: path.length ? best.get(path[path.length - 1])!.pts : 0, sprintSpan: path.length ? Math.max(...pathSprints) - Math.min(...pathSprints) + 1 : 0 },
    totals: { stories: all.length, placed: placed.length, points: totalPoints, placedPoints, sprintsAtVelocity, afterGoLive: afterGoLive.length, afterGoLivePoints: lanePoints },
    assumptions,
  };
}

/** Compute the plan and write `data.sprint` and `data.rank` onto every story (cleared for unplaceable stories). */
export function buildPlan(ctx: Ctx, projectId: string, by = 'planner'): SprintPlan {
  const g = loadGraph(ctx, projectId);
  const plan = computePlan(g);
  const placed = new Map<string, PlannedStory>();
  for (const sp of plan.sprints) for (const st of sp.stories) placed.set(st.id, st);
  ctx.repo.transaction(() => {
    for (const n of stories(g)) {
      const p = placed.get(n.id);
      const data: BacklogData = { ...n.data };
      if (p) { data.sprint = p.sprint; data.rank = p.rank; } else { delete data.sprint; delete data.rank; }
      if (data.sprint === n.data.sprint && data.rank === n.data.rank) continue;
      ctx.repo.updateNode<BacklogData>(g.project.id, n.id, { data }, by);
    }
  });
  return plan;
}

