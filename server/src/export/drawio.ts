// draw.io (diagrams.net) export of process flows: uncompressed mxGraph XML, one page per flow, swimlanes per lane,
// layered left-to-right layout. Opens in draw.io, which can export it to VSDX for Visio.
import type { GraphNode, FlowData, FlowStep } from '../../../shared/types.ts';
import type { FlowPins } from '../../../shared/pins.ts';
import { PIN_TRAYS, PIN_TRAY_LABEL } from '../../../shared/pins.ts';

const LANE_HEADER = 40;      // width of the rotated lane title strip
const COL_W = 200;           // horizontal distance between layers
const STEP_W = 150;
const STEP_H = 60;
const ROW_H = 90;            // vertical distance between steps sharing a lane and layer
const LANE_PAD = 20;

export function xmlEscape(s: string): string {
  return String(s ?? '')
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&apos;')
    .replace(/\r?\n/g, '&#xa;');
}

function cellId(s: string): string {
  return s.replace(/[^A-Za-z0-9_.-]/g, '_');
}

/** Layer of each step: longest path from the start steps, ignoring back edges (cycles). */
export function layerSteps(steps: FlowStep[]): Map<string, number> {
  const ids = new Set(steps.map((s) => s.id));
  const next = new Map(steps.map((s) => [s.id, (s.next ?? []).map((n) => n.to).filter((t) => ids.has(t))] as const));
  const indeg = new Map<string, number>(steps.map((s) => [s.id, 0]));
  for (const s of steps) for (const t of next.get(s.id)!) indeg.set(t, indeg.get(t)! + 1);
  // DFS from roots (start steps, then zero in-degree, then anything left) to find back edges
  const roots = [...steps.filter((s) => s.kind === 'start'), ...steps.filter((s) => indeg.get(s.id) === 0), ...steps];
  const state = new Map<string, 1 | 2>();
  const back = new Set<string>();
  const visit = (id: string) => {
    state.set(id, 1);
    for (const t of next.get(id)!) {
      if (state.get(t) === 1) back.add(`${id}>${t}`);
      else if (!state.has(t)) visit(t);
    }
    state.set(id, 2);
  };
  for (const r of roots) if (!state.has(r.id)) visit(r.id);
  // longest path over the remaining DAG (Kahn order)
  const fwd = new Map(steps.map((s) => [s.id, next.get(s.id)!.filter((t) => !back.has(`${s.id}>${t}`))] as const));
  const deg = new Map<string, number>(steps.map((s) => [s.id, 0]));
  for (const s of steps) for (const t of fwd.get(s.id)!) deg.set(t, deg.get(t)! + 1);
  const layer = new Map<string, number>(steps.map((s) => [s.id, 0]));
  const queue = steps.filter((s) => deg.get(s.id) === 0).map((s) => s.id);
  while (queue.length) {
    const id = queue.shift()!;
    for (const t of fwd.get(id)!) {
      layer.set(t, Math.max(layer.get(t)!, layer.get(id)! + 1));
      deg.set(t, deg.get(t)! - 1);
      if (deg.get(t) === 0) queue.push(t);
    }
  }
  return layer;
}

function stepStyle(s: FlowStep): string {
  let base: string;
  switch (s.kind) {
    case 'decision': base = 'rhombus;whiteSpace=wrap;html=1;'; break;
    case 'start': case 'end': base = 'ellipse;whiteSpace=wrap;html=1;'; break;
    case 'error': base = 'rounded=1;whiteSpace=wrap;html=1;dashed=1;'; break;
    default: base = 'rounded=1;whiteSpace=wrap;html=1;';
  }
  if (s.change === 'new') return `${base}fillColor=#dcfce7;strokeColor=#15803d;strokeWidth=2;`;
  if (s.change === 'changed') return `${base}fillColor=#fef3c7;strokeColor=#b45309;strokeWidth=2;`;
  if (s.kind === 'error') return `${base}fillColor=#fee2e2;strokeColor=#b91c1c;`;
  return `${base}fillColor=#ffffff;strokeColor=#475569;`;
}

function stepValue(s: FlowStep): string {
  if (s.change === 'new') return `${s.label}\n[NEW]`;
  if (s.change === 'changed') return `${s.label}\n[CHANGED]`;
  return s.label;
}

/** Lines a label wraps to in a box of the given inner width (word wrap at about 7 pixels a character at 12 px). */
export function wrapLines(text: string, innerWidth: number): number {
  const per = Math.max(8, Math.floor(innerWidth / 7));
  let n = 0;
  for (const para of String(text ?? '').split('\n')) {
    let line = 0;
    let lines = 1;
    for (const w of para.split(/\s+/).filter(Boolean)) {
      const len = w.length;
      if (line === 0) { lines += Math.floor(Math.max(0, len - 1) / per); line = len % per || per; continue; }
      if (line + 1 + len <= per) line += 1 + len;
      else { lines += 1 + Math.floor(Math.max(0, len - 1) / per); line = len % per || per; }
    }
    n += lines;
  }
  return Math.max(1, n);
}

/** Box size that fits the label: fixed width, height grown to the wrapped text (decisions are wider and taller). */
export function boxSize(s: FlowStep): { w: number; h: number } {
  const value = stepValue(s);
  if (s.kind === 'decision') {
    const lines = wrapLines(value, DECISION_W / 2);
    return { w: DECISION_W, h: Math.max(90, lines * LINE_H * 2 + 24) };
  }
  if (s.kind === 'start' || s.kind === 'end') {
    const lines = wrapLines(value, STEP_W - 40);
    return { w: STEP_W, h: Math.max(STEP_H, lines * LINE_H + 34) };
  }
  const lines = wrapLines(value, STEP_W - 16);
  return { w: STEP_W, h: Math.max(STEP_H, lines * LINE_H + 22) };
}

const DECISION_W = 190;
const LINE_H = 16;

/** One `<diagram>` page for a flow. With `pins`, the impact pins are drawn on it (see pinCells); without, the page is unchanged. */
export function flowToDrawio(flow: GraphNode<FlowData>, pins?: FlowPins): string {
  const steps = flow.data?.steps ?? [];
  const fid = cellId(flow.id);
  const lanes: string[] = [];
  for (const s of steps) if (!lanes.includes(s.lane)) lanes.push(s.lane);
  const layer = layerSteps(steps);
  const maxLayer = Math.max(0, ...layer.values());
  const size = new Map(steps.map((s) => [s.id, boxSize(s)] as const));
  const colW = Math.max(COL_W, ...[...size.values()].map((z) => z.w + 70));
  const width = LANE_HEADER + LANE_PAD * 2 + (maxLayer + 1) * colW;

  // rows within each lane: steps sharing a lane and a layer are stacked; each row is as tall as its tallest box
  const rowOf = new Map<string, number>();
  const rowH = new Map<string, number[]>();
  for (const lane of lanes) {
    const used = new Map<number, number>();
    const heights: number[] = [];
    for (const s of steps.filter((x) => x.lane === lane)) {
      const l = layer.get(s.id)!;
      const r = used.get(l) ?? 0;
      rowOf.set(s.id, r);
      used.set(l, r + 1);
      heights[r] = Math.max(heights[r] ?? ROW_H, size.get(s.id)!.h + 30);
    }
    rowH.set(lane, heights.length ? heights : [ROW_H]);
  }

  const cells: string[] = ['<mxCell id="0"/>', '<mxCell id="1" parent="0"/>'];
  const laneId = new Map<string, string>();
  const laneY = new Map<string, number>();
  let y = 0;
  lanes.forEach((lane, n) => {
    const id = `${fid}-lane-${n + 1}`;
    laneId.set(lane, id);
    laneY.set(lane, y);
    const h = rowH.get(lane)!.reduce((a, b) => a + b, 0) + LANE_PAD;
    const laneType = steps.find((s) => s.lane === lane)?.laneType;
    const fill = laneType === 'people' ? '#eff6ff' : laneType === 'process' ? '#f5f3ff' : '#f8fafc';
    cells.push(`<mxCell id="${id}" value="${xmlEscape(lane)}" style="swimlane;horizontal=0;startSize=${LANE_HEADER};html=1;whiteSpace=wrap;fontStyle=1;fillColor=${fill};strokeColor=#94a3b8;" vertex="1" parent="1">`
      + `<mxGeometry x="0" y="${y}" width="${width}" height="${h}" as="geometry"/></mxCell>`);
    y += h;
  });
  const pos = new Map<string, { x: number; y: number; w: number; h: number }>();
  for (const s of steps) {
    const { w, h } = size.get(s.id)!;
    const heights = rowH.get(s.lane)!;
    const r = rowOf.get(s.id)!;
    const top = LANE_PAD / 2 + heights.slice(0, r).reduce((a, b) => a + b, 0);
    const x = LANE_HEADER + LANE_PAD + layer.get(s.id)! * colW + (colW - 70 - w) / 2;
    const sy = top + (heights[r] - h) / 2;
    pos.set(s.id, { x, y: laneY.get(s.lane)! + sy, w, h });
    cells.push(`<mxCell id="${fid}-${cellId(s.id)}" value="${xmlEscape(stepValue(s))}" style="${stepStyle(s)}fontSize=12;" vertex="1" parent="${laneId.get(s.lane)}">`
      + `<mxGeometry x="${Math.round(x)}" y="${Math.round(sy)}" width="${w}" height="${h}" as="geometry"/></mxCell>`);
  }
  const ids = new Set(steps.map((s) => s.id));
  const seen = new Set<string>();
  const EDGE = 'edgeStyle=orthogonalEdgeStyle;rounded=1;orthogonalLoop=1;jettySize=auto;html=1;endArrow=block;endFill=1;strokeColor=#475569;fontSize=11;labelBackgroundColor=#ffffff;';
  for (const s of steps) {
    for (const nx of s.next ?? []) {
      if (!ids.has(nx.to)) continue;
      let id = `${fid}-e-${cellId(s.id)}-${cellId(nx.to)}`;
      let k = 2;
      while (seen.has(id)) id = `${fid}-e-${cellId(s.id)}-${cellId(nx.to)}-${k++}`;
      seen.add(id);
      const a = pos.get(s.id)!;
      const b = pos.get(nx.to)!;
      // forward edges leave right and enter left; edges going back (loops) run underneath; same-column edges go down or up
      const back = layer.get(nx.to)! <= layer.get(s.id)!;
      const ports = !back ? 'exitX=1;exitY=0.5;exitDx=0;exitDy=0;entryX=0;entryY=0.5;entryDx=0;entryDy=0;'
        : b.y > a.y ? 'exitX=0.5;exitY=1;exitDx=0;exitDy=0;entryX=0.5;entryY=0;entryDx=0;entryDy=0;'
          : 'exitX=0.5;exitY=1;exitDx=0;exitDy=0;entryX=0.5;entryY=1;entryDx=0;entryDy=0;';
      cells.push(`<mxCell id="${id}" value="${xmlEscape(nx.label ?? '')}" style="${EDGE}${ports}" edge="1" parent="1" source="${fid}-${cellId(s.id)}" target="${fid}-${cellId(nx.to)}">`
        + '<mxGeometry relative="1" as="geometry"/></mxCell>');
    }
  }
  const title = flow.data?.state === 'current' && !/current/i.test(flow.title) ? `${flow.id} ${flow.title} (current state)` : `${flow.id} ${flow.title}`;
  let pageHeight = Math.max(827, y + 40);
  if (pins) {
    const relY = (id: string) => pos.get(id)!.y - laneY.get(steps.find((s) => s.id === id)!.lane)!;
    const drawn = pinCells(fid, title, pins, width, y, (stepId) => {
      const s = steps.find((x) => x.id === stepId);
      const at = s && pos.get(s.id);
      return s && at ? { parent: laneId.get(s.lane)!, x: at.x + at.w, y: relY(s.id) } : undefined;
    });
    cells.push(...drawn.cells);
    pageHeight = Math.max(827, y + 40 + drawn.below);
  }
  return `<diagram name="${xmlEscape(title.slice(0, 80))}" id="${fid}">`
    + `<mxGraphModel dx="1200" dy="800" grid="1" gridSize="10" guides="1" tooltips="1" connect="1" arrows="1" fold="1" page="1" pageScale="1" pageWidth="${Math.max(1169, width + 40)}" pageHeight="${pageHeight}" math="0" shadow="0">`
    + `<root>${cells.join('')}</root></mxGraphModel></diagram>`;
}

const PIN = 24;

/**
 * Impact pin cells: a numbered circle at the top-right corner of each pinned step (teal, amber when an item on it has
 * no source sentence) with the items as its tooltip, the flow title with pin 0 beside it above the lanes, and the four
 * trays listed under the lanes. `below` is the height the tray list adds under the lanes.
 */
function pinCells(fid: string, title: string, pins: FlowPins, width: number, lanesBottom: number,
  stepAt: (stepId: string) => { parent: string; x: number; y: number } | undefined): { cells: string[]; below: number } {
  const cells: string[] = [];
  const tip = (items: { id: string; title: string }[]) => items.map((i) => `${i.id} ${i.title}`).join('\n');
  const circle = (id: string, n: number, amber: boolean, items: { id: string; title: string }[], parent: string, x: number, y: number) => {
    const fill = amber ? 'fillColor=#f59e0b;strokeColor=#b45309;fontColor=#1f2937;' : 'fillColor=#0d9488;strokeColor=#0f766e;fontColor=#ffffff;';
    cells.push(`<UserObject label="${n}" tooltip="${xmlEscape(tip(items))}" id="${id}">`
      + `<mxCell style="ellipse;whiteSpace=wrap;html=1;aspect=fixed;fontStyle=1;fontSize=11;${fill}" vertex="1" parent="${parent}">`
      + `<mxGeometry x="${Math.round(x)}" y="${Math.round(y)}" width="${PIN}" height="${PIN}" as="geometry"/></mxCell></UserObject>`);
  };
  const titleW = Math.min(width, Math.max(200, title.length * 9 + 20));
  cells.push(`<mxCell id="${fid}-pins-title" value="${xmlEscape(title)}" style="text;html=0;whiteSpace=wrap;align=left;verticalAlign=middle;fontSize=16;fontStyle=1;" vertex="1" parent="1">`
    + `<mxGeometry x="0" y="-50" width="${titleW}" height="30" as="geometry"/></mxCell>`);
  for (const p of pins.pins) {
    if (p.stepId === null) { circle(`${fid}-pin-0`, 0, p.amber, p.items, '1', titleW + 8, -47); continue; }
    const at = stepAt(p.stepId);
    if (at) circle(`${fid}-pin-${p.n}`, p.n, p.amber, p.items, at.parent, at.x - PIN / 2 - 2, at.y - PIN / 2 + 2);
  }
  const lines: string[] = [];
  for (const t of PIN_TRAYS) {
    const items = pins.pins.flatMap((p) => p.items.filter((i) => i.tray === t).map((i) => `${p.n}  ${i.id} ${i.title}`));
    lines.push(`${PIN_TRAY_LABEL[t]} (${items.length})`, ...(items.length ? items : ['None']), '');
  }
  if (pins.setAside.length) lines.push(`Set aside as not about this flow (${pins.setAside.length})`, ...pins.setAside.map((i) => `-  ${i.id} ${i.title}`), '');
  lines.push('Pin 0 is the whole flow. Pins on steps are suggested by shared words and lanes unless a person placed them.');
  const h = lines.length * 15 + 20;
  cells.push(`<mxCell id="${fid}-pins-trays" value="${xmlEscape(lines.join('\n'))}" style="text;html=0;whiteSpace=wrap;align=left;verticalAlign=top;fontSize=11;spacingLeft=8;spacingTop=4;strokeColor=#94a3b8;fillColor=#ffffff;" vertex="1" parent="1">`
    + `<mxGeometry x="0" y="${lanesBottom + 20}" width="${width}" height="${h}" as="geometry"/></mxCell>`);
  return { cells, below: h + 20 };
}

/** A complete draw.io file with one page per flow. With `pins` (by flow id), flows that have pins get them drawn. */
export function flowsToDrawio(flows: GraphNode<FlowData>[], pins?: Map<string, FlowPins>): string {
  if (!flows.length) throw new Error('This document has no process flows to export as draw.io.');
  return `<?xml version="1.0" encoding="UTF-8"?>\n<mxfile host="Document Forge" type="device" compressed="false">${flows.map((f) => flowToDrawio(f, pins?.get(f.id))).join('')}</mxfile>\n`;
}
