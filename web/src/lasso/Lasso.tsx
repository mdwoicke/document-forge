// Lasso anything (shared/lasso.ts): hold L and drag a box (corner to corner, any direction), ask about just what is in it, and pin the answer there.
// This file is the gesture, the lit selection and the small markers of pinned loops. The panel is in Panel.tsx.
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type PointerEvent as RPointer } from 'react';
import { useLocation, useNavigate, useParams } from 'react-router-dom';
import { boundsOf, boxLoop, catchLoop, LASSO_LABEL, LASSO_MAX_IDS, LASSO_MAX_TEXT, selectionWords, type LassoPin, type Pt } from '@shared/lasso.ts';
import { MOCK } from '../api/client.ts';
import { short } from '../showme/logic.ts';
import { still } from '../showme/paint.ts';
import { clearSpotlight, useSpotlight } from '../showme/store.ts';
import { toast } from '../store/ui.ts';
import { lassoApi } from './api.ts';
import { belongs, find, labelsFor, light, measure, onShow, pathHere, scroller, stepsOfLanes, tabHere } from './dom.ts';
import { Panel } from './Panel.tsx';
import { closeLasso, openPin, openSelection, resetLasso, toggleLasso, useLasso } from './store.ts';
import '../styles/lasso.css';

export function Lasso() {
  const { key } = useParams();
  if (!key || MOCK) return null;
  return <Live key={key} projectKey={key} />;
}

export function LassoMark({ size = 16 }: { size?: number }) {
  return <svg width={size} height={size} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" aria-hidden="true"><rect x="2" y="2.5" width="12" height="9" rx="1.5" strokeDasharray="2.6 2" /><path d="M9.5 9.5l4.5 4.500M14 11.200V14h-2.800" /></svg>;
}

interface Spot { left: number; top: number }
interface Look { work?: DOMRect; first?: DOMRect; drawn: number; markers: ({ pin: LassoPin } & Spot)[]; tick: number }

function Live({ projectKey }: { projectKey: string }) {
  const nav = useNavigate(); const loc = useLocation();
  const { held, sticky, selection, view, pins, pin, reveal, at } = useLasso();
  const spotlit = useSpotlight((s) => s.active);
  const screen = loc.pathname.split('/').slice(3).join('/');
  const [loop, setLoop] = useState<Pt[]>();
  const [closing, setClosing] = useState<Pt[]>();
  const [empty, setEmpty] = useState<Pt>();
  const [look, setLook] = useState<Look>({ drawn: 0, markers: [], tick: 0 });
  const pts = useRef<Pt[]>([]);
  const last = useRef<Pt>({ x: 0, y: 0 });
  const armed = held || sticky || !!loop;

  useEffect(() => { resetLasso(true); return () => resetLasso(false); }, []);
  // other people pin too, so each screen starts with the pins as they are now
  const loadPins = useCallback(() => lassoApi.pins(projectKey).then((r) => { useLasso.setState({ pins: r.pins }); return r.pins; }), [projectKey]);
  useEffect(() => { void loadPins().catch(() => { /* the screen works without its markers */ }); }, [loadPins, screen]);
  // a menu belongs to the screen it was opened on; an answer or a pin stays up while the person looks elsewhere
  useEffect(() => { const s = useLasso.getState(); if (s.view === 'menu') closeLasso(); setLoop(undefined); }, [screen]);

  // ---------- a link to a pin ----------
  const wanted = new URLSearchParams(loc.search).get('lasso');
  useEffect(() => {
    if (!wanted) return;
    let live = true;
    void loadPins().then((all) => {
      if (!live) return;
      const hit = all.find((p) => p.id === wanted);
      if (hit) openPin(hit, { x: -1, y: -1 }, true); else toast('That pin is no longer on this project.', 'amber');
      const q = new URLSearchParams(location.hash.split('?')[1] ?? ''); q.delete('lasso');
      nav(`${loc.pathname}${q.size ? `?${q}` : ''}`, { replace: true });
    }, () => { if (live) toast('The pin could not be opened. Reload the page to try again.', 'red'); });
    return () => { live = false; };
  }, [wanted]);

  // ---------- keys ----------
  useEffect(() => {
    const off = () => useLasso.setState({ held: false });
    const up = (e: KeyboardEvent) => { if (e.key.toLowerCase() === 'l') off(); };
    // before the app's own Esc, which would also clear the trace or the highlight
    const esc = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || document.querySelector('[role="dialog"][aria-modal="true"]')) return;
      const s = useLasso.getState();
      if (pts.current.length) { pts.current = []; setLoop(undefined); } else if (s.view) {
        if ((document.activeElement as HTMLElement | null)?.closest('[data-ask-panel]')) return;
        closeLasso();
      } else if (s.sticky) useLasso.setState({ sticky: false }); else return;
      e.preventDefault(); e.stopPropagation();
    };
    window.addEventListener('keyup', up); window.addEventListener('blur', off); window.addEventListener('keydown', esc, true);
    return () => { window.removeEventListener('keyup', up); window.removeEventListener('blur', off); window.removeEventListener('keydown', esc, true); };
  }, []);

  // ---------- follow the page: light the selection, and keep the markers and the panel beside their items ----------
  useLayoutEffect(() => {
    const work = document.querySelector('.app > .work'); if (!work) return;
    let frame = 0, all = find(), stale = false;
    const mine = pins.filter((p) => p.path.split('?')[0] === screen);
    let brought = !reveal || !selection; const since = performance.now();
    const read = () => {
      const root = scroller(); if (!root) return;
      if (stale) { all = find(); stale = false; }
      const w = root.getBoundingClientRect();
      const on = selection ? belongs(all, selection) : [];
      light(all, spotlit ? [] : on.map((x) => x.el));
      if (selection && !brought) {
        const tab = selection.tab && performance.now() - since < 6000 ? document.getElementById(selection.tab) : null;
        if (tab && tab.getAttribute('aria-selected') !== 'true') tab.click();
        else if (on.length) { brought = true; useLasso.setState({ reveal: 0 }); on[0].el.scrollIntoView({ block: 'center', inline: 'nearest', behavior: still() ? 'auto' : 'smooth' }); }
      }
      const taken = new Map<Element, number>();
      const markers = mine.flatMap((p) => {
        const el = belongs(all, p)[0]?.el; if (!el) return [];
        const r = el.getBoundingClientRect(); const n = taken.get(el) ?? 0; taken.set(el, n + 1);
        const left = Math.max(w.left + 4, r.left - 26) + n * 30, top = el.matches('g') ? r.top - 10 : r.top + Math.min(6, r.height / 2 - 10);
        return top < w.top || top + 20 > w.bottom || left + 26 > w.right || (el.matches('g') && !onShow(el, r.left + 4, r.top + 4)) ? [] : [{ pin: p, left: Math.round(left), top: Math.round(top) }];
      });
      const first = on[0]?.el.getBoundingClientRect();
      setLook((s) => {
        const same = s.drawn === on.length && s.work && ['left', 'top', 'right', 'bottom'].every((k) => s.work![k as 'left'] === w[k as 'left']) && s.first?.top === first?.top && s.first?.left === first?.left
          && s.markers.length === markers.length && s.markers.every((m, i) => m.pin === markers[i].pin && m.left === markers[i].left && m.top === markers[i].top);
        return same ? s : { work: w, first, drawn: on.length, markers, tick: s.tick + 1 };
      });
    };
    const soon = () => { cancelAnimationFrame(frame); frame = requestAnimationFrame(read); };
    const redraw = new MutationObserver(() => { stale = true; soon(); });
    redraw.observe(work, { childList: true, subtree: true, attributes: true, attributeFilter: ['data-trace-id', 'hidden', 'open', 'transform'] });
    const size = new ResizeObserver(soon); size.observe(work); const s = scroller(); if (s) size.observe(s);
    document.addEventListener('scroll', soon, true); window.addEventListener('resize', soon);
    read();
    return () => { cancelAnimationFrame(frame); redraw.disconnect(); size.disconnect(); document.removeEventListener('scroll', soon, true); window.removeEventListener('resize', soon); };
  }, [selection, pins, screen, spotlit]);
  useEffect(() => () => light([], []), []);

  // ---------- the loop ----------
  const down = (e: RPointer<HTMLDivElement>) => {
    if (e.button !== 0) return;
    e.preventDefault(); e.currentTarget.setPointerCapture(e.pointerId);
    window.getSelection()?.removeAllRanges();
    closeLasso(); setEmpty(undefined);
    last.current = { x: e.clientX, y: e.clientY };
    pts.current = [last.current]; setLoop(pts.current);
  };
  const move = (e: RPointer<HTMLDivElement>) => {
    if (!pts.current.length) return;
    // a box from where the drag began to where the pointer is now: no outline to trace, and no way to draw it badly
    last.current = { x: e.clientX, y: e.clientY };
    pts.current = boxLoop(pts.current[0], last.current); setLoop(pts.current);
  };
  const up = () => {
    const drawn = pts.current; pts.current = []; setLoop(undefined);
    if (!drawn.length) return;
    const b = boundsOf(drawn);
    if (drawn.length < 4 || b.right - b.left < 8 || b.bottom - b.top < 8) return; // a click, or a line
    if (!still()) { setClosing(drawn); window.setTimeout(() => setClosing((c) => (c === drawn ? undefined : c)), 280); }
    const all = measure(); const got = catchLoop(all, drawn, Infinity); const lanes = stepsOfLanes(all, drawn);
    const keys = new Set([...got.keys, ...lanes]); const order = [...new Set(all.map((t) => t.key))].filter((k) => keys.has(k));
    const ids = order.filter((k) => !k.startsWith('text:'));
    const words = all.filter((t) => t.text && keys.has(t.key)).map((t) => t.text!).join(' ');
    const end = last.current;
    if (!ids.length && !words) { setEmpty(end); return; }
    clearSpotlight();
    const kept = ids.slice(0, LASSO_MAX_IDS);
    openSelection({ ids: kept, total: ids.length, ...(words ? { text: short(words, LASSO_MAX_TEXT) } : {}), labels: labelsFor(all, kept.filter((k) => k.includes('/'))), path: pathHere(projectKey, kept), tab: tabHere() }, { x: b.right, y: Math.max(b.top, Math.min(end.y, b.bottom)) });
  };
  useEffect(() => { if (!empty) return; const t = window.setTimeout(() => setEmpty(undefined), 2200); return () => window.clearTimeout(t); }, [empty]);

  const d = (p: Pt[]) => `M${p.map((q) => `${q.x.toFixed(1)} ${q.y.toFixed(1)}`).join('L')}Z`;
  const w = look.work;
  if (!w) return null;
  return (
    <>
      {armed && (
        <div className="lasso-pad" data-testid="lasso-pad" aria-hidden="true" style={{ left: w.left, top: w.top, width: w.width, height: w.height }} onPointerDown={down} onPointerMove={move} onPointerUp={up}
          onPointerCancel={() => { pts.current = []; setLoop(undefined); }} onWheel={(e) => scroller()?.scrollBy({ left: e.deltaX, top: e.deltaY })} />
      )}
      {(loop ?? closing) && <svg className={`lasso-line ${loop ? '' : 'cinch'}`} data-testid="lasso-line" aria-hidden="true"><path d={d((loop ?? closing)!)} /></svg>}
      {empty && <div className="lasso-empty" role="status" style={{ left: Math.min(empty.x + 10, window.innerWidth - 260), top: Math.min(empty.y + 10, window.innerHeight - 48) }}>Nothing here can be selected.</div>}

      <div className="lasso-dock" style={{ left: w.left + 12, bottom: window.innerHeight - w.bottom + 12 }}>
        <button type="button" className="lasso-toggle" data-testid="lasso-toggle" aria-pressed={sticky} aria-label="Lasso" onClick={toggleLasso}
          title="Drag a box around part of the screen and ask about just that. Or hold L and drag."><LassoMark /><span>{sticky ? 'Lasso is on. Drag a box, or press Esc' : 'Lasso'}</span></button>
        {pins.length > 0 && <button type="button" className="lasso-toggle" data-testid="lasso-pins" aria-expanded={view === 'list'} onClick={(e) => {
          if (view === 'list') { closeLasso(); return; }
          const r = e.currentTarget.getBoundingClientRect(); closeLasso(); useLasso.setState({ view: 'list', at: { x: r.left - 12, y: r.top - 420 } });
        }}>{pins.length === 1 ? '1 pin' : `${pins.length} pins`}</button>}
      </div>

      {look.markers.map(({ pin: p, left, top }) => (
        <button key={p.id} type="button" className="lasso-marker" data-testid="lasso-marker" data-on={pin?.id === p.id || undefined} style={{ left, top }}
          aria-label={`Pinned selection ${p.n}: ${p.action ? LASSO_LABEL[p.action] : 'selection'}, ${selectionWords(p.ids, p.text)}${p.forRole ? `, for ${p.forRole}` : ''}`}
          title={`${p.action ? LASSO_LABEL[p.action] : 'Pinned selection'}: ${selectionWords(p.ids, p.text)}${p.forRole ? `. For: ${p.forRole}` : ''}`}
          onClick={(e) => { const r = e.currentTarget.getBoundingClientRect(); openPin(p, { x: r.right, y: r.bottom + 4 }); }}><LassoMark size={11} />{p.n}</button>
      ))}
      {view && <Panel projectKey={projectKey} first={look.first} drawn={look.drawn} at={at} work={w} screen={screen} reload={loadPins} />}
    </>
  );
}
