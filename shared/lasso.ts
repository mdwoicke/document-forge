// Lasso anything: draw a loop around part of a screen, ask about just that, and pin the answer to it.
// The contract shared by the server and the web app, the words both use, and the geometry of the loop (pure, no DOM).
// Erasable TypeScript only (no enums, no parameter properties).
//
// API (all under /api/projects/:p/lasso, any signed-in role):
//   POST   /answer        LassoAsk  -> LassoAnswer      worked out from the project's own records, never by a model
//   GET    /roles         -> LassoRoles                 the roles a pin can be for
//   GET    /pins          -> LassoPins                  every pin on the project, oldest first
//   POST   /pins          LassoPinBody -> LassoPin      the server works the answer out again, it never stores a posted one
//   DELETE /pins/:id      -> { ok: true }               the person who made it, or an admin
import type { NodeKind } from './types.ts';

export type LassoAction = 'tests' | 'owners' | 'open' | 'estimate';
export const LASSO_ACTIONS: LassoAction[] = ['tests', 'owners', 'open', 'estimate'];
export const LASSO_LABEL: Record<LassoAction, string> = {
  tests: 'What tests cover this', owners: 'Who owns it', open: 'What is still open here', estimate: 'Estimate it',
};

/** The most items one loop carries. Same number as ASK_MAX_LASSO_IDS in shared/ask.ts. */
export const LASSO_MAX_IDS = 40;
export const LASSO_MAX_TEXT = 600;
export const LASSO_MAX_NOTE = 500;
export const LASSO_MAX_PINS = 200;
/** The most items listed under one heading of an answer. The heading always says the full number. */
export const LASSO_GROUP_CAP = 12;

/**
 * What a loop holds: item ids ("REQ-012"), and steps of a flow as "FLW-02/n_S3" (the flow's id, then the id the step
 * has in the drawing). A step is not an item of its own in the project.
 */
export const STEP_REF = /^([A-Z]{1,6}-\d+)\/(n_[A-Za-z0-9_]{1,80})$/;
export const stepRef = (flowId: string, drawnId: string) => `${flowId}/${drawnId}`;
export function stepOf(id: string): { flowId: string; drawnId: string } | undefined {
  const m = STEP_REF.exec(id);
  return m ? { flowId: m[1], drawnId: m[2] } : undefined;
}
export const LASSO_ID = /^(?:[A-Z]{1,6}-[A-Za-z0-9][\w.-]{0,60}|[A-Z]{1,6}-\d+\/n_[A-Za-z0-9_]{1,80})$/;

export interface LassoAsk { action: LassoAction; ids: string[]; text?: string; screen?: string }
export interface LassoItem { id: string; kind: NodeKind | 'step'; title: string; note?: string; tone?: 'green' | 'red' | 'amber' }
/** A heading with its items. `total` is the full number; `items` holds at most LASSO_GROUP_CAP. */
export interface LassoGroup { title: string; note?: string; total: number; items: LassoItem[] }
export interface LassoAnswer {
  action: LassoAction;
  title: string;
  /** One sentence. */
  headline: string;
  totals: { label: string; value: string }[];
  groups: LassoGroup[];
  /** What the answer rests on, and what it could not tell. */
  notes: string[];
  ids: string[];
  at: string;
}

export interface LassoPinBody {
  /** Absent when the selection was sent on without an answer. */
  action?: LassoAction;
  ids: string[]; text?: string;
  /** The address after the project: "design?tab=flows&flow=FLW-02". */
  path: string;
  /** Element id of the tab that was open, for a screen that does not keep its tab in the address. */
  tab?: string;
  note?: string;
  /** A role, never a person's name. */
  forRole?: string;
}
export interface LassoPin {
  id: string; n: number;
  action?: LassoAction; ids: string[]; text?: string; path: string; tab?: string;
  note?: string; forRole?: string;
  answer?: LassoAnswer;
  at: string;
  /** The app role of the person who made it ("a reviewer"). Names stay out of a shared view. */
  byRole: string;
  mine: boolean; canRemove: boolean;
}
export interface LassoPins { pins: LassoPin[] }
export interface LassoRoles { roles: string[] }

// ---------- words ----------

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const NAMES: [RegExp, string, string][] = [
  [/^REQ-/, 'requirement', 'requirements'], [/^TC-/, 'test case', 'test cases'], [/^STO-/, 'story', 'stories'], [/^SUB-/, 'sub-task', 'sub-tasks'],
  [/^FEA-/, 'feature', 'features'], [/^EPI-/, 'epic', 'epics'], [/^Q-/, 'question', 'questions'], [/^RSK-/, 'risk', 'risks'], [/^CMP-/, 'component', 'components'],
  [/^CAP-/, 'capability', 'capabilities'], [/^IF-/, 'interface', 'interfaces'], [/^DE-/, 'data field', 'data fields'], [/^MAP-/, 'mapping', 'mappings'],
  [/^FLW-/, 'flow', 'flows'], [/^TRM-/, 'glossary term', 'glossary terms'], [/^DEF-/, 'defect', 'defects'], [/^SEC-/, 'document section', 'document sections'],
];
/** "12 requirements, 3 test cases" or "4 steps of FLW-02". In the order they were caught. */
export function selectionWords(ids: string[], text?: string): string {
  const groups = new Map<string, { n: number; say: (n: number) => string }>();
  const add = (key: string, say: (n: number) => string) => { const g = groups.get(key); if (g) g.n++; else groups.set(key, { n: 1, say }); };
  for (const id of ids) {
    const step = stepOf(id);
    if (step) { add(step.flowId, (n) => `${plural(n, 'step')} of ${step.flowId}`); continue; }
    const [, one, many] = NAMES.find(([re]) => re.test(id)) ?? [/./, 'item', 'items'];
    add(one, (n) => plural(n, one, many));
  }
  if (groups.size) return [...groups.values()].map((g) => g.say(g.n)).join(', ');
  return text ? 'A passage of text' : 'Nothing';
}
export const TEXT_ONLY = 'Drag a box around items, or ask Forge about these words.';

// ---------- geometry ----------

export interface Pt { x: number; y: number }
export interface Box { left: number; top: number; right: number; bottom: number }
/** One thing on the screen that a loop can catch. */
export interface Target {
  key: string;
  /** Its whole box, and the part of it that can be seen (scrolled-away parts cannot be looped). */
  box: Box; seen: Box;
  /** Positions in the list of the targets drawn around it. */
  within: number[];
  /** A table row or list row: catching its left end is enough. */
  row?: boolean;
}

export const width = (b: Box) => Math.max(0, b.right - b.left);
export const height = (b: Box) => Math.max(0, b.bottom - b.top);
export const meet = (a: Box, b: Box): Box => ({ left: Math.max(a.left, b.left), top: Math.max(a.top, b.top), right: Math.min(a.right, b.right), bottom: Math.min(a.bottom, b.bottom) });
export const boundsOf = (pts: Pt[]): Box => pts.reduce<Box>((b, p) => ({ left: Math.min(b.left, p.x), top: Math.min(b.top, p.y), right: Math.max(b.right, p.x), bottom: Math.max(b.bottom, p.y) }), { left: Infinity, top: Infinity, right: -Infinity, bottom: -Infinity });

/** Even-odd rule. The loop is closed from its last point back to its first. */
export function inLoop(p: Pt, loop: Pt[]): boolean {
  let inside = false;
  for (let i = 0, j = loop.length - 1; i < loop.length; j = i++) {
    const a = loop[i], b = loop[j];
    if (a.y > p.y !== b.y > p.y && p.x < ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y) + a.x) inside = !inside;
  }
  return inside;
}

const N = 8;
/** The share of a box inside the loop, from an even grid of sample points. */
export function coverage(b: Box, loop: Pt[]): number {
  if (!width(b) || !height(b)) return 0;
  let n = 0;
  for (let i = 0; i < N; i++) for (let j = 0; j < N; j++) if (inLoop({ x: b.left + ((i + 0.5) / N) * width(b), y: b.top + ((j + 0.5) / N) * height(b) }, loop)) n++;
  return n / (N * N);
}

const MOST = 0.6, ROW_SHARE = 0.4, ROW_PX = 160, ROW_TOUCH = 12, TALL = 160;
/** How much of a row's line at this height is inside the loop, in pixels. */
function along(b: Box, y: number, loop: Pt[]): number {
  const step = Math.max(4, width(b) / 200);
  let n = 0;
  for (let x = b.left + step / 2; x < b.right; x += step) if (inLoop({ x, y }, loop)) n++;
  return n * step;
}

/** Is this one target caught by the loop? `holds`: other targets are drawn inside it. */
export function caught(t: Target, loop: Pt[], holds: boolean): boolean {
  if (!width(t.seen) || !height(t.seen)) return false;
  if (t.row) {
    // a plain row is caught by a box of any width that crosses its middle, so a thin box down one column takes the rows.
    // A row with items drawn inside it still needs a good part, or a box around one of its items would take the row.
    const enough = (y: number) => along(t.seen, y, loop) >= (holds ? Math.min(ROW_PX, width(t.seen) * ROW_SHARE) : ROW_TOUCH);
    const middle = (t.box.top + t.box.bottom) / 2;
    if (height(t.box) <= TALL) return middle >= t.seen.top && middle <= t.seen.bottom && enough(middle);
    // a tall row (a question with its answer box) runs past the window: a good part of what shows is enough
    let n = 0;
    for (let i = 0; i < 10; i++) if (enough(t.seen.top + ((i + 0.5) / 10) * height(t.seen))) n++;
    return n >= 4;
  }
  // a tall card around other items is caught only when the loop takes in most of it, so looping three steps never catches the flow
  if (holds && height(t.box) > TALL) return coverage(t.box, loop) >= MOST;
  const mid = { x: (t.box.left + t.box.right) / 2, y: (t.box.top + t.box.bottom) / 2 };
  const shows = mid.x >= t.seen.left && mid.x <= t.seen.right && mid.y >= t.seen.top && mid.y <= t.seen.bottom;
  return (shows && inLoop(mid, loop)) || coverage(t.box, loop) >= MOST;
}

export interface Catch { /** the first `cap` keys, in the order given, once each */ keys: string[]; total: number; /** positions of every target that was caught */ at: number[] }
/** What a loop holds. `targets` come in page order. Something drawn inside a caught target is part of it, and not counted again. */
export function catchLoop(targets: Target[], loop: Pt[], cap = LASSO_MAX_IDS): Catch {
  if (loop.length < 3) return { keys: [], total: 0, at: [] };
  const holders = new Set(targets.flatMap((t) => t.within));
  const reach = boundsOf(loop);
  const hit = targets.map((t, i) => {
    const m = meet(t.seen, reach);
    return width(m) > 0 && height(m) > 0 && caught(t, loop, holders.has(i));
  });
  const at = targets.flatMap((t, i) => (hit[i] && !t.within.some((w) => hit[w]) ? [i] : []));
  const all = [...new Set(at.map((i) => targets[i].key))];
  const keys = all.slice(0, cap);
  const kept = new Set(keys);
  return { keys, total: all.length, at: at.filter((i) => kept.has(targets[i].key)) };
}

/** The box between two opposite corners, in any direction, as a loop of its four corners. */
export const boxLoop = (a: Pt, b: Pt): Pt[] => [{ x: a.x, y: a.y }, { x: b.x, y: a.y }, { x: b.x, y: b.y }, { x: a.x, y: b.y }];

/** Drops points closer than `gap` to the one before, so a slow hand does not make a long list. */
export function thin(loop: Pt[], gap = 3): Pt[] {
  const out: Pt[] = [];
  for (const p of loop) { const q = out[out.length - 1]; if (!q || Math.hypot(p.x - q.x, p.y - q.y) >= gap) out.push(p); }
  return out;
}
/** Where a panel of this size goes: beside the point, and always whole inside the window. */
export function placeNear(p: Pt, size: { w: number; h: number }, win: { w: number; h: number }, gap = 12): Pt {
  const x = p.x + gap + size.w <= win.w - 8 ? p.x + gap : p.x - gap - size.w;
  return { x: Math.max(8, Math.min(x, win.w - 8 - size.w)), y: Math.max(8, Math.min(p.y, win.h - 8 - size.h)) };
}
