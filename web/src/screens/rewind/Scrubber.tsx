// The timeline of the rewind screen: the skyline of items in the project, one mark per moment, the days, and the thumb.
// Click or drag anywhere on it; the thumb is the slider for the keyboard and for screen readers.
import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react';
import { MOMENT_KIND_WORD, type RewindMoment } from '@shared/rewind.ts';
import { Glyph } from './Glyph.tsx';
import { useCount } from './motion.ts';
import { clock, days, keyTarget, legendOf, nearest, num, place, shortDay, skyline, stamp, valueText } from './rewind-logic.ts';

export interface ScrubberProps {
  moments: RewindMoment[]; index: number; playing: boolean; countMs: number;
  /** `first` is true for the first step of one gesture (a drag, a run of key presses). */
  onGo: (index: number, first: boolean) => void;
  onToggle: () => void;
}
const pct = (x: number) => `${x * 100}%`;

export function Scrubber({ moments, index, playing, countMs, onGo, onToggle }: ScrubberProps) {
  const n = moments.length;
  const strip = useRef<HTMLDivElement>(null); const scroller = useRef<HTMLDivElement>(null); const thumb = useRef<HTMLDivElement>(null);
  const [drag, setDrag] = useState(false);
  const moved = useRef(false); const lastKey = useRef(0);
  const [hover, setHover] = useState<number>();
  const sky = useMemo(() => skyline(moments), [moments]);
  const dayList = useMemo(() => days(moments), [moments]);
  const m = moments[index];
  const count = useCount(m.total, countMs);

  // a long timeline scrolls inside its own box: keep the thumb in sight
  useEffect(() => {
    const box = scroller.current; if (!box || box.scrollWidth <= box.clientWidth) return;
    const x = place(index, n) * box.scrollWidth;
    if (x < box.scrollLeft + 60 || x > box.scrollLeft + box.clientWidth - 60) box.scrollLeft = x - box.clientWidth / 2;
  }, [index, n]);

  const stopAt = (e: PointerEvent) => { const r = strip.current!.getBoundingClientRect(); return nearest((e.clientX - r.left) / r.width, n); };
  const to = (i: number) => { if (i === index) return; onGo(i, !moved.current); moved.current = true; };
  const down = (e: PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    e.preventDefault();
    try { e.currentTarget.setPointerCapture(e.pointerId); } catch { /* the pointer is already gone */ }
    moved.current = false; setDrag(true); thumb.current?.focus({ preventScroll: true }); to(stopAt(e));
  };
  const move = (e: PointerEvent) => { const i = stopAt(e); setHover(i); if (drag) to(i); };
  const up = () => setDrag(false);
  const key = (e: KeyboardEvent) => {
    if (e.altKey || e.ctrlKey || e.metaKey) return;
    if (e.key === ' ') { e.preventDefault(); e.stopPropagation(); onToggle(); return; }
    const i = keyTarget(e.key, index, moments);
    if (i === undefined) return;
    e.preventDefault(); e.stopPropagation();
    moved.current = Date.now() - lastKey.current < 1500; lastKey.current = Date.now();
    to(i);
  };

  const x = place(index, n); const tip = hover !== undefined && !drag ? moments[hover] : undefined;
  const side = (p: number) => (p < 0.14 ? 'start' : p > 0.86 ? 'end' : '');
  return (
    <div className={`rw-scrub ${drag ? 'dragging' : ''} ${playing ? 'playing' : ''}`}>
      <div className="rw-scroller" ref={scroller}>
        <div className="rw-strip" ref={strip} style={{ minWidth: n > 70 ? n * 13 : undefined }} data-testid="rw-strip"
          onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={up} onLostPointerCapture={up} onPointerLeave={() => setHover(undefined)}>
          <div className="rw-sky" aria-hidden="true">
            <svg viewBox="0 0 100 100" preserveAspectRatio="none"><path className="area" d={sky.area} /><path className="line" d={sky.line} /></svg>
            <svg className="lit" viewBox="0 0 100 100" preserveAspectRatio="none" style={{ clipPath: `inset(-10% ${pct(1 - x)} -10% -2%)` }}>
              <defs><linearGradient id="rw-lit" x1="0" y1="0" x2="0" y2="1"><stop className="hi" offset="0" /><stop className="lo" offset="1" /></linearGradient></defs>
              <path className="area" d={sky.area} fill="url(#rw-lit)" /><path className="line" d={sky.line} />
            </svg>
            <span className="rw-crest" style={{ left: pct(x), top: `${sky.y[index]}%` }} />
          </div>
          {dayList.slice(1).map((d) => <span key={d.key} className="rw-daybreak" aria-hidden="true" style={{ left: pct((place(d.first, n) + place(d.first - 1, n)) / 2) }} />)}
          <span className="rw-playhead" aria-hidden="true" style={{ left: pct(x) }}>
            <span className={`rw-flag ${side(x)}`}><b className="tnum">{num(count)}</b> {count === 1 ? 'item' : 'items'}</span>
          </span>
          <div className="rw-track">
            <span className="rw-rail" aria-hidden="true"><span className="rw-done" style={{ width: pct(x) }} /></span>
            {moments.map((t, i) => (
              <span key={t.at} className={`rw-tick ${i < index ? 'past' : i === index ? 'here' : ''} ${i === hover ? 'over' : ''}`} style={{ left: pct(place(i, n)) }} data-kind={t.kind} aria-hidden="true"><Glyph kind={t.kind} size={n > 45 ? 11 : 16} /></span>
            ))}
            <div ref={thumb} className="rw-thumb" style={{ left: pct(x) }} role="slider" tabIndex={0} aria-label="Moment in the project" aria-orientation="horizontal"
              aria-valuemin={1} aria-valuemax={n} aria-valuenow={index + 1} aria-valuetext={valueText(m, index, n)} aria-describedby="rw-keys" onKeyDown={key} data-testid="rw-thumb"><Glyph kind={m.kind} size={16} /></div>
          </div>
          {tip && (
            <div className={`rw-tip ${side(place(hover!, n))}`} role="presentation" data-testid="rw-tip" style={{ left: pct(place(hover!, n)) }}>
              <span className="rw-tip-kind"><Glyph kind={tip.kind} size={12} /> {MOMENT_KIND_WORD[tip.kind]}</span>
              <strong>{tip.title}</strong>
              <span className="muted">{tip.kind === 'now' ? 'The project as it stands today' : `${stamp(tip.at)}${tip.who ? `, ${tip.who}` : ''}`}</span>
            </div>
          )}
          <div className="rw-days" aria-hidden="true">
            {dayList.map((d, k) => {
              const left = k ? (place(d.first, n) + place(d.first - 1, n)) / 2 : 0; const right = k < dayList.length - 1 ? (place(d.last, n) + place(d.last + 1, n)) / 2 : 1;
              const edge = k === dayList.length - 1 && k > 0;
              return <span key={d.key} className={`rw-day ${edge ? 'edge' : k === dayList.length - 2 ? 'pre' : ''}`} style={{ left: pct(left), width: pct(right - left) }} title={shortDay(moments[d.first].at)}><span>{shortDay(moments[d.first].at)}</span></span>;
            })}
          </div>
        </div>
      </div>
      <div className="rw-under">
        <ul className="rw-legend" aria-label="What the marks mean">
          {legendOf(moments).map((k) => <li key={k}><Glyph kind={k} size={13} /> {MOMENT_KIND_WORD[k]}</li>)}
        </ul>
        <p className="xsmall muted" id="rw-keys">Each mark is one moment, spaced evenly whatever the time between them. Drag, or use the arrow keys; Page Up and Page Down move by a day and Space plays.</p>
      </div>
      <span className="sr-only">{`The timeline runs from ${stamp(moments[0].at)} to now, ${clock(moments[n - 1].at)}.`}</span>
    </div>
  );
}
