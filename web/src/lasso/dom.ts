// What a loop can catch on whatever screen is open. Screens already mark their items: data-trace-id (rows, cards, tree
// rows), data-item (the question list), the drawn steps of a flow, data-flow-step (the step table) and data-block-id
// (document blocks). Nothing here changes a screen except the data-lasso mark that lights what was caught.
import { inLoop, meet, stepRef, type Box, type Pt, type Target } from '@shared/lasso.ts';
import { isItemId } from '../ask/ids.ts';

export const scroller = () => document.querySelector<HTMLElement>('.app > .work > .work-scroll');
const PICK = '[data-trace-id], [data-item], [data-flow-step], g.node, [data-block-id]';
export interface Seen extends Target { el: Element; text?: string; label?: string }

const squash = (s: string | null | undefined) => (s ?? '').replace(/\s+/g, ' ').trim();
const flowOf = (el: Element) => el.closest<HTMLElement>('[data-trace-id^="FLW-"]')?.dataset.traceId;

/** The key a loop knows this element by, or nothing when it is not an item. */
function keyOf(el: Element): string | undefined {
  const d = (el as HTMLElement).dataset;
  if (el.matches('g.node')) {
    const drawn = d.id ?? /-flowchart-(n_\w+)-\d+$/.exec(el.id)?.[1]; const flow = flowOf(el);
    return drawn && flow ? stepRef(flow, drawn) : undefined;
  }
  if (d.flowStep) { const flow = flowOf(el); return flow && stepRef(flow, d.flowStep); }
  const id = d.traceId ?? d.item ?? /:sec:(SEC-[\w-]+)$/.exec(d.blockId ?? '')?.[1];
  return id && isItemId(id) ? id : undefined;
}
const labelOf = (el: Element) => { const parts = [...el.querySelectorAll('.lbl tspan, .nodeLabel')].map((x) => squash(x.textContent)).filter(Boolean); return parts.length ? parts.join(' ') : squash(el.querySelector('[data-step-label]')?.textContent); };
const toBox = (r: DOMRect): Box => ({ left: r.left, top: r.top, right: r.right, bottom: r.bottom });

/** Every element a loop can catch, in page order. No positions yet: those are read when they are needed. */
export function find(): { el: Element; key: string; text?: string }[] {
  const root = scroller(); if (!root) return [];
  return [...root.querySelectorAll(PICK)].flatMap((el, i) => {
    const key = keyOf(el);
    if (key) return [{ el, key }];
    // words count only where the block holds no item and is not part of one
    if (!(el as HTMLElement).dataset.blockId || el.querySelector('[data-trace-id], [data-item]') || el.parentElement?.closest('[data-trace-id]')) return [];
    const text = squash(el.textContent);
    return text ? [{ el, key: `text:${i}`, text }] : [];
  });
}

/** The same, measured, for one loop. */
export function measure(): Seen[] {
  const all = find(); const index = new Map(all.map((x, i) => [x.el, i]));
  const root = scroller()!; const clips = new Map<Element, Box | null>();
  const clipOf = (el: Element): Box | null => {
    if (!clips.has(el)) { const o = getComputedStyle(el); clips.set(el, el === root || `${o.overflowX}${o.overflowY}` !== 'visiblevisible' ? toBox(el.getBoundingClientRect()) : null); }
    return clips.get(el)!;
  };
  return all.map(({ el, key, text }) => {
    const box = toBox(el.getBoundingClientRect()); let seen = box; const within: number[] = [];
    for (let p = el.parentElement; p; p = p.parentElement) {
      const at = index.get(p); if (at !== undefined) within.push(at);
      const clip = clipOf(p); if (clip) seen = meet(seen, clip);
      if (p === root) break;
    }
    return { key, box, seen, within, el, ...(text ? { text } : {}), row: el.matches('tr, li, [role="treeitem"], [role="row"]') };
  });
}

/** Is this point of an element on show, inside everything that scrolls or cuts it off? */
export function onShow(el: Element, x: number, y: number): boolean {
  const root = scroller();
  for (let p = el.parentElement; p; p = p.parentElement) {
    if (p === root || p.classList.contains('dv-view')) { const r = p.getBoundingClientRect(); if (x < r.left || x > r.right || y < r.top || y > r.bottom) return false; }
    if (p === root) break;
  }
  return true;
}

/** Looping the name of a lane takes every step in that lane. */
export function stepsOfLanes(targets: Seen[], loop: Pt[]): Set<string> {
  const out = new Set<string>();
  for (const lane of scroller()?.querySelectorAll('g.lane') ?? []) {
    const [whole, head] = lane.querySelectorAll('rect'); if (!head) continue;
    const h = head.getBoundingClientRect(), w = whole.getBoundingClientRect(), svg = (lane as SVGElement).ownerSVGElement;
    if (!inLoop({ x: (h.left + h.right) / 2, y: (h.top + h.bottom) / 2 }, loop)) continue;
    for (const t of targets) if (t.el.matches('g.node') && (t.el as SVGElement).ownerSVGElement === svg) { const x = (t.box.left + t.box.right) / 2; if (x >= w.left && x <= w.right) out.add(t.key); }
  }
  return out;
}
export const labelsFor = (targets: { el: Element; key: string }[], keys: string[]) => keys.flatMap((k) => { const l = targets.filter((t) => t.key === k).map((t) => labelOf(t.el)).find(Boolean); return l ? [l] : []; });

/** Which of the found elements belong to a selection. A passage is known by how it starts. */
export function belongs(all: ReturnType<typeof find>, sel: { ids: string[]; text?: string }) {
  const ids = new Set(sel.ids); const words = squash(sel.text);
  return all.filter((x) => (x.text ? words.length > 2 && (words.includes(x.text.slice(0, 60)) || x.text.startsWith(words.slice(0, 60).replace(/\.\.\.$/, ''))) : ids.has(x.key)) && x.el.getClientRects().length > 0);
}

const mark = (el: Element, v?: 'on' | 'dim') => { if (el.getAttribute('data-lasso') !== (v ?? null)) { if (v) el.setAttribute('data-lasso', v); else el.removeAttribute('data-lasso'); } };
/** Lights a selection and dims the rest. With none, or none of it drawn, every mark goes. */
export function light(all: ReturnType<typeof find>, on: Element[]) {
  const lit = new Set(on); const holds = new Set<Element>();
  for (const el of on) for (let p = el.parentElement; p; p = p.parentElement) holds.add(p);
  const keep = new Set(on.length ? all.map((x) => x.el) : []);
  for (const el of document.querySelectorAll('[data-lasso]')) if (!keep.has(el)) mark(el);
  for (const el of keep) mark(el, lit.has(el) ? 'on' : holds.has(el) || el.parentElement?.closest('[data-lasso="on"]') ? undefined : 'dim');
}

/** Where a selection was drawn, so that a link comes back to the same view. */
export function pathHere(key: string, ids: string[]): string {
  const [route, query = ''] = location.hash.replace(/^#/, '').split('?');
  const screen = route.slice(`/p/${encodeURIComponent(key)}/`.length).replace(/\/$/, '');
  const q = new URLSearchParams(query);
  q.delete('lasso'); q.delete('edit');
  const flow = ids.map((id) => /^(FLW-\d+)(?:\/|$)/.exec(id)?.[1]).find(Boolean);
  if (screen === 'design' && q.get('tab') === 'flows' && flow) q.set('flow', flow);
  // the backlog folds its tree: naming an item opens the branch it is on
  if (screen === 'backlog' && ids.length && !q.has('item')) q.set('item', ids[0]);
  return q.size ? `${screen}?${q}` : screen;
}
export const tabHere = () => scroller()?.querySelector('[role="tab"][aria-selected="true"]')?.id || undefined;
export const linkTo = (key: string, pin: { id: string; path: string }) => `${location.origin}${location.pathname}#/p/${encodeURIComponent(key)}/${pin.path}${pin.path.includes('?') ? '&' : '?'}lasso=${encodeURIComponent(pin.id)}`;
