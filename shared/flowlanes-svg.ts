// The lane layout (flowlanes.ts) written out as one SVG: the same function draws the Design screen and the downloads.
// Flow text comes from uploaded documents and is not trusted: every word goes through xmlText, ids through flowNodeId
// (layout) and the id prefix through a plain-letters filter. Only drawing elements are written: no links, no pictures,
// no foreignObject, no event attributes, and nothing from the flow in a <style>.
import { HEAD_LINE_H, HEX_INSET, LINE_H, MARGIN, PLATE_LINE_H, TAG_H, dropBadChars, estimateWidth, roundOf, wrapText, type LaneBox, type LaneEdge, type LaneLayout } from './flowlanes.ts';

export interface LanePalette {
  paper: string; surface: string; ink: string; muted: string; line: string;
  /** Alternating column tints. */
  lane: [string, string];
  laneHead: string; newFill: string; newStroke: string; changedFill: string; changedStroke: string; errorStroke: string;
  pin: string; pinAmber: string; pinInk: string;
}
/** Plain colours, used for every download. */
export const LIGHT_PALETTE: LanePalette = {
  paper: '#FFFFFF', surface: '#FFFFFF', ink: '#102230', muted: '#4D6170', line: '#C3D0D7', lane: ['#F3F6F7', '#E9EFF2'],
  laneHead: '#D4DEE3', newFill: '#FFFFFF', newStroke: '#102230', changedFill: '#FFFFFF', changedStroke: '#102230', errorStroke: '#A8322A',
  pin: '#0B7472', pinAmber: '#8F5404', pinInk: '#FFFFFF',
};
/** Theme tokens, so the drawing on screen follows a theme change with no redraw. */
export const SCREEN_PALETTE: LanePalette = {
  paper: 'var(--paper)', surface: 'var(--surface)', ink: 'var(--ink)', muted: 'var(--muted)', line: 'var(--line)', lane: ['var(--paper)', 'var(--surface-2)'],
  laneHead: 'var(--line)', newFill: 'var(--surface)', newStroke: 'var(--ink)', changedFill: 'var(--surface)', changedStroke: 'var(--ink)', errorStroke: 'var(--red)',
  pin: 'var(--teal)', pinAmber: 'var(--amber)', pinInk: 'var(--on-teal)',
};

export interface LaneSvgOptions {
  palette: LanePalette; idPrefix: string; title?: string; desc?: string;
  background?: boolean; footer?: string[]; pins?: { stepId: string; n: number; amber: boolean }[]; wholeFlowPin?: { n: number; count: number };
  /** @font-face rules to embed. */
  fontCss?: string; fontFamily?: string;
}

export const LANE_TYPE_WORD: Record<string, string> = { people: 'People', process: 'Process', system: 'System' };
const FONT = "'IBM Plex Sans', 'Segoe UI', system-ui, sans-serif";
/** Proposal marks keep the colours flowmermaid.ts gives them, with dark text in both themes because the fills are pale. */
const MARK = {
  added: { fill: '#dcfce7', stroke: '#15803d', width: 3, dash: '' },
  removed: { fill: '#fee2e2', stroke: '#b91c1c', width: 2, dash: '6 4' },
  changed: { fill: '#fef3c7', stroke: '#b45309', width: 3, dash: '' },
};
const MARK_INK = '#102230';

/** Text made safe for XML, in an element or an attribute. */
export function xmlText(s: string): string {
  return dropBadChars(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

const n1 = (n: number) => String(Math.round(n * 10) / 10);
type Attrs = Record<string, string | number | undefined>;
const attrs = (a: Attrs) => Object.entries(a).map(([k, v]) => (v === undefined || v === '' ? '' : ` ${k}="${typeof v === 'number' ? n1(v) : xmlText(v)}"`)).join('');

/**
 * Wrapped lines as one <text>. Where a line was broken at a space, the space is written at size 0: it takes no room, and
 * the words do not run together when the text is copied, searched or read out.
 */
function textLines(lines: string[], x: number, top: number, lineH: number, a: Attrs): string {
  const spans = lines.map((t, i) => {
    const words = t.trimEnd();
    return `<tspan x="${n1(x)}" y="${n1(top + i * lineH + lineH * 0.74)}">${xmlText(words)}</tspan>${words.length < t.length ? '<tspan font-size="0"> </tspan>' : ''}`;
  });
  return `<text${attrs(a)}>${spans.join('')}</text>`;
}

/** The line with slightly rounded corners, stopping short of the arrow's tip so the tip stays sharp. */
function pathOf(points: [number, number][]): string {
  const p = points.map(([x, y]) => [x, y] as [number, number]);
  const z = p.length - 1;
  p[z] = [p[z][0] - Math.sign(p[z][0] - p[z - 1][0]) * 3, p[z][1] - Math.sign(p[z][1] - p[z - 1][1]) * 3];
  let d = `M${n1(p[0][0])} ${n1(p[0][1])}`;
  for (let i = 1; i < z; i++) {
    const [ax, ay] = p[i - 1], [x, y] = p[i], [bx, by] = p[i + 1];
    const r = Math.min(5, (Math.abs(x - ax) + Math.abs(y - ay)) / 2, (Math.abs(bx - x) + Math.abs(by - y)) / 2);
    d += `L${n1(x - Math.sign(x - ax) * r)} ${n1(y - Math.sign(y - ay) * r)}Q${n1(x)} ${n1(y)} ${n1(x + Math.sign(bx - x) * r)} ${n1(y + Math.sign(by - y) * r)}`;
  }
  return `${d}L${n1(p[z][0])} ${n1(p[z][1])}`;
}

function boxSvg(b: LaneBox, c: LanePalette, start: boolean): string {
  const mark = b.mark && MARK[b.mark];
  const error = b.kind === 'error';
  const look: Attrs = mark
    ? { fill: mark.fill, stroke: mark.stroke, 'stroke-width': mark.width, 'stroke-dasharray': mark.dash }
    : {
        fill: b.change === 'new' ? c.newFill : b.change === 'changed' ? c.changedFill : c.surface,
        stroke: error ? c.errorStroke : b.change === 'new' ? c.newStroke : b.change === 'changed' ? c.changedStroke : c.muted,
        'stroke-width': b.change === 'new' ? 2.5 : b.change === 'changed' ? 2 : error ? 2 : 1.2,
        'stroke-dasharray': error ? '2 3' : b.change === 'changed' ? '7 4' : undefined,
      };
  const { x, y, w, h } = b;
  const shape = b.kind === 'decision'
    ? `<polygon${attrs({ points: [[x + HEX_INSET, y], [x + w - HEX_INSET, y], [x + w, y + h / 2], [x + w - HEX_INSET, y + h], [x + HEX_INSET, y + h], [x, y + h / 2]].map((p) => p.map(n1).join(',')).join(' '), ...look, 'stroke-linejoin': 'round' })}/>`
    : `<rect${attrs({ x, y, width: w, height: h, rx: b.kind === 'start' || b.kind === 'end' ? roundOf(h) : 3, ...look })}/>`;
  const ink = mark ? MARK_INK : c.ink;
  const mid = x + w / 2;
  let top = y + (h - b.lines.length * LINE_H - (b.tag ? TAG_H : 0)) / 2;
  let tag = '';
  if (b.tag) {
    const tw = b.tag === 'NEW' ? 34 : 64;
    tag = `<rect${attrs({ x: mid - tw / 2, y: top, width: tw, height: 14, rx: 3, fill: b.tag === 'NEW' ? ink : 'none', stroke: ink, 'stroke-width': 1 })}/>`
      + `<text${attrs({ x: mid, y: top + 10.5, 'text-anchor': 'middle', 'font-size': 10, 'font-weight': 600, 'letter-spacing': '0.5', fill: b.tag === 'NEW' ? (mark ? mark.fill : c.newFill) : ink })}>${b.tag}</text>`;
    top += TAG_H;
  }
  return `<g class="node"${attrs({ 'data-id': b.nodeId, 'data-mm': 'node', 'data-kind': b.kind, 'data-change': b.change, 'data-start': start ? 'true' : undefined })}>${shape}${tag}`
    + `${textLines(b.lines, mid, top, LINE_H, { class: 'lbl', 'text-anchor': 'middle', 'font-size': 13, 'font-weight': 500, fill: ink })}</g>`;
}

function edgeSvg(e: LaneEdge, c: LanePalette, plate: string, arrow: string, nodeId: (id: string) => string): string {
  const line = `<path${attrs({ d: pathOf(e.points), fill: 'none', stroke: c.muted, 'stroke-width': 1.5, 'stroke-dasharray': e.dashed ? '5 4' : undefined, 'marker-end': `url(#${arrow})` })}/>`;
  const t = e.label;
  const label = t
    ? `<rect${attrs({ x: t.x, y: t.y, width: t.w, height: t.h, rx: 3, fill: plate })}/>`
      + textLines(t.lines ?? [t.text], t.x + t.w / 2, t.y + 2, PLATE_LINE_H, { class: 'ans', 'text-anchor': 'middle', 'font-size': 12, 'font-weight': 500, fill: c.ink })
    : '';
  return `<g class="edge"${attrs({ 'data-from': nodeId(e.from), 'data-to': nodeId(e.to), 'data-back': e.back ? 'true' : undefined })}>${line}${label}</g>`;
}

export function lanesSvg(l: LaneLayout, o: LaneSvgOptions): { svg: string; width: number; height: number } {
  const c = o.palette;
  const id = `fl${String(o.idPrefix ?? '').replace(/[^A-Za-z0-9_-]/g, '')}`;
  const nodeIds = new Map(l.boxes.map((b) => [b.id, b.nodeId]));
  const nodeId = (s: string) => nodeIds.get(s) ?? '';

  // ---- under the drawing: the whole-flow pin and the footer, wrapped so a narrow drawing never cuts them ----
  const foot: string[] = [];
  const hasFoot = !!o.footer?.length || !!o.wholeFlowPin;
  const width = hasFoot ? Math.max(l.width, 460) : l.width;
  const shift = Math.floor((width - l.width) / 2);
  const room = width - 2 * MARGIN - 8;
  let y = l.height + (hasFoot ? 8 : 0);
  if (o.wholeFlowPin) {
    const p = o.wholeFlowPin;
    foot.push(`<g class="pin"><circle${attrs({ cx: MARGIN + 12, cy: y + 11, r: 11, fill: c.pin })}/><text${attrs({ x: MARGIN + 12, y: y + 15, 'text-anchor': 'middle', 'font-size': 11, 'font-weight': 600, fill: c.pinInk })}>${Math.trunc(p.n)}</text>`
      + `<text${attrs({ x: MARGIN + 30, y: y + 15, 'font-size': 12, fill: c.ink })}>${xmlText(`Whole flow: ${p.count} ${p.count === 1 ? 'item' : 'items'} not tied to one step`)}</text></g>`);
    y += 30;
  }
  for (const t of o.footer ?? []) {
    const lines = wrapText(t, (room * 13) / 11, 400, estimateWidth);
    foot.push(textLines(lines, MARGIN + 2, y, 15, { class: 'foot', 'font-size': 11, fill: c.muted }));
    y += lines.length * 15 + 3;
  }
  const height = Math.ceil(hasFoot ? y + 8 : l.height);

  const bottom = l.height - MARGIN;
  const lanes = l.lanes.map((k) => {
    const mid = k.x + k.w / 2;
    const tall = l.headerH - MARGIN - 8;
    const top = MARGIN + (tall - k.nameLines.length * HEAD_LINE_H - 14) / 2;
    return `<g class="lane" data-mm="lane" data-lane="${k.index}">`
      + `<rect${attrs({ x: k.x, y: MARGIN, width: k.w, height: bottom - MARGIN, fill: c.lane[k.index % 2], stroke: c.line, 'stroke-width': 1 })}/>`
      + `<rect${attrs({ x: k.x, y: MARGIN, width: k.w, height: tall, fill: c.laneHead, stroke: c.line, 'stroke-width': 1 })}/>`
      + textLines(k.nameLines, mid, top, HEAD_LINE_H, { class: 'lane-name', 'text-anchor': 'middle', 'font-size': 13, 'font-weight': 600, fill: c.ink })
      + `<text${attrs({ class: 'lane-type', x: mid, y: top + k.nameLines.length * HEAD_LINE_H + 11, 'text-anchor': 'middle', 'font-size': 11, fill: c.muted })}>${LANE_TYPE_WORD[k.type] ?? ''}</text></g>`;
  });
  // the opening view is anchored on the start: the first start step, or the first step when none is marked as a start
  const first = l.boxes.find((b) => b.kind === 'start') ?? l.boxes[0];
  const laneOf = new Map(l.boxes.map((b) => [b.id, b.lane]));
  const edges = l.edges.map((e) => edgeSvg(e, c, c.lane[(laneOf.get(e.from) ?? 0) % 2], `${id}-arrow`, nodeId));
  const boxes = l.boxes.map((b) => boxSvg(b, c, b === first));
  const byId = new Map(l.boxes.map((b) => [b.id, b]));
  const pins = (o.pins ?? []).flatMap((p) => {
    const b = byId.get(p.stepId);
    if (!b) return [];
    const text = String(Math.trunc(p.n)), r = text.length > 2 ? 13 : 11, px = b.x + b.w, py = b.y;
    // an amber pin also has a second ring, so it can be told apart without colour
    const ring = p.amber ? `<circle${attrs({ cx: px, cy: py, r: r + 3, fill: c.surface, stroke: c.pinAmber, 'stroke-width': 1.5 })}/>` : '';
    return [`<g class="pin"${attrs({ 'data-pin': text })}>${ring}<circle${attrs({ cx: px, cy: py, r, fill: p.amber ? c.pinAmber : c.pin, stroke: c.surface, 'stroke-width': 1.5 })}/>`
      + `<text${attrs({ x: px, y: py + 4, 'text-anchor': 'middle', 'font-size': 11, 'font-weight': 600, fill: c.pinInk })}>${text}</text></g>`];
  });

  // fixed rules only; a '<' or '&' has no place in font rules, so neither can close or break the element
  const style = `${(o.fontCss ?? '').replace(/[<&]/g, '')}#${id} text{unicode-bidi:isolate}`;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg"${attrs({ id, width, height, viewBox: `0 0 ${n1(width)} ${n1(height)}`, 'font-family': o.fontFamily ?? FONT })}>`
    + (o.title ? `<title>${xmlText(o.title)}</title>` : '') + (o.desc ? `<desc>${xmlText(o.desc)}</desc>` : '')
    + `<style>${style}</style>`
    + `<defs><marker${attrs({ id: `${id}-arrow`, viewBox: '0 0 8 8', refX: 5, refY: 4, markerWidth: 8, markerHeight: 8, markerUnits: 'userSpaceOnUse', orient: 'auto' })}><path${attrs({ d: 'M0 0L8 4L0 8Z', fill: c.muted })}/></marker></defs>`
    + (o.background ? `<rect${attrs({ class: 'bg', x: 0, y: 0, width, height, fill: c.paper })}/>` : '')
    + `<g${attrs({ class: 'drawing', transform: shift ? `translate(${shift} 0)` : undefined })}>${lanes.join('')}${edges.join('')}${boxes.join('')}${pins.join('')}</g>`
    + foot.join('') + '</svg>';
  return { svg, width, height };
}
