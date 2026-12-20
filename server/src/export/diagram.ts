// Mermaid diagrams as pictures for Word and PDF. They are drawn by mermaid in a headless Chromium (Playwright), when
// both are installed, and kept by content so each diagram is drawn once. Without a browser, or when drawing takes too
// long, the exporters fall back to the diagram's step table or its source in an appendix: an export never fails
// because of a diagram. FORGE_DIAGRAMS=off turns the drawing off (tests run without it unless they ask).
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

export interface Diagram {
  /** PNG at twice the CSS size. */
  png: Buffer;
  /** CSS pixels. */
  width: number;
  height: number;
}

/**
 * Diagrams are never cut into pieces: each is scaled to fit one page. Mermaid draws its text at 16 CSS pixels, so a
 * diagram stays legible (text of about 7 pt, at least 6.5 pt) while it is placed at no less than 6.5/16 pt per CSS pixel.
 */
export const MIN_SCALE = 6.5 / 16;
/** Natural size: one CSS pixel is 0.75 pt. */
const NATURAL = 0.75;
/**
 * The largest scale a diagram is printed at: box text of about 9.6 pt. A small diagram is not blown up to 12 pt text
 * next to a neighbour at 7 pt.
 */
export const MAX_SCALE = 0.6;

/** Points per CSS pixel when the diagram is fitted into a box of w by h points (never enlarged). */
export function fitScale(d: { width: number; height: number }, w: number, h: number): number {
  return Math.min(NATURAL, w / d.width, h / d.height);
}

/** Whether the diagram can be read when fitted into a box of w by h points. */
export function legibleIn(d: { width: number; height: number }, w: number, h: number): boolean {
  return fitScale(d, w, h) >= MIN_SCALE;
}

/** The text that stands in for a diagram that cannot be printed legibly on one page. */
export const TOO_LARGE_NOTE = 'Diagram too large to print legibly: open it in the app.';

// ---- one sizing rule for PDF and Word ------------------------------------------------------------------------------

/** Page size in points, portrait (as PAGE_POINTS in common.ts). */
export interface PagePoints { width: number; height: number }

/**
 * The margin every exporter keeps around a diagram, in points: Word's one inch. The PDF's own margins are narrower,
 * so a diagram sized by this rule fits both.
 */
export const DIAGRAM_MARGIN = 72;
/** Room kept on a diagram's page for the space above and below it and its caption line. */
export const DIAGRAM_RESERVE = 36;
/** Extra room for the "small in print" note under a diagram that is below the legibility floor. */
export const SMALL_NOTE_RESERVE = 16;
/** A diagram is moved to a new page rather than shrunk by more than this share of the scale it gets there. */
export const SQUEEZE_LIMIT = 0.8;

/**
 * The area a diagram may fill on a page of the given size and orientation, in points. The one rule PDF and Word
 * (and the turn-it-the-other-way check when drawing) use, so both exporters always make the same decision.
 */
export function diagramArea(page: PagePoints, landscape: boolean): { w: number; h: number } {
  const [pw, ph] = landscape ? [page.height, page.width] : [page.width, page.height];
  return { w: pw - DIAGRAM_MARGIN * 2, h: ph - DIAGRAM_MARGIN * 2 - DIAGRAM_RESERVE };
}

/** Points per CSS pixel when fitted into w by h, never above MAX_SCALE. */
export function printScale(d: { width: number; height: number }, w: number, h: number): number {
  return Math.min(MAX_SCALE, fitScale(d, w, h));
}

export interface Placement {
  /** Drawn on a landscape page. */
  landscape: boolean;
  /** Points per CSS pixel on a fresh page (its lead-in text above it). */
  scale: number;
  /** Below the legibility floor even at the best fit: drawn anyway, on a page of its own, with a note under it. */
  small: boolean;
}

/**
 * Where and how big a diagram is printed. Portrait when it reads there; landscape when it is wide and gains from a
 * landscape page, or when it does not read on a portrait page and reads better on a landscape one. A diagram that
 * reads on neither is still drawn, at the best fit, and marked small. `lead` is the height of the heading and
 * lead-in paragraph kept on the same page above it.
 */
export function placeDiagram(d: { width: number; height: number }, page: PagePoints, lead = 0): Placement {
  const at = (landscape: boolean, extra = 0) => {
    const a = diagramArea(page, landscape);
    return printScale(d, a.w, Math.max(40, a.h - lead - extra));
  };
  const p = at(false);
  const l = at(true);
  let landscape: boolean;
  if (p >= MIN_SCALE) landscape = d.width > d.height * 1.1 && d.width * MAX_SCALE > diagramArea(page, false).w && l > p;
  else landscape = l > p;
  const small = (landscape ? l : p) < MIN_SCALE;
  return { landscape, scale: small ? at(landscape, SMALL_NOTE_RESERVE) : landscape ? l : p, small };
}

/** The diagram's title: the Mermaid `title:` front matter when present, else the given fallback (nearest heading). */
export function diagramTitle(code: string, fallback = ''): string {
  const fm = /^\s*---\s*\r?\n([\s\S]*?)\r?\n\s*---/.exec(code);
  const t = fm ? /^\s*title\s*:\s*(.+?)\s*$/m.exec(fm[1])?.[1] : undefined;
  const clean = (t ?? '').replace(/^(['"])(.*)\1$/, '$2').trim();
  return clean || fallback.trim() || 'This diagram';
}

/** The caption under a diagram. */
export function diagramCaption(n: number, title: string): string {
  return `Figure ${n}: ${title}`;
}

/** The one-line note under a diagram that is printed below the legibility floor. */
export function smallDiagramNote(title: string): string {
  return `"${title}" is small in print. Open it in the app to see it full size.`;
}

/**
 * Height of the heading(s) and short lead-in paragraph kept on a page with the diagram at block i, estimated the same
 * way for PDF and Word (so both size the diagram alike): about 5.2 pt a character of 10 pt text.
 */
export function leadInHeight(blocks: { t: string; text?: string; level?: number }[], i: number, width: number): number {
  let h = 0;
  const lines = (text: string, size: number) => Math.max(1, Math.ceil((text.length * size * 0.52) / width));
  for (let k = leadInStart(blocks, i); k < i; k++) {
    const b = blocks[k];
    if (b.t === 'p') { h += lines(b.text ?? '', 10) * 13 + 12; continue; }
    const size = b.level === 1 ? 17 : b.level === 2 ? 14 : 12;
    h += lines(b.text ?? '', size) * size * 1.25 + (b.level === 1 ? 22 : 14);
  }
  return h;
}

/** Placement of every drawn diagram of a document, by block index: what both PDF and Word follow. */
export function diagramPlacements(
  blocks: { t: string; text?: string; level?: number; code?: string }[], drawn: Map<string, { width: number; height: number } | null>, page: PagePoints,
): Map<number, Placement> {
  const out = new Map<number, Placement>();
  const width = diagramArea(page, false).w;
  blocks.forEach((b, i) => {
    const d = b.t === 'mermaid' && b.code !== undefined ? drawn.get(b.code) : undefined;
    if (d) out.set(i, placeDiagram(d, page, leadInHeight(blocks, i, width)));
  });
  return out;
}

/**
 * Index of the first block of the lead-in of the diagram at block i: the short paragraph just before it (and one more
 * short paragraph when that one opens a section) and the headings above them.
 */
export function leadInStart(blocks: { t: string; text?: string }[], i: number): number {
  const short = (k: number) => blocks[k]?.t === 'p' && (blocks[k]!.text ?? '').length <= 400;
  let k = i - 1;
  if (short(k)) k--;
  if (short(k) && blocks[k - 1]?.t === 'h') k--;
  for (let n = 0; n < 3 && blocks[k]?.t === 'h'; n++) k--;
  return k + 1;
}

/** Whether block i is part of the heading and lead-in that must stay on a page with the diagram after it. */
export function inLeadIn(blocks: { t: string; text?: string }[], i: number): boolean {
  for (let j = i + 1; j < blocks.length && j <= i + 6; j++) {
    const t = blocks[j].t;
    if (t === 'mermaid') return leadInStart(blocks, j) <= i;
    if (t !== 'h' && t !== 'p') return false;
  }
  return false;
}

const DIRECTION = /^(\s*(?:flowchart|graph)\s+)(LR|RL|TB|TD|BT)\b/m;
/** The same flowchart drawn the other way (left to right becomes top to bottom and back), or undefined. */
function turned(code: string): string | undefined {
  const m = DIRECTION.exec(code);
  if (!m) return undefined;
  const to = m[2] === 'LR' || m[2] === 'RL' ? 'TB' : 'LR';
  return code.replace(DIRECTION, `$1${to}`);
}

const ROOT = fileURLToPath(new URL('../../../', import.meta.url));
const SCRIPT_CANDIDATES = [
  `${ROOT}web/node_modules/mermaid/dist/mermaid.min.js`,
  `${ROOT}node_modules/mermaid/dist/mermaid.min.js`,
];
const PER_DIAGRAM_MS = 20_000;
const LAUNCH_MS = 20_000;
const IDLE_CLOSE_MS = 60_000;
const CACHE_SIZE = 200;

const cache = new Map<string, Diagram>();
/** Diagrams that failed to draw, and until when not to try them again. */
const failed = new Map<string, number>();
const MAX_NODES = 120;
const MAX_EDGES = 250;

/** Items and links in a mermaid diagram (approximate: node definitions and arrows). */
export function diagramCounts(code: string): { nodes: number; edges: number } {
  const ids = new Set<string>();
  for (const m of code.matchAll(/^\s*([A-Za-z0-9_]+)\s*(?:\[|\(|\{|>)/gm)) if (m[1] !== 'subgraph' && m[1] !== 'end') ids.add(m[1]);
  return { nodes: ids.size, edges: (code.match(/--+>|-\.+->|==+>|---/g) ?? []).length };
}

/**
 * Too many items to draw legibly on a page (renderers split such a diagram). The exporters still draw it, small, with
 * a note; only one past beyondDrawing is left undrawn.
 */
export function tooLargeToDraw(code: string): boolean {
  const c = diagramCounts(code);
  return c.nodes > MAX_NODES || c.edges > MAX_EDGES;
}

/** So many items that drawing would take too long: not drawn; the document's tables carry the content instead. */
export function beyondDrawing(code: string): boolean {
  const c = diagramCounts(code);
  return c.nodes > MAX_NODES * 4 || c.edges > MAX_EDGES * 4;
}
/** When the browser could not start, do not try again for a while. */
let unavailableUntil = 0;

type Browser = { newPage(o?: unknown): Promise<Page>; close(): Promise<void> };
type Page = {
  addScriptTag(o: { path: string }): Promise<unknown>;
  evaluate<T, A>(fn: (a: A) => T | Promise<T>, arg: A): Promise<T>;
  locator(sel: string): { screenshot(o?: unknown): Promise<Buffer> };
  screenshot(o?: unknown): Promise<Buffer>;
  setViewportSize(s: { width: number; height: number }): Promise<void>;
  setContent(html: string): Promise<void>;
  close(): Promise<void>;
};

let browser: Promise<Browser | null> | null = null;
let idle: NodeJS.Timeout | undefined;

export function diagramsEnabled(): boolean {
  const v = (process.env.FORGE_DIAGRAMS ?? '').toLowerCase();
  if (v === 'off' || v === '0' || v === 'false') return false;
  if (v === 'on' || v === '1' || v === 'true') return true;
  return !process.env.VITEST;
}

function key(code: string): string {
  return createHash('sha256').update(code).digest('hex');
}

function withTimeout<T>(p: Promise<T>, ms: number, what: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const t = setTimeout(() => reject(new Error(`${what} took longer than ${ms} ms`)), ms);
    p.then((v) => { clearTimeout(t); resolve(v); }, (e) => { clearTimeout(t); reject(e); });
  });
}

async function getBrowser(): Promise<Browser | null> {
  if (Date.now() < unavailableUntil) return null;
  if (!browser) {
    browser = (async () => {
      try {
        const mod = await import('playwright' as string) as { chromium: { launch(o: unknown): Promise<Browser> } };
        return await withTimeout(mod.chromium.launch({ headless: true }), LAUNCH_MS, 'Starting the browser');
      } catch {
        unavailableUntil = Date.now() + 5 * 60_000;
        browser = null;
        return null;
      }
    })();
  }
  const b = await browser;
  if (idle) clearTimeout(idle);
  idle = setTimeout(() => { void closeDiagramBrowser(); }, IDLE_CLOSE_MS);
  idle.unref?.();
  return b;
}

/** Close the browser used for drawing diagrams (it also closes itself after a minute without work). */
export async function closeDiagramBrowser(): Promise<void> {
  const b = browser;
  browser = null;
  if (idle) { clearTimeout(idle); idle = undefined; }
  try { (await b)?.close(); } catch { /* already gone */ }
}

async function drawOnce(b: Browser, script: string, code: string): Promise<Diagram> {
  const page = await b.newPage({ viewport: { width: 1600, height: 1000 }, deviceScaleFactor: 2 });
  try {
    await page.setContent('<!DOCTYPE html><html><body style="margin:0;background:#fff"><div id="d" style="display:inline-block"></div></body></html>');
    await page.addScriptTag({ path: script });
    const size = await page.evaluate(async (src: string) => {
      const m = (globalThis as unknown as { mermaid: { initialize(c: unknown): void; render(id: string, c: string): Promise<{ svg: string }> } }).mermaid;
      // natural size for every diagram type (the exporters scale it); labels wrap in one place, at a fixed 180 px width
      const natural = { useMaxWidth: false };
      m.initialize({
        startOnLoad: false, theme: 'neutral', securityLevel: 'strict', fontFamily: 'Arial, Helvetica, sans-serif',
        flowchart: { ...natural, htmlLabels: true, wrappingWidth: 180 },
        sequence: natural, gantt: natural, class: natural, state: natural, er: natural, journey: natural, timeline: natural,
      });
      const { svg } = await m.render('dg', src);
      const host = document.getElementById('d')!;
      host.innerHTML = svg;
      const el = host.querySelector('svg')!;
      const vb = el.viewBox.baseVal;
      const w = Math.ceil(vb && vb.width ? vb.width : el.getBoundingClientRect().width);
      const h = Math.ceil(vb && vb.height ? vb.height : el.getBoundingClientRect().height);
      el.setAttribute('width', String(w));
      el.setAttribute('height', String(h));
      el.style.maxWidth = 'none';
      return { w, h };
    }, code);
    const png = await page.locator('#d svg').screenshot({ type: 'png', omitBackground: false });
    return { png, width: size.w, height: size.h };
  } finally {
    await page.close().catch(() => undefined);
  }
}

/** The page size exports use by default (FORGE_PAGE_SIZE), for the drawing-time check below. */
function defaultPage(): PagePoints {
  return String(process.env.FORGE_PAGE_SIZE ?? '').trim().toLowerCase() === 'a4' ? { width: 595.28, height: 841.89 } : { width: 612, height: 792 };
}

/** Best scale the diagram gets on a page of either orientation (the same area the exporters use). */
const bestScale = (d: Diagram) => {
  const page = defaultPage();
  const l = diagramArea(page, true);
  const p = diagramArea(page, false);
  return Math.max(fitScale(d, l.w, l.h), fitScale(d, p.w, p.h));
};

/**
 * Draws a diagram. A flowchart too long to read on one page in its own direction (such as a chain of boxes in one
 * row) is also drawn the other way, and the drawing that reads better on a page is kept.
 */
async function draw(b: Browser, script: string, code: string): Promise<Diagram> {
  const first = code;
  let d = await drawOnce(b, script, code);
  // a flow picture that asks for Mermaid's layered layout and prints near the floor is also drawn with the default
  // layout, which suits a few flows better, and the larger print is kept
  const plain = bestScale(d) < MIN_SCALE * NEAR_FLOOR ? plainLayout(code) : undefined;
  if (plain) {
    const p = await drawOnce(b, script, plain).catch(() => undefined);
    if (p && bestScale(p) > bestScale(d)) { d = p; code = plain; }
  }
  const other = bestScale(d) < MIN_SCALE ? turned(code) : undefined;
  if (other) {
    const t = await drawOnce(b, script, other).catch(() => undefined);
    if (t && bestScale(t) > bestScale(d)) d = t;
  }
  // a flowchart still under the floor (such as a component view of many systems) is also drawn with the compact
  // layered layout, both ways round, and the larger print is kept; nothing that already reads is drawn again
  if (bestScale(d) >= MIN_SCALE) return d;
  for (const c of [layeredLayout(code), other && layeredLayout(other)]) {
    if (!c || c === first) continue;
    const t = await drawOnce(b, script, c).catch(() => undefined);
    if (t && bestScale(t) > bestScale(d)) d = t;
  }
  return d;
}

/** The compact layered layout the flow stages ask for: Mermaid's default flowchart layout ignores the spacing. */
const LAYERED_CONFIG = 'config:\n  layout: layered\n  flowchart:\n    rankSpacing: 20\n    nodeSpacing: 25\n';
/** The same flowchart with the compact layered layout, or undefined when it is no flowchart or sets its own config. */
export function layeredLayout(code: string): string | undefined {
  const fm = /^---\n([\s\S]*?\n)---\n/.exec(code);
  if (fm && /^config:/m.test(fm[1])) return undefined;
  const body = fm ? code.slice(fm[0].length) : code;
  if (!/^\s*(?:flowchart|graph)\s/.test(body)) return undefined;
  return `---\n${fm ? fm[1] : ''}${LAYERED_CONFIG}---\n${body}`;
}

/** How close to the floor (as a multiple of it) a flow picture must print before the default layout is also tried. */
const NEAR_FLOOR = 1.25;

const LAYERED = /^config:\n {2}layout: layered\n(?: {2,}.*\n)*/m;
/** The same picture without the layered layout its front matter asks for (flow stages), or undefined. */
export function plainLayout(code: string): string | undefined {
  const fm = /^---\n([\s\S]*?\n)---\n/.exec(code);
  if (!fm || !LAYERED.test(fm[1])) return undefined;
  const rest = fm[1].replace(LAYERED, '');
  return (rest.trim() ? `---\n${rest}---\n` : '') + code.slice(fm[0].length);
}

/** A diagram wider than tall that would be shrunk on a portrait page gets a landscape page. */
export function diagramLandscape(portraitWidthPt: number, d: Diagram): boolean {
  return d.width > d.height * 1.1 && d.width * NATURAL > portraitWidthPt;
}

/** Is every one of these diagrams already drawn (so an export that used them can be kept)? */
export function allDrawn(codes: string[]): boolean {
  return codes.every((c) => cache.has(key(c)) || beyondDrawing(c));
}

/** Draw the diagrams (those already drawn come from the cache). A diagram that cannot be drawn maps to null. */
export async function renderDiagrams(codes: string[]): Promise<Map<string, Diagram | null>> {
  const out = new Map<string, Diagram | null>();
  const todo = [...new Set(codes)];
  if (!todo.length) return out;
  const script = SCRIPT_CANDIDATES.find((p) => existsSync(p));
  for (const code of todo) {
    const hit = cache.get(key(code));
    if (hit) { out.set(code, hit); continue; }
    out.set(code, null);
  }
  const wanted = todo.filter((c) => !out.get(c) && !beyondDrawing(c) && (failed.get(key(c)) ?? 0) < Date.now());
  if (!diagramsEnabled() || !script || !wanted.length) return out;
  const b = await getBrowser();
  if (!b) return out;
  // up to four diagrams at a time, each in its own page of the one shared browser
  const queue = [...wanted];
  const worker = async () => {
    for (let code = queue.shift(); code !== undefined; code = queue.shift()) {
      try {
        const d = await withTimeout(draw(b, script, code), PER_DIAGRAM_MS, 'Drawing a diagram');
        cache.set(key(code), d);
        while (cache.size > CACHE_SIZE) cache.delete(cache.keys().next().value!);
        out.set(code, d);
      } catch {
        failed.set(key(code), Date.now() + 30 * 60_000);
        out.set(code, null);
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(4, wanted.length) }, worker));
  return out;
}
