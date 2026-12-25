// <DiagramViewer>: a frame around any drawing with fit, zoom, pan, full screen and a minimap.
// The drawing is laid out at its natural size in `.dv-stage`, which is moved and scaled by three CSS variables on
// `.dv-view` (--dv-x, --dv-y, --dv-scale). Ctrl and wheel (or a pinch) zooms. A plain wheel zooms too over a
// flow (a viewer with `steps`) and in full screen; over a figure in a document it scrolls the page.
// The maths is in viewer-logic.ts, the moving in mover.ts.
import {
  createContext, forwardRef, useContext, useEffect, useId, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState,
  type PointerEvent as RPointerEvent, type ReactNode,
} from 'react';
import { Button } from '../primitives.tsx';
import { useUi } from '../../store/ui.ts';
import { useTrace } from '../../store/trace.ts';
import { DRAG_PX, PANEL_MIN_WIDTH, STEP, fitsHeight, fitsWidth, keyAct, minimapScale, wheelFactor, wheelPx, wholeScale } from './viewer-logic.ts';
import { Mover, naturalSize, sameShown, type MapData, type Shown } from './mover.ts';
import '../../styles/viewer.css';

export interface ViewerHandle {
  /** back to the opening view */
  fit(): void;
  /** around the centre of the view */
  setScale(scale: number): void;
  /** pan so the element is inside the view, centred if it was outside; the scale stays */
  reveal(el: Element): void;
  scale(): number;
  isFull(): boolean;
}
export interface DiagramViewerProps {
  /** accessible name, e.g. "Eligibility file intake: flow diagram" */
  label: string;
  /** shown in the toolbar in full screen only */
  title?: ReactNode;
  /** the drawing and anything laid over it (a pin layer), laid out at natural size */
  children: ReactNode;
  /** changes when a new drawing lands: measured again, and fitted again unless the person has zoomed or panned */
  contentKey?: string | number;
  /** host controls, placed after the zoom group */
  toolbar?: ReactNode;
  /** between toolbar and view; top of the side panel in full screen */
  dock?: ReactNode;
  /** under the view; in the side panel, after the dock, in full screen */
  aside?: ReactNode;
  /** compact: for document figures and proposals. No minimap, smaller toolbar, lower height cap */
  variant?: 'full' | 'compact';
  /** the steps of the drawing, in order: turns on "Zoom to a step", a double click on a step, and going from step to step.
   *  `id` is the step's id in the drawing (data-id in lanes, part of the element's id in Mermaid) */
  steps?: { id: string; name: string }[];
  /** CSS selector inside children; the opening view keeps this element in sight */
  anchor?: string;
}

interface ViewerCtx { reveal(el: Element): void; full: boolean; /** show the side panel in full screen */ openPanel(): void }
const Ctx = createContext<ViewerCtx | null>(null);
/** For anything inside a viewer (children, toolbar, dock, aside): null outside a viewer. */
export function useViewer(): ViewerCtx | null { return useContext(Ctx); }

const INTERACTIVE = 'button, a, input, select, textarea, label, summary, [contenteditable="true"], .dv-minimap';
const FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), summary, [tabindex]:not([tabindex="-1"])';
const has = (n: ReactNode) => n !== undefined && n !== null && n !== false;
const onScreen = (el: Element) => el.getClientRects().length > 0;
/** Something is open above the viewer (a dialog, a drawer, the palette, the help list): it gets the keys first. A full
 *  screen viewer this one sits inside (a proposal in the side panel) is behind it, not above it. */
function covered(root: HTMLElement): boolean {
  const ui = useUi.getState();
  return ui.paletteOpen || ui.helpOpen || Array.from(document.querySelectorAll('[role="dialog"]')).some((d) => !d.contains(root) && onScreen(d));
}
interface Pt { x: number; y: number }
/** Long enough to tell a double click on a step from a click, which opens the trace. */
const DOUBLE_MS = 260;
/** A wheel that rested this long starts a new turn. */
const WHEEL_REST_MS = 300;
const isStep = (g: Element, id: string) => g.getAttribute('data-id') === id || g.id.includes(`-flowchart-${id}-`);

export const DiagramViewer = forwardRef<ViewerHandle, DiagramViewerProps>(function DiagramViewer({ label, title, children, contentKey, toolbar, dock, aside, variant = 'full', anchor, steps }, ref) {
  const compact = variant === 'compact';
  const hint = useId();
  const root = useRef<HTMLDivElement>(null);
  const view = useRef<HTMLDivElement>(null);
  const stage = useRef<HTMLDivElement>(null);
  const fullBtn = useRef<HTMLButtonElement>(null);
  const [mover] = useState(() => new Mover());
  const [shown, setShown] = useState<Shown>({ pct: '100%', words: '', partial: false, zoomed: false });
  const [map, setMap] = useState<MapData>();
  const [mapOn, setMapOn] = useState(true);
  const [full, setFull] = useState(false);
  // in full screen: the person's choice for the side panel, or undefined for the default
  const [panel, setPanel] = useState<boolean>();
  const [wide, setWide] = useState(true);
  const hold = useRef(0);
  const hasPanel = has(dock) || has(aside);
  const panelOpen = hasPanel && (panel ?? wide);
  // Fit and Whole stay away from a small figure that shows whole; once they have been useful they stay
  const [needFit, setNeedFit] = useState(!compact);
  if (!needFit && (shown.partial || shown.zoomed)) setNeedFit(true);

  mover.compact = compact; mover.full = full; mover.anchor = anchor;

  const toggleFull = () => {
    if (full) { setFull(false); return; }
    hold.current = root.current?.offsetHeight ?? 0;
    setWide(window.innerWidth >= PANEL_MIN_WIDTH); setPanel(undefined); setFull(true);
  };
  const toggleRef = useRef(toggleFull);
  toggleRef.current = toggleFull;

  // ---------- one step brought close ----------
  const [at, setAt] = useState<number>();
  const nodeOf = (i: number) => { const id = steps?.[i]?.id; return id === undefined ? undefined : Array.from(stage.current?.querySelectorAll('g.node') ?? []).find((g) => isStep(g, id)); };
  const goStep = (i: number) => { const el = nodeOf(i); if (el) { mover.toStep(el, at !== undefined); setAt(i); } };
  const leaveStep = () => {
    // the bar goes away with the button that was pressed: keep the keyboard on the drawing
    if (document.activeElement?.closest('.dv-steps')) view.current?.focus({ preventScroll: true });
    setAt(undefined); mover.back();
  };
  const by = (d: number) => { if (at === undefined) startStep(); else if (steps?.[at + d]) goStep(at + d); };
  /** the step nearest the middle of the view */
  const startStep = () => {
    const r = view.current!.getBoundingClientRect();
    let best = -1, gap = Infinity;
    steps?.forEach((_s, i) => {
      const b = nodeOf(i)?.getBoundingClientRect();
      const d = b ? Math.hypot(b.left + b.width / 2 - r.left - r.width / 2, b.top + b.height / 2 - r.top - r.height / 2) : Infinity;
      if (d < gap) { gap = d; best = i; }
    });
    if (best >= 0) goStep(best);
  };
  const stepRef = useRef({ on: false, hit: (_t: Element): number => -1, at, goStep, leaveStep, startStep, by });
  stepRef.current = { on: !!steps?.length, hit: (t) => { const g = t.closest('g.node'); return g && steps ? steps.findIndex((s) => isStep(g, s.id)) : -1; }, at, goStep, leaveStep, startStep, by };
  useEffect(() => { setAt(undefined); }, [contentKey]);
  // the step that is close has a teal edge; put on again after every render, as a new drawing comes without it
  useLayoutEffect(() => {
    stage.current?.querySelectorAll('g.dv-at').forEach((g) => g.classList.remove('dv-at'));
    if (at !== undefined) nodeOf(at)?.classList.add('dv-at');
  });

  useImperativeHandle(ref, () => ({
    fit: () => { setAt(undefined); mover.fit(); },
    setScale: (s) => mover.zoomTo(s, true),
    reveal: (el) => mover.reveal(el),
    scale: () => mover.target.s,
    isFull: () => mover.full,
  }), [mover]);
  const ctx = useMemo<ViewerCtx>(() => ({ reveal: (el) => mover.reveal(el), full, openPanel: () => setPanel(true) }), [mover, full]);

  // ---------- measuring: the view's room, the drawing's size, and a new drawing landing ----------
  useLayoutEffect(() => {
    const v = view.current!, st = stage.current!;
    mover.root = root.current; mover.view = v; mover.stage = st;
    mover.onShown = (s) => setShown((old) => (sameShown(old, s) ? old : s));
    let raf = 0;
    const read = () => { cancelAnimationFrame(raf); raf = requestAnimationFrame(() => setMap(mover.compact ? undefined : mover.readMap())); };
    const again = () => { naturalSize(st); mover.measure(); read(); };
    again();
    const ro = new ResizeObserver(() => { mover.measure(); read(); });
    ro.observe(v); ro.observe(st);
    const mo = new MutationObserver(again); // runs before the next paint, so a new drawing never flashes at a wrong size
    mo.observe(st, { childList: true, subtree: true });
    const onWin = () => mover.measure();
    window.addEventListener('resize', onWin);
    return () => { cancelAnimationFrame(raf); ro.disconnect(); mo.disconnect(); window.removeEventListener('resize', onWin); mover.stop(); };
  }, [mover]);
  useLayoutEffect(() => {
    if (stage.current) naturalSize(stage.current);
    mover.measure();
    if (!mover.compact) setMap(mover.readMap());
  }, [mover, contentKey]);
  useLayoutEffect(() => { mover.drawMapBox(); mover.readCorner(); });

  // ---------- pointer, wheel and keys on the view (native listeners: React's wheel listener cannot stop a zoom) ----------
  useEffect(() => {
    const v = view.current!;
    const at = (e: MouseEvent): Pt => { const r = v.getBoundingClientRect(); return { x: e.clientX - r.left, y: e.clientY - r.top }; };

    // Whose turn of the wheel this is. One that began on the page goes on scrolling the page when the drawing comes under
    // the pointer, and one that began on the drawing never runs on into the page.
    let owner: 'page' | 'view' = 'view', turned = -Infinity;
    const onAnyWheel = (e: WheelEvent) => {
      if (e.timeStamp - turned > WHEEL_REST_MS) owner = v.contains(e.target as Node) ? 'view' : 'page';
      else if (owner === 'view' && !v.contains(e.target as Node)) owner = 'page';
      turned = e.timeStamp;
    };
    /** a plain turn of the wheel over a flow, or in full screen */
    const wheelZoom = (e: WheelEvent, dy: number) => {
      const s = mover.target.s, floor = Math.min(s, wholeScale(mover.size, mover.content));
      if (!mover.full) {
        // all of the drawing shows already: turning further out scrolls the page, so nobody is stuck over a drawing
        if (dy > 0 && s <= floor + 0.001 && fresh) owner = 'page';
        if (owner === 'page') return;
      }
      e.preventDefault();
      const p = at(e), next = Math.max(floor, s * wheelFactor(e.deltaY, e.deltaMode));
      if (Math.abs(next - s) > 0.0005) mover.zoomTo(next, false, p.x, p.y);
    };
    let fresh = true, last = -Infinity;
    const onWheel = (e: WheelEvent) => {
      fresh = e.timeStamp - last > WHEEL_REST_MS; last = e.timeStamp;
      if (!mover.ready) return;
      if (e.ctrlKey || e.metaKey) {
        e.preventDefault();
        const p = at(e);
        mover.zoomTo(mover.target.s * wheelFactor(e.deltaY, e.deltaMode), false, p.x, p.y);
        return;
      }
      let dx = wheelPx(e.deltaX, e.deltaMode), dy = wheelPx(e.deltaY, e.deltaMode);
      if (e.shiftKey && !dx) { dx = dy; dy = 0; }
      if (mover.full && Math.abs(dx) > Math.abs(dy)) { e.preventDefault(); mover.panBy(-dx, 0); return; } // no page behind to scroll
      if (dy && Math.abs(dy) >= Math.abs(dx) && (mover.full || stepRef.current.on)) { wheelZoom(e, dy); return; }
      if (Math.abs(dx) > Math.abs(dy) && !fitsWidth(mover.content, mover.size, mover.target.s)) mover.panBy(-dx, 0);
    };

    const pts = new Map<number, Pt>();
    let from: { x: number; y: number; px: number; py: number } | undefined;
    let dragging = false, swallow = false, pressed = false;
    const origin = (p: Pt) => { from = { x: p.x, y: p.y, px: mover.target.x, py: mover.target.y }; };
    const onDown = (e: PointerEvent) => {
      pressed = true; swallow = false;
      const hit = (e.target as Element).closest(INTERACTIVE);
      if (e.button !== 0 || !mover.ready || (hit && v.contains(hit))) return;
      pts.set(e.pointerId, at(e));
      if (pts.size === 1) { dragging = false; origin(at(e)); }
    };
    const onMove = (e: PointerEvent) => {
      const was = pts.get(e.pointerId);
      if (!was || !from) return;
      const now = at(e);
      pts.set(e.pointerId, now);
      if (pts.size >= 2) {
        const other = [...pts].find(([id]) => id !== e.pointerId)![1];
        const gap = (a: Pt) => Math.max(1, Math.hypot(a.x - other.x, a.y - other.y));
        dragging = true;
        mover.zoomTo(mover.target.s * (gap(now) / gap(was)), false, (now.x + other.x) / 2, (now.y + other.y) / 2);
        mover.panBy((now.x - was.x) / 2, (now.y - was.y) / 2);
        return;
      }
      if (!dragging) {
        const dx = now.x - from.x, dy = now.y - from.y;
        if (Math.hypot(dx, dy) <= DRAG_PX) return;
        if (e.pointerType === 'touch' && !mover.full && Math.abs(dy) >= Math.abs(dx)) return; // a swipe up or down is the page's
        dragging = true;
        v.classList.add('dv-dragging');
        try { v.setPointerCapture(e.pointerId); } catch { /* the pointer is already gone */ }
      }
      mover.panTo(from.px + now.x - from.x, from.py + now.y - from.y);
    };
    const onUp = (e: PointerEvent) => {
      pressed = false;
      if (!pts.delete(e.pointerId)) return;
      const rest = [...pts.values()][0];
      if (rest) { origin(rest); return; } // one finger of two lifted: go on from here
      from = undefined;
      v.classList.remove('dv-dragging');
      // the click that ends a drag is not a click on the drawing
      if (dragging && e.type === 'pointerup') { swallow = true; window.setTimeout(() => { swallow = false; }, 50); }
      dragging = false;
    };
    let later = 0, passing = false;
    const onClick = (e: MouseEvent) => {
      if (swallow) { swallow = false; e.stopImmediatePropagation(); e.preventDefault(); return; }
      // A click on a step opens the flow's trace, which moves the page. Wait until it is clear that it is not the first
      // half of a double click, then let it through.
      const t = e.target as Element;
      if (passing || !e.detail || mover.full || !stepRef.current.on || stepRef.current.hit(t) < 0) return;
      e.stopImmediatePropagation();
      window.clearTimeout(later);
      if (e.detail > 1) return;
      later = window.setTimeout(() => {
        passing = true;
        try { t.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, detail: 1 })); } finally { passing = false; }
      }, DOUBLE_MS);
    };
    const onDouble = (e: MouseEvent) => {
      const st = stepRef.current, t = e.target as Element, inside = t.closest(INTERACTIVE);
      if (!st.on || !mover.ready || (inside && v.contains(inside))) return;
      const i = st.hit(t);
      if (i >= 0 && i !== st.at) st.goStep(i);
      else if (st.at !== undefined) st.leaveStep(); // the same step again, or the empty room around it
    };

    const onKey = (e: KeyboardEvent) => {
      if (e.target !== v) return; // a pin or a button inside the view keeps its own keys
      const act = keyAct(e, mover.size.h);
      if (!act) return;
      const st = stepRef.current;
      if ('do' in act && (act.do === 'step' || act.do === 'next' || act.do === 'prev')) {
        if (!st.on) return;
        e.stopPropagation(); e.preventDefault();
        if (act.do !== 'step') st.by(act.do === 'next' ? 1 : -1);
        else if (st.at === undefined) st.startStep(); else st.leaveStep();
        return;
      }
      e.stopPropagation();
      const tall = !fitsHeight(mover.content, mover.size, mover.target.s);
      if ('pan' in act) {
        const [dx, dy] = act.pan;
        // nothing to move that way: the key scrolls the page as usual
        if (!mover.full && !(dx ? !fitsWidth(mover.content, mover.size, mover.target.s) : tall)) return;
        e.preventDefault(); mover.panBy(dx, dy, true);
        return;
      }
      if ((act.do === 'top' || act.do === 'bottom') && !mover.full && !tall) return;
      e.preventDefault();
      if (act.do === 'in') mover.zoomTo(mover.target.s * STEP, true);
      else if (act.do === 'out') mover.zoomTo(mover.target.s / STEP, true);
      else if (act.do === 'fit') { setAt(undefined); mover.fit(); }
      else if (act.do === 'whole') { setAt(undefined); mover.whole(); }
      else if (act.do === 'full') { if (!e.repeat) toggleRef.current(); }
      else mover.edge(act.do === 'top');
    };
    // a pin reached by Tab is brought into sight; one that was pressed is under the pointer and must not move away from it
    const onFocus = (e: FocusEvent) => {
      const el = e.target as HTMLElement;
      if (pressed || el === v || !stage.current?.contains(el) || !mover.reveal(el) || mover.full) return;
      // the browser had scrolled the page to where the pin was before the drawing moved: bring the view back, then the pin
      v.scrollIntoView({ block: 'nearest' });
      window.setTimeout(() => { if (document.activeElement === el) el.scrollIntoView({ block: 'nearest' }); }, 200);
    };
    const onScroll = () => mover.fold();

    window.addEventListener('wheel', onAnyWheel, { passive: true, capture: true });
    v.addEventListener('wheel', onWheel, { passive: false });
    v.addEventListener('pointerdown', onDown);
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
    v.addEventListener('click', onClick, true);
    v.addEventListener('dblclick', onDouble);
    v.addEventListener('keydown', onKey);
    v.addEventListener('focusin', onFocus);
    v.addEventListener('scroll', onScroll);
    return () => {
      window.removeEventListener('wheel', onAnyWheel, true);
      v.removeEventListener('wheel', onWheel);
      v.removeEventListener('pointerdown', onDown);
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
      v.removeEventListener('click', onClick, true);
      v.removeEventListener('dblclick', onDouble);
      window.clearTimeout(later);
      v.removeEventListener('keydown', onKey);
      v.removeEventListener('focusin', onFocus);
      v.removeEventListener('scroll', onScroll);
    };
  }, [mover]);

  // ---------- full screen ----------
  const wasFull = useRef(false);
  useLayoutEffect(() => {
    if (full === wasFull.current) return;
    wasFull.current = full;
    const el = root.current!;
    // An ancestor with containment or a transform would hold a fixed layer inside itself (container-type does so in older
    // browsers): viewer.css lifts that, and only then, so the page behind keeps its layout everywhere else.
    el.removeAttribute('data-trapped');
    if (full) {
      const r = el.getBoundingClientRect();
      if (Math.abs(r.left) > 1 || Math.abs(r.top) > 1 || Math.abs(r.width - window.innerWidth) > 1 || Math.abs(r.height - window.innerHeight) > 1) el.setAttribute('data-trapped', '');
    }
    mover.measure();
    (full ? view.current : fullBtn.current)?.focus({ preventScroll: true });
  }, [full, mover]);
  useEffect(() => {
    if (!full) return;
    const el = root.current!;
    const onKey = (e: KeyboardEvent) => {
      if ((e.key !== 'Escape' && e.key !== 'Tab') || e.isComposing || covered(el)) return;
      if (e.key === 'Escape') {
        if (Array.from(el.querySelectorAll('[role="menu"], [role="listbox"]')).some(onScreen)) return; // an open menu of the toolbar closes first
        e.stopImmediatePropagation(); e.preventDefault(); setFull(false);
        return;
      }
      const f = Array.from(el.querySelectorAll<HTMLElement>(FOCUSABLE)).filter(onScreen);
      if (!f.length) return;
      const a = document.activeElement, first = f[0], last = f[f.length - 1];
      const to = !el.contains(a) ? view.current : e.shiftKey && a === first ? last : !e.shiftKey && a === last ? first : null;
      if (to) { e.preventDefault(); to.focus(); }
    };
    // The page behind is out of sight, so its single-key shortcuts (tab numbers, letters) must not run. This listener sits
    // on the document: React has handled the key by then, and the page's shortcuts listen on the window, after it.
    const onPlain = (e: KeyboardEvent) => { if (!e.ctrlKey && !e.metaKey && !e.altKey && !covered(el)) e.stopPropagation(); };
    const onDbl = (e: MouseEvent) => e.stopPropagation(); // a document figure opens its editor on a double click: not from here
    // "Trace" on an item in a pin's panel: the trace opens on the page, so leave full screen to show it
    const off = useTrace.subscribe((s, p) => { if (s.focusId && s.stripOpen && (s.focusId !== p.focusId || s.seed !== p.seed)) setFull(false); });
    window.addEventListener('keydown', onKey, true);
    document.addEventListener('keydown', onPlain);
    el.addEventListener('dblclick', onDbl);
    return () => { off(); window.removeEventListener('keydown', onKey, true); document.removeEventListener('keydown', onPlain); el.removeEventListener('dblclick', onDbl); };
  }, [full]);

  // ---------- minimap ----------
  const mapShown = !compact && shown.partial && !!map && map.nodes.length + map.lanes.length > 0;
  const k = map ? minimapScale(map) : 0;
  const fromMap = (e: RPointerEvent<HTMLDivElement>) => {
    const r = e.currentTarget.querySelector('svg')!.getBoundingClientRect();
    if (k) mover.centre((e.clientX - r.left) / k, (e.clientY - r.top) / k);
  };

  const small = { size: 'sm', variant: 'ghost' } as const;
  return (
    <Ctx.Provider value={ctx}>
      {/* keeps the page's height, so it is where it was when full screen ends */}
      {full && <div className="dv-hold" aria-hidden="true" style={{ height: hold.current }} />}
      <div ref={root} className={`dv${full ? ' dv-full' : ''}${compact ? ' dv-compact' : ''}${full && panelOpen ? ' dv-panel' : ''}`} data-testid="dv"
        {...(full ? { role: 'dialog', 'aria-modal': true, 'aria-label': label, 'data-no-trace': '' } : {})}>
        <div className="dv-toolbar" role="toolbar" aria-label="Diagram view" data-no-trace="">
          {full && has(title) && <div className="dv-title">{title}</div>}
          <div className="dv-zoom" role="group" aria-label="Zoom">
            <Button {...small} className="icon" aria-label="Zoom out" title="Zoom out (-)" onClick={() => mover.zoomTo(mover.target.s / STEP, true)}><Glyph d="M3.5 8h9" /></Button>
            <Button {...small} className="dv-pct" aria-live="polite" title="Show at 100%" onClick={() => mover.zoomTo(1, true)}>{shown.pct}<span className="sr-only"> zoom. Show at 100%</span></Button>
            <Button {...small} className="icon" aria-label="Zoom in" title="Zoom in (+)" onClick={() => mover.zoomTo(mover.target.s * STEP, true)}><Glyph d="M8 3.5v9M3.5 8h9" /></Button>
            {needFit && <Button {...small} title="Back to the opening view (0)" onClick={() => { setAt(undefined); mover.fit(); }}>Fit</Button>}
            {needFit && <Button {...small} title="Show the whole diagram (Shift 0)" onClick={() => { setAt(undefined); mover.whole(); }}>Whole</Button>}
            {!!steps?.length && <Button {...small} aria-pressed={at !== undefined} title="Bring one step close (Z), or double-click a step" onClick={() => (at === undefined ? startStep() : leaveStep())}>Zoom to a step</Button>}
          </div>
          {toolbar}
          <span className="dv-words" aria-live="polite">{shown.words}</span>
          {!compact && shown.partial && <Button {...small} onClick={() => setMapOn((m) => !m)}>{mapOn ? 'Hide map' : 'Show map'}</Button>}
          {full && hasPanel && <Button {...small} icon="panelRight" aria-expanded={panelOpen} onClick={() => setPanel(!panelOpen)}>{panelOpen ? 'Hide panel' : 'Show panel'}</Button>}
          <Button ref={fullBtn} {...small} icon={full ? 'minimize' : 'maximize'} iconOnly={compact && !full} aria-label={full ? 'Exit full screen' : 'Full screen'}
            title={full ? 'Leave full screen (Esc)' : 'Full screen (F, when the diagram has focus)'} onClick={toggleFull}>{full ? 'Exit full screen' : 'Full screen'}</Button>
        </div>
        {has(dock) && <div className="dv-dock">{dock}</div>}
        <div ref={view} className="dv-view" tabIndex={0} role="group" aria-label={label} aria-describedby={hint} {...(full ? { 'data-no-trace': '' } : {})}>
          <div ref={stage} className="dv-stage">{children}</div>
          {/* over the drawing, never beside it: showing or hiding it must not move anything that is about to be clicked */}
          <p id={hint} className="dv-hint">Drag to move. {steps?.length || full ? 'Scroll' : 'Ctrl and scroll'} to zoom. Arrow keys move, plus and minus zoom, 0 fits, F is full screen.{steps?.length ? ' Z or a double click brings a step close, N and P go to the next and previous step.' : ''}</p>
          {at !== undefined && steps?.[at] && (
            <div className="dv-steps" role="group" aria-label="Step by step" data-no-trace="">
              <Button {...small} icon="chevronLeft" iconOnly aria-label="Previous step" title="Previous step (P)" aria-disabled={at === 0} onClick={() => by(-1)}>Previous step</Button>
              <span className="dv-step-n" aria-live="polite">Step {at + 1} of {steps.length}<span className="sr-only">: {steps[at].name}</span></span>
              <Button {...small} icon="chevronRight" iconOnly aria-label="Next step" title="Next step (N)" aria-disabled={at === steps.length - 1} onClick={() => by(1)}>Next step</Button>
              <Button {...small} title="Back to where you were (Z)" onClick={leaveStep}>Zoom back out</Button>
            </div>
          )}
          {mapShown && mapOn && (
            <div className="dv-minimap" aria-hidden="true" data-no-trace=""
              onPointerDown={(e) => { if (e.button !== 0) return; e.currentTarget.setPointerCapture(e.pointerId); fromMap(e); }}
              onPointerMove={(e) => { if (e.currentTarget.hasPointerCapture(e.pointerId)) fromMap(e); }}>
              <svg width={map.w * k} height={map.h * k} viewBox={`0 0 ${map.w} ${map.h}`}>
                {map.lanes.map((b, i) => <rect key={`l${i}`} className="dv-mm-lane" x={b.x} y={b.y} width={b.w} height={b.h} />)}
                {map.nodes.map((b, i) => <rect key={`n${i}`} className="dv-mm-node" x={b.x} y={b.y} width={b.w} height={b.h} />)}
                <rect ref={(el) => { mover.mapBox = el; }} className="dv-mm-view" />
              </svg>
            </div>
          )}
        </div>
        {has(aside) && <div className="dv-aside">{aside}</div>}
      </div>
    </Ctx.Provider>
  );
});

/** Plus and minus, drawn like the other icons. */
function Glyph({ d }: { d: string }) {
  return <svg width={16} height={16} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth={1.5} strokeLinecap="round" aria-hidden="true" focusable="false"><path d={d} /></svg>;
}
