// The spotlight's on-page parts, mounted once in the shell's overlays (Shell.tsx): the bar that says what is lit and
// steps through it, and the "Ask Forge about this" button that appears beside selected text.
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject } from 'react';
import { useLocation, useParams } from 'react-router-dom';
import { Icon } from '../components/Icon.tsx';
import { Button } from '../components/primitives.tsx';
import { useOpener } from '../ask/open.ts';
import { useAsk } from '../ask/store.ts';
import { useHop } from './go.ts';
import { notShown, placeAt, placesOf, short, showing } from './logic.ts';
import { elementOf, scrollToItem, usePaint } from './paint.ts';
import { askAboutWords, clearSpotlight, selectedWords, useSpotlight } from './store.ts';
import '../styles/showme.css';

export function Spotlight() {
  const { key } = useParams();
  const active = useSpotlight((s) => s.active);
  const projectKey = useSpotlight((s) => s.projectKey);
  const [news, setNews] = useState('');
  // the items belong to one project: opening another ends it
  useEffect(() => { if (active && key && key !== projectKey) clearSpotlight(); }, [active, key, projectKey]);
  useEffect(() => { if (!active) setNews(''); }, [active]);
  return (
    <>
      {active && key === projectKey && <Bar projectKey={projectKey!} say={setNews} />}
      <SelectionChip />
      <div className="sr-only" aria-live="polite" data-testid="spot-live">{news}</div>
    </>
  );
}

/** Along the top of the work area, clear of the chat when that reaches up here. */
function useBarSpot(bar: RefObject<HTMLElement>) {
  const [spot, setSpot] = useState<{ style: { left: number; top: number; maxWidth: number }; /** an open trace leaves little of the page: one line, or nothing at all */ room: 'full' | 'line' | 'none' }>();
  const tall = useRef(90);
  const open = useAsk((s) => s.open);
  const wide = useAsk((s) => s.wide);
  const { pathname } = useLocation();
  useLayoutEffect(() => {
    let frame = 0;
    const read = () => {
      const area = document.querySelector('.app > .work > .work-scroll')?.getBoundingClientRect();
      if (!area) return;
      const gap = window.innerWidth <= 640 ? 8 : 16;
      const top = area.top + 8, left = area.left + gap;
      const chat = document.querySelector('[data-ask-panel]')?.getBoundingClientRect();
      const full = area.right - gap;
      const right = chat && chat.top < top + (bar.current?.offsetHeight ?? 60) + 8 && chat.right > left ? Math.min(full, chat.left - 12) : full;
      if (bar.current?.dataset.room === 'full') tall.current = bar.current.offsetHeight;
      const room = area.height >= tall.current + 40 ? 'full' as const : area.height >= 58 ? 'line' as const : 'none' as const;
      const next = { style: { left, top, maxWidth: Math.min(900, (right - left >= 300 ? right : full) - left) }, room };
      setSpot((s) => (JSON.stringify(s) === JSON.stringify(next) ? s : next));
      document.documentElement.style.setProperty('--spot-h', `${bar.current?.offsetHeight ?? 52}px`);
    };
    const soon = () => { cancelAnimationFrame(frame); frame = requestAnimationFrame(read); };
    read();
    const sizes = new ResizeObserver(soon);
    for (const el of [document.querySelector('.app > .work'), document.querySelector('.app > .work > .work-scroll'), document.querySelector('[data-ask-panel]'), bar.current]) if (el) sizes.observe(el);
    window.addEventListener('resize', soon);
    const late = window.setTimeout(soon, 320); // the chat glides to its place
    return () => { cancelAnimationFrame(frame); clearTimeout(late); sizes.disconnect(); window.removeEventListener('resize', soon); };
  }, [bar, open, wide, pathname]);
  return spot;
}

function Bar({ projectKey, say }: { projectKey: string; say: (s: string) => void }) {
  const { ids, items, question = '', current, round } = useSpotlight();
  const { pathname, search } = useLocation();
  const { lit, settled } = usePaint(ids, round, pathname + search);
  const bar = useRef<HTMLDivElement>(null);
  const spot = useBarSpot(bar);
  const hop = useHop();
  const opener = useOpener(projectKey, []);
  const [list, setList] = useState(false);
  const places = useMemo(() => placesOf(items), [items]);
  const at = placeAt(places, projectKey, pathname, search);
  const others = places.filter((p) => p !== at);
  const missing = settled && at ? at.ids.filter((id) => !lit.includes(id)) : [];
  const line = showing(lit.length, ids.length, settled);
  const i = current ? lit.indexOf(current) : -1;

  useEffect(() => { const el = document.documentElement; el.dataset.spotlight = 'on'; return () => { delete el.dataset.spotlight; el.style.removeProperty('--spot-h'); }; }, []);
  useEffect(() => { setList(false); }, [round, pathname, search]);
  // once per arrival: say what is lit and bring the first one into view
  const told = useRef('');
  useEffect(() => {
    const now = `${round} ${pathname}${search}`;
    if (!settled || told.current === now) return;
    told.current = now;
    say(`${line}.${missing.length ? ` ${notShown(missing.length)}.` : ''} Press Escape to clear the highlight.`);
    if (lit.length) { useSpotlight.setState({ current: lit[0] }); scrollToItem(lit[0]); }
  }, [settled, round, pathname, search]); // eslint-disable-line react-hooks/exhaustive-deps

  const step = (d: 1 | -1) => {
    const id = lit[i < 0 ? (d > 0 ? 0 : lit.length - 1) : (i + d + lit.length) % lit.length];
    if (!id) return;
    useSpotlight.setState({ current: id }); scrollToItem(id);
    say(`${id}, ${lit.indexOf(id) + 1} of ${lit.length}${titleOf(id) ? `. ${titleOf(id)}` : ''}`);
  };
  const titleOf = (id: string) => items.find((x) => x.id === id)?.title;
  const clear = () => { const el = current ? elementOf(current) : undefined; clearSpotlight(); el?.focus({ preventScroll: true }); };

  return (
    <div ref={bar} className="spot-bar" role="region" aria-label="Items from your answer" data-testid="spot-bar" data-room={spot?.room ?? 'none'} style={spot?.style}>
      <div className="spot-row">
        <Icon name="target" size={16} />
        <div className="spot-words">
          <p className="spot-line" data-testid="spot-line">{line}</p>
          {question && <p className="spot-q" title={question}>{short(question, 90)}</p>}
        </div>
        {lit.length > 0 && (
          <div className="spot-steps">
            <Button size="sm" variant="ghost" icon="chevronLeft" iconOnly aria-label="Previous item" onClick={() => step(-1)} />
            <span className="num" data-testid="spot-at">{i < 0 ? lit.length : `${i + 1} of ${lit.length}`}</span>
            <Button size="sm" variant="ghost" icon="chevronRight" iconOnly aria-label="Next item" onClick={() => step(1)} />
          </div>
        )}
        <Button size="sm" kbd="Esc" onClick={clear} aria-label="Clear the highlight">Clear</Button>
      </div>
      {(others.length > 0 || missing.length > 0) && (
        <div className="spot-row more">
          {others.length > 0 && <><span className="muted">{at ? 'Also on' : 'Go to'}</span>
            <ul className="spot-places" aria-label="Other screens that hold items from your answer">{others.map((p) => <li key={p.id}><button type="button" className="spot-place" onClick={() => hop(p)}>{p.label} <span className="num">{p.ids.length}</span></button></li>)}</ul></>}
          {missing.length > 0 && <button type="button" className="spot-missing" aria-expanded={list} onClick={() => setList(!list)}>{notShown(missing.length)}<Icon name={list ? 'chevronDown' : 'chevronRight'} size={12} /></button>}
        </div>
      )}
      {list && missing.length > 0 && (
        <div className="spot-list">
          <p className="muted">A filter, a closed group or another view may be hiding {missing.length === 1 ? 'it' : 'them'}. Open {missing.length === 1 ? 'it' : 'one'} from here instead.</p>
          <ul>{missing.map((id) => { const x = items.find((y) => y.id === id)!; return <li key={id}><button type="button" onClick={() => opener.item(id, { kind: x.kind, title: x.title })}><span className="id">{id}</span><span className="ellipsis">{x.title ?? 'Open this item'}</span></button></li>; })}</ul>
        </div>
      )}
    </div>
  );
}

/** Beside selected text in the work area or the source panel. It waits for the selection to be finished. */
function SelectionChip() {
  const { key } = useParams();
  const [at, setAt] = useState<{ left: number; top: number }>();
  useEffect(() => {
    if (!key) return;
    let timer = 0, down = false;
    const read = () => {
      const s = selectedWords();
      if (!s || document.querySelector('[role="dialog"][aria-modal="true"]')) { setAt(undefined); return; }
      const lines = [...s.range.getClientRects()].filter((r) => r.width > 1);
      const last = lines[lines.length - 1], first = lines[0];
      const box = (s.range.startContainer.parentElement?.closest('.work-scroll, .source-body') ?? document.body).getBoundingClientRect();
      // scrolled out of its own box: nothing to stand beside
      if (!last || last.bottom < box.top || first.top > box.bottom) { setAt(undefined); return; }
      const W = 190, H = 32;
      const below = last.bottom + 8 + H <= Math.min(box.bottom, window.innerHeight);
      setAt({ left: Math.max(8, Math.min(last.right - W / 2, window.innerWidth - W - 8)), top: below ? last.bottom + 8 : Math.max(8, first.top - H - 8) });
    };
    const soon = (ms: number) => { clearTimeout(timer); timer = window.setTimeout(read, ms); };
    const changed = () => { if (!selectedWords()) { clearTimeout(timer); setAt(undefined); } else if (!down) soon(250); };
    const press = () => { down = true; };
    const lift = () => { down = false; soon(10); };
    const moved = () => { if (selectedWords()) soon(0); };
    document.addEventListener('selectionchange', changed);
    document.addEventListener('pointerdown', press, true);
    document.addEventListener('pointerup', lift, true);
    document.addEventListener('pointercancel', lift, true);
    document.addEventListener('scroll', moved, true);
    window.addEventListener('resize', moved);
    return () => {
      clearTimeout(timer); document.removeEventListener('selectionchange', changed); document.removeEventListener('pointerdown', press, true); document.removeEventListener('pointerup', lift, true);
      document.removeEventListener('pointercancel', lift, true); document.removeEventListener('scroll', moved, true); window.removeEventListener('resize', moved);
    };
  }, [key]);
  if (!at) return null;
  const ask = () => { const s = selectedWords(); setAt(undefined); if (s && askAboutWords(s.text)) window.getSelection()?.removeAllRanges(); };
  return (
    <button type="button" className="spot-ask" style={at} data-testid="ask-selection" onMouseDown={(e) => e.preventDefault()} onClick={ask}>
      <Icon name="question" size={14} />Ask Forge about this<kbd className="kbd">Q</kbd>
    </button>
  );
}
