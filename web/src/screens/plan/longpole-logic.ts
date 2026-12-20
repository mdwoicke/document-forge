// Pure helpers behind Plan > Long poles (LongPoles.tsx): dates, the slider's words, the sprint track, the go-live
// line, the note under it, the copy-ready summary, filtering and sorting. The figures all come from the server
// (shared/longpole.ts); nothing here recomputes the plan.
import type { LongPole, LongPoles, PolePoint } from '@shared/longpole.ts';

/** "12 Jan", or "12 Jan 2027" with the year: the app's short date (en-GB, the same as the Dependencies tab). */
export function shortDate(iso: string | undefined, year = false): string {
  if (!iso) return 'not set';
  return new Date(`${iso.slice(0, 10)}T00:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', ...(year ? { year: 'numeric' } : {}), timeZone: 'UTC' });
}
export const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

export type PoleFilter = 'all' | 'question' | 'delivery';
export type PoleSort = 'slack' | 'points';

/** The header: "Today the plan goes live after sprint 7 (12 Apr 2027)". */
export function headerLine(lp: LongPoles): string {
  if (!lp.plan.lastSprint) return 'There is no story in a sprint yet, so there is no go-live date to move.';
  return `Today the plan goes live after sprint ${lp.plan.lastSprint} (${shortDate(lp.plan.goLive, true)}).`;
}

/** Poles with no slack: the amber count on the tab. */
export const tightCount = (lp?: LongPoles) => (lp ? lp.poles.filter((p) => p.slack === 0).length : 0);

export function filterPoles(poles: LongPole[], filter: PoleFilter): LongPole[] {
  return filter === 'all' ? poles : poles.filter((p) => p.kind === filter);
}

/** Least slack first (the server's order), or most points waiting first; ties keep the server's order. */
export function sortPoles(poles: LongPole[], sort: PoleSort): LongPole[] {
  const idx = new Map(poles.map((p, i) => [p, i] as const));
  return [...poles].sort((a, b) => (sort === 'points' ? b.points - a.points : a.slack - b.slack) || idx.get(a)! - idx.get(b)!);
}

/** The curve's point for a slider position (clamped to the range). */
export function pointAt(pole: LongPole, bySprint: number): PolePoint {
  const i = Math.min(pole.curve.length, Math.max(1, Math.round(bySprint))) - 1;
  return pole.curve[i];
}

/** Where the slider starts: the earliest sprint. */
export const startSprint = (pole: LongPole) => pole.curve[0]?.bySprint ?? 1;

/** "answered" or "arrives", for the slider and the summary. */
const lands = (pole: LongPole) => (pole.kind === 'question' ? 'Answered' : 'Arrives');

/** The slider's label: "Answered by 12 Jan (sprint 3)". */
export function sliderText(pole: LongPole, p: PolePoint): string {
  return `${lands(pole)} by ${shortDate(p.date)} (sprint ${p.bySprint})`;
}

/** The marker on the slider: "Answer by 12 Jan to keep go-live". */
export function safeText(pole: LongPole): string {
  const verb = pole.kind === 'question' ? 'Answer' : 'Needs to arrive';
  if (!pole.latestSafe.bySprint) return `${verb === 'Answer' ? 'Go-live moves even if it is answered' : 'Go-live moves even if it arrives'} by the first sprint`;
  if (pole.latestSafe.bySprint >= pole.curve.length) return `Go-live holds even if it lands by ${shortDate(pole.latestSafe.date)} (sprint ${pole.latestSafe.bySprint}), the last sprint shown`;
  return `${verb} by ${shortDate(pole.latestSafe.date)} (sprint ${pole.latestSafe.bySprint}) to keep go-live`;
}

/** The marker's position along the slider, 0 to 100. */
export function safePct(pole: LongPole): number {
  const n = pole.curve.length;
  if (n <= 1 || !pole.latestSafe.bySprint) return 0;
  return ((pole.latestSafe.bySprint - 1) / (n - 1)) * 100;
}

export interface TrackBox { n: number; state: 'planned' | 'added'; answer: boolean }
/** S1..Sn: today's sprints filled, sprints the slip adds marked as added; the sprint the answer lands in is flagged. */
export function trackBoxes(lp: LongPoles, p: PolePoint): TrackBox[] {
  const last = Math.max(lp.plan.lastSprint, p.lastSprint, 1);
  return Array.from({ length: last }, (_, i) => ({ n: i + 1, state: i + 1 <= lp.plan.lastSprint ? 'planned' : 'added', answer: i + 1 === p.bySprint }));
}

/** The big line: "Go-live: after sprint 7 (12 Apr)", green when it holds, red with "+2 sprints" when it slips. */
export function goLiveLine(p: PolePoint): { text: string; tone: 'green' | 'red'; delta?: string } {
  const text = `Go-live: after sprint ${p.lastSprint} (${shortDate(p.goLive, true)})`;
  return p.slip > 0 ? { text, tone: 'red', delta: `+${plural(p.slip, 'sprint')}` } : { text, tone: 'green' };
}

/** The note under the go-live line: what moves, and any sprint pushed over capacity. */
export function noteLine(p: PolePoint): string {
  const moves = p.moved ? `${plural(p.moved, 'story', 'stories')} ${p.moved === 1 ? 'moves' : 'move'} to a later sprint.` : 'Nothing moves.';
  return p.overloaded.length ? `${moves} Over capacity: ${p.overloaded.join(', ')}.` : moves;
}

/** "4 stories, 21 points wait on it; 3 more move with them." */
export function waitLine(pole: LongPole): string {
  const n = pole.stories.length;
  const head = `${plural(n, 'story', 'stories')}, ${plural(pole.points, 'point')} ${n === 1 && pole.points === 1 ? 'waits' : 'wait'} on it`;
  return pole.dependents ? `${head}; ${pole.dependents} more ${pole.dependents === 1 ? 'moves' : 'move'} with ${n === 1 ? 'it' : 'them'}.` : `${head}.`;
}

/** The slack chip: "No slack" or "2 sprints of slack". */
export const slackText = (pole: LongPole) => (pole.slack === 0 ? 'No slack' : `${plural(pole.slack, 'sprint')} of slack`);

/** How go-live moves per sprint past the latest safe point: "each sprint late moves go-live one sprint", or the figures. */
export function costText(pole: LongPole): string | undefined {
  const L = pole.latestSafe.bySprint;
  if (!L || L >= pole.curve.length) return undefined;
  const s1 = pole.curve[L].slip;
  const s2 = pole.curve[L + 1]?.slip;
  if (s1 === 1 && (s2 === undefined || s2 === 2)) return 'each sprint late moves go-live one sprint';
  return `one sprint late moves go-live ${plural(s1, 'sprint')}`;
}

/** One plain sentence for a status email. */
export function copySummary(pole: LongPole): string {
  const what = pole.kind === 'question' ? 'answered' : 'arriving';
  const tail = `${plural(pole.stories.length, 'story', 'stories')}, ${plural(pole.points, 'point')} wait on it.`;
  const L = pole.latestSafe.bySprint;
  const cost = costText(pole);
  if (!L) return `${pole.id} holds go-live: go-live moves even if it is ${pole.kind === 'question' ? 'answered' : 'delivered'} by the first sprint. ${tail}`;
  if (!cost) return `${pole.id} does not hold go-live in the sprints shown: go-live holds even if it is ${pole.kind === 'question' ? 'answered' : 'delivered'} by ${shortDate(pole.latestSafe.date)}. ${tail}`;
  if (pole.slack === 0) return `${pole.id} holds go-live: ${what} after ${shortDate(pole.latestSafe.date)}, ${cost}. ${tail}`;
  return `${pole.id} has ${plural(pole.slack, 'sprint')} of slack: ${what} by ${shortDate(pole.latestSafe.date)} keeps go-live; after that, ${cost}. ${tail}`;
}

/** The slider's spoken value. */
export function sliderAria(pole: LongPole, p: PolePoint): string {
  const g = goLiveLine(p);
  return `${sliderText(pole, p)}. ${g.text}${g.delta ? `, ${g.delta}` : ', no change'}.`;
}
