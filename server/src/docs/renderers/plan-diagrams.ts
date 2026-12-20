// Timeline diagrams for the plan documents, built from the sprint plan at render time: the sprint plan's epics across
// sprints, the release plan's milestones, and the critical path on a sprint axis for the dependency map. One chain
// analysis (shared/depgraph.ts, as the Plan screen and GET /plan use) so all three documents name the same chain.
// Mermaid flowcharts only: each picture reads left to right and is split into parts small enough for one page.
import type { Graph } from '../graph.ts';
import type { SprintPlan, PlannedSprint } from '../../plan/planner.ts';
import { analyseDependencies, type DepChain } from '../../../../shared/depgraph.ts';
import { dependencyView } from '../../plan/dependencies.ts';
import { externalMilestones, afterGoLiveWindows } from './plan-facts.ts';
import { mermaidId, mermaidText } from './common.ts';

/** Fill and outline of each kind of box, shared by the component, flow and plan pictures (green new, amber changed). */
export const CLASS_DEFS: Record<string, string> = {
  new: 'fill:#dcfce7,stroke:#15803d,stroke-width:2px,color:#14532d',
  changed: 'fill:#fef3c7,stroke:#b45309,stroke-width:2px,color:#78350f',
  reused: 'fill:#e2e8f0,stroke:#475569,color:#0f172a',
  retired: 'fill:#fee2e2,stroke:#b91c1c,stroke-dasharray:4 3,color:#7f1d1d',
  elsewhere: 'fill:#ffffff,stroke:#475569,stroke-dasharray:3 3,color:#1e293b',
  crit: 'fill:#fff1f2,stroke:#be123c,stroke-width:3px,color:#1e293b',
  ext: 'fill:#e0f2fe,stroke:#0369a1,color:#0c4a6e',
  late: 'fill:#ffffff,stroke:#b91c1c,stroke-width:2px,color:#7f1d1d',
  sprint: 'fill:#f1f5f9,stroke:#64748b,color:#0f172a',
  golive: 'fill:#1f3a5f,stroke:#1f3a5f,color:#ffffff',
  quiet: 'fill:#ffffff,stroke:#cbd5e1,color:#475569',
};

export function classDefs(names: Iterable<string>): string[] {
  return [...new Set(names)].filter((n) => CLASS_DEFS[n]).map((n) => `  classDef ${n} ${CLASS_DEFS[n]}`);
}

/** A two-part label: a short first line (id, points), then the full text, which Mermaid wraps. Nothing is cut. */
export function twoLine(first: string, rest?: string): string {
  return rest ? `${mermaidText(first)}<br/>${mermaidText(rest)}` : mermaidText(first);
}

// ---------- the chain ----------

/** The app's own chain analysis (shared/depgraph.ts), so the documents, the Plan tile and the Dependencies view name the same chain. */
export function planChain(plan: SprintPlan): DepChain | undefined {
  const sprintOf = new Map(plan.sprints.flatMap((s) => s.stories.map((x) => [x.id, s.number] as const)));
  const nodes = plan.sprints.flatMap((s) => s.stories.map((x) => ({ id: x.id, points: x.points, sprint: s.number })));
  const edges = plan.dependencies.filter((d) => d.kind === 'story' && sprintOf.has(d.from) && sprintOf.has(d.to)).map((d) => ({ before: d.to, after: d.from }));
  return analyseDependencies(nodes, edges).critical;
}

export interface PlanDiagram { title: string; code: string; refs: string[] }

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
/** "14 Dec" from 2026-12-14; with the year, "14 Dec 2026". */
export function dayMonth(iso: string, year = false): string {
  const [y, m, d] = iso.split('-').map(Number);
  return `${d} ${MONTHS[m - 1]}${year ? ` ${y}` : ''}`;
}
const short = (iso: string) => dayMonth(iso);
const pt = (n: number) => `${n} ${n === 1 ? 'pt' : 'pts'}`;
/** Tighter spacing than Mermaid's default, so a page of sprint columns stays legible. */
export const COMPACT = '%%{init: {"flowchart": {"nodeSpacing": 16, "rankSpacing": 28}}}%%';
/** The same, with narrower boxes, for the sprint columns of the timeline. */
const NARROW = '%%{init: {"flowchart": {"nodeSpacing": 16, "rankSpacing": 28, "wrappingWidth": 140}}}%%';
const sprintOfStory = (plan: SprintPlan) => new Map(plan.sprints.flatMap((s) => s.stories.map((x) => [x.id, s] as const)));

/** A dependency's label, or its full sentence where the label was shortened (labels are never cut in a picture). */
const whole = (m: { label: string; what: string }) => (/(\.\.\.|\u2026)$/.test(m.label.trim()) ? m.what.replace(/^[^:]*:\s*/, '') : m.label);

/** Dated deliveries from other parties and undated external dependencies that gate a story. */
function gatesOf(g: Graph, plan: SprintPlan, id: string): { key: string; label: string; cls: string }[] {
  const { dated, undated } = externalMilestones(g, plan.sprints[0]?.start);
  const out: { key: string; label: string; cls: string }[] = [];
  for (const m of dated) if (m.kind === 'available' && m.stories.includes(id)) out.push({ key: m.key, label: twoLine(`Arrives ${dayMonth(m.date, true)}`, whole(m)), cls: 'ext' });
  for (const u of undated) if (u.stories.includes(id)) out.push({ key: `undated:${u.id}`, label: twoLine('Date to be confirmed', `${u.id} ${u.title}`), cls: 'late' });
  return out;
}

// ---------- 3. critical path on a sprint axis (dependency map) ----------

/** Most columns (sprints, stories in a row, go-live) one part of the critical-path picture may hold. */
const CHAIN_RANKS = 3;

/**
 * The chain drawn on a sprint axis: one column per sprint holding its stories in order (id and points on the first
 * line, the full title below), a run of sprints with nothing on the chain as one narrow column, the external
 * dependencies that gate a story as blue boxes with a dotted arrow into it, and go-live at the end. Long chains are
 * split into parts of at most CHAIN_RANKS columns; a part repeats the story it continues from as a dashed box.
 */
export function criticalChainDiagrams(g: Graph, plan: SprintPlan, chain = planChain(plan)): PlanDiagram[] {
  if (!chain || chain.ids.length < 2) return [];
  const sp = sprintOfStory(plan);
  const pts = new Map(plan.sprints.flatMap((s) => s.stories.map((x) => [x.id, x.points] as const)));
  type Col = { kind: 'sprint'; sprint: PlannedSprint; ids: string[] } | { kind: 'gap'; from: number; to: number } | { kind: 'golive' };
  const cols: Col[] = [];
  for (let n = chain.firstSprint; n <= chain.lastSprint; n++) {
    const ids = chain.ids.filter((id) => sp.get(id)?.number === n);
    if (ids.length) cols.push({ kind: 'sprint', sprint: plan.sprints[n - 1], ids });
    else {
      const last = cols[cols.length - 1];
      if (last?.kind === 'gap') last.to = n; else cols.push({ kind: 'gap', from: n, to: n });
    }
  }
  if (plan.release.goLive) cols.push({ kind: 'golive' });
  // ranks: a story column takes one rank per story; split into parts at column boundaries (a long sprint is cut too)
  const ranksOf = (c: Col) => (c.kind === 'sprint' ? c.ids.length : 1);
  const parts: Col[][] = [];
  let cur: Col[] = []; let used = 0;
  for (const c0 of cols) {
    const pieces: Col[] = c0.kind === 'sprint' && c0.ids.length > CHAIN_RANKS
      ? Array.from({ length: Math.ceil(c0.ids.length / CHAIN_RANKS) }, (_, i) => ({ ...c0, ids: c0.ids.slice(i * CHAIN_RANKS, i * CHAIN_RANKS + CHAIN_RANKS) }))
      : [c0];
    for (const c of pieces) {
      if (cur.length && used + ranksOf(c) > CHAIN_RANKS) { parts.push(cur); cur = []; used = 0; }
      cur.push(c); used += ranksOf(c);
    }
  }
  if (cur.length) parts.push(cur);
  // a part that holds only go-live or only an empty run joins the part before it
  for (let i = parts.length - 1; i > 0; i--) if (parts[i].every((c) => c.kind !== 'sprint')) { parts[i - 1].push(...parts[i]); parts.splice(i, 1); }

  const total = parts.length;
  const sid = (id: string) => mermaidId(id);
  return parts.map((cs, pi) => {
    const lines = [COMPACT, 'flowchart LR'];
    const classes: Record<string, string[]> = {};
    const cls = (c: string, id: string) => (classes[c] ??= []).push(id);
    const refs: string[] = [];
    const prevIdsAll = parts.slice(0, pi).flatMap((p) => p.flatMap((c) => (c.kind === 'sprint' ? c.ids : [])));
    const lastBefore = prevIdsAll[prevIdsAll.length - 1];
    // prevNode keeps the columns in order (an invisible link where no arrow runs); prevStory carries the dependency arrows
    let prevNode: string | undefined;
    let prevStory: string | undefined;
    if (lastBefore) {
      const f = `${sid(lastBefore)}_from`;
      lines.push(`  ${f}["${twoLine(`${lastBefore}, sprint ${sp.get(lastBefore)?.number}`, `in part ${pi}`)}"]`);
      cls('elsewhere', f);
      prevNode = prevStory = f;
    }
    const edges: string[] = [];
    const flags = new Set<string>();
    const follow = (to: string, arrow: string) => {
      if (prevStory) edges.push(`  ${prevStory} ${arrow} ${to}`);
      if (prevNode && prevNode !== prevStory) edges.push(`  ${prevNode} ~~~ ${to}`);
    };
    cs.forEach((c, ci) => {
      if (c.kind === 'sprint') {
        lines.push(`  subgraph s${c.sprint.number}_${pi}_${ci}["Sprint ${c.sprint.number}: ${short(c.sprint.start)} to ${short(c.sprint.end)}"]`);
        for (const id of c.ids) {
          const n = g.get(id);
          lines.push(`    ${sid(id)}["${twoLine(`${id}, ${pts.get(id) ?? 0} points`, n?.title ?? '')}"]`);
          cls('crit', sid(id)); refs.push(id);
        }
        lines.push('  end');
        for (const id of c.ids) {
          follow(sid(id), '-->');
          prevNode = prevStory = sid(id);
          // one flag per external item, however many stories of the chain it gates
          for (const x of gatesOf(g, plan, id).slice(0, 2)) {
            const xid = `x_${mermaidId(x.key)}_${pi}`;
            if (!flags.has(xid)) { flags.add(xid); lines.push(`  ${xid}>"${x.label}"]`); cls(x.cls, xid); }
            edges.push(`  ${xid} -.-> ${sid(id)}`);
          }
        }
      } else if (c.kind === 'gap') {
        const gid = `g${c.from}_gap`;
        lines.push(`  ${gid}["${c.from === c.to ? `Sprint ${c.from}` : `Sprints ${c.from} to ${c.to}`}<br/>no story on the path"]`);
        cls('quiet', gid);
        if (prevNode) edges.push(`  ${prevNode} ~~~ ${gid}`);
        prevNode = gid;
      } else {
        lines.push(`  golive(["${twoLine(`Go-live ${dayMonth(plan.release.goLive!, true)}`, `after testing from ${dayMonth(plan.release.milestones.find((m) => m.key === 'sit')?.start ?? plan.sprints[plan.sprints.length - 1].end)}`)}"])`);
        cls('golive', 'golive');
        follow('golive', '==>');
        prevNode = prevStory = 'golive';
      }
    });
    // the part ends on a story the next part continues from
    if (pi < total - 1) {
      lines.push(`  next_${pi}["continues in part ${pi + 2}"]`);
      cls('elsewhere', `next_${pi}`);
      follow(`next_${pi}`, '-->');
    }
    lines.push(...[...new Set(edges)]);
    lines.push(...classDefs(Object.keys(classes)));
    for (const [c, ids] of Object.entries(classes)) lines.push(`  class ${[...new Set(ids)].join(',')} ${c}`);
    lines.push(`  %% chain: ${chain.ids.join('>')}`);
    const sprints = cs.filter((c): c is Extract<Col, { kind: 'sprint' }> => c.kind === 'sprint').map((c) => c.sprint.number);
    const range = sprints.length ? (Math.min(...sprints) === Math.max(...sprints) ? `sprint ${sprints[0]}` : `sprints ${Math.min(...sprints)} to ${Math.max(...sprints)}`) : '';
    return { title: total > 1 ? `Part ${pi + 1} of ${total}: ${range}` : '', code: lines.join('\n'), refs };
  });
}

// ---------- 1. sprint plan timeline ----------

/** Sprints per page of the timeline (the last page also has a go-live column). */
const TIMELINE_SPRINTS = 5;
/** Most boxes on one page of the timeline. */
const TIMELINE_BOXES = 18;

/** Split n columns into the fewest chunks of at most `max`, as even as possible. */
function chunks<T>(xs: T[], max: number): T[][] {
  const k = Math.max(1, Math.ceil(xs.length / max));
  const out: T[][] = [];
  let at = 0;
  for (let i = 0; i < k; i++) { const n = Math.floor(xs.length / k) + (i < xs.length % k ? 1 : 0); out.push(xs.slice(at, at + n)); at += n; }
  return out;
}

export interface EpicSpan { id: string; title: string; first: number; last: number; points: number }

/** Each epic's first and last sprint and its points (stories outside an epic count under "No epic"). */
export function epicSpans(g: Graph, plan: SprintPlan): { spans: EpicSpan[]; perSprint: Map<number, Map<string, number>> } {
  const epicOf = new Map(dependencyView(g, plan).stories.map((s) => [s.id, s.epic ?? 'none'] as const));
  const spans = new Map<string, EpicSpan>();
  const perSprint = new Map<number, Map<string, number>>();
  for (const s of plan.sprints) for (const x of s.stories) {
    const e = epicOf.get(x.id) ?? 'none';
    const cur = spans.get(e) ?? spans.set(e, { id: e, title: e === 'none' ? 'Stories outside an epic' : g.get(e)?.title ?? e, first: s.number, last: s.number, points: 0 }).get(e)!;
    cur.first = Math.min(cur.first, s.number); cur.last = Math.max(cur.last, s.number); cur.points += x.points;
    const m = perSprint.get(s.number) ?? perSprint.set(s.number, new Map()).get(s.number)!;
    m.set(e, (m.get(e) ?? 0) + x.points);
  }
  return { spans: [...spans.values()].sort((a, b) => a.first - b.first || a.id.localeCompare(b.id, 'en', { numeric: true })), perSprint };
}

/**
 * The sprint plan as a timeline: one column per sprint (dates and load at the top), the epics with work in it below
 * (the box in the epic's first sprint gives its name, span and points; later boxes its points in that sprint), dated
 * deliveries from other parties and dates the sources commit to as flags in the sprint they fall in, and go-live at
 * the end. Pages of at most TIMELINE_SPRINTS sprints, each titled "Sprints 1 to 6".
 */
export function sprintTimelineDiagrams(g: Graph, plan: SprintPlan, chain = planChain(plan)): PlanDiagram[] {
  if (!plan.sprints.length) return [];
  const { spans, perSprint } = epicSpans(g, plan);
  const crit = new Set(chain ? chain.ids : []);
  const critIn = (n: number, e: string, epicOf: Map<string, string>) => plan.sprints[n - 1].stories.filter((x) => crit.has(x.id) && epicOf.get(x.id) === e).map((x) => x.id);
  const epicOf = new Map(dependencyView(g, plan).stories.map((s) => [s.id, s.epic ?? 'none'] as const));
  const ext = externalMilestones(g, plan.sprints[0].start).dated;
  const goLive = plan.release.goLive;
  const lastEnd = plan.sprints[plan.sprints.length - 1].end;
  // boxes a sprint column holds: the dates, one per epic with work in it, one per flag
  const boxes = (s: PlannedSprint) => 1 + (perSprint.get(s.number)?.size || 1) + ext.filter((m) => m.date >= s.start && m.date <= s.end).length + plan.targets.filter((t) => t.date >= s.start && t.date <= s.end).length;
  // the fewest even pages of at most TIMELINE_SPRINTS sprints and TIMELINE_BOXES boxes
  let pages = chunks(plan.sprints, TIMELINE_SPRINTS);
  for (let k = pages.length + 1; k <= plan.sprints.length && pages.some((p) => p.reduce((n, s) => n + boxes(s), 0) > TIMELINE_BOXES); k++) pages = chunks(plan.sprints, Math.ceil(plan.sprints.length / k));
  const flagsIn = (s: PlannedSprint) => [
    ...ext.filter((m) => m.date >= s.start && m.date <= s.end).map((m) => ({ id: m.key, label: twoLine(`${m.kind === 'available' ? 'Arrives' : 'Due'} ${short(m.date)}`, whole(m)), cls: m.kind === 'available' ? 'ext' : 'late' })),
    ...plan.targets.filter((t) => t.date >= s.start && t.date <= s.end).map((t) => ({ id: `t-${t.kind}-${t.date}`, label: twoLine(`Committed ${t.kind} ${short(t.date)}`, t.met ? 'the plan meets it' : `the plan is ${t.weeksLate} ${t.weeksLate === 1 ? 'week' : 'weeks'} late`), cls: 'late' })),
  ];
  return pages.map((ss, pi) => {
    const lines = [NARROW, 'flowchart LR'];
    const classes: Record<string, string[]> = {};
    const cls = (c: string, id: string) => (classes[c] ??= []).push(id);
    const edges: string[] = [];
    const refs: string[] = [];
    // each sprint is a column drawn top down (dates and load first, then the epics and flags); the columns are joined
    // column to column, so Mermaid keeps each column's own direction and sets them side by side
    const seen = new Set<string>();
    let prevCol: string | undefined;
    for (const s of ss) {
      const head = `h${s.number}`;
      const col = `c${s.number}`;
      const avail = s.availableCapacity ?? s.capacity;
      const ids: string[] = [head];
      lines.push(`  subgraph ${col}["Sprint ${s.number}"]`, '    direction TB');
      lines.push(`    ${head}["${twoLine(`${short(s.start)} to ${short(s.end)}`, `${s.points} of ${avail} pts`)}"]`);
      cls('sprint', head);
      const here = perSprint.get(s.number) ?? new Map<string, number>();
      const order = spans.filter((e) => here.has(e.id));
      for (const e of order) {
        const nid = `${mermaidId(e.id)}_${s.number}`;
        const crits = critIn(s.number, e.id, epicOf);
        // the epic's name, span and points where it starts; on a later page its span once; after that its points here
        const label = s.number === e.first
          ? twoLine(`${e.id === 'none' ? '' : `${e.id} `}${e.title}`, `S${e.first} to S${e.last}, ${e.points} pts${e.first !== e.last ? `; ${here.get(e.id)!} here` : ''}`)
          : !seen.has(e.id)
            ? twoLine(`${e.id === 'none' ? 'No epic' : e.id}: ${pt(here.get(e.id)!)}`, `S${e.first} to S${e.last}`)
            : `${e.id === 'none' ? 'No epic' : e.id}: ${pt(here.get(e.id)!)}`;
        lines.push(`    ${nid}["${label}${crits.length ? `<br/>critical path: ${crits.join(', ')}` : ''}"]`);
        if (crits.length) cls('crit', nid);
        if (e.id !== 'none') refs.push(e.id);
        seen.add(e.id);
        ids.push(nid);
      }
      if (!order.length) { lines.push(`    ${head}_none["No work can start"]`); cls('quiet', `${head}_none`); ids.push(`${head}_none`); }
      flagsIn(s).forEach((f, k) => {
        const fid = `${head}_f${k}`;
        lines.push(`    ${fid}>"${f.label}"]`);
        cls(f.cls, fid);
        ids.push(fid);
      });
      for (let i = 1; i < ids.length; i++) lines.push(`    ${ids[i - 1]} ~~~ ${ids[i]}`);
      lines.push('  end');
      if (prevCol) edges.push(`  ${prevCol} --> ${col}`);
      prevCol = col;
    }
    // the last page ends in go-live, with any date the sources commit to after the build
    if (pi === pages.length - 1 && goLive) {
      lines.push('  subgraph cg["Go-live"]', '    direction TB');
      lines.push(`    golive(["${twoLine(`Go-live ${short(goLive)}`, `after testing from ${short(plan.release.milestones.find((m) => m.key === 'sit')?.start ?? lastEnd)}`)}"])`);
      cls('golive', 'golive');
      let prevIn = 'golive';
      plan.targets.filter((t) => t.date > lastEnd).forEach((t, k) => {
        lines.push(`    after${k}>"${twoLine(`Committed ${t.kind} ${dayMonth(t.date, true)}`, t.met ? 'the plan meets it' : `the plan is ${t.weeksLate} weeks late`)}"]`);
        cls('late', `after${k}`);
        lines.push(`    ${prevIn} ~~~ after${k}`);
        prevIn = `after${k}`;
      });
      lines.push('  end');
      edges.push(`  ${prevCol} ==> cg`);
    } else if (pi < pages.length - 1) {
      lines.push(`  next${pi}["continues with sprint ${pages[pi + 1][0].number}"]`);
      cls('elsewhere', `next${pi}`);
      edges.push(`  ${prevCol} --> next${pi}`);
    }
    lines.push(...[...new Set(edges)]);
    lines.push(...classDefs(Object.keys(classes)));
    for (const [c, ids] of Object.entries(classes)) lines.push(`  class ${[...new Set(ids)].join(',')} ${c}`);
    if (chain) lines.push(`  %% chain: ${chain.ids.join('>')}`);
    const a = ss[0].number; const z = ss[ss.length - 1].number;
    const when = `${dayMonth(ss[0].start, true)} to ${dayMonth(ss[ss.length - 1].end, true)}`;
    return { title: a === z ? `Sprint ${a}: ${when}` : `Sprints ${a} to ${z}: ${when}`, code: lines.join('\n'), refs: [...new Set(refs)] };
  });
}

// ---------- 2. release plan timeline ----------

/**
 * The release on one axis, in three rows read left to right: the build (with the critical path in sprint order and
 * any date the sources commit to before the build ends), testing and the go/no-go decision with go-live, then
 * hypercare and the periods after go-live.
 */
export function releaseTimelineDiagram(g: Graph, plan: SprintPlan, chain = planChain(plan)): PlanDiagram | undefined {
  const ms = plan.release.milestones;
  const get = (k: string) => ms.find((m) => m.key === k);
  const build = get('build-complete'); const sit = get('sit'); const uat = get('uat'); const hyper = get('hypercare');
  if (!build || !plan.release.goLive) return undefined;
  const lines = [COMPACT, 'flowchart TB'];
  const classes: Record<string, string[]> = {};
  const cls = (c: string, id: string) => (classes[c] ??= []).push(id);
  const edges: string[] = [];
  const sp = sprintOfStory(plan);
  const pts = new Map(plan.sprints.flatMap((s) => s.stories.map((x) => [x.id, x.points] as const)));
  const lastEnd = build.end;
  // row 1: the build. Events in date order: critical stories (at the end of their sprint) and committed dates.
  const D = (iso: string) => dayMonth(iso, true);
  lines.push(`  subgraph r1["Build: ${plural(plan.sprints.length, 'sprint')}, ${D(build.start)} to ${D(build.end)}"]`, '    direction LR');
  type Ev = { id: string; date: string; story?: string };
  const evs: Ev[] = [];
  // one box per sprint holding stories of the chain, the stories in chain order
  const bySprint = new Map<number, string[]>();
  for (const id of chain?.ids ?? []) { const n = sp.get(id)!.number; (bySprint.get(n) ?? bySprint.set(n, []).get(n)!).push(id); }
  for (const [n, ids] of bySprint) {
    const s = plan.sprints[n - 1];
    const bid = `cp_s${n}`;
    lines.push(`    ${bid}["${twoLine(`Sprint ${n}, ends ${dayMonth(s.end)}`, ids.map((id) => `${id}, ${pt(pts.get(id) ?? 0)}`).join('<br/>'))}"]`);
    cls('crit', bid);
    evs.push({ id: bid, date: s.end, story: ids.join(',') });
  }
  const inBuild = plan.targets.filter((t) => t.date <= lastEnd);
  inBuild.forEach((t, k) => {
    lines.push(`    t${k}>"${twoLine(`Committed ${t.kind} ${D(t.date)}`, t.met ? 'met by the plan' : `plan is ${t.weeksLate} weeks late`)}"]`);
    cls('late', `t${k}`);
    evs.push({ id: `t${k}`, date: t.date });
  });
  lines.push(`    b1["${twoLine('Build complete', D(build.end))}"]`);
  cls('sprint', 'b1');
  evs.sort((a, b) => a.date.localeCompare(b.date) || Number(!!b.story) - Number(!!a.story));
  // arrows run between the chain's stories (each waits on the one before); a committed date sits between them in date order
  let prev: string | undefined;
  let prevStory: string | undefined;
  for (const e of [...evs, { id: 'b1', date: build.end, story: 'end' }]) {
    if (e.story) {
      if (prevStory) edges.push(`  ${prevStory} --> ${e.id}`);
      if (prev && prev !== prevStory) edges.push(`  ${prev} ~~~ ${e.id}`);
      prevStory = e.id;
    } else if (prev) edges.push(`  ${prev} ~~~ ${e.id}`);
    prev = e.id;
  }
  lines.push('  end');
  // row 2: testing and the decision
  lines.push('  subgraph r2["Testing and the go/no-go decision"]', '    direction LR');
  if (sit) { lines.push(`    sit["${twoLine('System integration testing', `${D(sit.start)} to ${D(sit.end)}`)}"]`); cls('sprint', 'sit'); }
  if (uat) { lines.push(`    uat["${twoLine('User acceptance testing', `${D(uat.start)} to ${D(uat.end)}`)}"]`); cls('sprint', 'uat'); }
  lines.push(`    gng{"Every go/no-go criterion met${uat ? ` on ${D(uat.end)}` : ''}?"}`);
  lines.push(`    gl(["${twoLine('Go-live', D(plan.release.goLive))}"])`);
  lines.push('    hold["No go: fix, test again and set a new go-live date"]');
  cls('golive', 'gl'); cls('late', 'hold');
  const row2 = [sit ? 'sit' : '', uat ? 'uat' : '', 'gng'].filter(Boolean);
  for (let i = 1; i < row2.length; i++) edges.push(`  ${row2[i - 1]} --> ${row2[i]}`);
  edges.push('  gng -->|Yes| gl', '  gng -->|No| hold');
  lines.push('  end');
  // row 3: after go-live
  const windows = afterGoLiveWindows(g, plan);
  const after = plan.targets.filter((t) => t.date > lastEnd);
  if (hyper || windows.length || after.length) {
    lines.push('  subgraph r3["After go-live"]', '    direction TB');
    let p3: string | undefined;
    if (hyper) { lines.push(`    hc["${twoLine('Hypercare', `${D(hyper.start)} to ${D(hyper.end)}`)}"]`); cls('sprint', 'hc'); p3 = 'hc'; }
    // periods that run from go-live, one box per kind and end date, naming the stories
    const groups = new Map<string, { kind: string; end?: string; ids: string[] }>();
    for (const w of windows) {
      const k = `${w.kind}|${w.end ?? ''}`;
      (groups.get(k) ?? groups.set(k, { kind: w.kind, end: w.end, ids: [] }).get(k)!).ids.push(w.id);
    }
    [...groups.values()].sort((a, b) => (a.end ?? '9999').localeCompare(b.end ?? '9999') || a.kind.localeCompare(b.kind)).forEach((w, k) => {
      lines.push(`    w${k}["${twoLine(`${w.kind === 'parallel run' ? 'Parallel run' : 'Monitoring'} from go-live to ${w.end ? D(w.end) : 'a date to be confirmed'}`, w.ids.join(', '))}"]`);
      cls('sprint', `w${k}`);
      if (p3) edges.push(`  ${p3} ~~~ w${k}`);
    });
    after.forEach((t, k) => {
      lines.push(`    a${k}>"${twoLine(`Committed ${t.kind} ${D(t.date)}`, t.met ? `met: plan date ${t.planDate ? D(t.planDate) : ''}` : `plan date ${t.planDate ? D(t.planDate) : 'not set'}, ${t.weeksLate} weeks late`)}"]`);
      cls('late', `a${k}`);
      if (p3) edges.push(`  ${p3} ~~~ a${k}`);
    });
    lines.push('  end');
  }
  edges.push('  r1 --> r2');
  if (hyper || windows.length || after.length) edges.push('  r2 --> r3');
  lines.push(...[...new Set(edges)]);
  lines.push(...classDefs(Object.keys(classes)));
  for (const [c, ids] of Object.entries(classes)) lines.push(`  class ${[...new Set(ids)].join(',')} ${c}`);
  if (chain) lines.push(`  %% chain: ${chain.ids.join('>')}`);
  return { title: 'Release timeline', code: lines.join('\n'), refs: chain?.ids ?? [] };
}

function plural(n: number, one: string): string {
  return `${n} ${n === 1 ? one : `${one}s`}`;
}
