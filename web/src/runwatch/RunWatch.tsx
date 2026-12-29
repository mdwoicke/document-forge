// Watch the run draft, the part outside the run card: marks the source sentences a run is reading and the ones its
// drafts cite, and washes the saved items in colour when the run ends. Mounted once in the shell's overlays.
// It writes only `data-watch`, and never moves, hides or scrolls anything that is really on the screen.
import { useEffect, useLayoutEffect, useMemo } from 'react';
import '../styles/runwatch.css';
import type { PreviewApplied } from '@shared/runpreview.ts';
import { useProject } from '../store/project.ts';
import { still } from '../showme/paint.ts';
import { marksOf, savedLine } from './logic.ts';
import { useRunWatch } from './store.ts';

/** How long after the run ends a saved row may still be drawn and get its wash. */
const LAND_MS = 4000;
const WASH_MS = 1100;

function clearMarks() { for (const el of document.querySelectorAll<HTMLElement>('[data-watch]')) delete el.dataset.watch; }

export function RunWatch() {
  const s = useRunWatch();
  const projectKey = useProject((p) => p.key);
  const { live, readingSentences, cited, pick, pinned, drafts, landRound, applied } = s;
  // eslint-disable-next-line react-hooks/exhaustive-deps -- marksOf reads only these fields
  const marks = useMemo(() => marksOf(s), [live, readingSentences, cited, pick, pinned, drafts]);

  // a run belongs to its project: leaving it, or closing the shell, ends the watch
  useEffect(() => { const st = useRunWatch.getState(); if (st.projectKey && st.projectKey !== projectKey) { st.leave(); useRunWatch.setState({ applied: undefined }); } }, [projectKey]);
  useEffect(() => () => { useRunWatch.getState().leave(); useRunWatch.setState({ applied: undefined }); clearMarks(); }, []);

  useLayoutEffect(() => {
    if (!marks.size) { clearMarks(); return; }
    const paint = () => {
      for (const el of document.querySelectorAll<HTMLElement>('.source-body [data-sid]')) {
        const m = marks.get(el.dataset.sid!);
        if (el.dataset.watch !== m) { if (m) el.dataset.watch = m; else delete el.dataset.watch; }
      }
    };
    paint();
    // the panel may load, or show another document, while the run works
    const panel = document.querySelector('.source');
    if (!panel) return;
    let frame = 0;
    const watch = new MutationObserver(() => { cancelAnimationFrame(frame); frame = requestAnimationFrame(paint); });
    watch.observe(panel, { subtree: true, childList: true });
    return () => { watch.disconnect(); cancelAnimationFrame(frame); };
  }, [marks]);

  useEffect(() => {
    const a = useRunWatch.getState().applied;
    if (landRound && a) return landing(a);
  }, [landRound]);

  return <div className="sr-only" role="status">{!live && applied ? savedLine(applied) : ''}</div>;
}

/** Washes the rows the run created or changed as the screen draws them, and their sentences once. Returns a stop. */
function landing(a: PreviewApplied): (() => void) | undefined {
  const scroller = document.querySelector<HTMLElement>('.work-scroll');
  if (still() || !scroller) return undefined;
  const teal = getComputedStyle(document.documentElement).getPropertyValue('--teal').trim() || 'teal';
  // no second keyframe: it ends on the element's own background, so a card does not turn see-through
  const wash = (el: HTMLElement, delay: number) => el.animate([{ backgroundColor: `color-mix(in srgb, ${teal} 24%, transparent)` }, {}], { duration: WASH_MS, delay, easing: 'ease-out' });

  const cited = new Set(a.sentenceIds);
  for (const el of document.querySelectorAll<HTMLElement>('.source-body [data-sid]')) if (cited.has(el.dataset.sid!)) wash(el, 0);

  const want = new Set([...a.created, ...a.updated]);
  if (!want.size) return undefined;
  const washed = new Map<string, { at: number; els: Set<HTMLElement> }>();
  const paint = () => {
    if (!scroller.isConnected) return stop(); // another screen is open now
    const box = scroller.getBoundingClientRect();
    const now = performance.now();
    let i = 0;
    for (const el of scroller.querySelectorAll<HTMLElement>('[data-trace-id]')) {
      const id = el.dataset.traceId!;
      if (!want.has(id)) continue;
      const before = washed.get(id);
      // once each; a row the reload draws again right away gets it on the new element
      if (before && (before.els.has(el) || now - before.at > 600)) continue;
      const r = el.getBoundingClientRect();
      if (!r.width || !r.height || r.bottom <= box.top || r.top >= box.bottom) continue;
      if (before) before.els.add(el); else washed.set(id, { at: now, els: new Set([el]) });
      wash(el, 45 * Math.min(i++, 24));
    }
  };
  let frame = 0;
  const watch = new MutationObserver(() => { cancelAnimationFrame(frame); frame = requestAnimationFrame(paint); });
  const timer = setTimeout(() => stop(), LAND_MS);
  const stop = () => { watch.disconnect(); cancelAnimationFrame(frame); clearTimeout(timer); };
  watch.observe(scroller, { subtree: true, childList: true });
  paint();
  return stop;
}
