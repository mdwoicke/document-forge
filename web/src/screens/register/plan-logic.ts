// Pure helpers behind Register > Plan: the words of the gap sentence, which numbers are still starting numbers, the
// per-sprint table rows, wave and day one words, and input parsing. The plan itself is worked out by
// shared/reqregister-plan.ts, the same code the server's tests run.
import {
  CAPACITY_LABEL, type CapacityField, type PlanFeature, type PlanOutcome, type PlanPage, type PlanResult, type PlanSprint, type WaveSource,
} from '../../../../shared/reqregister-plan.ts';
import type { SizedSize } from '../../../../shared/reqregister.ts';

export const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

/** "Fri 26 Mar 2027" from an ISO day. */
export function dateText(iso: string | null | undefined): string {
  if (!iso) return 'no date';
  const d = new Date(`${iso}T00:00:00Z`);
  if (Number.isNaN(d.getTime())) return iso;
  return `${DAYS[d.getUTCDay()]} ${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()}`;
}

/** A point figure: whole numbers stay whole, others keep one decimal place. */
export function num(n: number): string {
  return Number.isInteger(n) ? String(n) : n.toFixed(1);
}
export const points = (n: number) => `${num(n)} ${n === 1 ? 'point' : 'points'}`;
const range = (lo: number, hi: number) => (lo === hi ? points(lo) : `${num(lo)} to ${num(hi)} points`);

/** A list in words: "a, b and c". */
export function listWords(xs: string[]): string {
  if (xs.length <= 1) return xs.join('');
  return `${xs.slice(0, -1).join(', ')} and ${xs[xs.length - 1]}`;
}

/** Which inputs are still starting numbers, as one sentence (empty list: every number is saved). */
export function defaultsSentence(capDefaults: readonly CapacityField[], sizeDefaults: readonly SizedSize[]): string {
  const parts: string[] = [];
  if (sizeDefaults.length) parts.push(`point ranges for ${listWords([...sizeDefaults])}`);
  for (const f of capDefaults) parts.push(CAPACITY_LABEL[f]);
  if (!parts.length) return 'Every number in this plan is one the team saved.';
  return `Still starting numbers, not saved yet: ${listWords(parts)}. They are not the team's numbers until someone saves them.`;
}

export const OUTCOME_WORD: Record<PlanOutcome, string> = {
  fits: 'Fits',
  'fits-low': 'Fits only on the low numbers',
  'does-not-fit': 'Does not fit',
  nothing: 'Nothing to place yet',
};

/** The gap sentence: demand, capacity by the target date, the outcome with the gap as a range, and what is left out. */
export function gapSentence(page: Pick<PlanPage, 'capacity' | 'sizing' | 'sprints'>, r: PlanResult, targetDate: string): string {
  const out: string[] = [];
  const counted = r.order.length;
  out.push(`Demand: ${range(r.demand.low, r.demand.high)} from ${plural(counted, 'sized feature')}${r.deferred.length ? `, with ${plural(r.deferred.length, 'feature')} not needed on day one deferred and left out` : ''}.`);
  if (r.notSized.length) out.push(`${plural(r.notSized.length, 'feature has', 'features have')} no size and ${r.notSized.length === 1 ? 'is' : 'are'} left out of the demand.`);
  out.push(`Capacity by the target date (${dateText(targetDate)}): ${points(r.capacityToTarget)} over ${plural(r.targetSprints, 'sprint')}.`);
  const total = page.sprints.length;
  const finishText = (n: number | null) => (n === null ? `not within the ${total} sprints worked out` : `in sprint ${n} (${dateText(page.sprints[n - 1]?.end)})`);
  const sprintsText = (n: number | null) => (n === null ? `more than ${total - r.targetSprints} sprints` : plural(n, 'sprint'));
  if (r.outcome === 'nothing') out.push('No sized feature is counted, so there is nothing to place yet.');
  else if (r.outcome === 'fits') out.push(`It fits, even on the high numbers: the work finishes ${finishText(r.low.finish)} on the low numbers and ${finishText(r.high.finish)} on the high numbers.`);
  else if (r.outcome === 'fits-low') out.push(`It fits only on the low numbers, finishing ${finishText(r.low.finish)}. On the high numbers it is ${points(r.gapPoints.high)} short by the target date, ${sprintsText(r.gapSprints.high)} late, finishing ${finishText(r.high.finish)}.`);
  else {
    const lo = r.gapSprints.low; const hi = r.gapSprints.high;
    const late = lo !== null && hi !== null ? `${lo === hi ? plural(lo, 'sprint') : `${lo} to ${hi} sprints`} late`
      : lo !== null ? `at least ${plural(lo, 'sprint')} late (the high numbers do not finish within the ${total} sprints worked out)`
        : `more than ${plural(total - r.targetSprints, 'sprint')} late (neither finishes within the ${total} sprints worked out)`;
    out.push(`It does not fit: by the target date it is ${range(r.gapPoints.low, r.gapPoints.high)} short, ${late}.`);
  }
  if (r.notSaid) out.push(`${plural(r.notSaid, 'feature does', 'features do')} not say whether ${r.notSaid === 1 ? 'it is' : 'they are'} needed on day one; ${r.notSaid === 1 ? 'it counts' : 'they count'} as day one.`);
  out.push(defaultsSentence(page.capacity.defaults, page.sizing.defaults));
  return out.join(' ');
}

export function dayOneWord(v: boolean | null): string {
  return v === null ? 'Not said' : v ? 'Yes' : 'No';
}

/** Where a feature's wave comes from, in words. */
export function waveSourceText(f: Pick<PlanFeature, 'wave' | 'waveSource' | 'waveFrom'>, titles: Record<string, string>): string {
  const cap = f.waveFrom ? `${f.waveFrom} ${titles[f.waveFrom] ?? ''}`.trim() : '';
  const by: Record<WaveSource, string> = {
    feature: "set on the feature",
    saved: `from ${cap}, saved by the team`,
    default: `from ${cap}, starting wave, not saved`,
    none: 'no wave: its capability is not on the map or is descoped, so it is placed last',
  };
  return by[f.waveSource];
}

export const waveWord = (w: number | null) => (w === null ? 'No wave' : `Wave ${w}`);

/** A number typed in a box: '' gives null; anything not a number gives an error to show. */
export function parseNumber(s: string, opts: { whole?: boolean; allowBlank?: boolean } = {}): { value: number | null } | { error: string } {
  const t = s.trim();
  if (!t) return opts.allowBlank ? { value: null } : { error: 'Enter a number.' };
  if (!/^-?\d+(\.\d+)?$/.test(t)) return { error: 'Enter a number, such as 8.' };
  const n = Number(t);
  if (opts.whole && !Number.isInteger(n)) return { error: 'Enter a whole number.' };
  return { value: n };
}

/** Days off in words, one entry per name: "Martin Luther King Jr. Day (Mon 18 Jan)", "Year-end break (5 days, Thu 24 Dec to Thu 31 Dec)". */
export function daysOffText(days: readonly { date: string; name: string }[]): string {
  const by = new Map<string, string[]>();
  for (const d of days) { const a = by.get(d.name) ?? []; a.push(d.date); by.set(d.name, a); }
  const short = (iso: string) => dateText(iso).replace(/ \d{4}$/, '');
  return [...by].map(([name, ds]) => {
    const n = name.charAt(0).toUpperCase() + name.slice(1);
    return ds.length === 1 ? `${n} (${short(ds[0])})` : `${n} (${ds.length} days, ${short(ds[0])} to ${short(ds[ds.length - 1])})`;
  }).join(', ');
}

/** One row of the per-sprint table. */
export interface SprintRow {
  n: number; start: string; end: string; workingDays: number; fullDays: number; daysOff: string; capacity: number; used: number;
  features: string[]; marks: string[]; afterTarget: boolean;
}

/** The sprints the table shows: up to the later of the target sprint and the high finish, plus one, at most all sent. */
export function sprintRows(sprints: readonly PlanSprint[], r: PlanResult): SprintRow[] {
  const last = Math.min(sprints.length, Math.max(r.targetSprints + 1, (r.high.finish ?? sprints.length), (r.low.finish ?? sprints.length)) + 0);
  const rows: SprintRow[] = [];
  for (let i = 0; i < last; i++) {
    const s = sprints[i];
    const marks: string[] = [];
    if (s.n === r.targetSprints) marks.push('Last sprint by the target date');
    if (r.low.finish === s.n) marks.push('Low numbers finish');
    if (r.high.finish === s.n) marks.push('High numbers finish');
    const parts = r.high.perSprint[i]?.parts ?? [];
    rows.push({
      n: s.n, start: s.start, end: s.end, workingDays: s.workingDays, fullDays: s.fullDays,
      daysOff: daysOffText(s.daysOff),
      capacity: r.capacities[i] ?? 0, used: r.high.perSprint[i]?.used ?? 0, features: [...new Set(parts.map((p) => p.id))], marks,
      afterTarget: s.n > r.targetSprints,
    });
  }
  return rows;
}

/** Page of a list: items, page count. */
export function pageOf<T>(xs: readonly T[], page: number, per: number): { items: T[]; pages: number; page: number } {
  const pages = Math.max(1, Math.ceil(xs.length / per));
  const p = Math.min(Math.max(0, page), pages - 1);
  return { items: xs.slice(p * per, p * per + per), pages, page: p };
}

/** Compares two plans for a what-if: the lines of "before" and "with this change". */
export function compareLines(before: PlanResult, after: PlanResult, sprints: readonly PlanSprint[]): { label: string; before: string; after: string }[] {
  const fin = (n: number | null) => (n === null ? `Not within ${sprints.length} sprints` : `Sprint ${n}, ${dateText(sprints[n - 1]?.end)}`);
  return [
    { label: 'Outcome', before: OUTCOME_WORD[before.outcome], after: OUTCOME_WORD[after.outcome] },
    { label: 'Demand', before: range(before.demand.low, before.demand.high), after: range(after.demand.low, after.demand.high) },
    { label: 'Capacity by the target date', before: points(before.capacityToTarget), after: points(after.capacityToTarget) },
    { label: 'Finish on the low numbers', before: fin(before.low.finish), after: fin(after.low.finish) },
    { label: 'Finish on the high numbers', before: fin(before.high.finish), after: fin(after.high.finish) },
    { label: 'Short by the target date', before: range(before.gapPoints.low, before.gapPoints.high), after: range(after.gapPoints.low, after.gapPoints.high) },
  ];
}
