// Dragging tiles into order with pointer events, for a mouse, a pen or a finger. While a tile is held, the others change
// place through the CSS `order` property, so nothing on the page is rebuilt until it is let go. Tiles that change place,
// for whatever reason, glide there, unless the person asked for less motion.
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type PointerEvent as Press, type RefObject } from 'react';
import { dropAt, moveTo, type Box } from './tiles-logic.ts';

const still = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
const GLIDE = { duration: 180, easing: 'cubic-bezier(.2, .6, .2, 1)', id: 'glide' };
const START = 5, EDGE = 56;

interface Held { id: string; el: HTMLElement; pointer: number; x0: number; y0: number; x: number; y: number; grabX: number; grabY: number; moving: boolean; order: string[]; over?: string; frame: number }

/** `layout` is anything that changes when tiles change place or size. */
export function useDragOrder(grid: RefObject<HTMLElement>, ids: string[], layout: string, onDrop: (ids: string[], id: string) => void) {
  const [held, setHeld] = useState<{ id: string; order: string[] }>();
  const d = useRef<Held>();
  const latest = useRef({ ids, onDrop }); latest.current = { ids, onDrop };
  const stop = useRef<() => void>(() => {});

  const els = () => [...(grid.current?.querySelectorAll<HTMLElement>(':scope > [data-tile]') ?? [])];
  /** How far the held tile is from its slot, so that it stays under the pointer. */
  const away = (h: Held) => { const g = grid.current!.getBoundingClientRect(); return [h.x - g.left - h.grabX - h.el.offsetLeft, h.y - g.top - h.grabY - h.el.offsetTop]; };
  const follow = () => { const h = d.current; if (!h?.moving) return; const [x, y] = away(h); h.el.style.transform = `translate(${x}px, ${y}px)`; };

  const was = useRef(new Map<string, { x: number; y: number }>());
  const sign = `${layout}#${held?.order.join() ?? ''}`;
  const signed = useRef(sign);
  useLayoutEffect(() => {
    const changed = signed.current !== sign; signed.current = sign;
    const next = new Map<string, { x: number; y: number }>();
    for (const el of els()) {
      const id = el.dataset.tile!; const at = { x: el.offsetLeft, y: el.offsetTop }; const from = was.current.get(id);
      next.set(id, at);
      if (!changed || !from || id === d.current?.id || (from.x === at.x && from.y === at.y) || still()) continue;
      const now = new DOMMatrixReadOnly(getComputedStyle(el).transform); // part of the way through an earlier glide
      for (const a of el.getAnimations()) if (a.id === 'glide') a.cancel();
      el.animate([{ transform: `translate(${from.x - at.x + now.m41}px, ${from.y - at.y + now.m42}px)` }, { transform: 'none' }], GLIDE);
    }
    was.current = next;
    follow();
  });

  useEffect(() => () => stop.current(), []);

  const onPointerDown = useCallback((id: string) => (e: Press<HTMLElement>) => {
    const el = (e.currentTarget as HTMLElement).closest<HTMLElement>('[data-tile]');
    if (e.button !== 0 || d.current || !el || !grid.current) return;
    e.preventDefault(); // no text selection
    const r = el.getBoundingClientRect();
    const h: Held = { id, el, pointer: e.pointerId, x0: e.clientX, y0: e.clientY, x: e.clientX, y: e.clientY, grabX: e.clientX - r.left, grabY: e.clientY - r.top, moving: false, order: latest.current.ids, frame: 0 };
    d.current = h;
    for (const a of el.getAnimations()) if (a.id === 'glide') a.finish(); // caught on its way somewhere
    const scroller = el.closest('.work-scroll') ?? document.documentElement;

    const look = () => {
      const g = grid.current; if (!g) return;
      const at = g.getBoundingClientRect();
      const boxes: Box[] = els().map((t) => ({ id: t.dataset.tile!, left: t.offsetLeft, top: t.offsetTop, width: t.offsetWidth, height: t.offsetHeight })).sort((a, b) => h.order.indexOf(a.id) - h.order.indexOf(b.id));
      const over = dropAt(boxes, h.id, h.x - at.left, h.y - at.top);
      if (over === h.over) return; // still over the tile it just changed places with
      h.over = over;
      if (!over) return;
      h.order = moveTo(h.order, h.id, over === 'end' ? h.order.length : h.order.indexOf(over));
      setHeld({ id: h.id, order: h.order });
    };
    const tick = () => { // near the top or bottom edge the page scrolls along
      const s = scroller.getBoundingClientRect(); const top = Math.max(0, s.top), bottom = Math.min(window.innerHeight, s.bottom);
      const by = h.y < top + EDGE ? -10 : h.y > bottom - EDGE ? 10 : 0;
      if (by) { scroller.scrollBy(0, by); follow(); look(); }
      h.frame = requestAnimationFrame(tick);
    };
    const move = (ev: PointerEvent) => {
      if (ev.pointerId !== h.pointer) return;
      h.x = ev.clientX; h.y = ev.clientY;
      if (!h.moving) {
        if (Math.hypot(h.x - h.x0, h.y - h.y0) < START) return;
        h.moving = true; h.order = latest.current.ids; setHeld({ id: h.id, order: h.order }); h.frame = requestAnimationFrame(tick);
      }
      follow(); look();
    };
    const end = (keep: boolean) => {
      stop.current = () => {};
      window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up); window.removeEventListener('pointercancel', cancel); window.removeEventListener('keydown', key, true);
      cancelAnimationFrame(h.frame);
      const [x, y] = h.moving && grid.current ? away(h) : [0, 0];
      h.el.style.transform = '';
      d.current = undefined;
      if (!h.moving) return;
      if (keep && !still()) h.el.animate([{ transform: `translate(${x}px, ${y}px)` }, { transform: 'none' }], GLIDE);
      const before = latest.current.ids;
      // tiles pinned while this one was held go last; removed ones go away
      const order = [...h.order.filter((i) => before.includes(i)), ...before.filter((i) => !h.order.includes(i))];
      if (keep && order.join() !== before.join()) latest.current.onDrop(order, h.id);
      setHeld(undefined);
    };
    const up = (ev: PointerEvent) => { if (ev.pointerId === h.pointer) end(true); };
    const cancel = (ev: PointerEvent) => { if (ev.pointerId === h.pointer) end(false); };
    const key = (ev: KeyboardEvent) => { if (ev.key === 'Escape') { ev.preventDefault(); ev.stopImmediatePropagation(); end(false); } };
    window.addEventListener('pointermove', move); window.addEventListener('pointerup', up); window.addEventListener('pointercancel', cancel); window.addEventListener('keydown', key, true);
    stop.current = () => end(false);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  return { heldId: held?.id, place: (id: string) => (held ? { order: held.order.includes(id) ? held.order.indexOf(id) : held.order.length } : undefined), onPointerDown };
}
