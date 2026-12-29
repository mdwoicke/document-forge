// The answer charts: bars, ring, stacked bars, line, and the stage strip. Hand-built from HTML and SVG in the app's
// tokens. Every value is written beside its mark, so nothing needs a pointer to read, and because labels and values are
// real text in lists, a screen reader hears the same thing. The drawn part is hidden from it.
import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import type { AskBlock, AskDatum, AskTone } from '@shared/ask.ts';
import { STATE_WORD } from '../../lib/stages.ts';
import { barPct, linePath, niceMax, num, ringSlices, sharePct, ticks, withUnit } from './math.ts';

type Of<T extends AskBlock['type']> = Extract<AskBlock, { type: T }>;
export type OnRef = (ref: string, title?: string) => void;

/** A mark's colour: its tone when it has one, else a plain series colour that means nothing by itself. */
const hue = (tone: AskTone | undefined, i: number) => (tone ? `t-${tone}` : `c-${(i % 5) + 1}`);

export function Figure({ title, unit, children }: { title?: string; unit?: string; children: ReactNode }) {
  return (
    <figure className="ask-fig" aria-label={title}>
      {title && <figcaption>{title}{unit && unit !== '%' && <span className="muted">, {unit}</span>}</figcaption>}
      {children}
    </figure>
  );
}
const Nothing = () => <p className="ask-none">There is nothing to count here yet.</p>;

/** A row that opens something is a button; one that does not is plain. */
function Row({ datum, onRef, className, children }: { datum: AskDatum; onRef: OnRef; className: string; children: ReactNode }) {
  return datum.ref
    ? <button type="button" className={`${className} go`} data-move-id={datum.ref} data-move-title={datum.label} onClick={() => onRef(datum.ref!, datum.label)} title={`Open ${datum.ref.startsWith('/') ? datum.label : datum.ref}`}>{children}</button>
    : <div className={className}>{children}</div>;
}

export function Bars({ block: b, onRef }: { block: Of<'bars'>; onRef: OnRef }) {
  const data = b.keepOrder ? b.data : [...b.data].sort((x, y) => y.value - x.value);
  const max = Math.max(0, ...data.map((d) => d.value));
  return (
    <Figure title={b.title} unit={b.unit}>
      {!data.length ? <Nothing /> : (
        <ul className="ask-bars">
          {data.map((d, i) => (
            <li key={`${d.label}-${i}`}>
              <Row datum={d} onRef={onRef} className="ask-bar">
                <span className="lb">{d.label}{d.note && <small>{d.note}</small>}</span>
                <span className="tr" aria-hidden="true"><i className={hue(d.tone, 0)} style={{ width: `${barPct(d.value, max)}%` }} /></span>
                <span className="vl">{b.unit === '%' ? withUnit(d.value, '%') : num(d.value)}</span>
              </Row>
            </li>
          ))}
        </ul>
      )}
    </Figure>
  );
}

const R = 44, AROUND = 2 * Math.PI * R;
export function Ring({ block: b, onRef }: { block: Of<'ring'>; onRef: OnRef }) {
  const total = b.data.reduce((s, d) => s + Math.max(0, d.value), 0);
  const center = b.center ?? { value: num(total), label: 'in all' };
  if (!b.data.length) return <Figure title={b.title}><Nothing /></Figure>;
  return (
    <Figure title={b.title}>
      <div className="ask-ring">
        <div className="dial">
          <svg viewBox="0 0 112 112" aria-hidden="true">
            <circle cx="56" cy="56" r={R} className="well" />
            {ringSlices(b.data.map((d) => d.value), AROUND, 3).map((s) => (
              <circle key={s.index} cx="56" cy="56" r={R} className={`slice ${hue(b.data[s.index].tone, s.index)}`} strokeDasharray={`${s.len} ${AROUND - s.len}`} strokeDashoffset={-s.from} transform="rotate(-90 56 56)" />
            ))}
          </svg>
          <div className="mid"><b>{center.value}</b><span>{center.label}</span></div>
        </div>
        <ul className="ask-key">
          {b.data.map((d, i) => (
            <li key={`${d.label}-${i}`}>
              <Row datum={d} onRef={onRef} className="ask-key-row">
                <i className={`sw ${hue(d.tone, i)}`} aria-hidden="true" /><span className="lb">{d.label}{d.note && <small>{d.note}</small>}</span><span className="vl">{num(d.value)}</span><span className="pc">{sharePct(d.value, total)}</span>
              </Row>
            </li>
          ))}
        </ul>
      </div>
    </Figure>
  );
}

function Legend({ series }: { series: { label: string; tone?: AskTone }[] }) {
  return <ul className="ask-legend">{series.map((s, i) => <li key={s.label}><i className={`sw ${hue(s.tone, i)}`} aria-hidden="true" />{s.label}</li>)}</ul>;
}

export function Stacked({ block: b }: { block: Of<'stacked'> }) {
  const totals = b.categories.map((_, i) => b.series.reduce((s, x) => s + Math.max(0, x.values[i] ?? 0), 0));
  const max = Math.max(0, ...totals);
  if (!b.categories.length || !b.series.length) return <Figure title={b.title}><Nothing /></Figure>;
  return (
    <Figure title={b.title} unit={b.unit}>
      <Legend series={b.series} />
      <ul className="ask-stack">
        {b.categories.map((c, i) => (
          <li key={`${c}-${i}`}>
            <span className="lb">{c}</span><span className="vl"><span className="sr-only">, in all </span>{b.unit === '%' ? withUnit(totals[i], '%') : num(totals[i])}</span>
            <span className="tr" aria-hidden="true"><span style={{ width: `${barPct(totals[i], max)}%` }}>{b.series.map((s, k) => (s.values[i] ?? 0) > 0 && <i key={s.label} className={hue(s.tone, k)} style={{ flexGrow: s.values[i] }} />)}</span></span>
            <span className="parts">{b.series.map((s, k) => (s.values[i] ?? 0) > 0 && <span key={s.label}><i className={`sw ${hue(s.tone, k)}`} aria-hidden="true" /><span className="sr-only">{s.label} </span>{num(s.values[i])}</span>)}</span>
          </li>
        ))}
      </ul>
    </Figure>
  );
}

function useWidth(first: number) {
  const ref = useRef<HTMLDivElement>(null);
  const [w, setW] = useState(first);
  useLayoutEffect(() => {
    const el = ref.current; if (!el) return;
    const read = () => { if (el.clientWidth) setW(el.clientWidth); };
    read();
    const ro = new ResizeObserver(read); ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return [ref, w] as const;
}

export function Line({ block: b }: { block: Of<'line'> }) {
  const [ref, w] = useWidth(360);
  const all = b.series.flatMap((s) => s.values).filter((v): v is number => v !== null && v !== undefined);
  if (!b.x.length || !all.length) return <Figure title={b.title}><Nothing /></Figure>;
  const h = 170, top = 24, bottom = h - 24;
  const max = b.unit === '%' && Math.max(...all) <= 100 ? 100 : niceMax(Math.max(...all));
  const min = Math.min(0, ...all);
  const show = (v: number) => (b.unit === '%' ? `${num(v)}%` : num(v));
  const left = 10 + 7 * Math.max(show(max).length, show(min).length), right = w - 22;
  const x = (i: number) => (b.x.length === 1 ? (left + right) / 2 : left + 12 + ((right - left - 12) * i) / (b.x.length - 1));
  const y = (v: number) => bottom - ((bottom - top) * (v - min)) / (max - min || 1);
  const step = b.x.length > 1 ? x(1) - x(0) : w;
  // one or two lines get a number at every point while there is room; the full numbers are always in the table below
  const roomy = step >= 7 * Math.max(...all.map((v) => show(v).length)) + 8 && b.series.length <= 2;
  const ends = (vs: (number | null)[]) => { const live = vs.map((v, i) => (v === null || v === undefined ? -1 : i)).filter((i) => i >= 0); return new Set([live[0], live[live.length - 1]]); };
  // of two lines the higher one at a point is labelled above and the other below
  const under = (k: number, i: number) => b.series.length === 2 && (b.series[k].values[i] ?? 0) < (b.series[1 - k].values[i] ?? -Infinity);
  const longest = Math.max(...b.x.map((s) => s.length));
  return (
    <Figure title={b.title} unit={b.unit}>
      {b.series.length > 1 && <Legend series={b.series} />}
      <div ref={ref} className="ask-line">
        <svg width={w} height={h} viewBox={`0 0 ${w} ${h}`} aria-hidden="true">
          {[min, (min + max) / 2, max].map((v) => <g key={v}><line x1={left} x2={w - 4} y1={y(v)} y2={y(v)} className="grid" /><text x={left - 6} y={y(v) + 4} textAnchor="end">{show(v)}</text></g>)}
          {ticks(b.x.length, Math.max(2, Math.min(7, Math.floor((right - left) / (longest * 6.5 + 14))))).map((i) => <text key={i} x={x(i)} y={h - 6} textAnchor={b.x.length > 1 && i === b.x.length - 1 && x(i) + longest * 3.3 > w ? 'end' : 'middle'} dx={b.x.length > 1 && i === b.x.length - 1 && x(i) + longest * 3.3 > w ? 20 : 0}>{b.x[i]}</text>)}
          {b.series.map((s, k) => {
            const mark = ends(s.values);
            return (
              <g key={s.label} className={hue(s.tone, k)}>
                <path d={linePath(s.values, x, y)} className="ln" />
                {s.values.map((v, i) => v !== null && v !== undefined && (
                  <g key={i}>
                    {(roomy || mark.has(i) || b.x.length <= 12) && <circle cx={x(i)} cy={y(v)} r={4} className="dot" />}
                    {(roomy || (mark.has(i) && b.series.length <= 3)) && <text x={x(i)} y={y(v) + (under(k, i) ? 17 : -9)} textAnchor="middle" className="val">{show(v)}</text>}
                  </g>
                ))}
              </g>
            );
          })}
        </svg>
      </div>
      <details className="ask-numbers">
        <summary>Show the numbers</summary>
        <div className="scroll" tabIndex={0} role="group" aria-label={`${b.title}, numbers`}>
          <table>
            <thead><tr><th scope="col"><span className="sr-only">Point</span></th>{b.series.map((s) => <th key={s.label} scope="col" className="r">{s.label}</th>)}</tr></thead>
            <tbody>{b.x.map((p, i) => <tr key={i}><th scope="row">{p}</th>{b.series.map((s) => <td key={s.label} className="r">{s.values[i] == null ? <span className="muted">no value</span> : show(s.values[i]!)}</td>)}</tr>)}</tbody>
          </table>
        </div>
      </details>
    </Figure>
  );
}

export function Stages({ block: b, projectKey, onRef }: { block: Of<'stages'>; projectKey: string; onRef: OnRef }) {
  const done = b.items.filter((s) => s.state === 'approved').length;
  return (
    <Figure title={`${done} of ${b.items.length} stages approved`}>
      <div className="ask-strip" aria-hidden="true">{b.items.map((s) => <i key={s.stage} className={s.state} />)}</div>
      <ol className="ask-stages">
        {b.items.map((s) => (
          <li key={s.stage} className={s.state}>
            <button type="button" onClick={() => onRef(`/p/${encodeURIComponent(projectKey)}/${s.stage}`)}>
              <span className={`smark ${s.state}`} aria-hidden="true" /><span className="n">{s.n}</span><span className="lb">{s.label}</span><span className="st">{STATE_WORD[s.state]}</span>
            </button>
          </li>
        ))}
      </ol>
    </Figure>
  );
}
