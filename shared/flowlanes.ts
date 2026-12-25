// A process flow drawn in lanes: one column per party, time running down, hand-offs crossing the columns.
// Pure layout, no DOM, so the Design screen, the downloads and the tests all use the same picture.
//
// How it stays sound: boxes sit in the cells of a grid (a row per rank, one or more sub-columns per lane). Links run only
// where no box can be: across in the gaps between rows, down in the gutters between sub-columns, or down a sub-column
// that is empty for the rows they pass. Every link has its own place on a box side, its own track in each gap and its
// own track in a gutter. validateLanes checks the finished picture all the same, and a picture with any finding is refused.
import type { FlowData, FlowStep } from './types.ts';
import { flowNodeId, idClash, type ProposalMark } from './flowmermaid.ts';

export interface LaneBox {
  id: string;
  /** flowNodeId(step.id) */
  nodeId: string;
  lane: number;
  /** The row, counted from the top. */
  rank: number;
  x: number; y: number; w: number; h: number;
  kind: FlowStep['kind']; change: FlowStep['change']; mark?: ProposalMark;
  /** The wrapped label. A line broken at a space keeps that space at its end, so joining the lines gives the whole label. */
  lines: string[];
  tag?: 'NEW' | 'CHANGED';
}
/** An answer on its plate; `lines` is wrapped like LaneBox.lines. */
export interface LaneLabel { text: string; x: number; y: number; w: number; h: number; lines?: string[] }
export interface LaneEdge { from: string; to: string; points: [number, number][]; label?: LaneLabel; back: boolean; dashed?: boolean }
export interface LaneCol { index: number; name: string; type: FlowStep['laneType']; x: number; w: number; nameLines: string[] }
export interface LaneLayout { ok: true; width: number; height: number; headerH: number; lanes: LaneCol[]; boxes: LaneBox[]; edges: LaneEdge[] }
/** `reason` is in plain words and is shown to the person. */
export interface LaneFailure { ok: false; reason: string }
/** Width in px at 13 px. */
export type Measure = (text: string, weight: 400 | 500 | 600) => number;

// ---------- sizes ----------
export const LINE_H = 17;          // label lines, 13 px text
export const PLATE_LINE_H = 15;    // answer lines, 12 px text
export const TAG_H = 18;           // the NEW / CHANGED row in a box
export const HEAD_LINE_H = 18;     // lane name lines
export const MARGIN = 8;           // around the lanes
const BOX_W = 196, BOX_MIN_H = 44, BOX_PAD_Y = 10;
export const HEX_INSET = 14;       // how far the points of a decision reach in
const ROUND = 22;                  // corner radius of a start or end
const PORT = 16, PORT_EDGE = 24;   // between two lines on a box side; from a line to the box corner
const TRACK = 12;                  // between two lines running side by side
const CLEAR = 8;                   // a line into a box keeps this far from a line out of the box above
const LOOP_OUT = 16, LOOP_HALF = 10;
const MAX_STEPS = 400, MAX_LANES = 40, MAX_LINKS = 1200;

// ---------- text ----------
/** Drops the characters XML 1.0 does not allow: controls, halves of broken pairs, U+FFFE and U+FFFF. */
export function dropBadChars(s: string): string {
  let out = '';
  for (const ch of String(s ?? '')) {
    const c = ch.codePointAt(0)!;
    if (c === 9 || c === 10 || c === 13 || (c >= 0x20 && c <= 0xd7ff) || (c >= 0xe000 && c <= 0xfffd) || c >= 0x10000) out += ch;
  }
  return out;
}

/** Widths by kind of character, taken a little wider than IBM Plex Sans so text measured this way always fits. */
export const estimateWidth: Measure = (text, weight) => {
  let em = 0;
  for (const ch of text) {
    const c = ch.codePointAt(0)!;
    if (c === 0x20) em += 0.28;
    else if (/[il.,':;!jI]/.test(ch)) em += ch === 'I' ? 0.44 : 0.36;
    else if (/[ftr()[\]{}\-/\\"|]/.test(ch)) em += 0.47;
    else if (/[mwMW@%Ææ]/.test(ch)) em += 0.99;
    else if (c < 0x80) em += /[A-Z&#+=<>~$]/.test(ch) ? 0.74 : 0.64;
    else if (c >= 0x300 && c <= 0x36f) em += 0;
    else if (c < 0x2e80) em += c < 0x180 ? 1 : 1.2;
    else em += c >= 0x1f000 ? 1.5 : 1.15;
  }
  return em * 13 * (weight === 600 ? 1.04 : weight === 500 ? 1.02 : 1);
};

/** One character as a person sees it at a time, so a broken word never splits an emoji or a letter from its accent. */
function graphemes(s: string): string[] {
  const Seg = (Intl as unknown as { Segmenter?: new (l?: string, o?: { granularity: 'grapheme' }) => { segment(t: string): Iterable<{ segment: string }> } }).Segmenter;
  return Seg ? Array.from(new Seg(undefined, { granularity: 'grapheme' }).segment(s), (x) => x.segment) : Array.from(s);
}

/** Wraps at spaces; a word wider than the room is broken. Nothing is cut: the lines joined are the text. */
export function wrapText(text: string, room: number, weight: 400 | 500 | 600, measure: Measure): string[] {
  const lines: string[] = [];
  let line = '';
  for (const word of dropBadChars(text).split(/\s+/).filter(Boolean)) {
    if (line && measure(`${line} ${word}`, weight) <= room) { line += ` ${word}`; continue; }
    if (line) lines.push(`${line} `);
    line = word;
    if (measure(word, weight) <= room) continue;
    line = '';
    for (const g of graphemes(word)) {
      if (line && measure(line + g, weight) > room) { lines.push(line); line = g; } else line += g;
    }
  }
  if (line || !lines.length) lines.push(line);
  return lines;
}

// ---------- outline ----------
export const roundOf = (h: number) => Math.min(ROUND, h / 2);
/** How far inside the box's rectangle the drawn outline is on the left and right, `dy` from the middle. */
export function sideInset(kind: FlowStep['kind'], h: number, dy: number): number {
  const d = Math.abs(dy);
  if (kind === 'decision') return (HEX_INSET * d) / (h / 2);
  if (kind === 'start' || kind === 'end') {
    const r = roundOf(h), into = d - (h / 2 - r);
    return into <= 0 ? 0 : r - Math.sqrt(Math.max(0, r * r - into * into));
  }
  return 0;
}

// ---------- track order ----------
/** A run in a gap or a gutter. An end goes on towards the first track (-1) or the last (1). */
interface Seg { lo: number; hi: number; ends: { at: number; dir: -1 | 1 }[] }

/** Gives each run its own track where runs overlap (or come closer than `apart`), in an order that keeps crossings few. */
function trackOf(segs: Seg[], apart: number): number[] {
  const n = segs.length;
  if (n < 2) return segs.map(() => 0);
  const inside = (at: number, s: Seg) => (at > s.lo && at < s.hi ? 1 : 0);
  const cost = new Uint8Array(n * n); // cost[i * n + j]: crossings when i comes before j
  for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) if (i !== j) {
    let c = 0;
    for (const e of segs[j].ends) if (e.dir < 0) c += inside(e.at, segs[i]);
    for (const e of segs[i].ends) if (e.dir > 0) c += inside(e.at, segs[j]);
    cost[i * n + j] = c;
  }
  const order = segs.map((_, i) => i).sort((a, b) => (segs[a].hi - segs[a].lo) - (segs[b].hi - segs[b].lo) || a - b);
  for (let pass = 0; pass < 4; pass++) {
    let moved = false;
    for (let i = 0; i < n; i++) {
      const from = order.indexOf(i);
      order.splice(from, 1);
      let c = 0;
      for (const k of order) c += cost[i * n + k];
      const costs = [c];
      for (const k of order) costs.push((c += cost[k * n + i] - cost[i * n + k]));
      let best = from;
      for (let p = 0; p < n; p++) if (costs[p] < costs[best]) best = p;
      if (best !== from) moved = true;
      order.splice(best, 0, i);
    }
    if (!moved) break;
  }
  const track = new Array<number>(n).fill(0);
  for (let a = 1; a < n; a++) {
    const s = segs[order[a]];
    for (let b = 0; b < a; b++) {
      const o = segs[order[b]];
      if (s.lo < o.hi + apart && o.lo < s.hi + apart) track[order[a]] = Math.max(track[order[a]], track[order[b]] + 1);
    }
  }
  return track;
}

// ---------- rows ----------
interface Link { u: number; v: number; text: string; back: boolean }

/** The row of every step: longest path from the starts with loops set aside. Parts with no link between them go one under another. */
function rowsOf(steps: FlowStep[], links: Link[], laneOf: number[]): { row: number[]; breaks: Set<number> } {
  const n = steps.length;
  const all = steps.map((_, i) => i);
  const out: number[][] = steps.map(() => []);
  const into = new Array<number>(n).fill(0);
  links.forEach((l, i) => { if (l.u !== l.v) { out[l.u].push(i); into[l.v]++; } });
  const state = new Uint8Array(n);
  const roots = [...all.filter((i) => steps[i].kind === 'start'), ...all.filter((i) => into[i] === 0), ...all];
  for (const r of roots) {
    if (state[r]) continue;
    const stack: [number, number][] = [[r, 0]];
    state[r] = 1;
    while (stack.length) {
      const top = stack[stack.length - 1];
      if (top[1] >= out[top[0]].length) { state[top[0]] = 2; stack.pop(); continue; }
      const e = out[top[0]][top[1]++], t = links[e].v;
      if (state[t] === 1) links[e].back = true;
      else if (!state[t]) { state[t] = 1; stack.push([t, 0]); }
    }
  }
  const fwd = out.map((es) => es.filter((e) => !links[e].back));
  const deg = new Array<number>(n).fill(0);
  for (const es of fwd) for (const e of es) deg[links[e].v]++;
  const led = deg.map((d) => d > 0);
  const rank = new Array<number>(n).fill(0);
  const queue = all.filter((i) => deg[i] === 0);
  for (let q = 0; q < queue.length; q++) for (const e of fwd[queue[q]]) {
    const t = links[e].v;
    rank[t] = Math.max(rank[t], rank[queue[q]] + 1);
    if (--deg[t] === 0) queue.push(t);
  }
  // a step nothing leads to, other than a start, sits just above the first step it leads to
  for (const i of all) if (!led[i] && steps[i].kind !== 'start' && fwd[i].length) rank[i] = Math.min(...fwd[i].map((e) => rank[links[e].v])) - 1;

  const part = all.slice();
  const find = (i: number): number => { while (part[i] !== i) { part[i] = part[part[i]]; i = part[i]; } return i; };
  for (const l of links) { const a = find(l.u), b = find(l.v); if (a !== b) part[Math.max(a, b)] = Math.min(a, b); }
  const groups = new Map<number, number[]>();
  for (const i of all) { const r = find(i), g = groups.get(r); if (g) g.push(i); else groups.set(r, [i]); }
  const row = new Array<number>(n).fill(0), breaks = new Set<number>();
  let next = 0;
  for (const g of groups.values()) {
    if (g.length < 2) continue;
    const min = Math.min(...g.map((i) => rank[i]));
    if (next) breaks.add(next);
    for (const i of g) row[i] = next + rank[i] - min;
    next = Math.max(...g.map((i) => row[i])) + 1;
  }
  // steps with no link to any other: after the rest, one under another in their lanes
  const used = new Map<number, number>();
  const alone = [...groups.values()].filter((g) => g.length === 1).map((g) => g[0]);
  if (alone.length && next) breaks.add(next);
  for (const i of alone) { const k = used.get(laneOf[i]) ?? 0; row[i] = next + k; used.set(laneOf[i], k + 1); }
  return { row, breaks };
}

// ---------- sub-columns ----------
/** Which sub-column each step takes, so the main path of a lane runs straight down and links stay short. */
function columnsOf(steps: FlowStep[], links: Link[], laneOf: number[], row: number[], laneCount: number): { col: number[]; laneStart: number[]; cols: number } {
  const groups = new Map<string, number[]>();
  steps.forEach((_, i) => { const k = `${row[i]}:${laneOf[i]}`, g = groups.get(k); if (g) g.push(i); else groups.set(k, [i]); });
  const wide = new Array<number>(laneCount).fill(1);
  for (const g of groups.values()) wide[laneOf[g[0]]] = Math.max(wide[laneOf[g[0]]], g.length);
  const laneStart: number[] = [];
  let cols = 0;
  for (const w of wide) { laneStart.push(cols); cols += w; }

  // the main way on from a step: the link in its own lane with the most still to come
  const depth = new Array<number>(steps.length).fill(0);
  for (const l of links.filter((k) => !k.back).sort((a, b) => row[b.u] - row[a.u])) depth[l.u] = Math.max(depth[l.u], depth[l.v] + 1);
  const worth = (l: Link) => depth[l.v] - (steps[l.v].kind === 'error' ? 0.5 : 0);
  const main = new Map<number, Link>();
  for (const l of links) {
    if (l.back || laneOf[l.u] !== laneOf[l.v]) continue;
    const was = main.get(l.u);
    if (!was || worth(l) > worth(was)) main.set(l.u, l);
  }
  const near: { other: number; w: number; main: boolean }[][] = steps.map(() => []);
  for (const l of links) {
    if (l.u === l.v) continue;
    const m = main.get(l.u) === l;
    // a hand-off from another lane pulls less than the lane's own first sub-column does, so a lone step stays in line
    const w = m ? 3 : laneOf[l.u] !== laneOf[l.v] ? 0.2 : l.back ? 0.4 : row[l.v] - row[l.u] > 1 ? 0.6 : 1;
    near[l.u].push({ other: l.v, w, main: m });
    near[l.v].push({ other: l.u, w, main: m });
  }
  const col = new Array<number>(steps.length).fill(-1);
  const cost = (i: number, c: number) => {
    let s = 0.5 * (c - laneStart[laneOf[i]]);
    for (const e of near[i]) if (col[e.other] >= 0) s += e.w * Math.abs(c - col[e.other]) - (e.main && c === col[e.other] ? 2 : 0);
    return s;
  };
  const place = (g: number[]) => {
    const start = laneStart[laneOf[g[0]]], k = wide[laneOf[g[0]]];
    if (k === 1) { col[g[0]] = start; return; }
    const c = g.map((i) => Array.from({ length: k }, (_, j) => cost(i, start + j)));
    let pick: number[] = [];
    if (k <= 5) { // few enough to try every arrangement
      let best = Infinity;
      const cur: number[] = [];
      const go = (i: number, taken: number, sum: number) => {
        if (i === g.length) { if (sum < best - 1e-9) { best = sum; pick = cur.slice(); } return; }
        for (let j = 0; j < k; j++) if (!(taken & (1 << j))) { cur[i] = j; go(i + 1, taken | (1 << j), sum + c[i][j]); }
      };
      go(0, 0, 0);
    } else {
      const open = new Set(Array.from({ length: k }, (_, j) => j));
      pick = g.map((_, i) => { let b = -1; for (const j of open) if (b < 0 || c[i][j] < c[i][b]) b = j; open.delete(b); return b; });
      if (g.length <= 60) for (let pass = 0; pass < 3; pass++) for (let a = 0; a < g.length; a++) for (let b = a + 1; b < g.length; b++) {
        if (c[a][pick[b]] + c[b][pick[a]] < c[a][pick[a]] + c[b][pick[b]] - 1e-9) [pick[a], pick[b]] = [pick[b], pick[a]];
      }
    }
    g.forEach((i, x) => { col[i] = start + pick[x]; });
  };
  const down = [...groups.values()].sort((a, b) => row[a[0]] - row[b[0]] || laneOf[a[0]] - laneOf[b[0]]);
  const up = down.slice().reverse();
  for (const g of [...down, ...up, ...down, ...up, ...down]) place(g);
  return { col, laneStart, cols };
}

// ---------- layout ----------
type Route =
  | { how: 'straight' }
  | { how: 'turn'; gap: number }                               // one run across, in this gap
  | { how: 'gutter'; gutter: number; out: number; in: number } // across, along a gutter, across, in at the top
  | { how: 'side'; gutter: number; out: number; dy: number }   // across, up a gutter, in at the side
  | { how: 'loop' };                                           // back to the same step

/** The picture of a flow in lanes, checked; or the reason, in plain words, why there is none. Never throws. */
export function layoutLanes(flow: FlowData, opts: { measure?: Measure; marks?: Record<string, ProposalMark> } = {}): LaneLayout | LaneFailure {
  try {
    const l = layout(flow, opts.measure ?? estimateWidth, opts.marks ?? {});
    if (!l.ok) return l;
    const found = validateLanes(l);
    return found.length ? { ok: false, reason: `the drawing did not pass its own check: ${found[0]}` } : l;
  } catch {
    return { ok: false, reason: 'its steps could not be read' };
  }
}

const num = (n: number) => n.toLocaleString('en-US');

function layout(flow: FlowData, measure: Measure, marks: Record<string, ProposalMark>): LaneLayout | LaneFailure {
  const steps = flow?.steps;
  if (!Array.isArray(steps) || !steps.length) return { ok: false, reason: 'it has no steps' };
  if (steps.length > MAX_STEPS) return { ok: false, reason: `it has ${num(steps.length)} steps and lanes are drawn for ${MAX_STEPS} at most` };
  const clash = idClash(steps);
  if (clash) return { ok: false, reason: clash };
  const at = new Map(steps.map((s, i) => [s.id, i] as const));
  const laneIndex = new Map<string, number>();
  for (const s of steps) if (!laneIndex.has(s.lane)) laneIndex.set(s.lane, laneIndex.size);
  if (laneIndex.size > MAX_LANES) return { ok: false, reason: `it has ${num(laneIndex.size)} lanes and ${MAX_LANES} can be drawn at most` };
  const links: Link[] = [];
  steps.forEach((s, u) => {
    for (const l of s.next ?? []) {
      const v = at.get(l.to);
      if (v !== undefined) links.push({ u, v, text: dropBadChars(l.label ?? '').replace(/\s+/g, ' ').trim(), back: u === v });
    }
  });
  if (links.length > MAX_LINKS) return { ok: false, reason: `it has ${num(links.length)} links and lanes are drawn for ${num(MAX_LINKS)} at most` };

  const laneOf = steps.map((s) => laneIndex.get(s.lane)!);
  const { row, breaks } = rowsOf(steps, links, laneOf);
  const rows = Math.max(...row) + 1;
  const { col, laneStart, cols } = columnsOf(steps, links, laneOf, row, laneIndex.size);
  const cell = new Int32Array(rows * cols).fill(-1);
  steps.forEach((_, i) => { cell[row[i] * cols + col[i]] = i; });
  const free = (c: number, from: number, to: number) => { for (let r = from; r <= to; r++) if (cell[r * cols + c] >= 0) return false; return true; };
  const loops: number[][] = steps.map(() => []);
  links.forEach((l, e) => { if (l.u === l.v) loops[l.u].push(e); });

  // ---- routes ----
  const busy = new Array<number>(cols + 1).fill(0);
  const sideTaken = new Map<string, number[]>(); // "gutter:row" to the heights already used by links coming in there
  const routes = links.map((l): Route => {
    if (l.u === l.v) return { how: 'loop' };
    const a = row[l.u], b = row[l.v], cu = col[l.u], cv = col[l.v];
    if (!l.back) {
      if (cu === cv && free(cu, a + 1, b - 1)) return { how: 'straight' };
      if (cu !== cv && free(cv, a + 1, b - 1)) return { how: 'turn', gap: a };
      if (cu !== cv && free(cu, a + 1, b - 1)) return { how: 'turn', gap: b - 1 };
      let best = 0, bestCost = Infinity;
      for (let g = 0; g <= cols; g++) {
        const c = Math.abs(g - cu - 0.5) + Math.abs(g - cv - 0.5) + 0.12 * busy[g] + (g === 0 || g === cols ? 0.05 : 0) - (g > cu ? 0.02 : 0);
        if (c < bestCost - 1e-9) { best = g; bestCost = c; }
      }
      busy[best]++;
      return { how: 'gutter', gutter: best, out: a, in: b - 1 };
    }
    // a loop comes back up the gutter beside the step it returns to, and in at that step's side
    const first = cu >= cv ? cv + 1 : cv;
    for (const g of [first, 2 * cv + 1 - first]) {
      if (g === cv + 1 && loops[l.v].length) continue;
      const taken = sideTaken.get(`${g}:${b}`) ?? [];
      const dy = [0, 12, -12].find((d) => !taken.includes(d));
      if (dy === undefined) continue;
      sideTaken.set(`${g}:${b}`, [...taken, dy]);
      busy[g]++;
      return { how: 'side', gutter: g, out: a, dy };
    }
    busy[first]++;
    return { how: 'gutter', gutter: first, out: a, in: b - 1 };
  });

  // ---- answers ----
  const small: Measure = (t, w) => (measure(t, w) * 12) / 13;
  const answers = steps.map(() => 0);
  for (const l of links) if (l.text) answers[l.u]++;
  const plates = links.map((l): { lines: string[]; w: number; h: number } | undefined => {
    if (!l.text) return undefined;
    const room = l.text.length > 80 ? 150 : l.u === l.v ? 66 : answers[l.u] <= 2 ? 108 : 78;
    const lines = wrapText(l.text, room, 500, small);
    const w = Math.ceil(Math.max(...lines.map((t) => small(t.trimEnd(), 500)))) + 10;
    return { lines, w: w + (w % 2), h: lines.length * PLATE_LINE_H + 4 };
  });
  const loopRoom = (e: number) => Math.max(2 * LOOP_HALF + 4, (plates[e]?.h ?? 0) + 6);

  // ---- where each line leaves (px) and enters (qx), from the middle of its sub-column ----
  const outs: number[][] = steps.map(() => []), ins: number[][] = steps.map(() => []);
  links.forEach((l, e) => {
    if (routes[e].how === 'loop') return;
    outs[l.u].push(e);
    if (routes[e].how !== 'side') ins[l.v].push(e);
  });
  const px = new Array<number>(links.length).fill(0), qx = new Array<number>(links.length).fill(0);
  const outKey = (e: number) => {
    const r = routes[e], cu = col[links[e].u], cv = col[links[e].v];
    if (r.how === 'gutter' || r.how === 'side') return r.gutter - 0.5;
    return r.how === 'turn' && r.gap !== row[links[e].u] ? cu + 0.01 * Math.sign(cv - cu) : cv;
  };
  const inKey = (e: number) => { const r = routes[e]; return r.how === 'gutter' ? r.gutter - 0.5 : col[links[e].u]; };
  const apart = (a: number, b: number) => Math.max(PORT, Math.ceil(((plates[a]?.w ?? 0) + (plates[b]?.w ?? 0)) / 2) + 8);
  steps.forEach((_, s) => {
    const list = outs[s].slice().sort((a, b) => outKey(a) - outKey(b) || col[links[a].v] - col[links[b].v] || a - b);
    const mid = list.filter((e) => routes[e].how === 'straight'), rest = list.filter((e) => routes[e].how !== 'straight');
    const centred = mid.length ? mid : rest;
    let x = 0;
    centred.forEach((e, k) => { if (k) x += apart(centred[k - 1], e); px[e] = x; });
    for (const e of centred) px[e] -= Math.round(x / 2);
    if (!mid.length) return;
    let last = mid[0];
    for (const e of rest.filter((k) => outKey(k) < col[s]).reverse()) { px[e] = px[last] - apart(last, e); last = e; }
    last = mid[mid.length - 1];
    for (const e of rest.filter((k) => outKey(k) >= col[s])) { px[e] = px[last] + apart(last, e); last = e; }
  });
  steps.forEach((_, s) => {
    const list = ins[s].slice().sort((a, b) => inKey(a) - inKey(b) || a - b);
    if (!list.length) return;
    let above = -1;
    for (let r = row[s] - 1; r >= 0 && above < 0; r--) above = cell[r * cols + col[s]];
    // keep off the lines of the box above that still run down this sub-column where a line into this box does
    const clear = (e: number, x: number) => {
      if (above < 0) return true;
      const r = routes[e], from = r.how === 'turn' ? r.gap : r.how === 'gutter' ? r.in : rows;
      return outs[above].every((o) => { const q = routes[o]; return (q.how === 'turn' ? q.gap : row[above]) < from || Math.abs(px[o] - x) >= CLEAR; });
    };
    const run = (es: number[], start: number, dir: -1 | 1) => { let x = start; for (const e of es) { while (!clear(e, x)) x += dir; qx[e] = x; x += dir * PORT; } };
    const mid = list.filter((e) => routes[e].how === 'straight'), rest = list.filter((e) => routes[e].how !== 'straight');
    for (const e of mid) qx[e] = px[e];
    if (mid.length) {
      run(rest.filter((k) => inKey(k) < col[s]).reverse(), Math.min(...mid.map((e) => qx[e])) - PORT, -1);
      run(rest.filter((k) => inKey(k) >= col[s]), Math.max(...mid.map((e) => qx[e])) + PORT, 1);
    } else if (rest.length === 1) run(rest, 0, inKey(rest[0]) < col[s] ? -1 : 1);
    else run(rest, -Math.round((PORT * (rest.length - 1)) / 2), 1);
  });

  // ---- box sizes ----
  const size = steps.map((s, i) => {
    const reach = Math.max(0, ...outs[i].map((e) => Math.abs(px[e])), ...ins[i].map((e) => Math.abs(qx[e])));
    const w = Math.max(BOX_W, 2 * (reach + PORT_EDGE));
    const room = w - (s.kind === 'decision' ? 2 * HEX_INSET + 14 : s.kind === 'start' || s.kind === 'end' ? 36 : 24);
    const mark = marks[s.id];
    const before = `${mark === 'added' ? 'Added: ' : mark === 'removed' ? 'Removed: ' : mark === 'changed' ? 'Changed: ' : ''}${s.kind === 'error' ? 'Error: ' : ''}`;
    const lines = wrapText(`${before}${s.label ?? ''}`, room, 500, measure);
    const tag = s.change === 'new' ? ('NEW' as const) : s.change === 'changed' ? ('CHANGED' as const) : undefined;
    const loopH = loops[i].reduce((h, e) => h + loopRoom(e), 0);
    const h = Math.max(BOX_MIN_H, lines.length * LINE_H + (tag ? TAG_H : 0) + 2 * BOX_PAD_Y, loopH ? loopH + 12 : 0);
    return { w, h: h + (h % 2), lines, tag, mark };
  });

  // ---- across: sub-columns and the gutters between them ----
  const left = new Array<number>(cols).fill(BOX_W / 2), right = new Array<number>(cols).fill(BOX_W / 2);
  steps.forEach((_, i) => {
    const c = col[i], half = size[i].w / 2;
    left[c] = Math.max(left[c], half, ...outs[i].map((e) => (plates[e] ? plates[e]!.w / 2 - px[e] : 0)));
    right[c] = Math.max(right[c], half, ...outs[i].map((e) => (plates[e] ? plates[e]!.w / 2 + px[e] : 0)),
      ...loops[i].map((e) => half + LOOP_OUT + (plates[e] ? 4 + plates[e]!.w : 0)));
  });
  const inGutter: { e: number; seg: Seg }[][] = Array.from({ length: cols + 1 }, () => []);
  links.forEach((l, e) => {
    const r = routes[e];
    if (r.how !== 'gutter' && r.how !== 'side') return;
    // heights are not known yet: an odd number is a gap, an even one a row
    const a = 2 * r.out + 1, b = r.how === 'gutter' ? 2 * r.in + 1 : 2 * row[l.v];
    inGutter[r.gutter].push({ e, seg: { lo: Math.min(a, b), hi: Math.max(a, b), ends: [{ at: a, dir: col[l.u] < r.gutter ? -1 : 1 }, { at: b, dir: col[l.v] < r.gutter ? -1 : 1 }] } });
  });
  const gx = new Array<number>(links.length).fill(0);
  const cx: number[] = [];
  const laneEdge: number[] = []; // the left edge of each lane, then the right edge of the last
  const starts = new Set(laneStart);
  let x = MARGIN;
  for (let g = 0; g <= cols; g++) {
    const t = trackOf(inGutter[g].map((s) => s.seg), 0.5);
    const k = t.length ? Math.max(...t) + 1 : 0;
    const border = g === cols || starts.has(g);
    const before = g === 0 ? 0 : g === cols || !border ? k : Math.floor(k / 2); // tracks to the left of the lane edge
    const pos: number[] = [];
    if (g) x += 14;
    for (let i = 0; i < before; i++) { pos.push(x); x += TRACK; }
    if (border) {
      laneEdge.push(x);
      x += k > before ? TRACK : g < cols ? 14 : 0;
      for (let i = before; i < k; i++) { pos.push(x); x += i < k - 1 ? TRACK : 14; }
    } else x += k ? 2 : 10;
    inGutter[g].forEach((s, i) => { gx[s.e] = pos[t[i]]; });
    if (g < cols) { x += Math.ceil(left[g]); cx.push(x); x += Math.ceil(right[g]); }
  }
  const width = x + MARGIN;

  // ---- down: rows and the gaps between them ----
  const inGap: { e: number; second: boolean; seg: Seg }[][] = Array.from({ length: rows + 1 }, () => []); // [0] is above the first row
  const across = (gap: number, e: number, second: boolean, x1: number, d1: -1 | 1, x2: number, d2: -1 | 1) =>
    inGap[gap + 1].push({ e, second, seg: { lo: Math.min(x1, x2), hi: Math.max(x1, x2), ends: [{ at: x1, dir: d1 }, { at: x2, dir: d2 }] } });
  links.forEach((l, e) => {
    const r = routes[e], x1 = cx[col[l.u]] + px[e], x2 = cx[col[l.v]] + qx[e];
    if (r.how === 'turn') across(r.gap, e, false, x1, -1, x2, 1);
    else if (r.how === 'gutter') {
      const down = r.in > r.out;
      across(r.out, e, false, x1, -1, gx[e], down ? 1 : -1);
      across(r.in, e, true, gx[e], down ? -1 : 1, x2, 1);
    } else if (r.how === 'side') across(r.out, e, false, x1, -1, gx[e], -1);
  });
  const lanes: LaneCol[] = [...laneIndex.keys()].map((name, i) => {
    const w = laneEdge[i + 1] - laneEdge[i];
    return { index: i, name, type: steps.find((s) => s.lane === name)!.laneType, x: laneEdge[i], w, nameLines: wrapText(name, w - 24, 600, measure) };
  });
  const headerH = MARGIN + Math.max(...lanes.map((l) => l.nameLines.length)) * HEAD_LINE_H + 32;
  const rowH = new Array<number>(rows).fill(0), band = new Array<number>(rows).fill(0); // band: room for answers under a row
  steps.forEach((_, i) => { rowH[row[i]] = Math.max(rowH[row[i]], size[i].h); });
  steps.forEach((_, i) => { for (const e of outs[i]) if (plates[e]) band[row[i]] = Math.max(band[row[i]], 5 + plates[e]!.h - (rowH[row[i]] - size[i].h) / 2); });
  const y1 = new Array<number>(links.length).fill(0), y2 = new Array<number>(links.length).fill(0);
  const cy: number[] = [];
  let y = headerH;
  for (let g = 0; g <= rows; g++) { // the gap above row g, then row g
    const t = trackOf(inGap[g].map((s) => s.seg), TRACK);
    const k = t.length ? Math.max(...t) + 1 : 0;
    if (g) y += Math.ceil(band[g - 1]);
    if (breaks.has(g)) y += 26;
    inGap[g].forEach((s, i) => { (s.second ? y2 : y1)[s.e] = y + 12 + TRACK * t[i]; });
    y += k ? TRACK * k + (g < rows ? 22 : 12) : g === 0 || g === rows ? 22 : band[g - 1] > 0 ? 24 : 36;
    if (g < rows) { cy.push(y + rowH[g] / 2); y += rowH[g]; }
  }
  const height = y + MARGIN;

  // ---- the finished boxes and links ----
  const boxes = steps.map((s, i): LaneBox => {
    const { w, h, lines, tag, mark } = size[i];
    return {
      id: s.id, nodeId: flowNodeId(s.id), lane: laneOf[i], rank: row[i], x: cx[col[i]] - w / 2, y: cy[row[i]] - h / 2, w, h,
      kind: s.kind, change: s.change, ...(mark ? { mark } : {}), lines, ...(tag ? { tag } : {}),
    };
  });
  const loopY = steps.map((_, i) => cy[row[i]] - loops[i].reduce((h, e) => h + loopRoom(e), 0) / 2);
  const tenth = (n: number) => Math.round(n * 10) / 10;
  const edges = links.map((l, e): LaneEdge => {
    const r = routes[e], a = boxes[l.u], b = boxes[l.v], p = plates[e];
    const sx = cx[col[l.u]] + px[e], sy = a.y + a.h, tx = cx[col[l.v]] + qx[e], ty = b.y;
    let points: [number, number][];
    let label: LaneLabel | undefined = p && { text: l.text, lines: p.lines, x: sx - p.w / 2, y: sy + 5, w: p.w, h: p.h };
    if (r.how === 'loop') {
      const mid = loopY[l.u] + loopRoom(e) / 2, out = a.x + a.w + LOOP_OUT;
      loopY[l.u] += loopRoom(e);
      const side = (yy: number): [number, number] => [tenth(a.x + a.w - sideInset(a.kind, a.h, yy - a.y - a.h / 2)), yy];
      points = [side(mid + LOOP_HALF), [out, mid + LOOP_HALF], [out, mid - LOOP_HALF], side(mid - LOOP_HALF)];
      label = p && { text: l.text, lines: p.lines, x: out + 4, y: mid - p.h / 2, w: p.w, h: p.h };
    } else if (r.how === 'straight') points = [[sx, sy], [tx, ty]];
    else if (r.how === 'turn') points = [[sx, sy], [sx, y1[e]], [tx, y1[e]], [tx, ty]];
    else if (r.how === 'gutter') points = [[sx, sy], [sx, y1[e]], [gx[e], y1[e]], [gx[e], y2[e]], [tx, y2[e]], [tx, ty]];
    else {
      const yy = cy[row[l.v]] + r.dy, inset = sideInset(b.kind, b.h, r.dy);
      points = [[sx, sy], [sx, y1[e]], [gx[e], y1[e]], [gx[e], yy], [tenth(gx[e] > b.x ? b.x + b.w - inset : b.x + inset), yy]];
    }
    return { from: a.id, to: b.id, points, ...(label ? { label } : {}), back: l.back };
  });
  return { ok: true, width, height, headerH, lanes, boxes, edges };
}

// ---------- the check ----------
interface Rect { x: number; y: number; w: number; h: number }
/** One straight stretch of a link: across (y fixed) or down (x fixed). */
interface Line { edge: number; flat: boolean; at: number; lo: number; hi: number }
/** Do two rectangles overlap, or come closer than `gap`? */
const meets = (a: Rect, b: Rect, gap: number) => a.x < b.x + b.w + gap && b.x < a.x + a.w + gap && a.y < b.y + b.h + gap && b.y < a.y + a.h + gap;

/** Is this point on the drawn outline of the box, clear of its corners? */
function onOutline(b: LaneBox, [x, y]: [number, number]): boolean {
  const near = (a: number, c: number) => Math.abs(a - c) <= 0.6;
  const corner = b.kind === 'decision' ? HEX_INSET : b.kind === 'start' || b.kind === 'end' ? roundOf(b.h) : 4;
  if (near(y, b.y) || near(y, b.y + b.h)) return x >= b.x + corner && x <= b.x + b.w - corner;
  if (y < b.y + 4 || y > b.y + b.h - 4) return false;
  const inset = sideInset(b.kind, b.h, y - b.y - b.h / 2);
  return near(x, b.x + inset) || near(x, b.x + b.w - inset);
}

/** Problems found in a finished layout, in plain words, each kind once; empty means sound. */
export function validateLanes(l: LaneLayout): string[] {
  const found = new Set<string>();
  const nums = [l.width, l.height, l.headerH, ...l.lanes.flatMap((c) => [c.x, c.w]), ...l.boxes.flatMap((b) => [b.x, b.y, b.w, b.h]),
    ...l.edges.flatMap((e) => [...e.points.flat(), ...(e.label ? [e.label.x, e.label.y, e.label.w, e.label.h] : [])])];
  if (!nums.every(Number.isFinite)) return ['a position is not a number'];

  l.lanes.forEach((c, i) => {
    if (c.w <= 0 || c.x < 0 || c.x + c.w > l.width || (i > 0 && c.x < l.lanes[i - 1].x + l.lanes[i - 1].w)) found.add('two lanes overlap or a lane is outside the drawing');
  });
  const byId = new Map<string, LaneBox>();
  for (const b of l.boxes) {
    if (byId.has(b.id)) found.add('a step is drawn twice');
    byId.set(b.id, b);
    const c = l.lanes[b.lane];
    if (!c || b.w <= 0 || b.h <= 0 || b.x < c.x || b.x + b.w > c.x + c.w) found.add('a step is outside its lane');
    if (b.y < l.headerH || b.y + b.h > l.height || b.x < 0 || b.x + b.w > l.width) found.add('a step is outside the drawing');
  }
  const boxes = l.boxes.slice().sort((a, b) => a.y - b.y);
  boxes.forEach((b, i) => { for (let j = i + 1; j < boxes.length && boxes[j].y < b.y + b.h + 2; j++) if (meets(b, boxes[j], 2)) found.add('two steps overlap'); });

  const lines: Line[] = [];
  const bends: { edge: number; x: number; y: number }[] = [];
  l.edges.forEach((e, k) => {
    const a = byId.get(e.from), b = byId.get(e.to), p = e.points;
    if (!a || !b) { found.add('a link belongs to a step that is not drawn'); return; }
    if (p.length < 2) { found.add('a link has no line'); return; }
    if (!onOutline(a, p[0]) || !onOutline(b, p[p.length - 1])) found.add('a link does not start and end on the edge of its own steps');
    for (let i = 1; i < p.length; i++) {
      const [ax, ay] = p[i - 1], [bx, by] = p[i];
      const flat = ay === by;
      if (flat === (ax === bx)) { found.add('a link has a slanted or empty stretch'); continue; }
      if (i > 1 && flat === (p[i - 2][1] === ay)) found.add('a link doubles back on itself');
      if (Math.min(ax, bx) < 0 || Math.max(ax, bx) > l.width || Math.min(ay, by) < l.headerH || Math.max(ay, by) > l.height) found.add('a link is outside the drawing');
      lines.push({ edge: k, flat, at: flat ? ay : ax, lo: flat ? Math.min(ax, bx) : Math.min(ay, by), hi: flat ? Math.max(ax, bx) : Math.max(ay, by) });
      if (i < p.length - 1) bends.push({ edge: k, x: bx, y: by });
      // the stretch, less the few pixels that meet its own step, must keep clear of every step
      const trim = (q: LaneBox, qy: number) => 4 + (flat ? sideInset(q.kind, q.h, qy - q.y - q.h / 2) : 0);
      const cutA = i === 1 ? trim(a, ay) : 0, cutB = i === p.length - 1 ? trim(b, by) : 0;
      if (Math.abs(bx - ax) + Math.abs(by - ay) < cutA + cutB) { found.add('a link is too short to see'); continue; }
      const sx = Math.sign(bx - ax), sy = Math.sign(by - ay);
      const x1 = ax + sx * cutA, y1 = ay + sy * cutA, x2 = bx - sx * cutB, y2 = by - sy * cutB;
      const r = { x: Math.min(x1, x2), y: Math.min(y1, y2), w: Math.abs(x2 - x1), h: Math.abs(y2 - y1) };
      for (const q of boxes) { if (q.y > r.y + r.h + 3) break; if (meets(r, q, 3)) { found.add('a link runs through or along a step'); break; } }
    }
  });

  for (const flat of [true, false]) {
    const set = lines.filter((s) => s.flat === flat).sort((a, b) => a.at - b.at);
    set.forEach((s, i) => {
      for (let j = i + 1; j < set.length && set[j].at - s.at < 4; j++) {
        if (s.edge !== set[j].edge && Math.min(s.hi, set[j].hi) - Math.max(s.lo, set[j].lo) > 1) found.add('two links share a stretch of line or run too close to tell apart');
      }
    });
    // a corner resting on another link would read as a join
    const key = (b: { x: number; y: number }) => (flat ? b.y : b.x), along = (b: { x: number; y: number }) => (flat ? b.x : b.y);
    const bs = bends.slice().sort((a, b) => key(a) - key(b));
    let from = 0;
    for (const s of set) {
      while (from < bs.length && key(bs[from]) < s.at - 1) from++;
      for (let i = from; i < bs.length && key(bs[i]) <= s.at + 1; i++) {
        if (bs[i].edge !== s.edge && along(bs[i]) >= s.lo - 1 && along(bs[i]) <= s.hi + 1) found.add('a corner of one link touches another link');
      }
    }
  }

  const labels = l.edges.flatMap((e, k) => (e.label ? [{ ...e.label, edge: k }] : [])).sort((a, b) => a.y - b.y);
  labels.forEach((t, i) => {
    if (t.x < 0 || t.y < l.headerH || t.x + t.w > l.width || t.y + t.h > l.height) found.add('an answer is outside the drawing');
    for (const b of boxes) { if (b.y > t.y + t.h) break; if (meets(t, b, 0)) { found.add('an answer covers a step'); break; } }
    for (let j = i + 1; j < labels.length && labels[j].y < t.y + t.h; j++) if (meets(t, labels[j], 0)) { found.add('two answers overlap'); break; }
    let own = false;
    for (const s of lines) {
      const r = s.flat ? { x: s.lo, y: s.at, w: s.hi - s.lo, h: 0 } : { x: s.at, y: s.lo, w: 0, h: s.hi - s.lo };
      if (s.edge === t.edge) own ||= meets(t, r, 6);
      else if (meets(t, r, 1)) found.add('an answer covers the line of another link');
    }
    if (!own) found.add('an answer is away from its own line');
  });
  return [...found];
}
