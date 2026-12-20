// Process flow pictures shared by the Process Flows document, the high-level design and the technical specification.
// A flow is cut into stages once, here, so every document shows the same stages under the same names: "stage 2 of 3:
// steps 9 to 15". Each stage is drawn with its own steps in their lanes; an arrow to or from a step in another stage
// ends at a grey stub box outside the lanes ("From stage 1: ...", "Continues in stage 3: ...", "Back to stage 1: ...").
// A flow drawn in more than one stage also gets a one-page overview: one box per stage, the arrows between them, the
// start, the ends and the reject or error exits.
import type { FlowData, FlowStep, GraphNode } from '../../../../shared/types.ts';
import { mermaidId } from './common.ts';
import { tooLargeToDraw, diagramArea, MIN_SCALE } from '../../export/diagram.ts';
import { PAGE_POINTS } from '../../export/common.ts';

type Step = FlowStep;

/** About this many steps make one stage (the default of flowStages in process-flows.ts; flowStaging cuts by legibility). */
export const STAGE_TARGET = 8;
/** A stage holds no more own steps than this unless legibility leaves no choice. */
export const STAGE_MAX_STEPS = 13;
/** A stage (other than a whole flow) holds no fewer own steps than this unless the flow leaves no choice. */
export const STAGE_MIN_STEPS = 6;
/** A flow this short is drawn whole when it is legible on a page (portrait or landscape). */
export const WHOLE_MAX = 14;

/** The lane shown for a current-state step whose lane the uploaded diagram did not keep. */
export const UNKNOWN_LANE_NAME = 'Lane not recorded';

// ---------------------------------------------------------------- text

/**
 * Text for a box or arrow label: brackets and braces become round brackets ("[to be confirmed]" reads
 * "(to be confirmed)"), quotes become single quotes and other markup characters are dropped. Wrapping is left to
 * the drawing, so a label is never broken twice.
 */
export function flowText(s: string): string {
  return (s ?? '')
    .replace(/\[([^\]]*)\]/g, '($1)').replace(/\{([^}]*)\}/g, '($1)')
    .replace(/"/g, "'").replace(/\|/g, '/').replace(/[\[\]{}<>#]/g, ' ')
    .replace(/\s+/g, ' ').trim();
}

/**
 * A decision reads as a question. A short label without a question mark ("Sequence check") gets one; a longer one
 * that is a statement ("Hold up to 4 hours; supervisor releases or cancels") is left as written, and its exits carry
 * the answers.
 */
export function decisionText(label: string): string {
  const t = (label ?? '').trim();
  if (/\?\s*$/.test(t)) return t;
  if (t.split(/\s+/).length <= 4 && !/[;,:.]/.test(t)) return `${t}?`;
  return t;
}

/** A short name for a step in an overview box: the part before a semicolon or bracket. */
function shortName(label: string): string {
  const t = (label ?? '').split(/;|\s\(|\s-\s|:\s/)[0].trim();
  return t.length >= 6 ? t : (label ?? '').trim();
}

/** "step 4", "steps 4 to 9", "steps 1 to 8, 20 and 22" from 1-based positions. */
export function stepRangeText(positions: number[]): string {
  const p = [...new Set(positions)].sort((a, b) => a - b);
  if (p.length === 1) return `step ${p[0]}`;
  const runs: string[] = [];
  for (let i = 0; i < p.length;) {
    let j = i;
    while (j + 1 < p.length && p[j + 1] === p[j] + 1) j++;
    runs.push(j - i >= 2 ? `${p[i]} to ${p[j]}` : j > i ? `${p[i]}, ${p[j]}` : `${p[i]}`);
    i = j + 1;
  }
  const parts = runs.join(', ').split(', ');
  return `steps ${parts.length > 1 ? `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}` : parts[0]}`;
}

// ---------------------------------------------------------------- staging

export interface FlowStage {
  /** 0-based. */
  index: number;
  steps: Step[];
  /** 1-based positions of the steps in the flow (the step table's order). */
  positions: number[];
  /** "steps 9 to 15". */
  range: string;
  direction: 'LR' | 'TD';
}

export interface FlowStaging { steps: Step[]; stages: FlowStage[]; stageOf: Map<string, number> }

const edgesOf = (steps: Step[]) => {
  const ids = new Set(steps.map((s) => s.id));
  return steps.flatMap((s) => (s.next ?? []).filter((n) => ids.has(n.to) && n.to !== s.id).map((n) => ({ from: s.id, to: n.to, label: n.label })));
};

/**
 * Steps listed at the end of a flow but reached only by jumps from earlier steps, with the steps only they lead to
 * (a shared "Reject file" and its acknowledgement). They are drawn in the stage most of their arrows come from.
 */
function detachedChains(steps: Step[]): Step[][] {
  const pos = new Map(steps.map((s, i) => [s.id, i] as const));
  const preds = new Map<string, string[]>();
  for (const e of edgesOf(steps)) (preds.get(e.to) ?? preds.set(e.to, []).get(e.to)!).push(e.from);
  const taken = new Set<string>();
  const out: Step[][] = [];
  for (const s of steps) {
    if (taken.has(s.id)) continue;
    const p = preds.get(s.id) ?? [];
    const i = pos.get(s.id)!;
    if (s.kind !== 'error' && s.kind !== 'end') continue; // only a reject, error or end tail moves
    if (!p.length || p.some((x) => pos.get(x)! === i - 1 || pos.get(x)! > i)) continue;
    // the chain: s, then steps whose only arrows in come from the chain
    const chain = [s];
    for (let grew = true; grew;) {
      grew = false;
      for (const t of steps) {
        if (chain.includes(t) || taken.has(t.id)) continue;
        const tp = preds.get(t.id) ?? [];
        if (tp.length && tp.every((x) => chain.some((c) => c.id === x)) && (t.next ?? []).every((n) => n.to !== s.id)) { chain.push(t); grew = true; }
      }
    }
    // only a closed tail: nothing in it leads back into the flow
    if (chain.length > 3 || chain.some((c) => (c.kind !== 'error' && c.kind !== 'end' && c.kind !== 'step') || (c.next ?? []).some((n) => !chain.some((x) => x.id === n.to)))) continue;
    chain.forEach((c) => taken.add(c.id));
    out.push(chain);
  }
  return out;
}

// ---- what a stage picture holds: its own steps, one grey box per other stage it links to, and a red end box for each
// shared reject or error exit drawn in full in another stage. The drawing and the size estimate both use this plan.

interface PlanBox { id: string; text: string; decision: boolean; order: number; lane: string; kind: 'own' | 'stub' | 'exit'; stage?: number }
interface PlanLink { from: string; to: string; label?: string }
interface StagePlan { boxes: PlanBox[]; links: PlanLink[]; stubs: number; exits: number }

/** The plan of the stage holding `own`, when the flow's steps sit in stages as `stageOf` says. */
function stagePlan(steps: Step[], own: Step[], stageOf: Map<string, number>, i: number, exits: Set<string>): StagePlan {
  const byId = new Map(steps.map((s) => [s.id, s] as const));
  const posOf = new Map(steps.map((s, k) => [s.id, k + 1] as const));
  const ids = new Set(own.map((s) => s.id));
  const boxes: PlanBox[] = own.map((s, k) => ({ id: s.id, text: s.label, decision: s.kind === 'decision', order: k, lane: s.lane, kind: 'own' }));
  const links: PlanLink[] = [];
  const ins = new Map<number, { from: string; to: string; label?: string }[]>();
  const outs = new Map<number, { from: string; to: string; label?: string }[]>();
  const exitUse: string[] = [];
  const push = (m: Map<number, { from: string; to: string; label?: string }[]>, k: number, e: { from: string; to: string; label?: string }) => (m.get(k) ?? m.set(k, []).get(k)!).push(e);
  for (const s of own) for (const n of s.next ?? []) {
    if (!byId.has(n.to)) continue;
    if (ids.has(n.to)) { links.push({ from: s.id, to: n.to, label: n.label }); continue; }
    if (exits.has(n.to) && !exits.has(s.id)) {
      if (!exitUse.includes(n.to)) exitUse.push(n.to);
      links.push({ from: s.id, to: `e_${n.to}`, label: n.label });
      continue;
    }
    push(outs, stageOf.get(n.to)!, { from: s.id, to: n.to, label: n.label });
  }
  for (const s of steps) {
    if (ids.has(s.id)) continue;
    // an arrow into a shared exit drawn here is shown in its own stage, as a red end box
    for (const n of s.next ?? []) if (ids.has(n.to) && !(exits.has(n.to) && !exits.has(s.id))) push(ins, stageOf.get(s.id)!, { from: s.id, to: n.to, label: n.label });
  }
  const name = (list: string[]) => {
    const u = [...new Set(list)];
    return u.length === 1 ? flowText(byId.get(u[0])!.label) : stepRangeText(u.map((x) => posOf.get(x)!));
  };
  const others = [...new Set([...ins.keys(), ...outs.keys()])].sort((a, b) => a - b);
  // a stage that both leads to and comes from another stage gets a box for each direction when that keeps it to two
  // grey boxes; otherwise one box names both
  const split = others.reduce((a, k) => a + (ins.has(k) ? 1 : 0) + (outs.has(k) ? 1 : 0), 0) <= 2;
  let stubs = 0;
  const stub = (id: string, text: string, order: number, k: number) => { boxes.push({ id, text, decision: false, order, lane: '', kind: 'stub', stage: k }); stubs++; };
  for (const k of others) {
    const fromList = (ins.get(k) ?? []).map((e) => e.from);
    const toList = (outs.get(k) ?? []).map((e) => e.to);
    const later = k > i;
    const inText = `${later ? 'Returns from' : 'From'} stage ${k + 1}: ${name(fromList)}`;
    const outText = `${later ? 'Continues in' : 'Back to'} stage ${k + 1}: ${name(toList)}`;
    let inId = `x_st${k + 1}`; const outId = `x_st${k + 1}`;
    if (!toList.length) stub(inId, inText, -100 + k, k);
    else if (!fromList.length) stub(outId, outText, 1000 + k, k);
    else if (split) { inId = `x_st${k + 1}_in`; stub(inId, inText, -100 + k, k); stub(outId, outText, 1000 + k, k); }
    else stub(outId, `Stage ${k + 1}: ${later ? 'continues to' : 'back to'} ${name(toList)}; ${later ? 'returns from' : 'from'} ${name(fromList)}`, 1000 + k, k);
    // an arrow out of a grey box keeps its answer only when the box stands for one step, whose question it names
    const single = new Set(fromList).size === 1;
    const seen = new Set<string>();
    for (const e of ins.get(k) ?? []) {
      const key = `${e.to}|${single ? e.label ?? '' : ''}`;
      if (seen.has(key)) continue;
      seen.add(key);
      links.push({ from: inId, to: e.to, label: single ? e.label : undefined });
    }
    for (const e of outs.get(k) ?? []) links.push({ from: e.from, to: outId, label: e.label });
  }
  for (const x of exitUse) boxes.push({ id: `e_${x}`, text: `Ends at step ${posOf.get(x)}: ${byId.get(x)!.label}`, decision: false, order: 2000, lane: '', kind: 'exit' });
  return { boxes, links, stubs, exits: exitUse.length };
}

// ---- size estimate (Mermaid's layered layout, roughly): CSS pixels, then the scale on a page

/**
 * The area a flow picture gets, in points: the exporters' diagram area (one-inch margins, room for the caption) on the
 * narrower of Letter and A4 in each direction. A whole flow keeps a few lines of lead-in text (LEAD) on the page above
 * it; a stage keeps none, since stages follow the overview and each other with no text between them, so the
 * exporters give each the full area.
 */
const LEAD = 40;
const AREA = (() => {
  const p = [diagramArea(PAGE_POINTS.Letter, false), diagramArea(PAGE_POINTS.A4, false)];
  const l = [diagramArea(PAGE_POINTS.Letter, true), diagramArea(PAGE_POINTS.A4, true)];
  return {
    portrait: { w: Math.min(...p.map((a) => a.w)), h: Math.min(...p.map((a) => a.h)) },
    landscape: { w: Math.min(...l.map((a) => a.w)), h: Math.min(...l.map((a) => a.h)) },
  };
})();

/** Box size in CSS pixels, measured on Mermaid's drawing: 16 px text wrapped at about 22 characters. */
function boxSize(text: string, decision: boolean): { w: number; h: number } {
  const chars = text.length + 6; // the NEW or CHANGED tag
  const lines = Math.max(1, Math.ceil(chars / 22));
  const w = Math.min(180, chars * 8) + 60;
  const h = 30 + lines * 24;
  return decision ? { w: w + 90, h: h + 40 } : { w, h };
}

interface Box { id: string; text: string; decision: boolean; order: number; lane: string }

/** Raw measures of a layered drawing: length along the reading direction, breadth across it, lane boxes crossed. */
interface Raw { along: number; across: number; levels: number; ranks: number }

function rawLayout(boxes: Box[], links: { from: string; to: string }[], dir: 'LR' | 'TD'): Raw {
  if (!boxes.length) return { along: 0, across: 0, levels: 0, ranks: 0 };
  const known = new Set(boxes.map((b) => b.id));
  const rank = new Map<string, number>(boxes.map((b) => [b.id, 0]));
  // the links left once each loop is broken where it closes (as the layout does), found by a walk in reading order
  const inner = links.filter((l) => known.has(l.from) && known.has(l.to) && l.from !== l.to);
  const back = new Set<{ from: string; to: string }>();
  const state = new Map<string, number>();
  const visit = (id: string) => {
    state.set(id, 1);
    for (const l of inner.filter((x) => x.from === id)) {
      if (state.get(l.to) === 1) back.add(l);
      else if (!state.has(l.to)) visit(l.to);
    }
    state.set(id, 2);
  };
  const sorted = [...boxes].sort((a, b) => a.order - b.order);
  for (const b of sorted) if (!inner.some((l) => l.to === b.id) && !state.has(b.id)) visit(b.id);
  for (const b of sorted) if (!state.has(b.id)) visit(b.id);
  const fwd = inner.filter((l) => !back.has(l));
  // lane boxes crossed along the longest path
  const laneOf = new Map(boxes.map((b) => [b.id, b.lane] as const));
  const crossed = new Map<string, number>(boxes.map((b) => [b.id, 1]));
  for (let k = 0; k < boxes.length; k++) for (const l of fwd) {
    rank.set(l.to, Math.max(rank.get(l.to)!, rank.get(l.from)! + 1));
    crossed.set(l.to, Math.max(crossed.get(l.to)!, crossed.get(l.from)! + (laneOf.get(l.from) !== laneOf.get(l.to) ? 1 : 0)));
  }
  const byRank = new Map<number, Box[]>();
  for (const b of boxes) (byRank.get(rank.get(b.id)!) ?? byRank.set(rank.get(b.id)!, []).get(rank.get(b.id)!)!).push(b);
  const size = new Map(boxes.map((b) => [b.id, boxSize(b.text, b.decision)] as const));
  let along = 0; let across = 0;
  for (const rs of byRank.values()) {
    const sz = rs.map((b) => size.get(b.id)!);
    if (dir === 'LR') { along += Math.max(...sz.map((x) => x.w)) + 50; across = Math.max(across, sz.reduce((a, x) => a + x.h + 40, 0)); } else { along += Math.max(...sz.map((x) => x.h)) + 45; across = Math.max(across, sz.reduce((a, x) => a + x.w + 50, 0)); }
  }
  return { along, across, levels: Math.max(...crossed.values()), ranks: byRank.size };
}

/** The measures the size estimate is built from (exported for the calibration checks). */
export interface LayoutFeatures { along: number; bands: number; across: number; levels: number; lanes: number; pieces: number; ranks: number; boxes: number }

function features(boxes: Box[], links: { from: string; to: string }[], dir: 'LR' | 'TD'): LayoutFeatures {
  const group = new Map(boxes.map((b) => [b.id, b.id] as const));
  const root = (id: string): string => (group.get(id) === id ? id : root(group.get(id)!));
  for (const l of links) if (group.has(l.from) && group.has(l.to) && root(l.from) !== root(l.to)) group.set(root(l.from), root(l.to));
  const pieces = [...new Set(boxes.map((b) => root(b.id)))].map((r) => boxes.filter((b) => root(b.id) === r));
  const raws = pieces.map((p) => rawLayout(p, links, dir));
  const laneNames = [...new Set(boxes.map((b) => b.lane))];
  // a lane box keeps its steps together, so lanes a path goes in and out of stack one after the other
  const bands = laneNames.reduce((a, l) => a + rawLayout(boxes.filter((b) => b.lane === l), links, dir).along, 0);
  return {
    // separate pieces sit side by side
    along: Math.max(...raws.map((r) => r.along)), bands, across: raws.reduce((a, r) => a + r.across, 0),
    levels: Math.max(...raws.map((r) => r.levels)), lanes: laneNames.filter(Boolean).length, pieces: pieces.length,
    ranks: Math.max(...raws.map((r) => r.ranks)), boxes: boxes.length,
  };
}

/**
 * Estimated drawing size in CSS pixels. Fitted to Mermaid's own drawings of the stages and whole flows of the sample
 * projects (see flow-staging.test.ts), then made larger by the spread of that fit, so a stage judged legible here is
 * legible when drawn.
 */
function estimate(boxes: Box[], links: { from: string; to: string }[], dir: 'LR' | 'TD'): { w: number; h: number } {
  const f = features(boxes, links, dir);
  return estimateFrom(f, dir);
}

/** The fitted size model (separate so the calibration check can feed it measured features). */
export function estimateFrom(f: LayoutFeatures, dir: 'LR' | 'TD'): { w: number; h: number } {
  const c = FIT[dir];
  const length = Math.max(150, (c.l[0] + c.l[1] * f.along + c.l[2] * f.levels + c.l[3] * f.bands) * c.l[4]);
  const breadth = Math.max(150, (c.b[0] + c.b[1] * f.across + c.b[2] * f.lanes + c.b[3] * f.boxes) * c.b[4]);
  return dir === 'TD' ? { w: breadth, h: length } : { w: length, h: breadth };
}

/** Coefficients of the size model: [constant, along, levels, bands, margin] and [constant, across, lanes, boxes, margin]. */
const FIT: Record<'LR' | 'TD', { l: number[]; b: number[] }> = {
  // least-squares fit to 352 drawings (176 each way) of stages and whole flows of the four sample projects, drawn with
  // the layered layout; the margins (1.1 and 1.15) leave 4 of the 352 judged legible that print between 0.367 and 0.406
  TD: { l: [-22.7, 0.168, 45.64, 0.852, 1.1], b: [26.8, 0.654, 13.04, 36.22, 1.15] },
  LR: { l: [75.7, 0.235, -5.94, 0.778, 1.1], b: [91.9, 0.477, 4.81, 18.67, 1.15] },
};

/** Points per CSS pixel the drawing gets on its best page (portrait or landscape). */
function pageScale(d: { w: number; h: number }, lead: number): number {
  const f = (a: { w: number; h: number }) => Math.min(NATURAL, a.w / d.w, (a.h - lead) / d.h);
  return Math.max(f(AREA.portrait), f(AREA.landscape));
}
const NATURAL = 0.75;

/** The direction a stage reads best in, and the scale it then gets. */
function bestDirection(plan: StagePlan, own: Step[], lead = 0): { dir: 'LR' | 'TD'; scale: number } {
  const lr = pageScale(estimate(plan.boxes, plan.links, 'LR'), lead);
  const td = pageScale(estimate(plan.boxes, plan.links, 'TD'), lead);
  // a stage with no more than one decision reads left to right unless that costs real legibility
  const linear = own.filter((s) => s.kind === 'decision').length <= 1;
  if (linear) return lr >= td * 0.85 ? { dir: 'LR', scale: lr } : { dir: 'TD', scale: td };
  return td >= lr * 0.85 ? { dir: 'TD', scale: td } : { dir: 'LR', scale: lr };
}

/** Layout measures and plan counts of one stage of a staging (for the calibration checks). */
export function stageFeatures(st: FlowStaging, i: number, dir: 'LR' | 'TD' = st.stages[i].direction): LayoutFeatures & { stubs: number; exits: number } {
  const plan = stagePlan(st.steps, st.stages[i].steps, st.stageOf, i, errorExits(st.steps));
  return { ...features(plan.boxes, plan.links, dir), stubs: plan.stubs, exits: plan.exits };
}

/** The scale the estimate gives a stage on its best page (for checks and tests). */
export function stageScale(st: FlowStaging, i: number): number {
  const plan = stagePlan(st.steps, st.stages[i].steps, st.stageOf, i, errorExits(st.steps));
  return bestDirection(plan, st.stages[i].steps, st.stages.length === 1 ? LEAD : 0).scale;
}

/** The legibility floor of the exporters (points per CSS pixel), which a stage is cut to keep. */
const FLOOR = MIN_SCALE;
/**
 * A whole flow is drawn in one picture only when its estimate clears the floor by this much. A whole flow has the
 * most arrows crossing between lanes and separate starts side by side, which the estimate sees least well: on the
 * sample projects one 10-step flow estimated at 0.43 printed at 0.38, while the whole flows estimated at 0.47 or
 * more printed at 0.44 or more.
 */
const WHOLE_SAFETY = 1.1;

const cache = new WeakMap<Step[], FlowStaging>();

/**
 * The stages a flow is drawn in. A flow of up to WHOLE_MAX steps whose picture is legible on a page (portrait or
 * landscape) is one stage. Otherwise ways of cutting the flow's main sequence into stages are scored, two stages first,
 * then three and so on (every way while they are few, else the cheapest by a quick per-stage cost): every stage
 * legible first, then as few stages as that allows, few grey boxes and few arrows between stages, no stage under
 * STAGE_MIN_STEPS steps where the flow leaves a choice, and cuts where the lane changes or a new start begins. A
 * shared reject or error exit is drawn in full in one stage and as a red end box in the others, so it never forces a
 * cut.
 */
export function flowStaging(steps: Step[]): FlowStaging {
  const hit = cache.get(steps);
  if (hit) return hit;
  const edges = edgesOf(steps);
  const exits = errorExits(steps);
  const posOf = new Map(steps.map((s, i) => [s.id, i + 1] as const));
  const plans = (groups: Step[][]) => {
    const stageOf = new Map<string, number>();
    groups.forEach((gr, i) => gr.forEach((s) => stageOf.set(s.id, i)));
    return { stageOf, plans: groups.map((gr, i) => stagePlan(steps, steps.filter((s) => gr.includes(s)), stageOf, i, exits)) };
  };
  const make = (groups: Step[][]): FlowStaging => {
    const { stageOf, plans: ps } = plans(groups);
    const stages = groups.map((gr, i) => {
      const ordered = steps.filter((s) => gr.includes(s));
      const positions = ordered.map((s) => posOf.get(s.id)!);
      return { index: i, steps: ordered, positions, range: stepRangeText(positions), direction: bestDirection(ps[i], ordered, groups.length === 1 ? LEAD : 0).dir };
    });
    const r = { steps, stages, stageOf };
    cache.set(steps, r);
    return r;
  };
  const whole = bestDirection(plans([steps]).plans[0], steps, LEAD);
  if (steps.length <= WHOLE_MAX && whole.scale >= FLOOR * WHOLE_SAFETY) return make([steps]);

  const chains = detachedChains(steps);
  const detached = new Set(chains.flat().map((s) => s.id));
  const core = steps.filter((s) => !detached.has(s.id));
  const n = core.length;
  const maxStages = Math.max(2, Math.ceil(steps.length / 3));

  // each detached chain goes to a stage that has an arrow into it: every such choice is tried and scored
  const homes = (groups: Step[][]): Step[][][] => {
    let options: Step[][][] = [groups.map((g) => [...g])];
    for (const ch of chains) {
      const ids = new Set(ch.map((c) => c.id));
      const from = groups.map((g, i) => (edges.some((e) => ids.has(e.to) && !ids.has(e.from) && g.some((s) => s.id === e.from)) ? i : -1)).filter((i) => i >= 0);
      options = options.flatMap((o) => (from.length ? from : [0]).map((i) => o.map((g, j) => (j === i ? [...g, ...ch] : g))));
    }
    return options;
  };

  const startOf = new Set(steps.filter((s) => s.kind === 'start').map((s) => s.id));
  // the smallest stage the flow allows: STAGE_MIN_STEPS, or less when the flow is too short to share out
  const minSize = (k: number) => Math.min(STAGE_MIN_STEPS, Math.floor(steps.length / k));
  const scoreOf = (groups: Step[][]): { score: number; bad: number } => {
    const { stageOf, plans: ps } = plans(groups);
    let score = groups.length * 40;
    let bad = 0;
    // arrows between stages that are not exits: each is a grey box to follow
    score += edges.filter((e) => stageOf.get(e.from) !== stageOf.get(e.to) && !(exits.has(e.to) && !exits.has(e.from))).length * 2;
    groups.forEach((g, i) => {
      const p = ps[i];
      const size = g.length;
      score += p.stubs * 6 + p.exits;
      if (p.stubs > 2) score += (p.stubs - 2) * 30;
      if (p.stubs * 3 > p.boxes.length) score += 40;
      if (size < minSize(groups.length)) score += (minSize(groups.length) - size) * 25;
      if (size > STAGE_MAX_STEPS) score += (size - STAGE_MAX_STEPS) * 30;
      const { scale } = bestDirection(p, steps.filter((s) => g.includes(s)));
      if (scale < FLOOR) bad += FLOOR - scale;
      const first = steps.find((s) => g.includes(s))!;
      if (startOf.has(first.id)) score -= 3;
    });
    // a cut where the lane changes reads naturally; stages of even size balance the pages
    for (let i = 1; i < groups.length; i++) {
      const prev = groups[i - 1].filter((s) => !detached.has(s.id));
      const a = prev[prev.length - 1]; const b = groups[i].find((s) => !detached.has(s.id));
      if (a && b && a.lane !== b.lane) score -= 2;
    }
    const sizes = groups.map((g) => g.length);
    score += (Math.max(...sizes) - Math.min(...sizes)) * 0.5;
    return { score, bad };
  };

  // a quick cost of one run of the main sequence as a stage, with the steps before it, after it and in detached
  // chains each counted as one other stage: for long flows, whose sets of cuts are too many to score one by one
  const chainStage = new Map<string, number>(chains.flat().map((s) => [s.id, 3]));
  const runCache = new Map<string, number>();
  const runCost = (a: number, b: number, k: number): number => {
    const key = `${a}:${b}:${k}`;
    const hit = runCache.get(key);
    if (hit !== undefined) return hit;
    const stageOf = new Map(chainStage);
    core.forEach((s, x) => stageOf.set(s.id, x < a ? 0 : x < b ? 1 : 2));
    const own = core.slice(a, b);
    const p = stagePlan(steps, own, stageOf, 1, exits);
    let c = 40 + p.stubs * 6 + p.exits + (p.stubs > 2 ? (p.stubs - 2) * 30 : 0) + (p.stubs * 3 > p.boxes.length ? 40 : 0);
    if (own.length < minSize(k)) c += (minSize(k) - own.length) * 25;
    if (own.length > STAGE_MAX_STEPS) c += (own.length - STAGE_MAX_STEPS) * 30;
    const { scale } = bestDirection(p, own);
    if (scale < FLOOR) c += 1e4 * (FLOOR - scale) + 1e3;
    if (startOf.has(own[0].id)) c -= 3;
    if (a > 0 && core[a - 1].lane !== own[0].lane) c -= 2;
    runCache.set(key, c);
    return c;
  };
  /** The cheapest cuts into k runs by those quick costs (dynamic programming over where each run ends). */
  const quickCuts = (k: number): number[] | undefined => {
    const best = Array.from({ length: k + 1 }, () => new Array<number>(n + 1).fill(Infinity));
    const from = Array.from({ length: k + 1 }, () => new Array<number>(n + 1).fill(-1));
    best[0][0] = 0;
    for (let j = 1; j <= k; j++) for (let b = 1; b <= n; b++) for (let a = Math.max(0, b - STAGE_MAX_STEPS - 2); a <= b - 2; a++) {
      if (best[j - 1][a] === Infinity) continue;
      const c = best[j - 1][a] + runCost(a, b, k);
      if (c < best[j][b]) { best[j][b] = c; from[j][b] = a; }
    }
    if (best[k][n] === Infinity) return undefined;
    const cuts: number[] = [];
    for (let j = k, b = n; j > 1; j--) { b = from[j][b]; cuts.unshift(b); }
    return cuts;
  };
  const choose = (n0: number, k0: number) => { let r = 1; for (let x = 1; x <= k0; x++) r = (r * (n0 - k0 + x)) / x; return r; };

  // every set of cuts in the main sequence (or, for a long flow, the cheapest by the quick cost), for each number of
  // stages; stop at the first number of stages that keeps every stage legible (more stages only add pages and grey boxes)
  let best: { groups: Step[][]; score: number; bad: number } | undefined;
  const cutsets = (k: number, from: number, acc: number[]): number[][] => {
    if (acc.length === k - 1) return [acc];
    const out: number[][] = [];
    for (let c = from; c <= n - 1; c++) out.push(...cutsets(k, c + 1, [...acc, c]));
    return out;
  };
  for (let k = 2; k <= maxStages && k <= n; k++) {
    const quick = choose(n - 1, k - 1) > 2000 ? quickCuts(k) : undefined;
    for (const cuts of choose(n - 1, k - 1) > 2000 ? (quick ? [quick] : []) : cutsets(k, 1, [])) {
      const bounds = [0, ...cuts, n];
      const sizes = bounds.slice(1).map((b, i) => b - bounds[i]);
      if (sizes.some((x) => x < 2 || x > STAGE_MAX_STEPS + 2)) continue;
      for (const groups of homes(bounds.slice(1).map((b, i) => core.slice(bounds[i], b)))) {
        const { score, bad } = scoreOf(groups);
        // legibility first: the stages that fall short, by how much; then the score
        if (!best || bad < best.bad - 1e-9 || (Math.abs(bad - best.bad) <= 1e-9 && score < best.score)) best = { groups, score, bad };
      }
    }
    if (best && best.bad === 0) break;
  }
  return make(best ? best.groups : [steps]);
}

// ---------------------------------------------------------------- drawing

export interface FlowDrawOptions {
  /** A current-state flow: no NEW or CHANGED marks, and steps in an unknown lane drawn outside the lanes. */
  current?: boolean;
  /** The lane name that means "not recorded" (current-state flows read from an upload). */
  unknownLane?: string;
  /** What kind of party a lane is, from the shared party model, so a lane and the context diagram agree. */
  laneKind?: (lane: string) => string | undefined;
}

const STUB_CLASS = '  classDef stub fill:#f1f5f9,stroke:#64748b,stroke-dasharray:4 3,color:#1e293b';
const NEW_CLASS = '  classDef newStep fill:#dcfce7,stroke:#15803d,stroke-width:2px';
const CHANGED_CLASS = '  classDef changedStep fill:#fef3c7,stroke:#b45309,stroke-width:2px';
const EXIT_CLASS = '  classDef exitRef fill:#fee2e2,stroke:#b91c1c,stroke-dasharray:4 3,color:#1e293b';

function shapeOf(s: Step, current: boolean): string {
  const tag = current ? '' : s.change === 'new' ? ' - NEW' : s.change === 'changed' ? ' - CHANGED' : '';
  const t = flowText(s.kind === 'decision' ? decisionText(s.label) : s.label) + tag;
  switch (s.kind) {
    // a six-sided box: it holds a question in far less room than a diamond, so a stage stays legible on one page
    case 'decision': return `{{"${t}"}}`;
    case 'start': case 'end': return `(["${t}"])`;
    case 'error': return current ? `["${t}"]` : `[/"${t}"/]`;
    default: return `["${t}"]`;
  }
}

const laneTitle = (lane: string, laneType?: string) => flowText(`${lane}${laneType ? ` (${laneType})` : ''}`);

function titled(title: string, code: string): string {
  return `---\ntitle: "${flowText(title)}"\n---\n${code}`;
}

/** The title of a stage picture: "FLW-01 stage 2 of 3: steps 9 to 15". */
export function stageTitle(flowId: string, st: FlowStaging, i: number): string {
  return `${flowId} stage ${i + 1} of ${st.stages.length}: ${st.stages[i].range}`;
}

/**
 * One stage of a flow: its own steps in their lanes; a grey box for each other stage it links to ("From stage 1",
 * "Continues in stage 3", "Back to stage 1"; one box naming both ways when two boxes would be too many), boxes that lead
 * in first and the others last; and a red end box for each shared reject or error exit drawn in full in another
 * stage ("Ends at step 20: Reject file"). All of these sit outside the lanes.
 */
export function stageMermaid(flow: GraphNode<FlowData>, st: FlowStaging, i: number, opts: FlowDrawOptions = {}): string {
  const stage = st.stages[i];
  const whole = st.stages.length === 1;
  const fid = mermaidId(flow.id);
  const plan = stagePlan(st.steps, stage.steps, st.stageOf, i, errorExits(st.steps));
  const own = new Set(stage.steps.map((s) => s.id));
  const id = (x: string) => (own.has(x) ? `${fid}_${mermaidId(x)}` : `${fid}_x_${mermaidId(x)}`);
  const lines = [`flowchart ${stage.direction}`];
  const extra = plan.boxes.filter((b) => b.kind !== 'own');
  const stubs = extra.filter((b) => b.kind === 'stub');
  const exitBoxes = extra.filter((b) => b.kind === 'exit');
  // boxes that only lead in come first, so they are laid out before the steps they lead into
  for (const b of stubs.filter((x) => x.order < 0)) lines.push(`  ${id(b.id)}(["${flowText(b.text)}"])`);
  const lanes: string[] = [];
  for (const s of stage.steps) if (!lanes.includes(s.lane)) lanes.push(s.lane);
  lanes.forEach((lane, li) => {
    if (opts.unknownLane && lane === opts.unknownLane) return;
    const laneType = stage.steps.find((s) => s.lane === lane)?.laneType;
    lines.push(`  subgraph ${fid}_lane${li}["${laneTitle(lane, opts.current ? undefined : (opts.laneKind?.(lane) ?? laneType))}"]`);
    lines.push(`    direction ${stage.direction === 'LR' ? 'LR' : 'TB'}`);
    for (const s of stage.steps.filter((x) => x.lane === lane)) lines.push(`    ${id(s.id)}${shapeOf(s, !!opts.current)}`);
    lines.push('  end');
  });
  if (opts.unknownLane) for (const s of stage.steps.filter((x) => x.lane === opts.unknownLane)) lines.push(`  ${id(s.id)}${shapeOf(s, !!opts.current)}`);
  for (const b of stubs.filter((x) => x.order >= 0)) lines.push(`  ${id(b.id)}(["${flowText(b.text)}"])`);
  for (const b of exitBoxes) lines.push(`  ${id(b.id)}[/"${flowText(b.text)}"/]`);
  for (const l of plan.links) lines.push(l.label ? `  ${id(l.from)} -->|"${flowText(l.label)}"| ${id(l.to)}` : `  ${id(l.from)} --> ${id(l.to)}`);
  lines.push(NEW_CLASS, CHANGED_CLASS);
  if (stubs.length) lines.push(STUB_CLASS);
  if (exitBoxes.length) lines.push(EXIT_CLASS);
  if (!opts.current) {
    const news = stage.steps.filter((s) => s.change === 'new').map((s) => id(s.id));
    const changed = stage.steps.filter((s) => s.change === 'changed').map((s) => id(s.id));
    if (news.length) lines.push(`  class ${news.join(',')} newStep`);
    if (changed.length) lines.push(`  class ${changed.join(',')} changedStep`);
  }
  if (stubs.length) lines.push(`  class ${stubs.map((b) => id(b.id)).join(',')} stub`);
  if (exitBoxes.length) lines.push(`  class ${exitBoxes.map((b) => id(b.id)).join(',')} exitRef`);
  return stageFrontMatter(whole ? undefined : stageTitle(flow.id, st, i)) + lines.join('\n');
}

/**
 * Front matter of a stage picture: its title, and Mermaid's layered layout with tighter spacing between ranks and
 * boxes than the default. Measured on the sample projects' stages this prints them about an eighth larger (text
 * size unchanged) and keeps each lane a separate box. Set in the picture itself, so the app and the exports agree.
 */
function stageFrontMatter(title?: string): string {
  return `---\n${title ? `title: "${flowText(title)}"\n` : ''}config:\n  layout: layered\n  flowchart:\n    rankSpacing: ${RANK_SPACING}\n    nodeSpacing: ${NODE_SPACING}\n---\n`;
}
const RANK_SPACING = 20;
const NODE_SPACING = 25;

const someLabels = (xs: string[]) => {
  const u = [...new Set(xs.map((x) => flowText(shortName(x))))];
  return u.length <= 2 ? u.join('; ') : `${u.slice(0, 2).join('; ')} and ${u.length - 2} more`;
};

/**
 * The reject or error exits of a flow: error steps that end the flow, or lead only to steps that end it (such as
 * "Reject file" then "Write rejection acknowledgement"). Each is drawn once in the overview.
 */
function errorExits(steps: Step[]): Set<string> {
  const byId = new Map(steps.map((s) => [s.id, s] as const));
  const ends = (s: Step, seen = new Set<string>()): boolean => {
    if (seen.has(s.id)) return false;
    seen.add(s.id);
    return (s.next ?? []).every((n) => { const t = byId.get(n.to); return !t || ends(t, seen); });
  };
  return new Set(steps.filter((s) => s.kind === 'error' && ends(s)).map((s) => s.id));
}

/** Steps that end the flow normally (not after a reject or error). */
function normalEnds(steps: Step[], errs: Set<string>): Step[] {
  const ids = new Set(steps.map((s) => s.id));
  const after = new Set<string>();
  const walk = (id: string) => { for (const n of steps.find((s) => s.id === id)?.next ?? []) if (!after.has(n.to)) { after.add(n.to); walk(n.to); } };
  errs.forEach(walk);
  return steps.filter((s) => !errs.has(s.id) && !after.has(s.id) && !(s.next ?? []).some((n) => ids.has(n.to) && n.to !== s.id));
}

/** A few words: cut at a word boundary, with no trailing question mark (a stage name is not a question). */
function fewWords(text: string, max = 200): string {
  const t = shortName(text).replace(/\?+$/, '');
  if (t.length <= max) return t;
  const cut = t.slice(0, max + 1).replace(/\s+\S*$/, '');
  return `${cut || t.slice(0, max)}...`;
}

/**
 * A stage's name: what it does, read from its first main step that does something (a step or a start, not a
 * decision: a question such as "File type" names a stage badly), in a few words. The step range says where it ends;
 * one name keeps a four-stage overview short enough to share a page with its heading.
 */
function stageName(stage: FlowStage, errs: Set<string>): string {
  const main = stage.steps.filter((s) => !errs.has(s.id) && s.kind !== 'end');
  const doing = main.filter((s) => s.kind !== 'decision');
  return fewWords((doing.length ? doing : main.length ? main : stage.steps)[0].label, 70);
}

/** The words on an arrow between stages: the answer with its question ("Duplicate file? No"), or nothing. */
function answerText(question: Step | undefined, answer: string): string {
  if (!answer || !question || question.kind !== 'decision') return '';
  const q = fewWords(question.label, 40);
  return q.endsWith('...') ? '' : `${q}? ${answer}`;
}

/**
 * A one-page overview of a flow drawn in stages: one box per stage with its step range and the step it starts
 * with (no lanes, to keep it small); the arrows between stages (labelled with the decision answer when only one answer routes them); the start,
 * the end and one shared reject or error exit. Undefined for a flow drawn whole: that picture is its own overview.
 */
export function overviewMermaid(flow: GraphNode<FlowData>, st: FlowStaging): string | undefined {
  if (st.stages.length < 2) return undefined;
  const fid = mermaidId(flow.id);
  const sid = (i: number) => `${fid}_st${i + 1}`;
  const steps = st.steps;
  const byId = new Map(steps.map((s) => [s.id, s] as const));
  const errs = errorExits(steps);
  const ends = normalEnds(steps, errs);
  const lines = ['flowchart TD'];
  const hasPred = new Set(steps.flatMap((s) => (s.next ?? []).filter((n) => n.to !== s.id).map((n) => n.to)));
  const starts = steps.filter((s) => s.kind === 'start' || !hasPred.has(s.id));
  lines.push(`  ${fid}_start(["Start"])`);
  st.stages.forEach((stage, i) => {
    lines.push(`  ${sid(i)}["<b>Stage ${i + 1}: ${stage.range}</b><br/>${flowText(stageName(stage, errs))}"]`);
  });
  if (ends.length) lines.push(`  ${fid}_end(["End"])`);
  if (errs.size) lines.push(`  ${fid}_err[/"${flowText(errs.size === 1 ? byId.get([...errs][0])!.label : 'Reject or error')}"/]`);
  // start arrows, named when the flow has more than one start
  const startStages = new Map<number, Step[]>();
  for (const s of starts) { const k = st.stageOf.get(s.id)!; (startStages.get(k) ?? startStages.set(k, []).get(k)!).push(s); }
  for (const [k, ss] of [...startStages.entries()].sort((a, b) => a[0] - b[0])) {
    lines.push(startStages.size > 1 ? `  ${fid}_start -->|"${someLabels(ss.map((s) => s.label))}"| ${sid(k)}` : `  ${fid}_start --> ${sid(k)}`);
  }
  // arrows between stages, one per pair; an arrow into a reject or error exit goes to the shared exit instead
  const pairs = new Map<string, { from: string; label: string }[]>();
  const errFrom = new Map<number, Set<string>>();
  for (const s of steps) for (const n of s.next ?? []) {
    const t = byId.get(n.to);
    if (!t || n.to === s.id) continue;
    const a = st.stageOf.get(s.id)!; const b = st.stageOf.get(t.id)!;
    if (errs.has(t.id) && !errs.has(s.id)) { (errFrom.get(a) ?? errFrom.set(a, new Set()).get(a)!).add(t.id); continue; }
    if (a === b || errs.has(s.id)) continue;
    const list = pairs.get(`${a}>${b}`) ?? pairs.set(`${a}>${b}`, []).get(`${a}>${b}`)!;
    list.push({ from: s.id, label: n.label ?? '' });
  }
  for (const [k, labels] of pairs) {
    const [a, b] = k.split('>').map(Number);
    // an answer is shown only with its question, and only when one answer of one question routes the arrow
    const named = [...new Set(labels.map((l) => `${l.from}|${l.label}`))];
    const answer = named.length === 1 ? flowText(answerText(byId.get(labels[0].from), labels[0].label)) : '';
    const text = b < a ? `Back${answer ? `: ${answer}` : ''}` : answer;
    const link = b < a ? '-.->' : '-->';
    lines.push(text ? `  ${sid(a)} ${link}|"${text}"| ${sid(b)}` : `  ${sid(a)} ${link} ${sid(b)}`);
  }
  for (const k of [...new Set(ends.map((e) => st.stageOf.get(e.id)!))].sort((a, b) => a - b)) lines.push(`  ${sid(k)} --> ${fid}_end`);
  for (const [k, ids] of [...errFrom.entries()].sort((a, b) => a[0] - b[0])) {
    lines.push(errs.size > 1 ? `  ${sid(k)} -.->|"${someLabels([...ids].map((id) => byId.get(id)!.label))}"| ${fid}_err` : `  ${sid(k)} -.-> ${fid}_err`);
  }
  lines.push('  classDef stage fill:#ffffff,stroke:#334155,stroke-width:2px');
  lines.push('  classDef term fill:#f1f5f9,stroke:#64748b');
  lines.push('  classDef err fill:#fee2e2,stroke:#b91c1c');
  lines.push(`  class ${st.stages.map((_, i) => sid(i)).join(',')} stage`);
  lines.push(`  class ${[`${fid}_start`, ...(ends.length ? [`${fid}_end`] : [])].join(',')} term`);
  if (errs.size) lines.push(`  class ${fid}_err err`);
  return titled(`${flow.id} overview: the whole flow in ${st.stages.length} stages`, lines.join('\n'));
}

export interface FlowPicture { key: string; code: string; flowId?: string; overview?: boolean }

/**
 * Every picture of a flow, in reading order: the overview (for a flow drawn in stages), then each stage. The last
 * stage carries the flow id, so exporters know the step table follows it.
 */
export function flowPictures(flow: GraphNode<FlowData>, opts: FlowDrawOptions = {}): FlowPicture[] {
  const steps = flow.data?.steps ?? [];
  if (!steps.length) return [];
  const st = flowStaging(steps);
  const out: FlowPicture[] = [];
  const ov = overviewMermaid(flow, st);
  if (ov) out.push({ key: `${flow.id}:overview`, code: ov, overview: true });
  st.stages.forEach((_, i) => out.push({ key: st.stages.length === 1 ? flow.id : `${flow.id}:stage${i + 1}`, code: stageMermaid(flow, st, i, opts) }));
  out[out.length - 1].flowId = flow.id;
  for (const p of out) if (tooLargeToDraw(p.code)) throw new Error(`${p.key} is too large to draw`);
  return out;
}

/** The overview of a flow for a document that shows only the overview: the whole flow when it is one stage. */
export function flowGlance(flow: GraphNode<FlowData>, opts: FlowDrawOptions = {}): string | undefined {
  const steps = flow.data?.steps ?? [];
  if (!steps.length) return undefined;
  const st = flowStaging(steps);
  return overviewMermaid(flow, st) ?? stageMermaid(flow, st, 0, opts);
}

/** "It is drawn as an overview and then in 3 stages ..." for a flow long enough to be split, else nothing. */
export function stagingNote(steps: Step[]): string {
  const k = steps.length ? flowStaging(steps).stages.length : 1;
  return k > 1 ? ` It is drawn first as a one-page overview, one box per stage, and then in ${k} stages, each small enough to print legibly on one page.` : '';
}

/** How to read the flow pictures: colours, stubs, overview. */
export const FLOW_READING = 'In each diagram, boxes are grouped by lane: the person, team or system that performs the step. A six-sided box is a decision, written as a question, and each arrow out of it is labelled with the answer. In future-state diagrams, steps marked NEW are introduced by this project and shaded green; steps marked CHANGED work differently from today and are shaded amber. A long flow is shown first as an overview, one box per stage with the steps it covers, and then stage by stage. In a stage, a grey box with a dashed outline stands for another stage, one box for each: "From stage 1" shows where the stage starts from, "Continues in stage 3" where it goes next, "Back to stage 1" a loop back; a box such as "Stage 1: back to step 2; from step 6" stands for both directions. A red box with a dashed outline, such as "Ends at step 20", is a shared reject or error exit drawn in full in one stage. The step table under each flow lists every step in order.';

/** Estimated drawing size of one stage in both directions (CSS pixels), for checks and tests. */
export function stageEstimate(st: FlowStaging, i: number): { LR: { w: number; h: number }; TD: { w: number; h: number } } {
  const plan = stagePlan(st.steps, st.stages[i].steps, st.stageOf, i, errorExits(st.steps));
  return { LR: estimate(plan.boxes, plan.links, 'LR'), TD: estimate(plan.boxes, plan.links, 'TD') };
}
