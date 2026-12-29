// Where everything in the requirement river is drawn. Pure: riverOf() (shared/river.ts) in, rectangles, band paths and
// text positions out, in the units of the SVG's viewBox (one unit is one pixel of the card). River.tsx only draws it.
//
// 'across' runs left to right with its labels beside each bar; 'down' runs top to bottom, for a narrow card, with its
// labels in a column at the right. Both are worked out along the same two axes: "along" is the way the river flows and
// "cross" is its width. One requirement has the same thickness at every station of one picture.
import type { River, RiverNode, RiverNodeId, RiverStationId, RiverTone } from '@shared/river.ts';

export type Orient = 'across' | 'down';
export interface LayoutOptions {
  /** The room for the drawing, in pixels. */
  width: number;
  orient: Orient;
  /** The root text size against the normal 16px. Presenter mode makes it up to 1.4: the room for words grows with it. */
  scale?: number;
}
export interface Rect { x: number; y: number; w: number; h: number }
export interface RiverBar extends Rect { id: RiverNodeId; station: RiverStationId; tone: RiverTone; count: number; /** The bar's outline; a stopped stream has its far side rounded. */ d: string; stops: boolean }
export interface RiverBand {
  id: string; from: RiverNodeId; to: RiverNodeId; tone: RiverTone; count: number;
  /** The filled shape, and its two long edges for a dashed or solid outline. */
  d: string; edges: string;
  /** Where each end sits across the river. */
  start: [number, number]; end: [number, number];
}
export interface RiverPending extends Rect { station: RiverStationId }
export type TextKind = 'title' | 'count' | 'label' | 'note' | 'stop' | 'pending';
/** One line of words. `y` is its baseline; `box` is the room it is reckoned to take. */
export interface RiverText { key: string; kind: TextKind; x: number; y: number; text: string; station: RiverStationId; node?: RiverNodeId; /** Beside a thin bar, so a band may run behind it. */ thin?: boolean; box: Rect }
/** In the label column of the 'down' picture: ties a label to its bar. */
export interface RiverSwatch extends Rect { node: RiverNodeId; tone: RiverTone }
export interface RiverLayout { orient: Orient; width: number; height: number; bars: RiverBar[]; bands: RiverBand[]; pending: RiverPending[]; texts: RiverText[]; swatches: RiverSwatch[] }

export const BAR = 12;
export const GAP = 14;
export const MIN = 3;
/** The card width at which the picture turns, at the normal text size. */
export const TURN = 640;
export const orientFor = (width: number, scale = 1): Orient => (width >= TURN * scale ? 'across' : 'down');

const NOT_YET = 'Not generated yet';
const NOTHING = 'Nothing reaches here yet';
/** Line height, and the width of an average character, at the normal text size (river.css sets the same sizes). */
const TYPE: Record<TextKind, { line: number; char: number }> = {
  title: { line: 16, char: 8.1 }, count: { line: 23, char: 11.5 }, label: { line: 17, char: 6.9 }, note: { line: 15, char: 6.4 }, stop: { line: 15, char: 6.6 }, pending: { line: 15, char: 6.4 },
};

/** Words on as many lines as they need. A word that is too long for a line stays whole. */
export function wrap(text: string, room: number, char: number): string[] {
  const out: string[] = [];
  for (const word of text.split(' ')) {
    const last = out.at(-1);
    if (last !== undefined && (last.length + 1 + word.length) * char <= room) out[out.length - 1] = `${last} ${word}`;
    else out.push(word);
  }
  return out;
}

/** Shares `total` out by count. A share under its least size is raised to it, and the largest shares pay for that. */
export function share(total: number, counts: number[], least: number[]): number[] {
  const sum = counts.reduce((a, b) => a + b, 0);
  const need = least.reduce((a, b) => a + b, 0);
  if (!counts.length) return [];
  if (need >= total || !sum) return least.map((m) => (need ? (m / need) * total : total / counts.length));
  const out = counts.map((c) => (c / sum) * total);
  let short = 0;
  out.forEach((v, i) => { if (v < least[i]) { short += least[i] - v; out[i] = least[i]; } });
  while (short > 1e-9) {
    const spare = out.map((v, i) => v - least[i]);
    const i = spare.indexOf(Math.max(...spare));
    const take = Math.min(short, spare[i]);
    if (take <= 1e-9) break;
    out[i] -= take; short -= take;
  }
  return out;
}

const r1 = (n: number) => Math.round(n * 100) / 100;

export function layoutRiver(river: River, { width: W, orient, scale: s = 1 }: LayoutOptions): RiverLayout {
  const across = orient === 'across';
  const { stations, links } = river;
  const nodeOf = new Map(river.nodes.map((n) => [n.id, n]));
  const line = (k: TextKind) => TYPE[k].line * s;
  const char = (k: TextKind) => TYPE[k].char * s;
  const stops = (n: RiverNode) => n.tone === 'gap' && n.id === 'test.none';

  // ---------- the room for words ----------
  const lastRoom = 150 * s;
  const column = 130 * s;
  const step = across ? Math.max(BAR + 60, (W - lastRoom - BAR) / (stations.length - 1)) : 0;
  const roomAt = (i: number) => (across ? (i === stations.length - 1 ? lastRoom : step - BAR) - 14 : column);
  const swatch = across ? 0 : 14 * s;
  /** The lines beside one node, top to bottom: the count, its label, then a note or "Stops here". */
  const linesOf = (n: RiverNode, room: number): { kind: TextKind; text: string }[] => [
    { kind: 'count', text: String(n.count) },
    ...wrap(n.label, room, char('label')).map((text) => ({ kind: 'label' as const, text })),
    ...(n.id === 'source.cited' ? wrap(`${river.sentencesCited} ${river.sentencesCited === 1 ? 'sentence' : 'sentences'} cited`, room, char('note')).map((text) => ({ kind: 'note' as const, text })) : []),
    ...(stops(n) ? [{ kind: 'stop' as const, text: 'Stops here' }] : []),
  ];
  const tall = (ls: { kind: TextKind }[]) => ls.reduce((t, l) => t + line(l.kind), 0);
  const words = new Map(stations.flatMap((st, i) => st.nodes.map((id) => [id, linesOf(nodeOf.get(id)!, roomAt(i) - swatch)] as const)));
  const titles = stations.map((st, i) => wrap(st.title, across ? roomAt(i) + BAR : column, char('title')));

  // ---------- how thick one requirement is ----------
  // Running across, the words stand on the bands beside their bar. A bar too thin for that keeps room for its words
  // under it, clear of the band it sends on; with no band to clear, they stand beside it.
  const sendsOn = (id: RiverNodeId) => links.some((l) => l.from === id);
  const isThin = (id: RiverNodeId, thick: number) => thick < tall(words.get(id)!);
  const slot = (id: RiverNodeId, thick: number) => (!across || !isThin(id, thick) ? thick : tall(words.get(id)!) + (sendsOn(id) ? thick + 2 : 0));
  const least = (id: RiverNodeId) => MIN * Math.max(1, links.filter((l) => l.from === id).length, links.filter((l) => l.to === id).length);
  const thickAt = (unit: number) => stations.map((st) => {
    const counts = st.nodes.map((id) => nodeOf.get(id)!.count);
    const floor = st.nodes.map(least);
    return share(Math.max(unit * counts.reduce((a, b) => a + b, 0), floor.reduce((a, b) => a + b, 0)), counts, floor);
  });
  const used = (thick: number[][]) => Math.max(...stations.map((st, i) => st.nodes.reduce((t, id, j) => t + slot(id, thick[i][j]) + (j ? GAP : 0), 0)));
  const room = across ? 300 * s : Math.max(60, W - column - 16);
  let lo = 0, hi = room / Math.max(1, river.total);
  for (let k = 0; k < 40; k++) { const mid = (lo + hi) / 2; if (used(thickAt(mid)) <= room) lo = mid; else hi = mid; }
  const thick = thickAt(lo);
  const crossSize = Math.max(room, used(thick));

  // ---------- where each station stands along the flow ----------
  const head = across ? Math.max(...titles.map((t) => t.length)) * line('title') + 12 : 0;
  const block = (i: number): number => titles[i].length * line('title') + (stations[i].nodes.length ? stations[i].nodes.reduce((t, id) => t + tall(words.get(id)!) + 4, 0) : 2 * line('pending'));
  const along: number[] = [];
  stations.forEach((_, i) => {
    if (across) along.push(i * step);
    else along.push(i ? along[i - 1] + Math.max((620 * s - BAR) / stations.length, block(i - 1) + 12) : 2);
  });
  const end = stations.length - 1;
  const height = across ? head + crossSize + 4 : along[end] + block(end) + 4;
  const rect = (a: number, c: number, long: number, thickness: number): Rect => (across ? { x: r1(a), y: r1(head + c), w: long, h: r1(thickness) } : { x: r1(c), y: r1(a), w: r1(thickness), h: long });

  // ---------- bars ----------
  const cross = new Map<RiverNodeId, { a: number; c: number; t: number }>();
  const bars: RiverBar[] = [];
  stations.forEach((st, i) => {
    let c = 0;
    st.nodes.forEach((id, j) => {
      const n = nodeOf.get(id)!; const t = thick[i][j]; const sl = slot(id, t);
      const at = i === end ? c + (sl - t) / 2 : c;
      cross.set(id, { a: along[i], c: at, t });
      const box = rect(along[i], at, BAR, t);
      bars.push({ ...box, id, station: st.id, tone: n.tone, count: n.count, stops: stops(n), d: barPath(box, stops(n) ? 6 : 3, across, stops(n)) });
      c += sl + GAP;
    });
  });

  // ---------- bands ----------
  // At each end the bands stand in the order of the nodes they come from or go to, and together fill the bar exactly.
  const order = new Map(stations.flatMap((st) => st.nodes).map((id, i) => [id, i]));
  const ends = (side: 'from' | 'to') => {
    const other = side === 'from' ? 'to' : 'from';
    const out = new Map<string, [number, number]>();
    for (const [id, at] of cross) {
      const own = links.filter((l) => l[side] === id).sort((a, b) => order.get(a[other])! - order.get(b[other])!);
      let c = at.c;
      share(at.t, own.map((l) => l.count), own.map(() => MIN)).forEach((t, i) => { out.set(own[i].id, [c, c + t]); c += t; });
    }
    return out;
  };
  const starts = ends('from'), finishes = ends('to');
  const pt = (a: number, c: number) => (across ? `${r1(a)} ${r1(head + c)}` : `${r1(c)} ${r1(a)}`);
  const bands: RiverBand[] = links.map((l) => {
    const a0 = cross.get(l.from)!.a + BAR, a1 = cross.get(l.to)!.a, mid = (a0 + a1) / 2;
    const [s0, s1] = starts.get(l.id)!, [e0, e1] = finishes.get(l.id)!;
    const go = (c: number, d: number) => `C${pt(mid, c)} ${pt(mid, d)} ${pt(a1, d)}`;
    return {
      id: l.id, from: l.from, to: l.to, tone: l.tone, count: l.count, start: [s0, s1], end: [e0, e1],
      d: `M${pt(a0, s0)}${go(s0, e0)}L${pt(a1, e1)}C${pt(mid, e1)} ${pt(mid, s1)} ${pt(a0, s1)}Z`,
      edges: `M${pt(a0, s0)}${go(s0, e0)}M${pt(a0, s1)}${go(s1, e1)}`,
    };
  });

  // ---------- words ----------
  const texts: RiverText[] = [];
  const swatches: RiverSwatch[] = [];
  const put = (kind: TextKind, x: number, top: number, text: string, station: RiverStationId, key: string, node?: RiverNodeId, thin?: boolean) => {
    const h = line(kind);
    texts.push({ key, kind, x: r1(x), y: r1(top + h * 0.78), text, station, ...(node ? { node } : {}), ...(thin ? { thin } : {}), box: { x: r1(x), y: r1(top), w: r1(text.length * char(kind)), h: r1(h) } });
    return top + h;
  };
  const pending: RiverPending[] = [];
  stations.forEach((st, i) => {
    const x = across ? along[i] : W - column;
    // across: titles stand on one line above the columns, the last line of each at the same height
    let y = across ? head - 12 - titles[i].length * line('title') : along[i] - 2;
    titles[i].forEach((t, k) => { y = put('title', x, y, t, st.id, `${st.id}-title-${k}`); });
    if (st.pending) pending.push({ station: st.id, ...rect(along[i], 0, BAR, crossSize) });
    if (!st.nodes.length) {
      const said = wrap(st.pending ? NOT_YET : NOTHING, across ? roomAt(i) : column, char('pending'));
      if (across) y = head + (crossSize - said.length * line('pending')) / 2;
      said.forEach((t, k) => { y = put('pending', across ? x + BAR + 8 : x, y, t, st.id, `${st.id}-pending-${k}`); });
      return;
    }
    for (const id of st.nodes) {
      const n = nodeOf.get(id)!; const ls = words.get(id)!; const at = cross.get(id)!; const block = tall(ls);
      const thin = isThin(id, at.t);
      if (across && thin && i !== end) y = head + at.c + (sendsOn(id) ? at.t + 2 : 0);
      else if (across) {
        // on the thickest band that leaves here, so the edge between two bands does not run through the words
        const [from, to] = links.filter((l) => l.from === id).map((l) => starts.get(l.id)!).reduce<[number, number]>((a, b) => (b[1] - b[0] > a[1] - a[0] ? b : a), [0, 0]);
        const on: [number, number] = to - from >= block ? [from, to] : [at.c, at.c + at.t];
        y = head + (on[0] + on[1] - block) / 2;
      }
      else { swatches.push({ node: id, tone: n.tone, x: r1(x), y: r1(y + line('count') / 2 - 4 * s), w: r1(8 * s), h: r1(8 * s) }); }
      ls.forEach((l, k) => { y = put(l.kind, across ? x + BAR + 8 : x + swatch, y, l.text, st.id, `${id}-${k}`, id, across && thin); });
      y += 4;
    }
  });
  return { orient, width: W, height: r1(height), bars, bands, pending, texts, swatches };
}

/** A bar with small round corners. A stream that stops here has only its far side rounded, and more so: a cap. */
function barPath({ x, y, w, h }: Rect, radius: number, across: boolean, cap: boolean): string {
  const r = Math.min(radius, w / 2, h / 2);
  const [tl, tr, br, bl] = !cap ? [r, r, r, r] : across ? [0, r, r, 0] : [0, 0, r, r];
  const q = (n: number, dx: number, dy: number) => (n ? `a${r1(n)} ${r1(n)} 0 0 1 ${r1(dx)} ${r1(dy)}` : '');
  return `M${r1(x + tl)} ${r1(y)}H${r1(x + w - tr)}${q(tr, tr, tr)}V${r1(y + h - br)}${q(br, -br, br)}H${r1(x + bl)}${q(bl, -bl, -bl)}V${r1(y + tl)}${q(tl, tl, -tl)}Z`;
}
