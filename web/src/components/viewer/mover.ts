// Moves the drawing inside the view: measures it, keeps the current position and scale, and writes them to the page as
// three CSS variables. React is told only what the toolbar and the minimap show, so the drawing is never rendered again
// while it moves.
import {
  PAD, centreOn, clampPose, clampScale, isPartial, openPose, openScale, percent, revealPose, shownBox, statusWords, stepPose, viewHeight, wholePose, zoomAt,
  type Box, type Pose, type Size,
} from './viewer-logic.ts';

const EASE_MS = 140;
/** What the toolbar shows. */
export interface Shown { pct: string; words: string; partial: boolean; zoomed: boolean }
export interface MapData { w: number; h: number; lanes: Box[]; nodes: Box[] }
export const sameShown = (a: Shown, b: Shown) => a.pct === b.pct && a.words === b.words && a.partial === b.partial && a.zoomed === b.zoomed;
const reduced = () => window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;

/** `open`, `whole` and `step` (one step brought close) are worked out again when the room changes; `free` is the person's
 *  own choice and is kept. */
type Mode = 'open' | 'whole' | 'free' | 'step';

export class Mover {
  root: HTMLElement | null = null;
  view: HTMLElement | null = null;
  stage: HTMLElement | null = null;
  mapBox: SVGRectElement | null = null;
  compact = false;
  full = false;
  anchor: string | undefined;
  /** the room the minimap takes at the bottom right of the view, while it shows */
  private corner: Size | undefined;
  onShown: (s: Shown) => void = () => undefined;

  content: Size = { w: 0, h: 0 };
  size: Size = { w: 0, h: 0 };
  /** where the drawing is going; `cur` is where it is while a move eases */
  target: Pose = { x: 0, y: 0, s: 1 };
  private cur: Pose = this.target;
  private mode: Mode = 'open';
  private stepBox: Box | undefined;
  /** where the drawing was before a step was brought close */
  private before: { pose: Pose; mode: Mode } | undefined;
  private anim: { from: Pose; t0: number } | undefined;
  private raf = 0;
  private idle = 0;

  get ready() { return this.content.w > 0 && this.size.w > 0; }

  // ---------- measuring ----------
  /** Place and size of something in the stage, in the stage's own px, whatever the scale is now. */
  boxOf(el: Element): Box {
    const st = this.stage!.getBoundingClientRect(), r = el.getBoundingClientRect();
    const k = st.width / (this.stage!.offsetWidth || 1) || 1;
    return { x: (r.left - st.left) / k, y: (r.top - st.top) / k, w: r.width / k, h: r.height / k };
  }

  /** Read the sizes again and put the drawing where it belongs. Safe to call at any time. */
  measure() {
    const { root, view, stage } = this;
    if (!root || !view || !stage) return;
    // While the drawing loads, or when it could not be drawn, there are words and no picture: show them as page text.
    const plain = !stage.querySelector('.mermaid-box') && !!stage.querySelector('.skeleton, .state.error');
    root.toggleAttribute('data-plain', plain);
    if (plain) {
      view.style.height = '';
      this.content = { w: 0, h: 0 };
      root.removeAttribute('data-layout-ready');
      return;
    }
    const content = { w: stage.offsetWidth, h: stage.offsetHeight };
    const width = view.clientWidth;
    if (!width || !content.w || !content.h) return;
    view.style.height = this.full ? '' : `${viewHeight(content.h, openScale(width, content.w), window.innerHeight, this.compact)}px`;
    const size = { w: view.clientWidth, h: view.clientHeight };
    const had = this.ready, old = this.size;
    if (!had || old.w !== size.w || old.h !== size.h || this.content.w !== content.w || this.content.h !== content.h) {
      // what was in the middle of the view stays in the middle
      const p = this.target, cx = (old.w / 2 - p.x) / p.s, cy = (old.h / 2 - p.y) / p.s;
      this.content = content; this.size = size;
      this.anim = undefined;
      this.cur = this.target = this.mode === 'open' ? this.opening() : this.mode === 'whole' ? wholePose(content, size)
        : this.mode === 'step' && this.stepBox ? stepPose(this.stepBox, content, size, this.strip(), this.corner)
        : had ? centreOn(p, cx, cy, content, size, this.corner) : clampPose(p, content, size, this.corner);
    }
    this.write();
    root.setAttribute('data-layout-ready', '');
  }
  private opening(): Pose {
    let box: Box | undefined;
    try { const el = this.anchor ? this.stage!.querySelector(this.anchor) : null; if (el) box = this.boxOf(el); } catch { /* not a selector: no anchor */ }
    return openPose(this.content, this.size, box);
  }
  /** Rectangles for the minimap, read from the drawing. */
  readMap(): MapData | undefined {
    const st = this.stage;
    if (!st || !this.ready) return undefined;
    const all = (q: string) => Array.from(st.querySelectorAll(q), (e) => this.boxOf(e)).filter((b) => b.w > 0 && b.h > 0);
    return { ...this.content, lanes: all('[data-mm="lane"], g.cluster'), nodes: all('[data-mm="node"], g.node') };
  }

  /** The minimap has appeared, gone or changed size: how much of the view's corner it covers. */
  readCorner() {
    const v = this.view, map = v?.querySelector<HTMLElement>(':scope > .dv-minimap');
    const had = this.corner;
    this.corner = v && map ? { w: v.clientWidth - map.offsetLeft, h: v.clientHeight - map.offsetTop } : undefined;
    // without the map the drawing stops nearer its own edge: let it settle there now, not at the next key press
    if (had && !this.corner && this.ready) {
      const next = clampPose(this.target, this.content, this.size);
      if (next.x !== this.target.x || next.y !== this.target.y) this.go(next, true, this.mode);
    }
  }

  // ---------- moving ----------
  private go(next: Pose, ease = false, mode: Mode = 'free') {
    this.mode = mode;
    this.target = next;
    this.view?.classList.add('dv-moving');
    window.clearTimeout(this.idle);
    this.idle = window.setTimeout(() => this.view?.classList.remove('dv-moving'), 260);
    this.anim = ease && !reduced() ? { from: this.cur, t0: performance.now() } : undefined;
    if (!this.raf) this.raf = requestAnimationFrame(this.frame);
  }
  private frame = (now: number) => {
    this.raf = 0;
    if (this.anim) {
      const { from, t0 } = this.anim, to = this.target;
      const t = Math.min(1, Math.max(0, (now - t0) / EASE_MS)), k = 1 - (1 - t) ** 3;
      // position and scale move in step, so the point being zoomed on stays still all the way
      this.cur = t >= 1 ? to : { x: from.x + (to.x - from.x) * k, y: from.y + (to.y - from.y) * k, s: from.s + (to.s - from.s) * k };
      if (t >= 1) this.anim = undefined; else this.raf = requestAnimationFrame(this.frame);
    } else this.cur = this.target;
    this.write();
  };
  private write() {
    const { view, root, cur } = this;
    if (!view || !root) return;
    view.style.setProperty('--dv-x', `${cur.x.toFixed(2)}px`);
    view.style.setProperty('--dv-y', `${cur.y.toFixed(2)}px`);
    view.style.setProperty('--dv-scale', String(Number(cur.s.toFixed(4))));
    root.setAttribute('data-scale', String(Number(cur.s.toFixed(2))));
    this.drawMapBox();
    this.onShown({ pct: percent(cur.s), words: statusWords(this.content, this.size, cur.s), partial: isPartial(this.content, this.size, cur.s), zoomed: this.mode !== 'open' });
  }
  /** The frame in the minimap around what the view shows. */
  drawMapBox() {
    if (!this.mapBox || !this.ready) return;
    const b = shownBox(this.cur, this.content, this.size);
    for (const [k, v] of [['x', b.x], ['y', b.y], ['width', b.w], ['height', b.h]] as const) this.mapBox.setAttribute(k, v.toFixed(1));
  }

  fit() { this.before = undefined; if (this.ready) this.go(this.opening(), true, 'open'); }
  whole() { this.before = undefined; if (this.ready) this.go(wholePose(this.content, this.size), true, 'whole'); }
  /** Height, in natural px, of the lane names that stay at the top of the view. */
  private strip(): number { return this.stage?.querySelector<HTMLElement>('[data-dv-sticky]')?.offsetHeight ?? 0; }
  /** Bring one step close. From another step (`on`) the scale the person has now is kept. */
  toStep(el: Element, on: boolean) {
    if (!this.ready || !this.stage?.contains(el)) return;
    this.fold();
    if (!on || !this.before) this.before = { pose: this.target, mode: this.mode };
    this.stepBox = this.boxOf(el);
    this.go(stepPose(this.stepBox, this.content, this.size, this.strip(), this.corner, on ? this.target.s : undefined), true, 'step');
  }
  /** Back to where the drawing was before a step was brought close. */
  back() {
    const b = this.before;
    this.before = undefined;
    if (!b || b.mode === 'open') this.fit();
    else if (b.mode === 'whole') this.whole();
    else if (this.ready) this.go(clampPose(b.pose, this.content, this.size, this.corner), true);
  }
  /** Zoom to a scale; the point (px, py) of the view stays still, the centre when none is given. */
  zoomTo(scale: number, ease = false, px = this.size.w / 2, py = this.size.h / 2) {
    if (this.ready) this.go(clampPose(zoomAt(this.target, clampScale(scale), px, py), this.content, this.size, this.corner), ease);
  }
  panBy(dx: number, dy: number, ease = false) { this.panTo(this.target.x + dx, this.target.y + dy, ease); }
  panTo(x: number, y: number, ease = false) { if (this.ready) this.go(clampPose({ s: this.target.s, x, y }, this.content, this.size, this.corner), ease); }
  edge(top: boolean) { this.panTo(this.target.x, top ? PAD : this.size.h - this.content.h * this.target.s - PAD, true); }
  centre(cx: number, cy: number) { if (this.ready) this.go(centreOn(this.target, cx, cy, this.content, this.size, this.corner)); }
  /** True when the drawing had to move for it. */
  reveal(el: Element): boolean {
    if (!this.ready || !this.stage?.contains(el)) return false;
    const was = this.target;
    this.fold();
    // a strip that stays at the top of the view (the lane names) hides what is under it
    const strip = this.stage.querySelector<HTMLElement>('[data-dv-sticky]');
    // and so does the minimap in its corner
    const next = revealPose(this.target, this.boxOf(el), this.content, this.size, 8, (strip?.offsetHeight ?? 0) * this.target.s, this.corner);
    if (Math.abs(next.x - this.target.x) > 0.5 || Math.abs(next.y - this.target.y) > 0.5) this.go(next, true);
    return this.target !== was;
  }
  /** The browser may scroll the view to show something that took focus: turn that into a pan. */
  fold() {
    const v = this.view;
    if (!v || (!v.scrollLeft && !v.scrollTop)) return;
    const dx = v.scrollLeft, dy = v.scrollTop;
    v.scrollLeft = 0; v.scrollTop = 0;
    if (!this.ready) return;
    this.anim = undefined;
    this.cur = this.target = clampPose({ ...this.target, x: this.target.x - dx, y: this.target.y - dy }, this.content, this.size, this.corner);
    this.mode = 'free';
    this.write();
  }
  stop() { cancelAnimationFrame(this.raf); this.raf = 0; window.clearTimeout(this.idle); this.anim = undefined; }
}

/**
 * Mermaid writes `width="100%"` with the natural width as a maximum. In the stage nothing has a width to take 100% of,
 * so such a drawing is given its natural size, from its viewBox.
 */
export function naturalSize(stage: Element) {
  for (const svg of stage.querySelectorAll<SVGSVGElement>('.mermaid-box > svg')) {
    const b = svg.viewBox?.baseVal;
    if (svg.getAttribute('width') !== '100%' || !b?.width || !b.height) continue;
    svg.style.width = `${b.width}px`; svg.style.height = `${b.height}px`; svg.style.maxWidth = 'none';
  }
}
