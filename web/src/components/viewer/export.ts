// Saving a drawing as a file, in the browser: SVG text in, a clean SVG or a checked PNG out. Nothing leaves the computer.
// A drawing can hold words from an uploaded document, so SVG that this app did not write itself goes through sanitizeSvg.
import font400 from '@fontsource/ibm-plex-sans/files/ibm-plex-sans-latin-400-normal.woff2?url';
import font500 from '@fontsource/ibm-plex-sans/files/ibm-plex-sans-latin-500-normal.woff2?url';
import font600 from '@fontsource/ibm-plex-sans/files/ibm-plex-sans-latin-600-normal.woff2?url';
import { dropBadChars } from '@shared/flowlanes.ts';
import { DrawError, renderMermaidLight } from '../Mermaid.tsx';
import { TOO_LARGE, pictureName, pngPlan, reachesOut, sameInk, slug, wrapLine } from './viewer-logic.ts';

export { pictureName, pngPlan, slug };

const SVG = 'http://www.w3.org/2000/svg';
const FONT = "'IBM Plex Sans', 'Segoe UI', system-ui, sans-serif";
const NOT_DRAWN = 'The picture could not be turned into a PNG. Download the SVG or the draw.io file.';

// ---------- fonts ----------
let fontCss: Promise<string> | undefined;
async function dataUrl(url: string): Promise<string> {
  const r = await fetch(url);
  if (!r.ok) throw new Error('A font of this app could not be read, so the picture was not made. Reload the page and try again.');
  const bytes = new Uint8Array(await r.arrayBuffer());
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return `data:font/woff2;base64,${btoa(s)}`;
}
/** The `@font-face` rules of IBM Plex Sans 400, 500 and 600 (latin), with the fonts inside, from the app's own files. */
export function fontFaceCss(): Promise<string> {
  fontCss ??= Promise.all(([[400, font400], [500, font500], [600, font600]] as const).map(async ([w, u]) =>
    `@font-face{font-family:'IBM Plex Sans';font-style:normal;font-weight:${w};src:url(${await dataUrl(u)}) format('woff2')}`)).then((x) => x.join(''));
  fontCss.catch(() => { fontCss = undefined; }); // a later try reads them again
  return fontCss;
}
/** Put those rules into an SVG, so it looks the same on a computer without the font. Once is enough: again does nothing. */
export async function embedFonts(svg: string): Promise<string> {
  if (/<style data-fonts=/.test(svg)) return svg;
  const css = await fontFaceCss();
  return svg.replace(/<svg\b(?:[^>"']|"[^"]*"|'[^']*')*>/, (open) => (open.endsWith('/>') ? open : `${open}<style data-fonts="ibm-plex-sans">${css}</style>`));
}

// ---------- cleaning ----------
const KEEP = new Set(['svg', 'g', 'path', 'rect', 'circle', 'ellipse', 'line', 'polyline', 'polygon', 'text', 'tspan', 'defs', 'marker', 'style', 'title', 'desc', 'clipPath', 'linearGradient', 'stop']);
function clean(el: Element) {
  for (const a of Array.from(el.attributes)) {
    const name = a.localName.toLowerCase();
    if (name.startsWith('on') || name === 'href' || name === 'src' || a.name.toLowerCase() === 'xml:base' || reachesOut(a.value)) el.removeAttributeNode(a);
    else if (dropBadChars(a.value) !== a.value) a.value = dropBadChars(a.value);
  }
  for (const n of Array.from(el.childNodes)) {
    if (n.nodeType === Node.ELEMENT_NODE) {
      const c = n as Element;
      if (c.namespaceURI !== SVG || !KEEP.has(c.localName)) c.remove(); else clean(c);
    } else if (n.nodeType !== Node.TEXT_NODE && n.nodeType !== Node.CDATA_SECTION_NODE) n.remove(); // comments, processing instructions
    // the forgiving reader keeps control characters, which would make the file unreadable as XML
    else if (dropBadChars(n.nodeValue ?? '') !== n.nodeValue) n.nodeValue = dropBadChars(n.nodeValue ?? '');
  }
  if (el.localName === 'style' && reachesOut(el.textContent ?? '')) el.remove();
}
/** Keep drawing elements only: no scripts, links, pictures, embedded pages, event handlers or addresses outside the file. */
export function sanitizeSvg(svg: string): string {
  return new XMLSerializer().serializeToString(cleaned(svg));
}
/** The root of an SVG that is sound XML, or nothing. */
function asXml(svg: string): Element | undefined {
  const root = new DOMParser().parseFromString(svg, 'image/svg+xml').documentElement;
  return root?.localName === 'svg' && root.namespaceURI === SVG && !root.getElementsByTagName('parsererror').length ? root : undefined;
}
/** The last look before a file is saved: throws when a program that reads SVG strictly would refuse it. */
export function checkSvg(svg: string) {
  if (!asXml(svg)) throw new Error('The picture could not be written as a sound SVG file, so nothing was downloaded.');
}
function cleaned(svg: string, keepLinked = false): SVGSVGElement {
  let root: Element | null | undefined = asXml(svg);
  // not well-formed as XML: read it the forgiving way a page does. Nothing runs or loads in either document.
  if (!root) root = new DOMParser().parseFromString(svg, 'text/html').querySelector('svg');
  if (!root) throw new Error('This drawing could not be read, so no file was made.');
  // Mermaid wraps a step that has a link in <a>: keep the step as a plain group and lose only the link
  if (keepLinked) for (const a of Array.from(root.getElementsByTagNameNS(SVG, 'a'))) {
    const g = root.ownerDocument.createElementNS(SVG, 'g');
    if (a.hasAttribute('transform')) g.setAttribute('transform', a.getAttribute('transform')!); // its place in the drawing
    g.append(...Array.from(a.childNodes)); a.replaceWith(g);
  }
  clean(root);
  return root as SVGSVGElement;
}

// ---------- a drawing that exists only as Mermaid text ----------
const MARGIN = 16, LINE = 17, MIN_W = 480;
/** The drawing in light colours on white, cleaned, with the footer lines under it and the font inside. Width and height are its natural size in px. */
export async function mermaidExportSvg(code: string, footer: string[]): Promise<{ svg: string; width: number; height: number }> {
  return (await mermaidDrawing(code))(footer);
}
/** The same in two steps: the drawing is made here, once, and what comes back puts a footer under a copy of it. */
export async function mermaidDrawing(code: string): Promise<(footer: string[]) => Promise<{ svg: string; width: number; height: number }>> {
  const drawn = await renderMermaidLight(code).catch((e) => {
    throw new Error(e instanceof DrawError && e.why === 'large' ? 'This drawing is too large to be made, so nothing was downloaded.' : 'This drawing could not be made again for a file, so nothing was downloaded.');
  });
  const root = cleaned(drawn, true);
  return (footer) => withFooter(root.cloneNode(true) as SVGSVGElement, footer);
}
async function withFooter(root: SVGSVGElement, footer: string[]): Promise<{ svg: string; width: number; height: number }> {
  if (!root.querySelector('path, rect, polygon, circle, text')) throw new Error('This drawing came out empty, so no file was made.');
  const box = (root.getAttribute('viewBox') ?? '').trim().split(/[\s,]+/).map(Number);
  if (box.length !== 4 || box.some((n) => !Number.isFinite(n)) || box[2] <= 0 || box[3] <= 0) throw new Error('This drawing has no size, so no file was made.');
  const [x, y, w, h] = box;

  await document.fonts.load("400 12px 'IBM Plex Sans'").catch(() => undefined);
  const pen = document.createElement('canvas').getContext('2d');
  if (pen) pen.font = `400 12px ${FONT}`;
  const measure = (s: string) => (pen ? pen.measureText(s).width : s.length * 7.5);
  const width = Math.ceil(Math.max(w, MIN_W) + 2 * MARGIN);
  const lines = footer.flatMap((f) => wrapLine(dropBadChars(f), width - 2 * MARGIN - 4, measure));
  const footH = lines.length ? lines.length * LINE + MARGIN : 0;
  const height = Math.ceil(h + 2 * MARGIN + footH);
  const x0 = x - (width - w) / 2, y0 = y - MARGIN;

  root.setAttribute('viewBox', `${x0} ${y0} ${width} ${height}`);
  root.setAttribute('width', String(width)); root.setAttribute('height', String(height));
  root.removeAttribute('style');
  const make = (name: string, attrs: Record<string, string | number>, text?: string) => {
    const el = document.createElementNS(SVG, name);
    for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, String(v));
    if (text !== undefined) el.textContent = text;
    return el;
  };
  root.insertBefore(make('rect', { x: x0, y: y0, width, height, style: 'fill:#FFFFFF;stroke:none' }), root.firstChild);
  const foot = make('g', { 'data-footer': '' });
  if (lines.length) foot.append(make('path', { d: `M${x0 + MARGIN} ${y + h + MARGIN}h${width - 2 * MARGIN}`, style: 'fill:none;stroke:#D4DEE3;stroke-width:1px' }));
  lines.forEach((t, i) => foot.append(make('text', { x: x0 + MARGIN, y: y + h + MARGIN + 18 + i * LINE, style: `font:400 12px ${FONT.replace(/'/g, '"')};fill:#4D6170;stroke:none;text-anchor:start` }, t)));
  // an answer sits on its line: give it a solid plate, so the line does not run through the words
  root.append(make('style', {}, `#${root.id} .edgeLabel rect{opacity:1;fill:#FFFFFF}`), foot);
  return { svg: await embedFonts(new XMLSerializer().serializeToString(root)), width, height };
}

// ---------- PNG ----------
/** Draw the SVG (w x h px) on a canvas, on white, and check the result against the SVG itself. Throws plain words; never gives a blank or cut picture. */
export async function svgToPng(svg: string, w: number, h: number): Promise<Blob> {
  const plan = pngPlan(w, h);
  if ('tooLarge' in plan) throw new Error(TOO_LARGE);
  const url = URL.createObjectURL(new Blob([svg], { type: 'image/svg+xml;charset=utf-8' }));
  try {
    const img = new Image();
    await new Promise<void>((ok, no) => { img.onload = () => ok(); img.onerror = () => no(new Error(NOT_DRAWN)); img.src = url; });
    const paint = (cw: number, ch: number, from: CanvasImageSource) => {
      const c = document.createElement('canvas');
      c.width = cw; c.height = ch;
      const g = c.getContext('2d', { willReadFrequently: cw <= 400 && ch <= 400 });
      if (!g) throw new Error(TOO_LARGE);
      g.fillStyle = '#FFFFFF'; g.fillRect(0, 0, cw, ch);
      g.imageSmoothingQuality = 'high';
      g.drawImage(from, 0, 0, cw, ch);
      return { c, g };
    };
    const big = paint(Math.floor(w * plan.scale), Math.floor(h * plan.scale), img).c;
    // a canvas the browser could not hold is see-through, also where it was filled white
    const g = big.getContext('2d')!;
    for (const [x, y] of [[0, 0], [big.width - 1, 0], [0, big.height - 1], [big.width - 1, big.height - 1]]) if (g.getImageData(x, y, 1, 1).data[3] !== 255) throw new Error(TOO_LARGE);
    const k = Math.min(1, 320 / Math.max(w, h));
    const sw = Math.max(12, Math.round(w * k)), sh = Math.max(12, Math.round(h * k));
    const small = (from: CanvasImageSource) => paint(sw, sh, from).g.getImageData(0, 0, sw, sh).data;
    if (!sameInk(small(big), small(img), sw, sh)) throw new Error(TOO_LARGE);
    const blob = await new Promise<Blob | null>((done) => big.toBlob(done, 'image/png'));
    big.width = big.height = 0; // gives the memory back at once
    if (!blob?.size) throw new Error(TOO_LARGE);
    return blob;
  } finally { URL.revokeObjectURL(url); }
}

export function downloadBlob(blob: Blob, fileName: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url; a.download = fileName; a.style.display = 'none';
  document.body.append(a);
  a.click(); a.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 10_000);
}
