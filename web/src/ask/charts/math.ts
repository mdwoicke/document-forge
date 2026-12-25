// The arithmetic behind the small charts, kept free of React so it can be tested.

/** 1234.5 as "1,234.5": whole numbers in full, at most one decimal. */
export const num = (v: number) => (Number.isFinite(v) ? v.toLocaleString('en-US', { maximumFractionDigits: 1 }) : '0');
export const withUnit = (v: number, unit?: string) => (!unit ? num(v) : unit === '%' ? `${num(v)}%` : `${num(v)} ${unit}`);
const pos = (v: number) => (Number.isFinite(v) && v > 0 ? v : 0);

/** A bar's length in percent of the longest one. Zero draws nothing; anything above zero can be seen. */
export function barPct(value: number, max: number): number {
  const v = pos(value);
  return !v || max <= 0 ? 0 : Math.max(1.5, Math.min(100, (v / max) * 100));
}

/** Shares in whole percent. A part that is there never reads as 0%, and a part that is not everything never reads as 100%. */
export function sharePct(value: number, total: number): string {
  const v = pos(value);
  if (!v || total <= 0) return '0%';
  const p = (v / total) * 100;
  if (p < 1) return 'under 1%';
  if (p > 99 && v < total) return 'over 99%';
  return `${Math.round(p)}%`;
}

export interface Slice { index: number; from: number; len: number }
/** Ring slices as lengths along a circle of the given circumference, with a gap between neighbours. */
export function ringSlices(values: number[], around: number, gap: number): Slice[] {
  const live = values.map((v, index) => ({ v: pos(v), index })).filter((x) => x.v > 0);
  const total = live.reduce((s, x) => s + x.v, 0);
  if (!total) return [];
  if (live.length === 1) return [{ index: live[0].index, from: 0, len: around }];
  let at = 0;
  return live.map(({ v, index }) => {
    const full = (v / total) * around;
    const s = { index, from: at + gap / 2, len: Math.max(1, full - gap) };
    at += full;
    return s;
  });
}

/** A round top for an axis, never below the largest value. */
export function niceMax(v: number): number {
  if (!(v > 0)) return 1;
  const p = 10 ** Math.floor(Math.log10(v));
  for (const m of [1, 2, 2.5, 5, 10]) if (m * p >= v) return m * p;
  return 10 * p;
}

/** About `n` evenly spaced indexes, always with the first and the last. */
export function ticks(count: number, n: number): number[] {
  if (count <= 0) return [];
  if (count <= n) return Array.from({ length: count }, (_, i) => i);
  const k = Math.max(2, n);
  return [...new Set(Array.from({ length: k }, (_, i) => Math.round((i * (count - 1)) / (k - 1))))];
}

/** A line with a break wherever a value is missing. */
export function linePath(values: (number | null)[], x: (i: number) => number, y: (v: number) => number): string {
  let pen = false;
  return values.map((v, i) => {
    if (v === null || v === undefined) { pen = false; return ''; }
    const s = `${pen ? 'L' : 'M'}${x(i).toFixed(1)} ${y(v).toFixed(1)}`;
    pen = true;
    return s;
  }).filter(Boolean).join(' ');
}
