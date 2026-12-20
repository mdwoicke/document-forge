// Dependency analysis for the plan: chains, the critical path, slack per story, cycles and stories planned
// before what they wait on. Pure and dependency free, so the server (GET /plan/dependencies) and the browser
// (the what-if on Plan > Dependencies) run exactly the same code and can never disagree.
// Erasable TypeScript only: the server runs this file directly through Node's type stripping.

/** A story in a numbered sprint. Stories outside the sprints (after go-live, not placed) are left out. */
export interface DepNode { id: string; points: number; sprint: number }
/** `after` waits on `before`: `before` must finish first. */
export interface DepEdge { before: string; after: string }

export interface DepChain {
  /** Story ids, first to finish first. */
  ids: string[];
  points: number;
  firstSprint: number;
  lastSprint: number;
  /** The chain's slack: the least slack of its stories (its first story's; slack never falls along a chain). Later stories may have more. */
  slack: number;
  /** Set on the one chain that is `DepAnalysis.critical`. */
  critical?: boolean;
}

export interface DepAnalysis {
  /** The last sprint with work in it: go-live follows it. */
  lastSprint: number;
  /** Dependency cycles, each listed once in a stable order. Stories on a cycle get no slack and are on no chain. */
  cycles: string[][];
  /** Sprints each story could slip, everything waiting on it pushed along, without moving the last sprint; absent for stories on a cycle. */
  slack: Record<string, number>;
  /** Every chain worth showing, ranked: most points first, then the latest finish, then the most stories. */
  chains: DepChain[];
  /** The chain that sets go-live: the zero-slack chain (every story slack 0, ending in the last sprint) when one
   *  exists, so a slip of any story on it moves go-live; otherwise the heaviest chain, whose `slack` is above 0.
   *  It is also in `chains`, marked `critical`. Absent when no story waits on another. */
  critical?: DepChain;
  /** Dependencies where the waiting story is planned in an earlier sprint than the story it waits on. */
  backwards: DepEdge[];
}

// one collator, made once: localeCompare with options builds a new one on every call, which made a what-if slow
const collator = new Intl.Collator('en', { numeric: true });
const cmpId = (a: string, b: string) => collator.compare(a, b);

function index(nodes: DepNode[], edges: DepEdge[]) {
  const byId = new Map(nodes.map((n) => [n.id, n] as const));
  const pre = new Map<string, string[]>(); const post = new Map<string, string[]>();
  for (const n of nodes) { pre.set(n.id, []); post.set(n.id, []); }
  const seen = new Set<string>();
  for (const e of edges) {
    if (!byId.has(e.before) || !byId.has(e.after)) continue;
    const k = `${e.before}>${e.after}`;
    if (seen.has(k)) continue;
    seen.add(k);
    pre.get(e.after)!.push(e.before); post.get(e.before)!.push(e.after);
  }
  return { byId, pre, post };
}

/** Strongly connected components with more than one member, or a story that waits on itself. */
export function findCycles(nodes: DepNode[], edges: DepEdge[]): string[][] {
  const { pre } = index(nodes, edges);
  let i = 0;
  const idx = new Map<string, number>(); const low = new Map<string, number>(); const on = new Set<string>(); const stack: string[] = [];
  const out: string[][] = [];
  // iterative Tarjan, so a long chain cannot overflow the call stack
  for (const root of nodes.map((n) => n.id).sort(cmpId)) {
    if (idx.has(root)) continue;
    const work: { v: string; k: number }[] = [{ v: root, k: 0 }];
    idx.set(root, i); low.set(root, i); i++; stack.push(root); on.add(root);
    while (work.length) {
      const top = work[work.length - 1];
      const nexts = pre.get(top.v)!;
      if (top.k < nexts.length) {
        const w = nexts[top.k++];
        if (!idx.has(w)) { idx.set(w, i); low.set(w, i); i++; stack.push(w); on.add(w); work.push({ v: w, k: 0 }); }
        else if (on.has(w)) low.set(top.v, Math.min(low.get(top.v)!, idx.get(w)!));
        continue;
      }
      work.pop();
      if (work.length) { const p = work[work.length - 1].v; low.set(p, Math.min(low.get(p)!, low.get(top.v)!)); }
      if (low.get(top.v) === idx.get(top.v)) {
        const comp: string[] = [];
        let w: string;
        do { w = stack.pop()!; on.delete(w); comp.push(w); } while (w !== top.v);
        if (comp.length > 1 || pre.get(top.v)!.includes(top.v)) out.push(comp.sort(cmpId));
      }
    }
  }
  return out.sort((a, b) => cmpId(a[0], b[0]));
}

/** Topological order of the stories not on a cycle (earliest sprint first, then id). */
function topo(nodes: DepNode[], pre: Map<string, string[]>, post: Map<string, string[]>, skip: Set<string>): string[] {
  const indeg = new Map<string, number>();
  for (const n of nodes) if (!skip.has(n.id)) indeg.set(n.id, pre.get(n.id)!.filter((p) => !skip.has(p)).length);
  const sprint = new Map(nodes.map((n) => [n.id, n.sprint] as const));
  const cmp = (a: string, b: string) => sprint.get(a)! - sprint.get(b)! || cmpId(a, b);
  const ready = [...indeg].filter(([, d]) => d === 0).map(([id]) => id).sort(cmp);
  const order: string[] = [];
  while (ready.length) {
    const v = ready.shift()!;
    order.push(v);
    let added = false;
    for (const w of post.get(v)!) {
      if (!indeg.has(w)) continue;
      indeg.set(w, indeg.get(w)! - 1);
      if (indeg.get(w) === 0) { ready.push(w); added = true; }
    }
    if (added) ready.sort(cmp);
  }
  return order;
}

/** The full analysis for one set of sprints. */
export function analyseDependencies(nodes: DepNode[], edges: DepEdge[]): DepAnalysis {
  const { byId, pre, post } = index(nodes, edges);
  const cycles = findCycles(nodes, edges);
  const onCycle = new Set(cycles.flat());
  const order = topo(nodes, pre, post, onCycle);
  const lastSprint = nodes.reduce((m, n) => Math.max(m, n.sprint), 0);

  // SLACK, the one definition used everywhere (verdict, cards, chain list, table and the what-if):
  // how many sprints a story can slip, with everything that waits on it pushed by the same amount (each keeps its
  // planned distance from what it waits on), before the last sprint with work moves. So it is the room left on the
  // tightest path from the story to go-live: the last sprint minus the latest sprint among the story and everything
  // downstream of it, and no story shows more slack than anything that waits on it. Stories on a cycle get none.
  const slack: Record<string, number> = {};
  for (let k = order.length - 1; k >= 0; k--) {
    const v = order[k];
    let s = lastSprint - byId.get(v)!.sprint;
    for (const w of post.get(v)!) if (slack[w] !== undefined) s = Math.min(s, slack[w]);
    slack[v] = s;
  }

  // heaviest chain ending at each story; ties go to the predecessor that finishes later, then the lower id
  const best = new Map<string, { pts: number; len: number; prev?: string }>();
  for (const v of order) {
    const own = byId.get(v)!.points;
    let top: { pts: number; len: number; prev?: string } = { pts: own, len: 1 };
    for (const p of [...pre.get(v)!].sort(cmpId)) {
      const b = best.get(p);
      if (!b) continue;
      const better = b.pts + own > top.pts
        || (b.pts + own === top.pts && top.prev !== undefined && byId.get(p)!.sprint > byId.get(top.prev)!.sprint);
      if (better) top = { pts: b.pts + own, len: b.len + 1, prev: p };
    }
    best.set(v, top);
  }
  const chains: DepChain[] = [];
  const seen = new Set<string>();
  for (const v of order) {
    const b = best.get(v)!;
    // one chain per story that nothing (outside a cycle) waits on, and only when it waits on something
    if (b.len < 2 || post.get(v)!.some((w) => best.has(w))) continue;
    const ids: string[] = [];
    for (let cur: string | undefined = v; cur; cur = best.get(cur)!.prev) ids.unshift(cur);
    const key = ids.join('>');
    if (seen.has(key)) continue;
    seen.add(key);
    const sprints = ids.map((id) => byId.get(id)!.sprint);
    chains.push({ ids, points: b.pts, firstSprint: Math.min(...sprints), lastSprint: Math.max(...sprints), slack: Math.min(...ids.map((id) => slack[id])) });
  }
  // THE CRITICAL CHAIN. When any story with dependencies has no slack, it is the zero-slack chain: stories that all
  // have slack 0, each waiting on the one before, ending in the last sprint (a zero-slack story either sits in the last
  // sprint or has a zero-slack story waiting on it, so following them always ends there). Among such chains, the one
  // with the most points, then the most stories, then the lowest ids in order, so the API, the screens and the
  // documents always name the same one. A slip of any story on it moves go-live. Only when no story with dependencies
  // has slack 0 is it the heaviest chain, with the slack of its tightest story (the first, since slack never falls
  // along a chain).
  const zero = (id: string) => slack[id] === 0;
  const zbest = new Map<string, { pts: number; ids: string[] }>();
  const better = (a: { pts: number; ids: string[] }, b: { pts: number; ids: string[] }) => {
    if (a.pts !== b.pts) return a.pts > b.pts;
    if (a.ids.length !== b.ids.length) return a.ids.length > b.ids.length;
    for (let k = 0; k < a.ids.length; k++) { const c = cmpId(a.ids[k], b.ids[k]); if (c) return c < 0; }
    return false;
  };
  for (const v of order) {
    if (!zero(v)) continue;
    const own = byId.get(v)!.points;
    let top = { pts: own, ids: [v] };
    for (const p of pre.get(v)!) {
      const b = zbest.get(p);
      if (!b) continue;
      const cand = { pts: b.pts + own, ids: [...b.ids, v] };
      if (better(cand, top)) top = cand;
    }
    zbest.set(v, top);
  }
  let zc: { pts: number; ids: string[] } | undefined;
  for (const [v, b] of zbest) {
    if (b.ids.length < 2 || byId.get(v)!.sprint !== lastSprint) continue;
    if (!zc || better(b, zc)) zc = b;
  }
  if (zc) {
    const key = zc.ids.join('>');
    if (!seen.has(key)) {
      seen.add(key);
      const sprints = zc.ids.map((id) => byId.get(id)!.sprint);
      chains.push({ ids: zc.ids, points: zc.pts, firstSprint: Math.min(...sprints), lastSprint: Math.max(...sprints), slack: 0 });
    }
  }
  chains.sort((a, b) => b.points - a.points || b.lastSprint - a.lastSprint || b.ids.length - a.ids.length || cmpId(a.ids[0], b.ids[0]));
  const critical = zc ? chains.find((c) => c.ids.join('>') === zc!.ids.join('>')) : chains[0];
  if (critical) critical.critical = true;

  const backwards: DepEdge[] = [];
  for (const n of nodes) for (const p of pre.get(n.id)!) if (byId.get(p)!.sprint > n.sprint && !(onCycle.has(p) && onCycle.has(n.id))) backwards.push({ before: p, after: n.id });

  return { lastSprint, cycles, slack, chains, critical, backwards };
}

// ---------- GET /projects/:p/plan/dependencies ----------
export interface DepViewStory {
  id: string; title: string; points: number; priority: 'must' | 'should' | 'could' | 'wont';
  /** The planned sprint; null for stories after go-live or not placed. */
  sprint: number | null;
  lane: 'sprint' | 'after-go-live' | 'not-placed';
  /** The epic the story sits under, when it has one. */
  epic?: string;
  /** Stories this one waits on, and stories that wait on it (any lane). */
  waitsOn: string[]; waitedOnBy: string[];
}
export interface DepViewEpic { id: string; title: string }
export interface DependencyView {
  stories: DepViewStory[];
  epics: DepViewEpic[];
  /** The plan's sprints, then a few more past the end so a what-if can run over. */
  sprints: { number: number; start: string; end: string; /** Points the sprint can hold (less in a sprint with holidays). */ capacity?: number }[];
  sprintCount: number;
  /** Go-live date when the last sprint with work is sprint n (keyed by n). */
  goLiveBySprint: Record<number, string>;
  /** Inputs of the analysis (stories in numbered sprints and the dependencies between them), for the what-if. */
  nodes: DepNode[];
  edges: DepEdge[];
  analysis: DepAnalysis;
  /** Cycles among stories the planner could not place, as the planner reports them. */
  unplacedCycles: string[][];
}

export interface WhatIfMove { id: string; from: number; to: number }
export interface WhatIfResult {
  /** The sprint of every story after the change. */
  sprints: Record<string, number>;
  /** Stories whose sprint changed, in sprint order. */
  moved: WhatIfMove[];
  before: DepAnalysis;
  after: DepAnalysis;
  /** Sprints the change made heavier than their capacity (empty when no capacity was given). */
  overloaded: SprintOverload[];
}
export interface SprintOverload { sprint: number; points: number; capacity: number; over: number }

/**
 * Apply sprint shifts (story id to sprints later, negative for earlier) and push every story that waits on a slipped
 * story by the same number of sprints, so the slack from `analyseDependencies` is exactly how far a story can slip
 * before go-live moves. A story is never pulled in before a story it waits on, nor before sprint 1.
 * Stories are not re-packed: when `capacityOf` is given, sprints the change pushes over capacity are listed instead.
 */
export function whatIf(nodes: DepNode[], edges: DepEdge[], shifts: Record<string, number>, capacityOf?: (sprint: number) => number | undefined): WhatIfResult {
  const before = analyseDependencies(nodes, edges);
  const r = shiftSprints(nodes, edges, shifts, capacityOf, new Set(before.cycles.flat()));
  return { sprints: r.sprints, moved: r.moved, before, after: analyseDependencies(r.nodes, edges), overloaded: r.overloaded };
}

/** The result of `shiftSprints`: what `whatIf` reports, without the two full analyses. */
export interface ShiftResult {
  sprints: Record<string, number>;
  moved: WhatIfMove[];
  overloaded: SprintOverload[];
  /** The stories with their new sprints. */
  nodes: DepNode[];
  /** The last sprint with work after the change (what `whatIf(...).after.lastSprint` reports). */
  lastSprint: number;
}

/**
 * The moving part of `whatIf` on its own: the same shifts, the same push rule, the same capacity check, but no chain
 * analysis before or after. `whatIf` is built on it, so the two always agree; use it when only the sprints, the last
 * sprint and the overloads are needed many times over (the long pole curves).
 */
export function shiftSprints(nodes: DepNode[], edges: DepEdge[], shifts: Record<string, number>, capacityOf?: (sprint: number) => number | undefined, onCycle: Set<string> = new Set(findCycles(nodes, edges).flat())): ShiftResult {
  const { byId, pre, post } = index(nodes, edges);
  const order = topo(nodes, pre, post, onCycle);
  const sprint = new Map(nodes.map((n) => [n.id, n.sprint] as const));
  for (const v of order) {
    const base = byId.get(v)!.sprint;
    const shift = shifts[v] ?? 0;
    const preds = pre.get(v)!.filter((p) => !onCycle.has(p));
    // a predecessor that slipped pushes this story by the same number of sprints, so it keeps its planned distance
    // from what it waits on (the same rule the slack uses; a pulled-in predecessor pushes nothing)
    const slipped = Math.max(0, ...preds.map((p) => sprint.get(p)! - byId.get(p)!.sprint));
    const push = slipped > 0 ? base + slipped : 0;
    // pulling in stops at the latest predecessor (but never below where the story already is)
    const pull = shift < 0 ? Math.min(base, Math.max(0, ...preds.map((p) => sprint.get(p)!))) : 0;
    sprint.set(v, Math.max(1, base + shift, push, pull));
  }
  const moved: WhatIfMove[] = nodes.filter((n) => sprint.get(n.id) !== n.sprint)
    .map((n) => ({ id: n.id, from: n.sprint, to: sprint.get(n.id)! }))
    .sort((a, b) => a.to - b.to || cmpId(a.id, b.id));
  const nextNodes = nodes.map((n) => ({ ...n, sprint: sprint.get(n.id)! }));
  const overloaded: SprintOverload[] = [];
  if (capacityOf && moved.length) {
    const load = (ns: DepNode[]) => { const m = new Map<number, number>(); for (const n of ns) m.set(n.sprint, (m.get(n.sprint) ?? 0) + n.points); return m; };
    const was = load(nodes); const now = load(nextNodes);
    for (const [sp, points] of [...now].sort((a, b) => a[0] - b[0])) {
      const cap = capacityOf(sp);
      // only sprints the what-if made heavier, and only when they end up over what they can hold
      if (cap === undefined || points <= cap || points <= (was.get(sp) ?? 0)) continue;
      overloaded.push({ sprint: sp, points, capacity: cap, over: points - cap });
    }
  }
  return { sprints: Object.fromEntries(sprint), moved, overloaded, nodes: nextNodes, lastSprint: nextNodes.reduce((m, n) => Math.max(m, n.sprint), 0) };
}
