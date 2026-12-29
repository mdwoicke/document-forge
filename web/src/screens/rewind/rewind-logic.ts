// Project rewind, the parts with no screen in them: where the stops sit on the track, which stop a pointer, a key or an
// address means, the days they fall in (in the browser's own time zone), the skyline behind the track, and the words.
// The stops are spaced evenly, not by the clock: a real project does most of its work in one sitting (the sample's whole
// pipeline takes 14 seconds) and then stands still for days, so a track to scale would put every stop on one pixel.
import type { MomentKind, RewindMoment } from '@shared/rewind.ts';

export const SPEEDS = ['1', '2', '4'] as const;
export type Speed = (typeof SPEEDS)[number];
/** How long the play-through rests on a stop. */
export const restMs = (speed: Speed) => 1000 / Number(speed);

/** Where stop `i` of `n` sits, from 0 to 1. */
export const place = (i: number, n: number) => (n > 1 ? i / (n - 1) : 0);
/** The stop nearest to a point on the track, given as 0 to 1; points outside the track mean its ends. */
export const nearest = (x: number, n: number) => Math.round(Math.max(0, Math.min(1, x)) * (n - 1));

/** The stop an address means: the last one at or before the time. Nothing, "now" or a time after the end mean Now. */
export function indexOf(moments: RewindMoment[], at: string | null | undefined): number {
  const end = moments.length - 1;
  const t = at ? Date.parse(at) : NaN;
  if (Number.isNaN(t)) return end;
  let i = 0;
  // Now is only ever meant by a time later than every stop before it, and then only when it has really been reached
  for (let k = 0; k <= end; k++) if (Date.parse(moments[k].at) <= t) i = k;
  return i;
}

const pad = (n: number) => String(n).padStart(2, '0');
/** The calendar day of a time where the reader is, as 2026-12-14. */
export const dayKey = (at: string) => { const d = new Date(at); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; };

export interface Day { key: string; first: number; last: number }
export function days(moments: RewindMoment[]): Day[] {
  const out: Day[] = [];
  moments.forEach((m, i) => { const key = dayKey(m.at); const d = out[out.length - 1]; if (d?.key === key) d.last = i; else out.push({ key, first: i, last: i }); });
  return out;
}

/** The stop a key on the slider goes to, or undefined when the key is not one of its own. */
export function keyTarget(key: string, i: number, moments: RewindMoment[]): number | undefined {
  const end = moments.length - 1;
  switch (key) {
    case 'ArrowRight': case 'ArrowUp': return Math.min(end, i + 1);
    case 'ArrowLeft': case 'ArrowDown': return Math.max(0, i - 1);
    case 'Home': return 0;
    case 'End': return end;
    case 'PageUp': return days(moments).find((d) => d.first > i)?.first ?? end;
    case 'PageDown': return [...days(moments)].reverse().find((d) => d.first < i)?.first ?? 0;
    default: return undefined;
  }
}

/** The number of items at every stop, as a line across a box of 100 by 100. Every stop's own point is exact; the rise
 *  between two stops is drawn as a smooth step. `area` closes it along the bottom. */
export function skyline(moments: RewindMoment[]): { line: string; area: string; y: number[] } {
  const top = Math.max(1, ...moments.map((m) => m.total));
  const y = moments.map((m) => round(100 - (m.total / top) * 100));
  const x = moments.map((_, i) => round(place(i, moments.length) * 100));
  let line = `M${x[0] ?? 0} ${y[0] ?? 100}`;
  for (let i = 1; i < x.length; i++) { const mid = round((x[i - 1] + x[i]) / 2); line += ` C${mid} ${y[i - 1]} ${mid} ${y[i]} ${x[i]} ${y[i]}`; }
  return { line, area: `${line} L${x[x.length - 1] ?? 0} 100 L0 100 Z`, y };
}
const round = (n: number) => Math.round(n * 100) / 100;

// ---------- words ----------
export const num = (n: number) => n.toLocaleString('en-GB');
export const longDate = (at: string) => new Date(at).toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
export const plainDate = (at: string) => new Date(at).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' });
export const shortDay = (at: string) => new Date(at).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' });
export const clock = (at: string) => new Date(at).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
export const stamp = (at: string) => `${plainDate(at)}, ${clock(at)}`;

/** What a screen reader says for the slider. */
export const valueText = (m: RewindMoment, i: number, n: number) =>
  (m.kind === 'now' ? `Now. Stop ${n} of ${n}.` : `${m.title}. ${stamp(m.at)}. Stop ${i + 1} of ${n}.`);

/** The difference between a count then and now: "+84 since", "3 fewer now", "same as now". */
export const sinceWords = (then: number, now: number) => (now > then ? `+${num(now - then)} since` : now < then ? `${num(then - now)} fewer now` : 'same as now');

/** How long a moment took, when that is worth saying. */
export function tookWords(from: string, at: string): string | undefined {
  const s = Math.round((Date.parse(at) - Date.parse(from)) / 1000);
  if (!(s >= 2)) return undefined;
  if (s < 90) return `It took ${s} seconds.`;
  const m = Math.round(s / 60);
  return m < 90 ? `It took ${m} minutes.` : `It took about ${Math.round(m / 60)} hours.`;
}

/** The kinds of moment on this timeline, in a fixed order, for the legend. */
const LEGEND: MomentKind[] = ['upload', 'run', 'approval', 'edit', 'change', 'plan', 'results', 'other', 'now'];
export const legendOf = (moments: RewindMoment[]) => LEGEND.filter((k) => moments.some((m) => m.kind === k));
