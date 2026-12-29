// The board: requirement cards before and after the go-live line. A card is dragged with the pointer (mouse, pen or
// touch), moved with its own button, or with M while it has focus. The board asks `probe` what a move would do while the
// card is still in the air, so that the dial moves as it crosses and a held card resists before it is let go.
import { memo, useEffect, useMemo, useRef, useState, type KeyboardEvent, type MouseEvent, type PointerEvent as ReactPointer } from 'react';
import { byId, count, listIds, longDay, PRIORITY_WORD, type DeskCard, type DeskIndex, type Side } from '@shared/tradedesk.ts';
import { createPortal } from 'react-dom';
import type { Moscow } from '@shared/types.ts';
import { Icon } from '../../components/Icon.tsx';
import { Button, Segmented } from '../../components/primitives.tsx';
import { useTraceTarget } from '../../trace/TraceTarget.tsx';

export interface CardFacts { /** sentences: why it does not move on its own */ holds: number; ownPoints: number; ownStories: number }
export interface BoardProps {
  ix: DeskIndex; moved: ReadonlySet<string>; facts: Map<string, CardFacts>; date: string;
  picked: ReadonlySet<string>; onPick(ids: string[], on: boolean): void;
  /** What would happen: undefined when nothing stands in the way. Also moves the dial while `ids` are over the line. */
  probe(ids: string[], to: Side): boolean;
  endProbe(): void;
  /** The person let go across the line, or pressed the button. */
  ask(ids: string[], to: Side): void;
  shaking: ReadonlySet<string>;
}
type Prio = 'all' | Moscow;
const START_PX = 6;

export function Board(p: BoardProps) {
  const { ix, moved, facts, picked } = p;
  const [q, setQ] = useState(''); const [prio, setPrio] = useState<Prio>('all'); const [free, setFree] = useState(false);
  const [shut, setShut] = useState<Set<string>>(new Set());
  const sideOf = (c: DeskCard): Side => (c.side === 'after' || moved.has(c.id) ? 'after' : 'before');

  const words = q.trim().toLowerCase();
  const shown = useMemo(() => ix.desk.cards.filter((c) => (prio === 'all' || c.priority === prio)
    && (!free || moved.has(c.id) || (c.side === 'before' && !facts.get(c.id)?.holds))
    && (!words || `${c.id} ${c.title} ${c.statement} ${c.group.title} ${c.stories.join(' ')}`.toLowerCase().includes(words))), [ix, prio, free, words, facts, moved]);

  // ---- dragging ----
  const [drag, setDrag] = useState<{ ids: string[]; from: Side; w: number; h: number }>();
  const [over, setOver] = useState<'home' | 'free' | 'held'>('home');
  const board = useRef<HTMLDivElement>(null); const line = useRef<HTMLDivElement>(null); const ghost = useRef<HTMLDivElement>(null);
  const live = useRef(p); live.current = p;
  const stop = useRef<() => void>(undefined);
  const dragged = useRef(false); // a drag that ends on its own card must not also open the trace
  useEffect(() => () => stop.current?.(), []);

  const begin = (e: ReactPointer<HTMLElement>, c: DeskCard) => {
    if (e.button !== 0 || (e.target as HTMLElement).closest('button, input, label, a')) return;
    dragged.current = false;
    const el = e.currentTarget; const box = el.getBoundingClientRect(); const from = sideOf(c);
    const x0 = e.clientX; const y0 = e.clientY; const pointer = e.pointerId;
    const to: Side = from === 'before' ? 'after' : 'before';
    // dragging one of the ticked cards takes every ticked card on that side along
    const ids = picked.has(c.id) ? ix.desk.cards.filter((x) => picked.has(x.id) && sideOf(x) === from && x.side === 'before').map((x) => x.id) : [c.id];
    let on = false; let state: 'home' | 'free' | 'held' = 'home';
    const place = (x: number, y: number) => {
      const mid = line.current!.getBoundingClientRect(); const lineX = mid.left + mid.width / 2;
      const across = from === 'before' ? x > lineX : x < lineX;
      const next = !across ? 'home' : live.current.probe(ids, to) ? 'free' : 'held';
      if (next === 'home' && state !== 'home') live.current.endProbe();
      if (next !== state) { state = next; setOver(next); }
      // a held card follows only a quarter of the way past the line: it pulls back
      const gx = next === 'held' ? lineX + (x - lineX) * 0.22 : x;
      if (ghost.current) ghost.current.style.transform = `translate(${gx - (x0 - box.left)}px, ${y - (y0 - box.top)}px)`;
    };
    const move = (ev: PointerEvent) => {
      if (ev.pointerId !== pointer) return;
      if (!on) {
        if (Math.hypot(ev.clientX - x0, ev.clientY - y0) < START_PX) return;
        on = true; dragged.current = true; window.getSelection()?.removeAllRanges();
        setDrag({ ids, from, w: box.width, h: box.height });
        requestAnimationFrame(() => place(ev.clientX, ev.clientY));
        return;
      }
      ev.preventDefault();
      place(ev.clientX, ev.clientY);
    };
    const end = (drop: boolean) => {
      stop.current?.();
      if (!on) return;
      const was = state;
      const finish = () => { setDrag(undefined); setOver('home'); };
      const g = ghost.current;
      if (drop && was !== 'home') live.current.ask(ids, to); else live.current.endProbe();
      // anything that did not cross glides home; one that did is already in its new place
      if (g && !(drop && was === 'free') && !window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
        const back = g.animate([{ transform: g.style.transform }, { transform: `translate(${box.left}px, ${box.top}px)` }], { duration: 260, easing: 'cubic-bezier(.3, 1.4, .5, 1)', fill: 'forwards' });
        back.onfinish = finish; back.oncancel = finish;
      } else finish();
    };
    const up = (ev: PointerEvent) => { if (ev.pointerId === pointer) end(true); };
    const off = (ev: PointerEvent) => { if (ev.pointerId === pointer) end(false); };
    const esc = (ev: globalThis.KeyboardEvent) => { if (ev.key === 'Escape' && on) { ev.preventDefault(); ev.stopPropagation(); end(false); } };
    stop.current = () => { window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up); window.removeEventListener('pointercancel', off); window.removeEventListener('keydown', esc, true); stop.current = undefined; };
    window.addEventListener('pointermove', move, { passive: false }); window.addEventListener('pointerup', up); window.addEventListener('pointercancel', off); window.addEventListener('keydown', esc, true);
  };

  const pane = (side: Side) => {
    const cards = shown.filter((c) => sideOf(c) === side);
    const total = ix.desk.cards.filter((c) => sideOf(c) === side).length;
    const groups = new Map<string, { title: string; cards: DeskCard[] }>();
    for (const c of cards) (groups.get(c.group.id) ?? groups.set(c.group.id, { title: c.group.title, cards: [] }).get(c.group.id)!).cards.push(c);
    const order = [...groups].sort((a, b) => Number(!a[0]) - Number(!b[0]) || byId(a[0], b[0]));
    const target = drag && drag.from !== side;
    return (
      <section className={`td-pane ${side} ${target && over !== 'home' ? `over ${over}` : target ? 'target' : ''}`} aria-label={side === 'before' ? 'Before go-live' : 'After go-live'} data-testid={`td-${side}`}>
        <header><h2>{side === 'before' ? 'Before go-live' : 'After go-live'}</h2><span className="muted small tnum">{cards.length === total ? count(total, 'requirement') : `${cards.length} of ${count(total, 'requirement')} shown`}</span></header>
        <div className="td-scroll">
          {order.map(([id, g]) => {
            const k = `${side}:${id}`; const isShut = shut.has(k) && !words;
            const can = g.cards.filter((c) => c.side === 'before'); const all = can.length > 0 && can.every((c) => picked.has(c.id));
            return (
              <div className="td-group" key={k}>
                <div className="td-group-head">
                  <button type="button" className="td-fold" aria-expanded={!isShut} onClick={() => setShut((s) => { const n = new Set(s); if (n.has(k)) n.delete(k); else n.add(k); return n; })}>
                    <Icon name={isShut ? 'chevronRight' : 'chevronDown'} size={12} /><span className="ellipsis">{g.title}</span><span className="muted tnum">{g.cards.length}</span>
                  </button>
                  {can.length > 1 && <button type="button" className="td-all" onClick={() => p.onPick(can.map((c) => c.id), !all)} aria-label={`${all ? 'Untick' : 'Tick'} every card of ${g.title}`}>{all ? 'Untick all' : 'Tick all'}</button>}
                </div>
                {!isShut && <div className="td-cards">{g.cards.map((c) => (
                  <Card key={c.id} c={c} side={side} facts={facts.get(c.id)} picked={picked.has(c.id)} moved={moved.has(c.id)} away={!!drag?.ids.includes(c.id)} shake={p.shaking.has(c.id)}
                    onBegin={begin} onPick={p.onPick} onAsk={p.ask} dragged={dragged} />
                ))}</div>}
              </div>
            );
          })}
          {!cards.length && (total
            ? <p className="td-none muted small">No card on this side matches the filter.</p>
            : <p className="td-none muted small">{side === 'after' ? 'Nothing is after go-live. Drag a card here to see what it does to the odds.' : 'Everything has moved after go-live.'}</p>)}
        </div>
      </section>
    );
  };

  const lead = drag && ix.cards.get(drag.ids[0]);
  return (
    <>
      <div className="td-filter">
        <span className="td-search"><Icon name="search" size={14} /><input className="input" type="search" placeholder="Find a requirement or a story" aria-label="Find a requirement or a story" value={q} onChange={(e) => setQ(e.target.value)} /></span>
        <Segmented<Prio> label="Priority" value={prio} onChange={setPrio} options={[{ value: 'all', label: 'All' }, { value: 'must', label: 'Must' }, { value: 'should', label: 'Should' }, { value: 'could', label: 'Could' }]} />
        <label className="check small"><input type="checkbox" checked={free} onChange={(e) => setFree(e.target.checked)} /> Only cards that can move on their own</label>
        <span className="spacer" />
        {picked.size > 0 && <><span className="small">{count(picked.size, 'card')} ticked</span><Button size="sm" onClick={() => p.ask(ix.desk.cards.filter((c) => picked.has(c.id) && sideOf(c) === 'before').map((c) => c.id), 'after')} disabled={![...picked].some((id) => !moved.has(id))}>Move them after go-live</Button><Button size="sm" variant="ghost" onClick={() => p.onPick([...picked], false)}>Untick</Button></>}
      </div>
      <div className={`td-board ${drag ? 'dragging' : ''} ${over}`} ref={board} data-testid="td-board">
        {pane('before')}
        <div className="td-line" ref={line} aria-hidden="true" data-testid="td-line"><span>Go-live by {longDay(p.date)}</span></div>
        {pane('after')}
      </div>
      {drag && lead && createPortal(
        <div className={`td-ghost ${over} ${drag.ids.length > 1 ? 'many' : ''}`} ref={ghost} style={{ width: drag.w, minHeight: drag.h }} aria-hidden="true">
          <Face c={lead} facts={facts.get(lead.id)} side={drag.from} />
          {drag.ids.length > 1 && <span className="td-ghost-n">{drag.ids.length}</span>}
          {over === 'held' && <span className="td-ghost-why"><Icon name="lock" size={12} /> {lead.fixed ? 'Held after go-live' : 'Held in place'}</span>}
        </div>, document.body)}
    </>
  );
}

function Face({ c, facts, side }: { c: DeskCard; facts?: CardFacts; side: Side }) {
  const shared = c.stories.length - (facts?.ownStories ?? 0);
  return (
    <>
      <span className="td-card-top"><span className="id">{c.id}</span>{c.priority && <span className={`td-prio ${c.priority}`}>{PRIORITY_WORD[c.priority]}</span>}</span>
      <span className="td-card-title">{c.title}</span>
      {c.fixed ? <span className="td-card-foot"><Icon name="lock" size={12} /><span>{c.fixed.why}</span></span> : (
        <span className="td-card-foot tnum">
          <span title={`${count(facts?.ownPoints ?? 0, 'point')} cross with this card as things stand`}><b>{facts?.ownPoints ?? 0}</b> pts</span>
          <span title={shared > 0 ? `${count(c.stories.length, 'story', 'stories')}, ${shared} of them also needed by requirements still before go-live` : count(c.stories.length, 'story', 'stories')}>{count(c.stories.length, 'story', 'stories')}{shared > 0 && side === 'before' ? `, ${shared} shared` : ''}</span>
          <span>{count(c.tests.length, 'test')}</span>
          {c.aside && <span>{c.aside === 'assumption' ? 'Assumption' : 'Another party'}</span>}
          {!!facts?.holds && <span className="held" title="Work before go-live depends on it, so it does not move on its own"><Icon name="lock" size={12} /> Held</span>}
        </span>
      )}
    </>
  );
}

interface CardProps {
  c: DeskCard; side: Side; facts?: CardFacts; picked: boolean; moved: boolean; away: boolean; shake: boolean;
  onBegin(e: ReactPointer<HTMLElement>, c: DeskCard): void; onPick(ids: string[], on: boolean): void; onAsk(ids: string[], to: Side): void; dragged: { current: boolean };
}
const Card = memo(function Card({ c, side, facts, picked, moved, away, shake, onBegin, onPick, onAsk, dragged }: CardProps) {
  const { props, inLineage, isFocus } = useTraceTarget(c.id, { kind: 'requirement', title: c.title });
  const to: Side = side === 'before' ? 'after' : 'before';
  const label = to === 'after' ? `Move ${c.id} after go-live` : `Bring ${c.id} back before go-live`;
  const cls = ['td-card', c.priority ?? '', moved && 'moved', c.fixed && 'fixed', picked && 'picked', away && 'away', shake && 'shake', inLineage && 'in-lineage', isFocus && 'trace-focus'].filter(Boolean).join(' ');
  return (
    <div {...props} role="group" className={cls} data-card={c.id} data-side={side} aria-label={`${c.id}, ${c.title}`} aria-describedby="td-keys"
      onPointerDown={(e) => onBegin(e, c)}
      onClick={(e: MouseEvent<HTMLElement>) => {
        if (dragged.current) { dragged.current = false; return; }
        if ((e.ctrlKey || e.metaKey || e.shiftKey) && !c.fixed) { onPick([c.id], !picked); return; }
        props.onClick(e);
      }}
      onKeyDown={(e: KeyboardEvent<HTMLElement>) => {
        if (e.target === e.currentTarget && !e.altKey && !e.ctrlKey && !e.metaKey) {
          if (e.key === 'm' || e.key === 'M') { e.preventDefault(); onAsk([c.id], to); return; }
          if (e.key === ' ' && !c.fixed) { e.preventDefault(); onPick([c.id], !picked); return; }
        }
        props.onKeyDown(e);
      }}>
      <Face c={c} facts={facts} side={side} />
      {!c.fixed && (
        <span className="td-card-acts">
          <input type="checkbox" checked={picked} onChange={(e) => onPick([c.id], e.target.checked)} aria-label={`Tick ${c.id}, to move it with others`} />
          <button type="button" className="td-move" onClick={() => onAsk([c.id], to)} aria-label={label} title={label}><Icon name={to === 'after' ? 'arrowRight' : 'arrowLeft'} size={14} /></button>
        </span>
      )}
    </div>
  );
});

/** "REQ-1 and REQ-2" with the titles, for a panel. */
export function Names({ ix, ids, show = 6 }: { ix: DeskIndex; ids: string[]; show?: number }) {
  return (
    <ul className="td-names">
      {ids.slice(0, show).map((id) => <li key={id} data-trace-id={id}><span className="id">{id}</span> <span className="ellipsis">{ix.cards.get(id)?.title ?? ''}</span>{ix.cards.get(id)?.priority === 'must' && <span className="td-prio must">Must</span>}</li>)}
      {ids.length > show && <li className="muted">and {count(ids.length - show, 'more', 'more')}: {listIds(ids.slice(show), 8)}</li>}
    </ul>
  );
}
