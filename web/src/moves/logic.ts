// The thinking behind connected screen moves: which clicks can carry an item, which screens are expected to draw it,
// and what the chip does from one frame to the next. No DOM and no React here, so it can be tested on its own.
import { kindOfId } from '../ask/ids.ts';
import { stageOfKind } from '../lib/stages.ts';

/** How long each part takes, in milliseconds. HOLD_MAX and KILL count from the route change. */
export const CANDIDATE_MS = 1500, HOLD_MAX = 900, KILL = 1600;
export const FLY_MS = 300, LAND_MS = 140, FADE_MS = 160, CANCEL_MS = 80, RING_MS = 700;
/** The destination must be in the same place for this many frames in a row, and this much of it must be in view. */
export const STEADY_FRAMES = 4, SEEN_PX = 8;
const MIN_H = 28, MAX_H = 64;
/** Room for an item id. A chip that starts on a small link would otherwise show half of one. */
const MIN_W = 96;

export interface Box { left: number; top: number; width: number; height: number }

// ---------- the click ----------

/** The item a link names: "#/p/HEFI/traceability?item=REQ-012" is REQ-012. Only addresses inside a project count. */
export function itemOfRoute(href: string | null | undefined): string | undefined {
  const m = /^#?\/p\/[^?]*\?(.*)$/.exec(href ?? '');
  return (m && new URLSearchParams(m[1]).get('item')) || undefined;
}
export const isMovable = (id: string | undefined): id is string => !!id && !!kindOfId(id);
export const isFresh = (at: number, now: number) => now - at <= CANDIDATE_MS;

/** An element's own words as a title: without the item's id, on one line, at most 80 characters. */
export function titleFrom(words: string, id: string): string {
  const s = words.split(id).join(' ').replace(/\s+/g, ' ').replace(/^[\s,:;.·-]+/, '').trim();
  return s.length > 80 ? `${s.slice(0, 79).trimEnd()}…` : s;
}

// ---------- the route change ----------

/** The project and the screen in an address: "/p/HEFI/documents/brd" is HEFI, documents. */
export function placeOf(path: string): { key: string; screen: string } | undefined {
  const [, p, key, screen] = path.split('/');
  return p === 'p' && key && screen ? { key, screen } : undefined;
}
export function sameScreen(a: string, b: string): boolean {
  const x = placeOf(a), y = placeOf(b);
  return !!x && !!y && x.key === y.key && x.screen === y.screen;
}

const LISTS = ['traceability', 'questions', 'objectives'];
const LISTED = ['requirement', 'backlog', 'test', 'question'];
/** Whether that screen is expected to draw the item. */
export function expects(screen: string, search: string, id: string): boolean {
  const kind = kindOfId(id);
  if (!kind) return false;
  return new URLSearchParams(search).get('item') === id || stageOfKind(kind) === screen || (LISTS.includes(screen) && LISTED.includes(kind));
}

export interface Change {
  from: string; to: string; search: string;
  /** how the router got here: PUSH, REPLACE or POP (Back and Forward) */
  how: string;
  /** the item that was clicked, when that is recent enough */
  id?: string;
  still: boolean; spotlight: boolean; dialog: boolean;
}
/** Whether a chip flies for this route change. Everything has to hold; otherwise nothing is drawn at all. */
export function shouldStart(c: Change): boolean {
  const a = placeOf(c.from), b = placeOf(c.to);
  return !!a && !!b && a.key === b.key && a.screen !== b.screen && c.how !== 'POP' && !!c.id && expects(b.screen, c.search, c.id)
    && !c.still && !c.spotlight && !c.dialog;
}

// ---------- the chip, frame by frame ----------

/** hold: waiting for the item. fly: on its way. land: dissolving into the item. fade: the item did not turn up. cancel: the person did something else. */
export type Phase = 'hold' | 'fly' | 'land' | 'fade' | 'cancel' | 'gone';
export interface Chip { phase: Phase; /** when the phase began, in ms since the route change */ at: number; /** frames in a row the item has been in one place */ steady: number; last?: Box }
export const NEW_CHIP: Chip = { phase: 'hold', at: 0, steady: 0 };

const LASTS: Record<Exclude<Phase, 'hold' | 'gone'>, number> = { fly: FLY_MS, land: LAND_MS, fade: FADE_MS, cancel: CANCEL_MS };
const near = (a: Box, b: Box) => Math.abs(a.left - b.left) <= 1 && Math.abs(a.top - b.top) <= 1 && Math.abs(a.width - b.width) <= 1 && Math.abs(a.height - b.height) <= 1;

/** One frame. `t`: ms since the route change. `box`: where the item is drawn now, if it is. `seen`: enough of it is in view. */
export function step(c: Chip, t: number, box?: Box, seen = false): Chip {
  if (c.phase === 'gone') return c;
  if (t >= KILL) return { ...c, phase: 'gone', at: t };
  if (c.phase === 'hold') {
    const steady = !box ? 0 : c.last && near(c.last, box) ? c.steady + 1 : 1;
    // while it stays in one place it is compared with where it first was, so a slow drift still counts as moving
    const last = steady > 1 ? c.last : box;
    if (box && seen && (steady >= STEADY_FRAMES || t >= HOLD_MAX)) return { phase: 'fly', at: t, steady, last: box };
    return t >= HOLD_MAX ? { phase: 'fade', at: t, steady, last } : { ...c, steady, last };
  }
  if (t - c.at < LASTS[c.phase]) return c;
  return { ...c, phase: c.phase === 'fly' ? 'land' : 'gone', at: t };
}
export const cancel = (c: Chip, t: number): Chip => (c.phase === 'gone' || c.phase === 'cancel' ? c : { ...c, phase: 'cancel', at: t });
/** How far the phase has got, from 0 to 1. */
export const progress = (c: Chip, t: number) => (c.phase === 'hold' ? 0 : c.phase === 'gone' ? 1 : Math.min(1, Math.max(0, (t - c.at) / LASTS[c.phase])));

/** cubic-bezier(.2, .6, .2, 1), the app's own easing (--ease). */
export function ease(p: number): number {
  if (p <= 0) return 0;
  if (p >= 1) return 1;
  const at = (a: number, b: number, s: number) => 3 * a * s * (1 - s) ** 2 + 3 * b * s * s * (1 - s) + s ** 3;
  let lo = 0, hi = 1;
  for (let i = 0; i < 20; i++) { const mid = (lo + hi) / 2; if (at(.2, .2, mid) < p) lo = mid; else hi = mid; }
  return at(.6, 1, (lo + hi) / 2);
}
export function between(a: Box, b: Box, p: number): Box {
  const e = ease(p), mix = (x: number, y: number) => x + (y - x) * e;
  return { left: mix(a.left, b.left), top: mix(a.top, b.top), width: mix(a.width, b.width), height: mix(a.height, b.height) };
}

// ---------- rectangles ----------

const clamp = (n: number, lo: number, hi: number) => Math.min(Math.max(n, lo), Math.max(lo, hi));
/** The chip's own size and place for an element: 28 to 64 px high, from its top left corner, and never outside the window. */
export function chipBox(b: Box, viewW: number, viewH: number): Box {
  const width = Math.min(Math.max(b.width, MIN_W), viewW), height = clamp(b.height, MIN_H, Math.min(MAX_H, viewH));
  return { width, height, left: clamp(b.left, 0, viewW - width), top: clamp(b.top, 0, viewH - height) };
}
/** Whether enough of the element is in view. `areas`: the work area, and any smaller scrolling part of the screen it is in. */
export function isSeen(b: Box, areas: Box[]): boolean {
  const all = [b, ...areas];
  const w = Math.min(...all.map((x) => x.left + x.width)) - Math.max(...all.map((x) => x.left));
  const h = Math.min(...all.map((x) => x.top + x.height)) - Math.max(...all.map((x) => x.top));
  return w >= SEEN_PX && h >= SEEN_PX;
}
