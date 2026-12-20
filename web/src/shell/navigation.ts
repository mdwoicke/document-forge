// Wires the pure history in lib/navHistory.ts to the router: <NavTracker> (mounted once, inside the
// HashRouter) records every location change, remembers how far the work area was scrolled, and puts the
// scroll back when the person returns. useBack() gives the top bar, the keyboard layer and the command
// palette the same "Back to <page>" target and the action that goes there.
import { useCallback, useEffect, useLayoutEffect, useMemo } from 'react';
import { useLocation, useNavigate, useNavigationType, type NavigateFunction } from 'react-router-dom';
import { create } from 'zustand';
import { api } from '../api/client.ts';
import { settingsSections } from '../screens/registry.ts';
import { EMPTY_NAV, backTarget, pathOf, record, withScroll, withTrace, type BackTarget, type NavState, type NavTrace } from '../lib/navHistory.ts';
import { useTrace, type TraceSeed } from '../store/trace.ts';

/** sessionStorage key of the trace panel's size, and the event that tells the panel to read it again */
export const TRACE_SIZE_KEY = 'forge.traceSize';
export const TRACE_SIZE_EVENT = 'forge:trace-size';

/**
 * Called by the trace panel just before one of its cards takes the person to another page: the entry being
 * left remembers the diagram, so Back reopens the same trace at the same size.
 */
export function rememberTrace(trace: NavTrace) { useNavHistory.setState({ nav: withTrace(useNavHistory.getState().nav, trace) }); }

function reopenTrace(t: NavTrace) {
  if (t.size) { try { sessionStorage.setItem(TRACE_SIZE_KEY, JSON.stringify(t.size)); } catch { /* private mode */ } window.dispatchEvent(new Event(TRACE_SIZE_EVENT)); }
  void useTrace.getState().select(t.id, t.seed as TraceSeed | undefined, { open: true });
}

const STORE_KEY = 'forge.nav';
const load = (): NavState => {
  try { const v = JSON.parse(sessionStorage.getItem(STORE_KEY) ?? 'null') as NavState | null; return v && Array.isArray(v.entries) && typeof v.pos === 'number' ? v : EMPTY_NAV; } catch { return EMPTY_NAV; }
};

interface NavStore { nav: NavState; docs?: Record<string, string> }
export const useNavHistory = create<NavStore>(() => ({ nav: load() }));
useNavHistory.subscribe((s, prev) => { if (s.nav !== prev.nav) try { sessionStorage.setItem(STORE_KEY, JSON.stringify(s.nav)); } catch { /* private mode */ } });

const SETTINGS = Object.fromEntries(settingsSections.map((s) => [s.id, s.label]));
let docsAsked = false;
function wantDocTitles() {
  if (docsAsked) return;
  docsAsked = true;
  api.documents.types().then((ts) => useNavHistory.setState({ docs: Object.fromEntries(ts.map((t) => [t.type, t.title])) })).catch(() => { docsAsked = false; });
}

const scroller = () => document.querySelector<HTMLElement>('.work-scroll');
let restoreToken = 0;
/** a scroll position waiting to be written; written at once when the location changes */
let pendingScroll: (() => void) | undefined;
/** the browser's history length at the last change: it grows only when an entry is added */
let lastLength = window.history.length;

/**
 * Put the work area back where it was. The screen and its data arrive over several frames and the page
 * grows as they do (and the browser's scroll anchoring would follow it), so the position is held until
 * the page has stopped changing height for a moment, or the person scrolls, clicks or types.
 */
function restoreScroll(top: number) {
  const token = ++restoreToken;
  const until = performance.now() + 5000;
  const evs = ['wheel', 'pointerdown', 'keydown', 'touchstart'] as const;
  const off = () => { for (const ev of evs) window.removeEventListener(ev, stop, true); };
  const stop = () => { restoreToken++; off(); };
  for (const ev of evs) window.addEventListener(ev, stop, true);
  let lastHeight = -1;
  let steady = 0;
  const step = () => {
    if (token !== restoreToken) return;
    const el = scroller();
    if (el) {
      if (el.scrollHeight - el.clientHeight >= top - 2 && Math.abs(el.scrollTop - top) > 2) el.scrollTop = top;
      steady = el.scrollHeight === lastHeight && Math.abs(el.scrollTop - top) <= 2 ? steady + 1 : 0;
      lastHeight = el.scrollHeight;
      if (steady >= 30) { off(); return; }
    }
    if (performance.now() > until) { off(); return; }
    requestAnimationFrame(step);
  };
  requestAnimationFrame(step);
}

/** Records the history. Render once, inside the router and outside <Routes>. */
export function NavTracker() {
  const loc = useLocation();
  const kind = useNavigationType();
  const navigate = useNavigate();
  const url = loc.pathname + loc.search;

  // a layout effect, so the pointer moves before the new screen's own effects scroll anything
  useLayoutEffect(() => {
    pendingScroll?.();
    const before = useNavHistory.getState().nav;
    const len = window.history.length;
    const added = len > lastLength;
    lastLength = len;
    const next = record(before, kind, loc.key, url, added);
    if (next === before) return;
    restoreToken++;
    useNavHistory.setState({ nav: next });
    const cur = next.entries[next.pos];
    // a step back or forward to an entry already in the list (the list itself is unchanged)
    if (kind === 'POP' && next.entries === before.entries && cur.scroll) restoreScroll(cur.scroll);
    // a step back to a page the person left by clicking a card in its trace diagram: reopen that diagram
    if (kind === 'POP' && next.entries === before.entries && next.pos < before.pos && cur.trace) {
      const t = cur.trace;
      useNavHistory.setState({ nav: withTrace(next, undefined) });
      // after the destination screen's own effects, which may select the item it shows
      window.setTimeout(() => reopenTrace(t), 0);
    }
  }, [loc.key, url, kind]);

  // remember the scroll of the work area, settled, on the entry it belongs to
  useEffect(() => {
    let t = 0;
    const onScroll = (e: Event) => {
      const el = e.target as HTMLElement;
      if (!(el instanceof HTMLElement) || !el.classList.contains('work-scroll')) return;
      clearTimeout(t);
      const top = el.scrollTop;
      const { pos, entries } = useNavHistory.getState().nav;
      const path = entries[pos] && pathOf(entries[pos].url);
      pendingScroll = () => {
        clearTimeout(t); pendingScroll = undefined;
        const n = useNavHistory.getState().nav;
        if (n.pos === pos && n.entries[pos] && pathOf(n.entries[pos].url) === path) useNavHistory.setState({ nav: withScroll(n, Math.round(top)) });
      };
      t = window.setTimeout(() => pendingScroll?.(), 120);
    };
    document.addEventListener('scroll', onScroll, true);
    return () => { clearTimeout(t); pendingScroll = undefined; document.removeEventListener('scroll', onScroll, true); };
  }, []);

  // plain #/ links in screens go through the router, so they get a key like every other step
  useEffect(() => {
    const onClick = (e: MouseEvent) => {
      if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
      const a = (e.target as Element | null)?.closest?.('a[href^="#/"]') as HTMLAnchorElement | null;
      if (!a || (a.target && a.target !== '_self') || a.hasAttribute('download')) return;
      e.preventDefault();
      navigate(a.getAttribute('href')!.slice(1));
    };
    document.addEventListener('click', onClick);
    return () => document.removeEventListener('click', onClick);
  }, [navigate]);
  return null;
}

/** Go to the back target: the browser's own Back by the right number of steps, so nothing is added. */
export function goBack(t: BackTarget | undefined, navigate: NavigateFunction) {
  if (!t) return;
  if (t.steps) navigate(-t.steps);
  // no earlier page in this session: Projects takes this page's place, so it offers no way back to it
  else if (t.to) navigate(t.to, { replace: true });
}

const currentTarget = (s: NavStore) => backTarget(s.nav, { docs: s.docs, settings: SETTINGS });

/** Go back from wherever the person is now (keyboard layer and palette), without subscribing to the history. */
export function runBack(navigate: NavigateFunction) { goBack(currentTarget(useNavHistory.getState()), navigate); }

/** The "Back to <page>" target for the current page, and the action that goes there. */
export function useBack(): { target?: BackTarget; label?: string; run: () => void } {
  // select a string, so a remembered scroll position does not re-render the top bar
  const sig = useNavHistory((s) => { const t = currentTarget(s); return t ? JSON.stringify(t) : ''; });
  const needsDocs = useNavHistory((s) => !s.docs && s.nav.entries.some((e) => /^\/p\/[^/]+\/documents(\/|\?doc=)/.test(e.url)));
  const navigate = useNavigate();
  useEffect(() => { if (needsDocs) wantDocTitles(); }, [needsDocs]);
  const target = useMemo(() => (sig ? JSON.parse(sig) as BackTarget : undefined), [sig]);
  const run = useCallback(() => runBack(navigate), [navigate]);
  return { target, label: target ? `Back to ${target.name}` : undefined, run };
}
