// Lights the items on whatever screen is open by setting `data-spot` on the elements that already carry an item id, so
// no screen has to know about it. A MutationObserver paints again when a screen loads, changes tab, filters or redraws.
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useSpotlight } from './store.ts';

/** Traced items, and the headings of drafted document sections (which carry their id in the block id). */
const TARGETS = '.work-scroll [data-trace-id], .work-scroll [data-block-id*=":sec:SEC-"]';
const idOf = (el: HTMLElement) => el.dataset.traceId ?? /:sec:(SEC-[\w-]+)$/.exec(el.dataset.blockId ?? '')?.[1] ?? '';
export const still = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
const mark = (el: HTMLElement, v: 'lit' | 'now' | 'dim' | undefined) => { if (el.dataset.spot !== v) { if (v) el.dataset.spot = v; else delete el.dataset.spot; } };

/** The first drawn element for an item. */
export const elementOf = (id: string) => [...document.querySelectorAll<HTMLElement>(TARGETS)].find((el) => idOf(el) === id && el.getClientRects().length > 0);
export function scrollToItem(id: string, smooth = true) { elementOf(id)?.scrollIntoView({ block: 'center', inline: 'nearest', behavior: smooth && !still() ? 'smooth' : 'auto' }); }

function pulse(el: HTMLElement, i: number) {
  const row = el.tagName === 'TR';
  const teal = getComputedStyle(document.documentElement).getPropertyValue('--teal').trim() || 'teal';
  const from = row ? { backgroundColor: `color-mix(in srgb, ${teal} 42%, transparent)` } : { boxShadow: `0 0 0 7px color-mix(in srgb, ${teal} 42%, transparent)` };
  el.animate([from, {}], { duration: 750, delay: Math.min(i, 14) * 55, easing: 'ease-out' });
}

export interface Seen { /** ids drawn now, in page order */ lit: string[]; /** the screen has finished drawing, so what is missing is really missing */ settled: boolean }

/** Paints while the spotlight is on. `where` is the address: a new one starts the wait for the screen again. */
export function usePaint(ids: string[], round: number, where: string): Seen {
  const [seen, setSeen] = useState<Seen>({ lit: [], settled: false });
  const again = useRef(() => {});
  const current = useSpotlight((s) => s.current);
  const settle = useCallback((settled: boolean, lit: string[]) => setSeen((s) => (s.settled === settled && s.lit.join() === lit.join() ? s : { lit, settled })), []);
  useLayoutEffect(() => {
    const work = document.querySelector('.app > .work');
    if (!work) return;
    const want = new Set(ids);
    const pulsed = new Set<HTMLElement>();
    const since = performance.now();
    let frame = 0, timer = 0, done = false;
    settle(false, []);
    const paint = () => {
      const { reveal, current: now } = useSpotlight.getState();
      const tab = reveal && document.getElementById(`${reveal[0]}-tab-${reveal[1]}`);
      if (tab) { useSpotlight.setState({ reveal: undefined }); if (tab.getAttribute('aria-selected') !== 'true') tab.click(); }
      const all = [...work.querySelectorAll<HTMLElement>(TARGETS)];
      const on = all.filter((el) => want.has(idOf(el)));
      const drawn = on.filter((el) => el.getClientRects().length > 0);
      // a card that holds a lit item must not dim it, and nothing inside a lit item is dimmed
      const holds = new Set<Element>();
      for (const el of on) for (let p = el.parentElement; p && p !== work; p = p.parentElement) holds.add(p);
      const lit = new Set(on);
      for (const el of all) mark(el, lit.has(el) ? (idOf(el) === now ? 'now' : 'lit') : !drawn.length || holds.has(el) || el.parentElement?.closest('[data-spot="lit"], [data-spot="now"]') ? undefined : 'dim');
      const fresh = drawn.filter((el) => !pulsed.has(el));
      // the brief pulse is for arriving, not for every later filter or redraw
      if (!done && !still()) fresh.forEach(pulse);
      fresh.forEach((el) => pulsed.add(el));
      const list = [...new Set(drawn.map(idOf))];
      settle(done, list);
      if (done) return;
      clearTimeout(timer);
      const spent = performance.now() - since;
      timer = window.setTimeout(() => { done = true; useSpotlight.setState({ reveal: undefined }); paint(); }, Math.max(0, list.length ? Math.min(350, 5000 - spent) : 3500 - spent));
    };
    const soon = () => { cancelAnimationFrame(frame); frame = requestAnimationFrame(paint); };
    again.current = soon;
    paint();
    const watch = new MutationObserver(soon);
    watch.observe(work, { subtree: true, childList: true, attributes: true, attributeFilter: ['data-trace-id', 'hidden'] });
    return () => {
      watch.disconnect(); cancelAnimationFrame(frame); clearTimeout(timer); again.current = () => {};
      for (const el of document.querySelectorAll<HTMLElement>('[data-spot]')) mark(el, undefined);
    };
  }, [ids, round, where, settle]);
  useEffect(() => again.current(), [current]);
  return seen;
}
