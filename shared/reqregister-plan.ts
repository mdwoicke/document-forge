// Register > Plan (design 13.2, updates 8 and 9): Dev-only sizing, capacity per sprint and priority waves. Pure
// TypeScript with no imports from node or the browser, so the server's tests and the browser run the same logic on the
// same sprints. The sprints themselves (dates, working days, named days off) come from the server, which owns the
// holiday calendar (server/src/plan/holidays.ts); nothing here knows a holiday.
//
// Definitions (the screen says them in words):
// - Demand: each sized feature's T-shirt size turned into story points with the team's point range for that size, once
//   on the low numbers and once on the high numbers. A feature with no size is not counted and is listed apart.
// - Sprint capacity = developers x points per developer per sprint x (working days / full days), where full days are the
//   weekdays of the sprint and working days are those weekdays less federal holidays and the year-end break. Rounded to
//   one decimal place. All sums are done in tenths of a point (whole numbers), so the browser and the server agree.
// - Capacity by the target date: the sum over the sprints whose last weekday is on or before the target date. A sprint
//   that the target date falls inside does not count.
// - Placement: features in order wave, then day one (yes or not said) before not needed on day one, then id (anchor in
//   capability order, then number). Each takes capacity from the earliest sprint with room and may span sprints.
import {
  compareCapability, capabilityChain, capabilityLevel, SIZED_SIZES,
  type RegisterCapability, type RegisterCapacity, type RegisterCapabilityWave, type RegisterSizing, type Size, type SizedSize,
} from './reqregister.ts';

// ---------------------------------------------------------------------------------------------------------------------
// Sprints (sent by the server)
// ---------------------------------------------------------------------------------------------------------------------

export interface PlanDayOff { date: string; name: string }
export interface PlanSprint {
  /** 1 for the first sprint. */
  n: number;
  /** ISO day the sprint starts. */
  start: string;
  /** ISO day of the sprint's last weekday. */
  end: string;
  /** Weekdays less days off. */
  workingDays: number;
  /** Weekdays in the sprint. */
  fullDays: number;
  /** Weekdays off with their names (federal holidays, the year-end break). */
  daysOff: PlanDayOff[];
}

// ---------------------------------------------------------------------------------------------------------------------
// Settings, their limits and their starting numbers
// ---------------------------------------------------------------------------------------------------------------------

export const CAPACITY_FIELDS = ['firstSprintStart', 'sprintWeeks', 'targetDate', 'developers', 'pointsPerDeveloper'] as const;
export type CapacityField = (typeof CAPACITY_FIELDS)[number];
export const CAPACITY_LABEL: Record<CapacityField, string> = {
  firstSprintStart: 'first sprint start', sprintWeeks: 'sprint length', targetDate: 'target date', developers: 'developers',
  pointsPerDeveloper: 'points per developer per sprint',
};

export const PLAN_LIMITS = {
  maxDevelopers: 200,
  maxPoints: 1000,
  maxSprintWeeks: 6,
  /** The target date is at most this many years after the first sprint starts. */
  maxYears: 5,
  /** Sprints sent past the sprint the target date falls in, for the "move the date" what-if. */
  extraSprints: 26,
  maxWave: 999,
  maxAddDevelopers: 20,
} as const;

/** Starting numbers for the point ranges: shown as "not saved yet", never as the team's. */
export const DEFAULT_SIZING: RegisterSizing = {
  XS: { low: 1, high: 2 }, S: { low: 2, high: 3 }, M: { low: 3, high: 5 }, L: { low: 5, high: 8 }, XL: { low: 8, high: 13 },
};
export const DEFAULT_DEVELOPERS = 3;
export const DEFAULT_POINTS_PER_DEVELOPER = 8;
export const DEFAULT_SPRINT_WEEKS = 2;
export const DEFAULT_SPRINTS_TO_TARGET = 12;

const DAY = 86_400_000;
const ISO_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

/** Parses an ISO day (YYYY-MM-DD) to UTC milliseconds, or undefined when it is not a real day. */
export function isoTime(s: unknown): number | undefined {
  if (typeof s !== 'string') return undefined;
  const m = ISO_RE.exec(s);
  if (!m) return undefined;
  const t = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  const d = new Date(t);
  if (d.getUTCFullYear() !== Number(m[1]) || d.getUTCMonth() !== Number(m[2]) - 1 || d.getUTCDate() !== Number(m[3])) return undefined;
  if (Number(m[1]) < 2000 || Number(m[1]) > 2100) return undefined;
  return t;
}
export const isoOf = (t: number): string => new Date(t).toISOString().slice(0, 10);
export const addDays = (iso: string, n: number): string => isoOf((isoTime(iso) ?? 0) + n * DAY);
const weekday = (t: number) => new Date(t).getUTCDay();

/** The last weekday on or before a day. */
export function weekdayOnOrBefore(iso: string): string {
  let t = isoTime(iso) ?? 0;
  while (weekday(t) === 0 || weekday(t) === 6) t -= DAY;
  return isoOf(t);
}

/** The starting numbers for capacity: the first sprint on the Monday on or after today, two-week sprints, the target
 *  at the last weekday of the twelfth sprint, three developers at eight points each. Shown as "not saved yet". */
export function defaultCapacity(today: string): RegisterCapacity {
  let t = isoTime(today) ?? Date.UTC(2027, 0, 4);
  while (weekday(t) !== 1) t += DAY;
  const start = isoOf(t);
  return {
    firstSprintStart: start,
    sprintWeeks: DEFAULT_SPRINT_WEEKS,
    targetDate: weekdayOnOrBefore(addDays(start, DEFAULT_SPRINTS_TO_TARGET * DEFAULT_SPRINT_WEEKS * 7 - 1)),
    developers: DEFAULT_DEVELOPERS,
    pointsPerDeveloper: DEFAULT_POINTS_PER_DEVELOPER,
  };
}

const oneDecimal = (n: number) => Math.abs(n * 10 - Math.round(n * 10)) < 1e-9;

/** Why one capacity value is refused, or undefined when it is fine on its own. */
export function capacityFieldProblem(f: CapacityField, v: unknown): string | undefined {
  switch (f) {
    case 'firstSprintStart': return isoTime(v) === undefined ? 'The first sprint start must be a real date (YYYY-MM-DD) between 2000 and 2100.' : undefined;
    case 'targetDate': return isoTime(v) === undefined ? 'The target date must be a real date (YYYY-MM-DD) between 2000 and 2100.' : undefined;
    case 'sprintWeeks': return typeof v === 'number' && Number.isInteger(v) && v >= 1 && v <= PLAN_LIMITS.maxSprintWeeks ? undefined : `The sprint length is a whole number of weeks from 1 to ${PLAN_LIMITS.maxSprintWeeks}.`;
    case 'developers': return typeof v === 'number' && Number.isInteger(v) && v >= 1 && v <= PLAN_LIMITS.maxDevelopers ? undefined : `Developers is a whole number from 1 to ${PLAN_LIMITS.maxDevelopers}. With no developers there is no capacity.`;
    case 'pointsPerDeveloper': return typeof v === 'number' && Number.isFinite(v) && v > 0 && v <= PLAN_LIMITS.maxPoints && oneDecimal(v) ? undefined : `Points per developer per sprint is a number above 0 and at most ${PLAN_LIMITS.maxPoints}, with at most one decimal place.`;
  }
}

/** Everything wrong with a whole capacity setting (each field, then the dates against each other). */
export function capacityProblems(c: RegisterCapacity): string[] {
  const out: string[] = [];
  for (const f of CAPACITY_FIELDS) { const p = capacityFieldProblem(f, c[f]); if (p) out.push(p); }
  if (out.length) return out;
  const s = isoTime(c.firstSprintStart)!; const t = isoTime(c.targetDate)!;
  const firstEnd = isoTime(weekdayOnOrBefore(addDays(c.firstSprintStart, c.sprintWeeks * 7 - 1)))!;
  if (t <= s) out.push('The target date must be after the first sprint starts.');
  else if (t < firstEnd) out.push(`The target date must be on or after the last weekday of the first sprint (${isoOf(firstEnd)}), so at least one sprint ends by it.`);
  else if (t > s + PLAN_LIMITS.maxYears * 366 * DAY) out.push(`The target date must be at most ${PLAN_LIMITS.maxYears} years after the first sprint starts.`);
  return out;
}

/** Why one size's point range is refused, or undefined. */
export function sizeRangeProblem(size: SizedSize, r: unknown): string | undefined {
  const o = r as { low?: unknown; high?: unknown } | null;
  const ok = (n: unknown) => typeof n === 'number' && Number.isFinite(n) && n > 0 && n <= PLAN_LIMITS.maxPoints && oneDecimal(n);
  if (!o || typeof o !== 'object' || !ok(o.low) || !ok(o.high)) return `The points for ${size} are numbers above 0 and at most ${PLAN_LIMITS.maxPoints}, with at most one decimal place.`;
  if ((o.low as number) > (o.high as number)) return `For ${size} the low number (${o.low}) is above the high number (${o.high}).`;
  return undefined;
}

/** A saved capacity (unchecked JSON) merged over the starting numbers: each saved field that is valid on its own is
 *  used; every other field is the starting number and listed in `defaults`. */
export function mergeCapacity(saved: Partial<RegisterCapacity> | null | undefined, today: string): { value: RegisterCapacity; defaults: CapacityField[] } {
  const d = defaultCapacity(today);
  const value: RegisterCapacity = { ...d };
  const defaults: CapacityField[] = [];
  for (const f of CAPACITY_FIELDS) {
    const v = saved?.[f];
    if (v !== undefined && !capacityFieldProblem(f, v)) (value as unknown as Record<string, unknown>)[f] = v;
    else defaults.push(f);
  }
  value.deferNotDayOne = saved?.deferNotDayOne === true;
  // A saved date can clash with a starting date that follows today (a saved target, an unsaved start that moved past it).
  // The starting number gives way, never the saved one.
  if (capacityProblems(value).length) {
    const span = DEFAULT_SPRINTS_TO_TARGET * value.sprintWeeks * 7;
    if (defaults.includes('targetDate')) value.targetDate = weekdayOnOrBefore(addDays(value.firstSprintStart, span - 1));
    else if (defaults.includes('firstSprintStart')) {
      let t = isoTime(addDays(value.targetDate, -span + 1)) ?? 0;
      while (weekday(t) !== 1) t -= DAY;
      value.firstSprintStart = isoOf(t);
    }
  }
  return { value, defaults };
}

/** Saved point ranges merged over the starting numbers, per size; `defaults` lists the sizes not saved (or not valid). */
export function mergeSizing(saved: Partial<RegisterSizing> | null | undefined): { value: RegisterSizing; defaults: SizedSize[] } {
  const value = { ...DEFAULT_SIZING };
  const defaults: SizedSize[] = [];
  for (const s of SIZED_SIZES) {
    const r = saved?.[s];
    if (r && !sizeRangeProblem(s, r)) value[s] = { low: r.low, high: r.high };
    else defaults.push(s);
  }
  return { value, defaults };
}

// ---------------------------------------------------------------------------------------------------------------------
// Priority waves (update 9)
// ---------------------------------------------------------------------------------------------------------------------

/** Title words of the starting waves. A title that names words of more than one wave takes the LATEST of them, so
 *  "Member correspondence" is wave 3 and "Claims and Reporting" is wave 3: reporting and correspondence come later. */
export const WAVE_WORDS: { wave: number; words: string[] }[] = [
  { wave: 1, words: ['enrol', 'enroll', 'eligib', 'provider', 'referral', 'member'] },
  { wave: 2, words: ['claim', 'payment'] },
  { wave: 3, words: ['report', 'correspond', 'letter', 'portal'] },
];
export const OTHER_WAVE = 2;

/** The starting wave of a capability by the words in its title (a rule, shown as "default, not saved"). */
export function defaultWave(title: string): number {
  const t = String(title ?? '').toLowerCase();
  let best = 0;
  for (const g of WAVE_WORDS) if (g.words.some((w) => t.includes(w))) best = Math.max(best, g.wave);
  return best || OTHER_WAVE;
}

/** One level 1 or level 2 capability on the waves table. */
export interface WaveRow { number: string; title: string; level: number; saved: number | null; default: number; wave: number }

/** The level 1 and level 2 capabilities in scope, in capability order, with the saved wave or the starting wave. */
export function waveRows(caps: readonly RegisterCapability[], saved: readonly RegisterCapabilityWave[]): WaveRow[] {
  const by = new Map(saved.map((w) => [w.number, w.wave]));
  return caps.filter((c) => c.level <= 2 && !c.descoped)
    .map((c) => { const s = by.get(c.number); const d = defaultWave(c.title); return { number: c.number, title: c.title, level: c.level, saved: s ?? null, default: d, wave: s ?? d }; })
    .sort((a, b) => compareCapability(a.number, b.number));
}

export type WaveSource = 'feature' | 'saved' | 'default' | 'none';
export interface EffectiveWave { wave: number | null; source: WaveSource; /** The capability the wave comes from. */ from: string | null }

/**
 * A capability's wave: its level 2 and level 1 ancestors (itself included) are looked at; a wave a person saved beats a
 * starting wave, and a nearer one beats a farther one within each kind. So a saved level 1 wave beats the level 2
 * starting wave under it.
 */
export function capabilityWave(number: string | null | undefined, rows: ReadonlyMap<string, WaveRow>): EffectiveWave {
  if (!number) return { wave: null, source: 'none', from: null };
  const chain = capabilityChain(number).filter((n) => capabilityLevel(n) <= 2).reverse();
  for (const n of chain) { const r = rows.get(n); if (r && r.saved !== null) return { wave: r.saved, source: 'saved', from: n }; }
  for (const n of chain) { const r = rows.get(n); if (r) return { wave: r.default, source: 'default', from: n }; }
  return { wave: null, source: 'none', from: null };
}

/** A feature's wave: its own when set, else its anchor capability's. */
export function featureWave(f: { wave: number | null; anchor: string }, rows: ReadonlyMap<string, WaveRow>): EffectiveWave {
  if (f.wave !== null && f.wave !== undefined) return { wave: f.wave, source: 'feature', from: null };
  return capabilityWave(f.anchor, rows);
}

export function waveProblem(v: unknown): string | undefined {
  return typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= PLAN_LIMITS.maxWave ? undefined : `A wave is a whole number from 0 to ${PLAN_LIMITS.maxWave}, or empty.`;
}

// ---------------------------------------------------------------------------------------------------------------------
// Demand and placement
// ---------------------------------------------------------------------------------------------------------------------

/** What the placement needs of a feature. */
export interface PlanItem { id: string; anchor: string; seq: number; size: Size; wave: number | null; dayOne: boolean | null }

/** Order of placement: wave (no wave last), day one (yes or not said) before "not needed on day one", then id. */
export function comparePlanItems(a: PlanItem, b: PlanItem): number {
  const wa = a.wave ?? Number.MAX_SAFE_INTEGER; const wb = b.wave ?? Number.MAX_SAFE_INTEGER;
  if (wa !== wb) return wa - wb;
  const da = a.dayOne === false ? 1 : 0; const db = b.dayOne === false ? 1 : 0;
  if (da !== db) return da - db;
  return compareCapability(a.anchor, b.anchor) || a.seq - b.seq || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
}

const tenths = (n: number) => Math.round(n * 10);
const fromTenths = (t: number) => t / 10;

/** A sprint's capacity in points (one decimal place). */
export function sprintCapacity(s: Pick<PlanSprint, 'workingDays' | 'fullDays'>, developers: number, pointsPerDeveloper: number): number {
  return fromTenths(sprintTenths(s, developers, pointsPerDeveloper));
}
function sprintTenths(s: Pick<PlanSprint, 'workingDays' | 'fullDays'>, developers: number, ppd: number): number {
  if (!s.fullDays || s.workingDays <= 0 || developers <= 0 || ppd <= 0) return 0;
  return Math.round((developers * tenths(ppd) * s.workingDays) / s.fullDays);
}

export interface PlanPart { id: string; points: number }
export interface Placement {
  /** The sprint number in which the last counted feature finishes, or null when it does not finish within the sprints. */
  finish: number | null;
  /** Per sprint (same order as the sprints): points used and the features worked in it. */
  perSprint: { used: number; parts: PlanPart[] }[];
  /** Per counted feature, the sprint number it finishes in (null when beyond the sprints). */
  featureFinish: Record<string, number | null>;
}

function place(order: readonly { id: string; t: number }[], caps: readonly number[]): Placement {
  const rem = [...caps];
  const perSprint = caps.map(() => ({ used: 0, parts: [] as PlanPart[] }));
  const featureFinish: Record<string, number | null> = {};
  let s = 0;
  let finish: number | null = order.length ? 0 : null;
  for (const it of order) {
    let need = it.t;
    let last: number | null = null;
    while (need > 0) {
      while (s < rem.length && rem[s] <= 0) s++;
      if (s >= rem.length) { last = null; break; }
      const take = Math.min(need, rem[s]);
      rem[s] -= take; need -= take;
      perSprint[s].used += take;
      perSprint[s].parts.push({ id: it.id, points: take });
      last = s + 1;
    }
    if (need > 0) last = null;
    featureFinish[it.id] = last;
    if (finish !== null) finish = last === null ? null : Math.max(finish, last);
  }
  for (const p of perSprint) { p.used = fromTenths(p.used); for (const x of p.parts) x.points = fromTenths(x.points); }
  return { finish: order.length ? finish : null, perSprint, featureFinish };
}

export type PlanOutcome = 'fits' | 'fits-low' | 'does-not-fit' | 'nothing';

export interface PlanOptions {
  developers: number;
  pointsPerDeveloper: number;
  targetDate: string;
  deferNotDayOne: boolean;
}

export interface PlanResult {
  /** Counted features in placement order. */
  order: string[];
  notSized: string[];
  /** Not needed on day one, left out because the defer setting (or what-if) is on. */
  deferred: string[];
  /** Counted features whose day one is not said (they count as day one). */
  notSaid: number;
  demand: { low: number; high: number };
  /** Points per sprint, in sprint order. */
  capacities: number[];
  /** Sprints whose last weekday is on or before the target date. */
  targetSprints: number;
  capacityToTarget: number;
  low: Placement;
  high: Placement;
  outcome: PlanOutcome;
  /** Points short by the target date on the low and the high numbers (0 when it fits). */
  gapPoints: { low: number; high: number };
  /** Sprints past the target sprint on each set of numbers: 0 when it fits, null when it does not finish within the sprints. */
  gapSprints: { low: number | null; high: number | null };
}

/** The plan for a set of features on given sprints and settings. Writes nothing. */
export function buildPlan(items: readonly PlanItem[], sprints: readonly PlanSprint[], sizing: RegisterSizing, o: PlanOptions): PlanResult {
  const notSized: string[] = []; const deferred: string[] = []; const counted: PlanItem[] = [];
  for (const it of items) {
    if (!it.size) { notSized.push(it.id); continue; }
    if (o.deferNotDayOne && it.dayOne === false) { deferred.push(it.id); continue; }
    counted.push(it);
  }
  counted.sort(comparePlanItems);
  const capsT = sprints.map((s) => sprintTenths(s, o.developers, o.pointsPerDeveloper));
  const target = isoTime(o.targetDate) ?? 0;
  let targetSprints = 0;
  for (const s of sprints) if ((isoTime(s.end) ?? Infinity) <= target) targetSprints = s.n; else break;
  const capToTarget = capsT.slice(0, targetSprints).reduce((a, b) => a + b, 0);
  const lowOrder = counted.map((c) => ({ id: c.id, t: tenths(sizing[c.size as SizedSize].low) }));
  const highOrder = counted.map((c) => ({ id: c.id, t: tenths(sizing[c.size as SizedSize].high) }));
  const dLow = lowOrder.reduce((a, b) => a + b.t, 0); const dHigh = highOrder.reduce((a, b) => a + b.t, 0);
  const low = place(lowOrder, capsT); const high = place(highOrder, capsT);
  const fitsOn = (p: Placement) => p.finish !== null && p.finish <= targetSprints;
  const outcome: PlanOutcome = !counted.length ? 'nothing' : fitsOn(high) ? 'fits' : fitsOn(low) ? 'fits-low' : 'does-not-fit';
  const over = (p: Placement) => (p.finish === null ? null : Math.max(0, p.finish - targetSprints));
  return {
    order: counted.map((c) => c.id), notSized, deferred, notSaid: counted.filter((c) => c.dayOne === null).length,
    demand: { low: fromTenths(dLow), high: fromTenths(dHigh) },
    capacities: capsT.map(fromTenths), targetSprints, capacityToTarget: fromTenths(capToTarget),
    low, high, outcome,
    gapPoints: { low: fromTenths(Math.max(0, dLow - capToTarget)), high: fromTenths(Math.max(0, dHigh - capToTarget)) },
    gapSprints: { low: counted.length ? over(low) : 0, high: counted.length ? over(high) : 0 },
  };
}

// ---------------------------------------------------------------------------------------------------------------------
// The three what-ifs (nothing saved until a person confirms)
// ---------------------------------------------------------------------------------------------------------------------

export type WhatIfKind = 'developers' | 'date' | 'defer';

/** Add `extra` developers: the new plan, and the one setting Confirm writes. */
export function whatIfDevelopers(items: readonly PlanItem[], sprints: readonly PlanSprint[], sizing: RegisterSizing, o: PlanOptions, extra: number) {
  const developers = Math.min(PLAN_LIMITS.maxDevelopers, o.developers + Math.max(0, Math.floor(extra)));
  return { plan: buildPlan(items, sprints, sizing, { ...o, developers }), writes: { developers } };
}

/** Move the date: the earliest sprint end at which the high numbers fit, and the one for the low numbers (null when
 *  they do not finish within the sprints). Confirm writes the chosen one as the target date. */
export function whatIfDate(items: readonly PlanItem[], sprints: readonly PlanSprint[], sizing: RegisterSizing, o: PlanOptions) {
  const base = buildPlan(items, sprints, sizing, o);
  const endOf = (n: number | null) => (n === null ? null : sprints[n - 1]?.end ?? null);
  const high = endOf(base.high.finish); const low = endOf(base.low.finish);
  return {
    high, low,
    planHigh: high ? buildPlan(items, sprints, sizing, { ...o, targetDate: high }) : null,
    planLow: low ? buildPlan(items, sprints, sizing, { ...o, targetDate: low }) : null,
  };
}

/** Defer features not needed on day one (or bring them back when the setting is already on). */
export function whatIfDefer(items: readonly PlanItem[], sprints: readonly PlanSprint[], sizing: RegisterSizing, o: PlanOptions) {
  const deferNotDayOne = !o.deferNotDayOne;
  return { plan: buildPlan(items, sprints, sizing, { ...o, deferNotDayOne }), writes: { deferNotDayOne } };
}

/** Features a person marked "not needed on day one" that have a size (the ones the defer what-if moves). */
export const notDayOne = (items: readonly PlanItem[]) => items.filter((i) => i.dayOne === false && !!i.size).map((i) => i.id);

// ---------------------------------------------------------------------------------------------------------------------
// What GET /register/plan serves
// ---------------------------------------------------------------------------------------------------------------------

export interface PlanFeature extends PlanItem {
  name: string;
  /** The feature's own wave (null: takes its capability's). The same column the Features tab edits. */
  ownWave: number | null;
  waveSource: WaveSource;
  waveFrom: string | null;
  rev: number;
  rows: number;
}

export interface PlanPage {
  today: string;
  rev: number;
  capacity: { value: RegisterCapacity; defaults: CapacityField[]; updatedAt: string | null; updatedByRole: string | null };
  sizing: { value: RegisterSizing; defaults: SizedSize[]; updatedAt: string | null; updatedByRole: string | null };
  waves: WaveRow[];
  /** Capability titles for every anchor and wave source, by number. */
  titles: Record<string, string>;
  /** Features with their effective wave in `wave` (own wave in `ownWave`). */
  features: PlanFeature[];
  sprints: PlanSprint[];
  calendar: string;
}

export interface PlanWriteResult { rev: number; message: string; featureRev?: number }

/** The options of the plan as it stands (saved numbers or starting numbers). */
export const planOptions = (p: Pick<PlanPage, 'capacity'>): PlanOptions => ({
  developers: p.capacity.value.developers, pointsPerDeveloper: p.capacity.value.pointsPerDeveloper,
  targetDate: p.capacity.value.targetDate, deferNotDayOne: !!p.capacity.value.deferNotDayOne,
});
