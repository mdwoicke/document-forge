// The maths of the diagram viewer, with no page behind it: scales, the opening view, panning limits, what is out of
// sight, the minimap's scale, and the size and name of a saved picture. DiagramViewer.tsx and export.ts use it.

export const MIN_READABLE = 0.75;
export const MIN = 0.1;
export const MAX = 5;
/** The scale a single step is brought to, unless its box would then be too large for the view. */
export const STEP_SCALE = 2.5;
export const STEP = 1.25;
/** Room above and below the drawing inside the view, in px. */
export const PAD = 8;
/** How far past its own edge a drawing can be pulled, so something at the very edge can still be brought clear of it. */
export const SLACK = 40;
/** The same beside the minimap: a pin reaches 12 px past the drawing's edge, and needs a little air. */
export const CORNER_SLACK = 24;
export const MINIMAP_W = 168;
export const MINIMAP_H = 220;
/** Below this window width the side panel starts folded in full screen. */
export const PANEL_MIN_WIDTH = 1100;
/** A pointer that moved more than this is dragging, not clicking. */
export const DRAG_PX = 4;

export interface Size { w: number; h: number }
export interface Box { x: number; y: number; w: number; h: number }
/** Where the drawing sits: its top left corner in view px, and its scale. */
export interface Pose { x: number; y: number; s: number }

const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));
export const clampScale = (s: number) => (Number.isFinite(s) ? clamp(s, MIN, MAX) : 1);

/** Opening scale: the drawing's width fits the view, but never above 100% and never too small to read. */
export function openScale(viewW: number, contentW: number): number {
  if (!(viewW > 0) || !(contentW > 0)) return 1;
  return clamp(viewW / contentW, MIN_READABLE, 1);
}

/** The scale that shows everything, never above 100%. */
export function wholeScale(view: Size, content: Size): number {
  if (!(view.w > 0) || !(view.h > 0) || !(content.w > 0) || !(content.h > 0)) return 1;
  return clamp(Math.min(view.w / content.w, (view.h - 2 * PAD) / content.h), MIN, 1);
}

/** Height of the view on the page. Taller drawings are panned, the page does not grow with them. */
export function viewHeight(contentH: number, scale: number, windowH: number, compact = false): number {
  const cap = Math.max(320, Math.min(windowH * 0.72, 860));
  return Math.ceil(Math.min(contentH * scale + 2 * PAD, compact ? Math.min(cap, 520) : cap));
}

// half a px of grace, so a rounded size never counts as "does not fit"
export const fitsWidth = (content: Size, view: Size, s: number) => content.w * s <= view.w + 0.5;
export const fitsHeight = (content: Size, view: Size, s: number) => content.h * s + 2 * PAD <= view.h + 0.5;
/** Is any of the drawing larger than the view at this scale (so part of it is out of sight)? */
export const isPartial = (content: Size, view: Size, s: number) => !fitsWidth(content, view, s) || !fitsHeight(content, view, s);

/** Keep the drawing in the view: centred across when it fits, at the top when it fits down, else free to move until
 *  its edge is SLACK inside the view. `corner` is the room the minimap takes at the bottom right of the view: the drawing
 *  can be pulled further there, so its last corner can be brought clear of the map. */
export function clampPose(p: Pose, content: Size, view: Size, corner?: Size): Pose {
  const w = content.w * p.s, h = content.h * p.s;
  const past = (room = 0) => (room ? room + CORNER_SLACK : SLACK);
  return {
    s: p.s,
    x: fitsWidth(content, view, p.s) ? (view.w - w) / 2 : clamp(p.x, view.w - w - past(corner?.w), SLACK),
    y: fitsHeight(content, view, p.s) ? PAD : clamp(p.y, view.h - h - past(corner?.h), SLACK),
  };
}

/** The opening view. `anchor` (natural px) is kept in sight across when the drawing is wider than the view. */
export function openPose(content: Size, view: Size, anchor?: Box): Pose {
  const s = openScale(view.w, content.w);
  const centred = (view.w - content.w * s) / 2;
  if (fitsWidth(content, view, s)) return { s, x: centred, y: PAD };
  const x = anchor ? view.w / 2 - (anchor.x + anchor.w / 2) * s : centred;
  // the opening view never shows empty room beside a drawing that is wider than the view
  return { s, x: clamp(x, view.w - content.w * s, 0), y: PAD };
}

export function wholePose(content: Size, view: Size): Pose {
  return clampPose({ s: wholeScale(view, content), x: 0, y: PAD }, content, view);
}

/** Change the scale with the point (px, py) of the view kept still. */
export function zoomAt(p: Pose, scale: number, px: number, py: number): Pose {
  const s = clampScale(scale);
  const k = s / p.s;
  return { s, x: px - (px - p.x) * k, y: py - (py - p.y) * k };
}

/** Wheel distance in px, whatever unit the browser reports (px, lines, pages). */
export const wheelPx = (delta: number, deltaMode = 0) => delta * (deltaMode === 1 ? 16 : deltaMode === 2 ? 400 : 1);
/** Wheel distance to a zoom factor: one notch of a mouse wheel is one step, a trackpad pinch follows the fingers. */
export function wheelFactor(deltaY: number, deltaMode = 0): number {
  return Math.exp(clamp(-wheelPx(deltaY, deltaMode) * 0.01, -Math.log(STEP), Math.log(STEP)));
}

/** Put the point (cx, cy) of the drawing, in natural px, in the middle of the view. */
export const centreOn = (p: Pose, cx: number, cy: number, content: Size, view: Size, corner?: Size): Pose =>
  clampPose({ s: p.s, x: view.w / 2 - cx * p.s, y: view.h / 2 - cy * p.s }, content, view, corner);

/** Pan so a box (natural px) is inside the view: no move when it already is, centred when it was outside. `top` is the
 *  height in view px of a strip that covers the top of the view; `corner` is the room the minimap takes at the bottom
 *  right. A box the map would cover goes above the map or to the left of it, whichever is the shorter way. */
export function revealPose(p: Pose, box: Box, content: Size, view: Size, margin = 8, top = 0, corner?: Size): Pose {
  const axis = (pos: number, at: number, len: number, room: number, first: number) => {
    const a = pos + at * p.s, size = len * p.s;
    if (a >= first && a + size <= room - margin) return pos;
    return size > room - first - margin ? first - at * p.s : (first - margin + room - size) / 2 - at * p.s;
  };
  const into = (w: number, h: number) =>
    clampPose({ s: p.s, x: axis(p.x, box.x, box.w, w, margin), y: axis(p.y, box.y, box.h, h, Math.max(margin, top)) }, content, view, corner);
  const plain = into(view.w, view.h);
  if (!corner) return plain;
  /** How much of the box is out of sight in this pose, in square px: under the map, under the strip or outside the view. */
  const hidden = (q: Pose) => {
    const x0 = q.x + box.x * q.s, y0 = q.y + box.y * q.s, x1 = x0 + box.w * q.s, y1 = y0 + box.h * q.s;
    const part = (l: number, t: number, r: number, b: number) => Math.max(0, Math.min(x1, r) - Math.max(x0, l)) * Math.max(0, Math.min(y1, b) - Math.max(y0, t));
    const inView = part(0, top, view.w, view.h);
    return (x1 - x0) * (y1 - y0) - inView + part(view.w - corner.w - margin, Math.max(top, view.h - corner.h - margin), view.w, view.h);
  };
  if (hidden(plain) < 0.5) return plain;
  const far = (q: Pose) => Math.hypot(q.x - p.x, q.y - p.y);
  return [into(view.w, view.h - corner.h), into(view.w - corner.w, view.h), plain]
    .map((q) => ({ q, bad: Math.round(hidden(q)), d: far(q) })).sort((a, b) => a.bad - b.bad || a.d - b.d)[0].q;
}

/** The scale that brings one step close: large enough to read from across a table, with its neighbours still in sight.
 *  `strip` is the height (natural px) of the lane names, which stay at the top of the view and grow with the scale. */
export function stepScale(box: Box, view: Size, strip = 0): number {
  if (!(box.w > 0) || !(box.h > 0) || !(view.w > 0) || !(view.h > 0)) return 1;
  return clampScale(Math.min(STEP_SCALE, (view.w * 0.7) / box.w, (view.h * 0.8) / (box.h + strip)));
}
/** One step in the middle of the room under the lane names. `keep` is a scale the person chose while going from step to
 *  step: it stays, unless the step would not fit at it. */
export function stepPose(box: Box, content: Size, view: Size, strip = 0, corner?: Size, keep?: number): Pose {
  const s = keep === undefined ? stepScale(box, view, strip) : Math.min(clampScale(keep), Math.max(stepScale(box, view, strip), Math.min((view.w * 0.9) / box.w, (view.h * 0.9) / (box.h + strip))));
  return clampPose({ s, x: view.w / 2 - (box.x + box.w / 2) * s, y: (view.h + strip * s) / 2 - (box.y + box.h / 2) * s }, content, view, corner);
}

/** The words beside the zoom buttons, or nothing when all is shown at a readable size. */
export function statusWords(content: Size, view: Size, s: number): string {
  if (s < MIN_READABLE - 0.001) return 'Small text: zoom in to read';
  return isPartial(content, view, s) ? 'Part of the diagram is shown' : '';
}
export const percent = (s: number) => `${Math.round(s * 100)}%`;

/** Scale of the minimap: natural px to minimap px. */
export function minimapScale(content: Size): number {
  if (!(content.w > 0) || !(content.h > 0)) return 0;
  return Math.min(MINIMAP_W / content.w, MINIMAP_H / content.h);
}
/** The part of the drawing the view shows, in natural px, cut to the drawing. */
export function shownBox(p: Pose, content: Size, view: Size): Box {
  const x0 = clamp(-p.x / p.s, 0, content.w), y0 = clamp(-p.y / p.s, 0, content.h);
  const x1 = clamp((view.w - p.x) / p.s, 0, content.w), y1 = clamp((view.h - p.y) / p.s, 0, content.h);
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}

/** What a key does while the view itself has focus; undefined when the key is not the viewer's. */
export type KeyAct = { pan: [number, number] } | { do: 'in' | 'out' | 'fit' | 'whole' | 'full' | 'top' | 'bottom' | 'step' | 'next' | 'prev' };
export function keyAct(e: { key: string; code?: string; shiftKey?: boolean; ctrlKey?: boolean; metaKey?: boolean; altKey?: boolean }, viewH: number): KeyAct | undefined {
  if (e.ctrlKey || e.metaKey || e.altKey) return undefined;
  const d = e.shiftKey ? 240 : 60;
  switch (e.key) {
    case 'ArrowLeft': return { pan: [d, 0] };
    case 'ArrowRight': return { pan: [-d, 0] };
    case 'ArrowUp': return { pan: [0, d] };
    case 'ArrowDown': return { pan: [0, -d] };
    case 'PageUp': return { pan: [0, viewH * 0.9] };
    case 'PageDown': return { pan: [0, -viewH * 0.9] };
    case 'Home': return { do: 'top' };
    case 'End': return { do: 'bottom' };
    case '+': case '=': return { do: 'in' };
    case '-': case '_': return { do: 'out' };
    case 'f': case 'F': return { do: 'full' };
    case 'z': case 'Z': return { do: 'step' };
    case 'n': case 'N': return { do: 'next' };
    case 'p': case 'P': return { do: 'prev' };
  }
  // Shift+0 types ")" or another character on many keyboards, so the zero key is known by its place
  if (e.code === 'Digit0' || e.key === '0') return { do: e.shiftKey ? 'whole' : 'fit' };
  return undefined;
}

// ---------- saved pictures ----------
export const TOO_LARGE = 'This picture is too large to save as one PNG at a readable size. Download the SVG or the draw.io file.';
/** The longest side a canvas is asked for. A browser that cannot hold it gives a blank one, which svgToPng catches. */
export const PNG_SIDE = 16384;
export const PNG_AREA = 32_000_000;
/** Scale for a PNG: twice the natural size, or the largest that a canvas can hold. Never below natural size. */
export function pngPlan(w: number, h: number): { scale: number } | { tooLarge: true } {
  if (!Number.isFinite(w) || !Number.isFinite(h) || w <= 0 || h <= 0) return { tooLarge: true };
  const scale = Math.min(2, PNG_SIDE / w, PNG_SIDE / h, Math.sqrt(PNG_AREA / (w * h)));
  return scale < 1 ? { tooLarge: true } : { scale };
}

/**
 * Compare two small copies (RGBA, same size) of one picture: the one a canvas made and the one the SVG draws directly.
 * False when a part that has something drawn in it came out empty, or any corner is see-through.
 */
export function sameInk(made: ArrayLike<number>, wanted: ArrayLike<number>, w: number, h: number, cells = 6): boolean {
  if (made.length !== w * h * 4 || wanted.length !== made.length) return false;
  for (const [x, y] of [[0, 0], [w - 1, 0], [0, h - 1], [w - 1, h - 1]]) if (made[(y * w + x) * 4 + 3] !== 255) return false;
  const ink = (d: ArrayLike<number>, cx: number, cy: number) => {
    let sum = 0, n = 0;
    for (let y = Math.floor((cy * h) / cells); y < Math.floor(((cy + 1) * h) / cells); y++) {
      for (let x = Math.floor((cx * w) / cells); x < Math.floor(((cx + 1) * w) / cells); x++) {
        const i = (y * w + x) * 4;
        sum += 765 - d[i] - d[i + 1] - d[i + 2]; n++;
      }
    }
    return n ? sum / n : 0;
  };
  for (let cy = 0; cy < cells; cy++) for (let cx = 0; cx < cells; cx++) {
    const want = ink(wanted, cx, cy);
    if (want > 4 && ink(made, cx, cy) < want * 0.4) return false;
  }
  return true;
}

const trimDashes = (s: string) => s.replace(/^-+|-+$/g, '');
/** `a-z0-9-` only, at most 60 characters. */
export const slug = (s: string) => trimDashes(trimDashes(s.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-')).slice(0, 60));
/** `<projectKey>-<flowId>-<slug of title>.svg` or `.png` */
export const pictureName = (projectKey: string, flowId: string, title: string, ext: 'svg' | 'png') =>
  `${[projectKey.replace(/[^\w-]+/g, '-'), flowId.replace(/[^\w-]+/g, '-'), slug(title)].filter(Boolean).join('-')}.${ext}`;

// ---------- cleaning SVG text ----------
/** Undo CSS escapes and drop comments, so `u\72l(` and `java/**\/script:` are seen for what they are. */
const plainCss = (s: string) => s.replace(/\/\*[\s\S]*?(\*\/|$)/g, '').replace(/\\(?:([0-9a-f]{1,6})\s?|([^\n]))/gi,
  (_m, hex?: string, ch?: string) => (hex ? String.fromCodePoint(Math.min(parseInt(hex, 16) || 0xfffd, 0x10ffff)) : ch ?? ''));
/** Does a style or attribute value reach outside the drawing, or run something? `url(#id)` is the one link allowed. */
export function reachesOut(value: string): boolean {
  for (const text of [value, plainCss(value)]) {
    const t = text.toLowerCase();
    if (/@import|expression\s*\(|-moz-binding|image-set\s*\(|\bsrc\s*\(/.test(t)) return true;
    if (/(java|vb)script:/.test(t.replace(/[\u0000-\u0020]+/g, ''))) return true;
    for (const m of t.matchAll(/url\s*\(\s*["']?\s*(.?)/gs)) if (m[1] !== '#') return true;
  }
  return false;
}

/** Break a line to a width, by measure; a word longer than the width is cut into pieces. Nothing is dropped. */
export function wrapLine(text: string, width: number, measure: (s: string) => number): string[] {
  const out: string[] = [];
  let line = '';
  for (let word of text.split(/\s+/).filter(Boolean)) {
    if (line && measure(`${line} ${word}`) <= width) { line += ` ${word}`; continue; }
    if (line) out.push(line);
    while (word.length > 1 && measure(word) > width) {
      let n = word.length - 1;
      while (n > 1 && measure(word.slice(0, n)) > width) n--;
      out.push(word.slice(0, n)); word = word.slice(n);
    }
    line = word;
  }
  if (line) out.push(line);
  return out;
}
