// Hand-built SVG charts for Test progress: a burn-up, a defect trend, a segmented bar and a status strip.
// No chart library. Colours come from the tokens through classes in screens-progress.css. Each chart has
// a table for screen readers, and lines draw in briefly only when their data changes (never under
// reduced motion: the draw is in a prefers-reduced-motion: no-preference block).
import { useMemo, type ReactNode } from 'react';
import type { Dashboard, ResultStatus } from '@shared/types.ts';

const W = 720;
const fmtDay = (d: string) => new Date(`${d}T12:00:00Z`).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
const sig = (v: unknown) => JSON.stringify(v).length + ':' + JSON.stringify(v).slice(-60);

/** Pick about `n` evenly spaced indexes, always including the first and the last. */
function ticks(len: number, n: number): number[] {
  if (len <= n) return Array.from({ length: len }, (_, i) => i);
  const step = (len - 1) / (n - 1);
  return [...new Set(Array.from({ length: n }, (_, i) => Math.round(i * step)))];
}
function niceMax(v: number) {
  if (v <= 5) return 5;
  const p = 10 ** Math.floor(Math.log10(v));
  return Math.ceil(v / (p / 2)) * (p / 2);
}

interface Frame { x: (i: number) => number; y: (v: number) => number; top: number; bottom: number; left: number; right: number; max: number }
function frame(count: number, max: number, h: number): Frame {
  const left = 40, right = W - 16, top = 14, bottom = h - 28;
  const x = (i: number) => (count <= 1 ? (left + right) / 2 : left + ((right - left) * i) / (count - 1));
  const y = (v: number) => bottom - ((bottom - top) * v) / (max || 1);
  return { x, y, top, bottom, left, right, max };
}
function Axes({ f, dates }: { f: Frame; dates: string[]; unit?: string }) {
  const yTicks = [0, f.max / 2, f.max];
  return (
    <g className="ch-axes" aria-hidden="true">
      {yTicks.map((v) => (
        <g key={v}>
          <line x1={f.left} x2={f.right} y1={f.y(v)} y2={f.y(v)} className="ch-grid" />
          <text x={f.left - 6} y={f.y(v) + 4} textAnchor="end" className="ch-tick">{Math.round(v)}</text>
        </g>
      ))}
      {ticks(dates.length, 6).map((i) => (
        <text key={i} x={f.x(i)} y={f.bottom + 18} textAnchor={i === 0 ? 'start' : i === dates.length - 1 ? 'end' : 'middle'} className="ch-tick">{fmtDay(dates[i])}</text>
      ))}
    </g>
  );
}
const path = (f: Frame, vals: number[]) => vals.map((v, i) => `${i ? 'L' : 'M'}${f.x(i).toFixed(1)} ${f.y(v).toFixed(1)}`).join(' ');

export function Legend({ items }: { items: { cls: string; label: string; dashed?: boolean }[] }) {
  return (
    <ul className="ch-legend" aria-hidden="true">
      {items.map((i) => <li key={i.label}><span className={`ch-swatch ${i.cls}${i.dashed ? ' dashed' : ''}`} />{i.label}</li>)}
    </ul>
  );
}

/** Burn-up: planned, executed and passed tests per day, with the pass target as a dashed line. */
export function BurnUp({ points, height = 230 }: { points: Dashboard['burnup']; height?: number }) {
  const key = useMemo(() => sig(points), [points]);
  if (!points.length) return null;
  const max = niceMax(Math.max(...points.map((p) => p.planned)));
  const f = frame(points.length, max, height);
  const last = points[points.length - 1]; const li = points.length - 1;
  const series: { cls: string; vals: number[]; label: string }[] = [
    { cls: 'ch-executed', vals: points.map((p) => p.executed), label: 'Executed' },
    { cls: 'ch-passed', vals: points.map((p) => p.passed), label: 'Passed' },
  ];
  const labelGap = Math.abs(f.y(last.executed) - f.y(last.passed)) < 14;
  return (
    <figure className="chart">
      <svg key={key} viewBox={`0 0 ${W} ${height}`} role="img" aria-label={`Test burn-up from ${fmtDay(points[0].date)} to ${fmtDay(last.date)}: ${last.executed} of ${last.planned} planned tests executed and ${last.passed} passed; the pass target is ${last.target}.`}>
        <Axes f={f} dates={points.map((p) => p.date)} unit="tests" />
        <path d={path(f, points.map((p) => p.planned))} className="ch-line ch-planned" />
        <path d={path(f, points.map((p) => p.target))} className="ch-line ch-target" />
        <text x={f.left + 6} y={f.y(last.target) + 14} className="ch-note">Pass target {last.target}</text>
        {series.map((s) => <path key={s.cls} d={path(f, s.vals)} className={`ch-line ch-draw ${s.cls}`} pathLength={1} />)}
        {series.map((s, k) => (
          <g key={s.cls + 'pt'} className={s.cls}>
            <circle cx={f.x(li)} cy={f.y(s.vals[li])} r={3.5} className="ch-dot" />
            <text x={f.x(li) - 8} y={f.y(s.vals[li]) + (labelGap ? (k ? 14 : -8) : -8)} textAnchor="end" className="ch-label">{s.label} {s.vals[li]}</text>
          </g>
        ))}
      </svg>
      <Legend items={[{ cls: 'ch-planned', label: `Planned ${last.planned}` }, { cls: 'ch-executed', label: 'Executed' }, { cls: 'ch-passed', label: 'Passed' }, { cls: 'ch-target', label: 'Pass target', dashed: true }]} />
      <table className="sr-only">
        <caption>Test burn-up by day</caption>
        <thead><tr><th>Date</th><th>Planned</th><th>Executed</th><th>Passed</th><th>Target</th></tr></thead>
        <tbody>{points.map((p) => <tr key={p.date}><td>{p.date}</td><td>{p.planned}</td><td>{p.executed}</td><td>{p.passed}</td><td>{p.target}</td></tr>)}</tbody>
      </table>
    </figure>
  );
}

/** Defect trend: opened and closed per day as small bars, still-open count as a line. */
export function DefectTrend({ points, height = 170 }: { points: Dashboard['defects']; height?: number }) {
  const key = useMemo(() => sig(points), [points]);
  if (!points.length) return null;
  const max = niceMax(Math.max(2, ...points.map((p) => Math.max(p.open, p.opened, p.closed))));
  const f = frame(points.length, max, height);
  const bw = Math.max(3, Math.min(9, (f.right - f.left) / points.length / 3));
  const last = points[points.length - 1];
  return (
    <figure className="chart">
      <svg key={key} viewBox={`0 0 ${W} ${height}`} role="img" aria-label={`Defects from ${fmtDay(points[0].date)} to ${fmtDay(last.date)}: ${last.open} open at the end.`}>
        <Axes f={f} dates={points.map((p) => p.date)} unit="defects" />
        {points.map((p, i) => (
          <g key={p.date}>
            {p.opened > 0 && <rect x={f.x(i) - bw - 1} y={f.y(p.opened)} width={bw} height={f.bottom - f.y(p.opened)} className="ch-bar ch-opened" />}
            {p.closed > 0 && <rect x={f.x(i) + 1} y={f.y(p.closed)} width={bw} height={f.bottom - f.y(p.closed)} className="ch-bar ch-closed" />}
          </g>
        ))}
        <path d={path(f, points.map((p) => p.open))} className="ch-line ch-draw ch-open" pathLength={1} />
        <circle cx={f.x(points.length - 1)} cy={f.y(last.open)} r={3.5} className="ch-dot ch-open" />
        <text x={f.x(points.length - 1) - 8} y={f.y(last.open) - 8} textAnchor="end" className="ch-label ch-open">Open {last.open}</text>
      </svg>
      <Legend items={[{ cls: 'ch-opened', label: 'Opened' }, { cls: 'ch-closed', label: 'Closed or fixed' }, { cls: 'ch-open', label: 'Still open' }]} />
      <table className="sr-only">
        <caption>Defects by day</caption>
        <thead><tr><th>Date</th><th>Opened</th><th>Closed</th><th>Open</th></tr></thead>
        <tbody>{points.map((p) => <tr key={p.date}><td>{p.date}</td><td>{p.opened}</td><td>{p.closed}</td><td>{p.open}</td></tr>)}</tbody>
      </table>
    </figure>
  );
}

/** One horizontal bar of the planned tests, split into passed, failed, blocked and not run. */
export function SegmentedBar({ totals }: { totals: Dashboard['totals'] }) {
  const segs = [
    { cls: 'seg-passed', n: totals.passed, label: 'passed' },
    { cls: 'seg-failed', n: totals.failed, label: 'failed' },
    { cls: 'seg-blocked', n: totals.blocked, label: 'blocked' },
    { cls: 'seg-notrun', n: Math.max(0, totals.planned - totals.passed - totals.failed - totals.blocked), label: 'not run' },
  ];
  const total = Math.max(1, totals.planned);
  return (
    <div className="segbar" role="img" aria-label={segs.map((s) => `${s.n} ${s.label}`).join(', ') + ` of ${totals.planned} planned`}>
      {segs.filter((s) => s.n > 0).map((s) => <span key={s.cls} className={s.cls} style={{ flexGrow: s.n / total }} title={`${s.n} ${s.label}`} />)}
    </div>
  );
}

const MARK: Record<ResultStatus, string> = { passed: 'P', failed: 'F', blocked: 'B', skipped: 'S', flaky: '~' };
/** The last few results of one test as a strip of small marks, oldest first. */
export function StatusStrip({ statuses, label }: { statuses: ResultStatus[]; label?: ReactNode }) {
  return (
    <span className="sstrip" role="img" aria-label={`Last ${statuses.length} results, oldest first: ${statuses.join(', ')}`}>
      {statuses.map((s, i) => <i key={i} className={`s-${s}`} title={s}>{MARK[s]}</i>)}
      {label}
    </span>
  );
}
