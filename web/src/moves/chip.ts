// The page side of connected screen moves: reads the item under a click, and draws the one chip there can be.
// It only ever reads the screens. The chip is a plain element on the body that cannot be clicked, holds no text (its
// words come from moves.css) and always goes away: a timer removes it even when no frame is drawn.
import { usePresenter } from '../present/store.ts';
import { still } from '../showme/paint.ts';
import { useSpotlight } from '../showme/store.ts';
import {
  CANCEL_MS, KILL, NEW_CHIP, RING_MS, between, cancel, chipBox, isFresh, isMovable, isSeen, itemOfRoute, progress, sameScreen, shouldStart, step, titleFrom,
  type Box, type Chip,
} from './logic.ts';

interface Candidate { id: string; box: Box; title: string; at: number }
interface Live { el: HTMLElement; id: string; path: string; t0: number; from: Box; to: Box; chip: Chip; dest?: HTMLElement; /** what cuts the destination off: the work area, and a scrolling table inside it */ clips: Element[]; opacity: number; landed: boolean; frame: number; timers: number[] }

// Kept outside React: the shells of the app each mount their own <Moves />, and a move can cross from one to another.
let candidate: Candidate | undefined;
let live: Live | undefined;
let lastPath = '';

const boxOf = (el: Element): Box => { const r = el.getBoundingClientRect(); return { left: r.left, top: r.top, width: r.width, height: r.height }; };

// ---------- the click ----------

const HOLDERS = ['data-move-id', 'data-trace-id', 'data-item'];
const NOT_WORDS = 'script, style, textarea, select, .sr-only, [aria-hidden="true"]';
/** The first words drawn in an element. It stops early, so a long row costs no more than a short one. */
function wordsOf(el: Element): string {
  const walk = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  let out = '';
  for (let n = 0; n < 60 && out.length < 140 && walk.nextNode(); n++) {
    const t = walk.currentNode as Text;
    if (t.data.trim() && !t.parentElement?.closest(NOT_WORDS)) out += ` ${t.data}`;
  }
  return out;
}
/** The words under the pointer may name a person, and presenter mode cannot cover the chip's words: it then shows the id alone. */
const titleOf = (el: Element | null | undefined, id: string) => (!el || usePresenter.getState().on ? ''
  : (el.getAttribute('data-move-title') ?? titleFrom(el.getAttribute('aria-label') ?? wordsOf(el), id)));

function read(target: Element): Candidate | undefined {
  const at = performance.now();
  const link = target.closest('a[href]');
  if (link && (link.hasAttribute('download') || !['', '_self'].includes(link.getAttribute('target') ?? ''))) return undefined;
  const named = itemOfRoute(link?.getAttribute('href'));
  if (link && named) {
    if (!isMovable(named)) return undefined;
    const id = CSS.escape(named);
    return { id: named, box: boxOf(link), title: titleOf(link.hasAttribute('data-move-title') ? link : link.closest(HOLDERS.map((a) => `[${a}="${id}"]`).join()), named), at };
  }
  // a link that names no item goes somewhere of its own: the row it sits in is not what was clicked
  if (link && !HOLDERS.some((a) => link.hasAttribute(a))) return undefined;
  for (const attr of HOLDERS) {
    const el = target.closest(`[${attr}]`);
    if (!el) continue;
    const id = el.getAttribute(attr)!;
    return isMovable(id) ? { id, box: boxOf(el), title: titleOf(el, id), at } : undefined;
  }
  return undefined;
}

/** Every click and every key press replaces the last one, so a chip never flies for a click that was not on an item. */
export function onClick(e: MouseEvent) {
  candidate = undefined;
  if (e.button !== 0 || e.ctrlKey || e.metaKey || e.shiftKey || e.altKey || !(e.target instanceof Element)) return;
  try { candidate = read(e.target); } catch { /* the click matters, the chip does not */ }
}
export function onKeyDown(e: KeyboardEvent) {
  cancelMove();
  candidate = undefined;
  if (e.key !== 'Enter' || e.ctrlKey || e.metaKey || e.shiftKey || e.altKey || !(e.target instanceof Element)) return;
  const picked = e.target.closest('.palette') ? document.querySelector('.palette [role="option"][aria-selected="true"][data-move-id]') : null;
  if (!picked && e.target.closest('input, textarea, select, [contenteditable="true"]')) return;
  try { candidate = read(picked ?? e.target); } catch { /* as above */ }
}

// ---------- the route change ----------

export function onRoute(path: string, search: string, how: string) {
  const from = lastPath;
  lastPath = path;
  // a screen that tidies up its own address on arrival (a filter, a tab, a document) is still the same screen
  if (!from || from === path || (live && sameScreen(live.path, path))) return;
  endMove();
  const c = candidate && isFresh(candidate.at, performance.now()) ? candidate : undefined;
  candidate = undefined;
  if (!c || !shouldStart({
    from, to: path, search, how, id: c.id, still: still(), spotlight: useSpotlight.getState().active,
    dialog: !!document.querySelector('[role="dialog"][aria-modal="true"]'),
  })) return;
  start(c, path);
}

// ---------- the chip ----------

function start(c: Candidate, path: string) {
  const el = document.createElement('div');
  el.className = 'move-ghost';
  el.setAttribute('aria-hidden', 'true');
  el.dataset.moveGhost = 'hold';
  el.dataset.id = c.id;
  if (c.title) el.dataset.title = c.title;
  const from = chipBox(c.box, window.innerWidth, window.innerHeight);
  const me: Live = { el, id: c.id, path, t0: performance.now(), from, to: from, chip: NEW_CHIP, clips: [], opacity: 1, landed: false, frame: 0, timers: [] };
  live = me;
  delete document.documentElement.dataset.lastMove;
  place(el, from);
  document.body.append(el);
  me.timers.push(window.setTimeout(() => { if (live === me) endMove(); }, KILL));
  me.frame = requestAnimationFrame(() => tick(me));
}

function place(el: HTMLElement, b: Box) {
  el.style.transform = `translate(${b.left}px, ${b.top}px)`;
  // with no title there is only the id to hold, so the chip is as wide as the id and not as wide as the row
  el.style.width = el.dataset.title ? `${b.width}px` : ''; el.style.height = `${b.height}px`;
}

function find(id: string): HTMLElement | undefined {
  const v = CSS.escape(id);
  const all = document.querySelectorAll<HTMLElement>(HOLDERS.map((a) => `.work-scroll [${a}="${v}"]`).join());
  return [...all].find((el) => el.getClientRects().length > 0);
}

function clipsOf(el: HTMLElement): Element[] {
  const out: Element[] = [];
  for (let p = el.parentElement; p; p = p.parentElement) {
    if (p.classList.contains('work-scroll')) { out.push(p); break; }
    if (getComputedStyle(p).overflowY !== 'visible') out.push(p);
  }
  return out;
}

function tick(me: Live) {
  if (live !== me) return;
  try {
    if (useSpotlight.getState().active) cancelMove(); // it lights its own items
    const { phase } = me.chip;
    let box: Box | undefined, seen = false;
    if (phase === 'hold' || phase === 'fly') {
      if (!me.dest?.isConnected || !me.dest.getClientRects().length) { me.dest = find(me.id); me.clips = me.dest ? clipsOf(me.dest) : []; }
      if (me.dest) { box = boxOf(me.dest); seen = isSeen(box, me.clips.map(boxOf)); }
      // followed all the way, so a screen that scrolls late does not leave the chip landing beside its item
      if (box) me.to = chipBox(box, window.innerWidth, window.innerHeight);
    }
    const t = performance.now() - me.t0;
    me.chip = step(me.chip, t, box, seen);
    if (me.chip.phase !== phase) {
      if (me.chip.phase === 'gone') { endMove(); return; }
      me.el.dataset.moveGhost = me.chip.phase;
      me.opacity = Number(me.el.style.opacity || 1);
      if (me.chip.phase === 'land' && me.dest?.isConnected) { me.landed = true; ring(me.dest); }
    }
    const p = progress(me.chip, t);
    if (me.chip.phase === 'fly') place(me.el, between(me.from, me.to, p));
    else if (me.chip.phase === 'land') place(me.el, me.to);
    if (me.chip.phase !== 'hold' && me.chip.phase !== 'fly') me.el.style.opacity = String(me.opacity * (1 - p));
    me.frame = requestAnimationFrame(() => tick(me));
  } catch { endMove(); }
}

/** One ring on the item, then nothing: no class, attribute or style is left on it. Its place and size never change. */
function ring(el: HTMLElement) {
  const teal = getComputedStyle(document.documentElement).getPropertyValue('--teal').trim() || 'teal';
  const from = el.tagName === 'TR' ? { backgroundColor: `color-mix(in srgb, ${teal} 30%, transparent)` } : { boxShadow: `0 0 0 6px color-mix(in srgb, ${teal} 40%, transparent)` };
  el.animate([from, {}], { duration: RING_MS, easing: 'ease-out' });
}

/** The person did something else: the chip is gone within 80 ms, whether or not a frame is drawn. */
export function cancelMove() {
  const me = live;
  if (!me || me.chip.phase === 'cancel') return;
  me.chip = cancel(me.chip, performance.now() - me.t0);
  me.el.dataset.moveGhost = 'cancel';
  me.opacity = Number(me.el.style.opacity || 1);
  me.timers.push(window.setTimeout(() => { if (live === me) endMove(); }, CANCEL_MS));
}

/** Takes the chip away now. `data-last-move` on <html> says how it ended, for tests and support; nothing styles it. */
export function endMove() {
  const me = live;
  if (!me) return;
  live = undefined;
  cancelAnimationFrame(me.frame);
  me.timers.forEach((t) => clearTimeout(t));
  me.el.remove();
  document.documentElement.dataset.lastMove = `${me.landed ? 'landed' : 'faded'}:${me.id}`;
}
