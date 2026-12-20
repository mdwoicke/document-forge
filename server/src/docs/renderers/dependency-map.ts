// Dependency map: a component-level diagram (components and interfaces), the longest chain (critical when it has no slack) as an ordered table with
// a story diagram on a sprint axis, then the story dependencies one table per epic. Kept to a few pages: no all-story diagram.
import type { GraphNode, ComponentData, InterfaceData, BacklogData } from '../../../../shared/types.ts';
import type { Graph } from '../graph.ts';
import { byNodeId } from '../graph.ts';
import type { DocBuilder } from '../builder.ts';
import { plural, listText } from '../builder.ts';
import { computePlan } from '../../plan/planner.ts';
import { dependencyView } from '../../plan/dependencies.ts';
import { PRODUCED_BY, purpose, mermaidId, mermaidText } from './common.ts';
import { componentModel, sprintText, tableHints, buildOrder, startsBefore, roleFor, systemOf, systemKind, systemRank, UNASSIGNED_SYSTEM, type ComponentModel } from './component-inventory.ts';
import { classDefs, planChain, criticalChainDiagrams } from './plan-diagrams.ts';

export { shortLabel } from './common.ts';

/** Most boxes one diagram may carry, so that it prints on one page; a larger picture is split into parts. */
export const MAX_DIAGRAM_NODES = 13;
/** Component pictures have many crossing arrows, so a part holds fewer boxes to stay legible in print. */
export const COMPONENT_MAX_NODES = 10;

/** Line break inside a diagram label (kept by mermaidText). */
export const LABEL_BREAK = '<br/>';

/** The interfaces a component handles most directly: up to two components per interface, by shared requirements. */
export function interfaceLinks(m: ComponentModel): Map<string, GraphNode<ComponentData>[]> {
  const byIf = new Map<string, { c: GraphNode<ComponentData>; n: number }[]>();
  for (const info of m.infos.values()) {
    if (info.node.data?.changeType === 'retired') continue;
    for (const i of info.interfaces) {
      (byIf.get(i.id) ?? byIf.set(i.id, []).get(i.id)!).push({ c: info.node, n: info.reqs.length });
    }
  }
  const out = new Map<string, GraphNode<ComponentData>[]>();
  for (const [id, list] of byIf) {
    const typed = list.filter((x) => x.c.data?.type === 'interface');
    const rest = list.filter((x) => x.c.data?.type !== 'interface').sort((a, b) => b.n - a.n || byNodeId(a.c, b.c));
    out.set(id, [...typed, ...rest].slice(0, 2).map((x) => x.c));
  }
  return out;
}

/** `nodes` counts the boxes of the picture itself (own and borrowed), not the key. */
export interface ComponentDiagram { title?: string; code: string; refs: string[]; nodes: number; own: number; ghosts: number; systems: string[] }

/** A component that has dependencies but no part of its own: its neighbours' parts draw it with a dashed outline. */
export interface LooseComponent { node: GraphNode<ComponentData>; needs: string[]; neededBy: string[] }

export interface ComponentDiagramSet {
  /** One box per system, with counts, and the dependencies and interfaces between systems. Only when there are parts. */
  overview?: ComponentDiagram;
  diagrams: ComponentDiagram[];
  /** Components with no dependency and no interface: not drawn. */
  isolated: GraphNode<ComponentData>[];
  /** Components that link only to other parts: listed in a table under the parts. */
  loose: LooseComponent[];
  /** The solution's own systems (the context diagram's), as the overview marks them. */
  own?: string[];
}

/** Most dashed boxes for neighbours in other parts before they are folded into one "needed first" and one "needs these" box. */
const GHOST_MAX = 4;

/** Words for the key (legend), by style. */
const KEY_TEXT: Record<string, string> = { new: 'New', changed: 'Changed', reused: 'Reused', retired: 'Retired', elsewhere: 'In another part' };

/** A small drawn key, inside the picture so it can never land on another page: only the styles the picture uses. */
function keyLines(used: Set<string>): string[] {
  const keys = ['new', 'changed', 'reused', 'retired', 'elsewhere'].filter((k) => used.has(k));
  if (keys.length < 2) return [];
  return ['  subgraph key["Key"]', '    direction LR', ...keys.map((k) => `    key_${k}["${KEY_TEXT[k]}"]:::${k}`), '  end'];
}

/**
 * Component dependency diagrams: an arrow from the component needed first to the component that needs it, a dotted
 * arrow from a replacement to the retired component it replaces, and, when `withInterfaces`, each interface beside the
 * component that sends or receives it. Components with no link at all are left out (the caller lists them).
 * A picture too big for one page is split into parts: by system (solution first), then by connected cluster, so each
 * part holds mostly its own components. A component of a small system, or one linked only to other clusters, joins
 * the part it has most links with. A part draws every arrow into or out of its own components; a neighbour in another
 * part is a dashed box, and several neighbours in the same other part are one dashed box naming them. A component that
 * fits nowhere is listed in `loose`. With parts, an overview gives one box per system.
 */
export function componentDiagrams(g: Graph, m: ComponentModel, withInterfaces: boolean, maxNodes = COMPONENT_MAX_NODES, direction: 'TB' | 'LR' = 'TB'): ComponentDiagramSet {
  const ifLinks = withInterfaces ? interfaceLinks(m) : new Map<string, GraphNode<ComponentData>[]>();
  const ifs = g.kind<InterfaceData>('interface').filter((i) => ifLinks.get(i.id)?.length);
  const edges: { from: string; to: string; dotted?: boolean }[] = [];
  for (const info of m.infos.values()) {
    for (const p of info.prerequisites) edges.push({ from: p.id, to: info.node.id });
    for (const r of info.replacedBy) edges.push({ from: r.id, to: info.node.id, dotted: true });
  }
  // each interface sits beside its first component, so it belongs to that component's part
  const ifHome = new Map<string, string>();
  for (const i of ifs) {
    const c = ifLinks.get(i.id)![0];
    ifHome.set(i.id, c.id);
    for (const x of ifLinks.get(i.id)!) edges.push(i.data?.direction === 'inbound' ? { from: i.id, to: x.id } : { from: x.id, to: i.id });
  }
  const linked = new Set(edges.flatMap((e) => [e.from, e.to]));
  const { order } = buildOrder(m);
  const isolated = order.filter((c) => !linked.has(c.id));
  const shown = order.filter((c) => linked.has(c.id));
  const ifsOf = new Map<string, string[]>();
  for (const [i, c] of ifHome) (ifsOf.get(c) ?? ifsOf.set(c, []).get(c)!).push(i);
  const unitOf = (id: string) => [id, ...(ifsOf.get(id) ?? [])];
  const homeOf = (id: string) => ifHome.get(id) ?? id;
  // systems under the party model's names, so the parts name the systems the context diagram draws
  const sysOf = (id: string) => systemOf(g, (g.get(id)?.data as ComponentData | undefined)?.system);
  const rank = new Map(order.map((c, i) => [c.id, i] as const));
  const byRank = (a: string, b: string) => (rank.get(a) ?? 0) - (rank.get(b) ?? 0);

  // component-to-component neighbours (an interface counts for its home component)
  const adj = new Map<string, Map<string, number>>();
  for (const c of shown) adj.set(c.id, new Map());
  for (const e of edges) {
    const a = homeOf(e.from); const b = homeOf(e.to);
    if (a === b || !adj.has(a) || !adj.has(b)) continue;
    adj.get(a)!.set(b, (adj.get(a)!.get(b) ?? 0) + 1);
    adj.get(b)!.set(a, (adj.get(b)!.get(a) ?? 0) + 1);
  }

  /** Draw one part: own components (with their interfaces), every arrow touching them, other parts' neighbours dashed. */
  const draw = (own: Set<string>, partOf: Map<string, number>, title?: string, primary?: string): ComponentDiagram => {
    const lines = [`flowchart ${direction}`];
    const used = new Set<string>();
    const drawn = edges.filter((e) => own.has(e.from) || own.has(e.to));
    // a neighbour outside: one dashed box, or one box per other part when that part holds two or more of them
    const outside = [...new Set(drawn.flatMap((e) => [e.from, e.to]).filter((x) => !own.has(x)))];
    const ghostIf = outside.filter((x) => g.get(x)?.kind === 'interface');
    const ghostComps = outside.filter((x) => g.get(x)?.kind !== 'interface').sort(byRank);
    const byPart = new Map<number, string[]>();
    for (const x of ghostComps) { const p = partOf.get(x) ?? 0; (byPart.get(p) ?? byPart.set(p, []).get(p)!).push(x); }
    const nodeOf = new Map<string, string>();
    const ghostLines: string[] = [];
    // too many neighbours elsewhere: two boxes only, one for what this part needs first and one for what needs it
    const ghostBoxes = [...byPart].reduce((a, [p, xs]) => a + (xs.length === 1 || p === 0 ? xs.length : 1), 0) + ghostIf.length;
    const where = (x: string) => (partOf.get(x) ? `part ${partOf.get(x)}` : 'listed below');
    const inbound = new Map<string, string>();
    const outbound = new Map<string, string>();
    if (ghostBoxes > GHOST_MAX) {
      for (const e of drawn) {
        if (own.has(e.to) && !own.has(e.from)) inbound.set(e.from, 'ghost_in');
        if (own.has(e.from) && !own.has(e.to)) outbound.set(e.to, 'ghost_out');
      }
      const list = (xs: string[]) => {
        const byWhere = new Map<string, string[]>();
        for (const x of xs.sort(byRank)) (byWhere.get(where(x)) ?? byWhere.set(where(x), []).get(where(x))!).push(x);
        return [...byWhere].map(([w, ids]) => `${w}: ${ids.join(', ')}`).join('<br/>');
      };
      if (inbound.size) ghostLines.push(`  ghost_in["Needed first, from other parts<br/>${mermaidText(list([...inbound.keys()]))}"]`, '  class ghost_in elsewhere');
      if (outbound.size) ghostLines.push(`  ghost_out["Needs these, in other parts<br/>${mermaidText(list([...outbound.keys()]))}"]`, '  class ghost_out elsewhere');
      used.add('elsewhere');
      byPart.clear();
      ghostIf.length = 0;
    }
    for (const [p, xs] of byPart) {
      if (xs.length === 1 || p === 0) {
        for (const x of xs) {
          nodeOf.set(x, mermaidId(x));
          ghostLines.push(`  ${mermaidId(x)}["${mermaidText(`${x} ${g.get(x)?.title ?? ''}`)}<br/>${p ? `in part ${p}` : 'listed under the parts'}"]`);
          used.add('elsewhere');
          ghostLines.push(`  class ${mermaidId(x)} elsewhere`);
        }
      } else {
        const sid = `stub_part${p}`;
        for (const x of xs) nodeOf.set(x, sid);
        const names = xs.length <= 4 ? listText(xs) : `${xs.slice(0, 3).join(', ')} and ${xs.length - 3} more`;
        ghostLines.push(`  ${sid}["In part ${p}: ${plural(xs.length, 'component')}<br/>${mermaidText(names)}"]`);
        ghostLines.push(`  class ${sid} elsewhere`);
        used.add('elsewhere');
      }
    }
    for (const x of ghostIf) { nodeOf.set(x, mermaidId(x)); ghostLines.push(`  ${mermaidId(x)}{{"${mermaidText(`${x} ${g.get(x)?.title ?? ''}`)}"}}`, `  class ${mermaidId(x)} elsewhere`); used.add('elsewhere'); }
    const box = (id: string, indent = '  ') => {
      const n = g.get(id);
      if (!n) return;
      nodeOf.set(id, mermaidId(id));
      if (n.kind === 'interface') { lines.push(`${indent}${mermaidId(id)}{{"${mermaidText(`${id} ${n.title}`)}"}}`); return; }
      lines.push(`${indent}${mermaidId(id)}["${mermaidText(`${id} ${n.title}`)}"]`);
      const ct = (n.data as ComponentData)?.changeType ?? 'new';
      const k = ct === 'retired' || ct === 'reused' || ct === 'changed' ? ct : 'new';
      used.add(k);
      lines.push(`${indent}class ${mermaidId(id)} ${k}`);
    };
    // own components of another system than the part's main one sit in a box named after their system
    const ownComps = [...own].filter((x) => g.get(x)?.kind !== 'interface');
    const others = new Map<string, string[]>();
    for (const c of ownComps) if (primary && sysOf(c) !== primary) (others.get(sysOf(c)) ?? others.set(sysOf(c), []).get(sysOf(c))!).push(c);
    for (const c of ownComps) if (!primary || sysOf(c) === primary) for (const u of unitOf(c)) if (own.has(u)) box(u);
    let k = 0;
    for (const [sys, cs] of others) {
      lines.push(`  subgraph sys${k++}["${mermaidText(sys)}"]`);
      for (const c of cs) for (const u of unitOf(c)) if (own.has(u)) box(u, '    ');
      lines.push('  end');
    }
    lines.push(...ghostLines);
    const seen = new Set<string>();
    for (const e of drawn) {
      const a = nodeOf.get(e.from) ?? inbound.get(e.from)!; const b = nodeOf.get(e.to) ?? outbound.get(e.to)!;
      const line = `  ${a} ${e.dotted ? '-.->|replaces|' : '-->'} ${b}`;
      if (a === b || seen.has(line)) continue;
      seen.add(line);
      lines.push(line);
    }
    const key = keyLines(used);
    lines.push(...key);
    lines.push(...classDefs(used));
    const refs = [...own, ...outside];
    const boxes = new Set(nodeOf.values()).size + (inbound.size ? 1 : 0) + (outbound.size ? 1 : 0);
    return { title, code: lines.join('\n'), refs, nodes: boxes, own: own.size, ghosts: boxes - own.size, systems: [...new Set(ownComps.map(sysOf))] };
  };

  const allUnits = new Set(shown.flatMap((c) => unitOf(c.id)));
  if (!allUnits.size) return { diagrams: [], isolated, loose: [] };
  const whole = draw(allUnits, new Map());
  if (whole.nodes <= maxNodes) return { diagrams: [whole], isolated, loose: [] };

  // ---- partition
  const counts = new Map<string, number>();
  for (const c of shown) counts.set(sysOf(c.id), (counts.get(sysOf(c.id)) ?? 0) + 1);
  // the solution's own systems first (the context diagram's order), then the biggest
  const sysOrder = [...counts.keys()].sort((a, b) => systemRank(m, a) - systemRank(m, b) || counts.get(b)! - counts.get(a)! || a.localeCompare(b));
  // the main system always gets parts of its own; a smaller system joins the parts it links to (layout unchanged)
  const big = sysOrder.filter((s) => s === m.solution || counts.get(s)! >= 4);
  const units = (cs: Iterable<string>) => [...cs].reduce((a, c) => a + unitOf(c).length, 0);

  const attempt = (ownMax: number) => {
    const parts: { comps: string[]; system: string }[] = [];
    const deferred: string[] = [];
    for (const sys of big) {
      const members = shown.map((c) => c.id).filter((c) => sysOf(c) === sys);
      const inSys = new Set(members);
      // connected clusters inside the system, in build order
      const seen = new Set<string>();
      const clusters: string[][] = [];
      for (const c of members) {
        if (seen.has(c)) continue;
        const cl: string[] = []; const stack = [c]; seen.add(c);
        while (stack.length) { const x = stack.pop()!; cl.push(x); for (const y of adj.get(x)!.keys()) if (inSys.has(y) && !seen.has(y)) { seen.add(y); stack.push(y); } }
        clusters.push(cl.sort(byRank));
      }
      const pieces: string[][] = [];
      for (const cl of clusters) {
        if (cl.length === 1) { deferred.push(cl[0]); continue; }
        // a cluster too big for one part is cut in build order
        let cur: string[] = [];
        for (const c of cl) {
          if (cur.length && units([...cur, c]) > ownMax) { pieces.push(cur); cur = []; }
          cur.push(c);
        }
        if (cur.length) pieces.push(cur);
      }
      // a lone remnant of a cut cluster is placed like any other lone component
      for (let i = pieces.length - 1; i >= 0; i--) if (pieces[i].length === 1) { deferred.push(pieces[i][0]); pieces.splice(i, 1); }
      // first fit, biggest first, then parts in build order
      const mine: { comps: string[]; system: string }[] = [];
      for (const p of [...pieces].sort((a, b) => units(b) - units(a) || byRank(a[0], b[0]))) {
        const room = mine.find((x) => units(x.comps) + units(p) <= ownMax);
        if (room) room.comps.push(...p); else mine.push({ comps: [...p], system: sys });
      }
      mine.forEach((x) => x.comps.sort(byRank));
      parts.push(...mine.sort((a, b) => byRank(a.comps[0], b.comps[0])));
    }
    for (const sys of sysOrder.filter((s) => !big.includes(s))) deferred.push(...shown.map((c) => c.id).filter((c) => sysOf(c) === sys));
    // lone components and small systems join the part they have most links with, while it has room
    const left: string[] = [];
    for (const c of deferred.sort(byRank)) {
      const score = parts.map((p, i) => ({ i, n: p.comps.reduce((a, x) => a + (adj.get(c)!.get(x) ?? 0), 0) })).filter((x) => x.n > 0 && units(parts[x.i].comps) + units([c]) <= ownMax).sort((a, b) => b.n - a.n || a.i - b.i);
      if (score.length) parts[score[0].i].comps.push(c); else left.push(c);
    }
    // what is left: connected groups of two or more get parts of their own; a component still alone is listed
    const leftSet = new Set(left);
    const done = new Set<string>();
    const loose: string[] = [];
    for (const c of left) {
      if (done.has(c)) continue;
      const cl: string[] = []; const stack = [c]; done.add(c);
      while (stack.length) { const x = stack.pop()!; cl.push(x); for (const y of adj.get(x)!.keys()) if (leftSet.has(y) && !done.has(y)) { done.add(y); stack.push(y); } }
      if (cl.length === 1) { loose.push(c); continue; }
      let cur: string[] = [];
      for (const x of cl.sort(byRank)) {
        if (cur.length && units([...cur, x]) > ownMax) { parts.push({ comps: cur, system: sysOf(cur[0]) }); cur = []; }
        cur.push(x);
      }
      if (cur.length > 1) parts.push({ comps: cur, system: sysOf(cur[0]) }); else loose.push(...cur);
    }
    // a part of fewer than SMALL_PART components would show more of other parts than of its own: it joins the part it
    // has most links with while that has room; failing that, a part of one or two is listed instead of drawn
    const SMALL_PART = 4;
    for (let i = parts.length - 1; i >= 0; i--) {
      const p = parts[i];
      if (units(p.comps) >= SMALL_PART) continue;
      const links = (q: { comps: string[] }) => p.comps.reduce((a, c) => a + q.comps.reduce((b, x) => b + (adj.get(c)!.get(x) ?? 0), 0), 0);
      const to = parts.map((q, j) => ({ j, n: j === i ? 0 : links(q) })).filter((x) => x.n > 0 && units(parts[x.j].comps) + units(p.comps) <= ownMax).sort((a, b) => b.n - a.n || a.j - b.j)[0];
      if (to) { parts[to.j].comps.push(...p.comps); parts[to.j].comps.sort(byRank); parts.splice(i, 1); }
      else if (units(p.comps) <= 2) { loose.push(...p.comps); parts.splice(i, 1); }
    }
    return { parts, loose };
  };

  let best: { diagrams: ComponentDiagram[]; loose: string[] } | undefined;
  for (let ownMax = maxNodes - 3; ownMax >= 3; ownMax--) {
    const { parts, loose } = attempt(ownMax);
    const partOf = new Map<string, number>();
    parts.forEach((p, i) => { for (const c of p.comps) for (const u of unitOf(c)) partOf.set(u, i + 1); });
    const diagrams = parts.map((p, i) => {
      const sysCount = new Map<string, number>();
      for (const c of p.comps) sysCount.set(sysOf(c), (sysCount.get(sysOf(c)) ?? 0) + 1);
      const primary = [...sysCount.entries()].sort((a, b) => b[1] - a[1] || Number(b[0] === p.system) - Number(a[0] === p.system))[0][0];
      const rest = [...sysCount.keys()].filter((s) => s !== primary);
      const name = `${primary}${rest.length ? `, with ${listText(rest)} components` : ''}`;
      return draw(new Set(p.comps.flatMap(unitOf)), partOf, `Part ${i + 1} of ${parts.length}: ${name}`, primary);
    });
    best = { diagrams, loose };
    if (diagrams.every((d) => d.nodes <= maxNodes)) break;
  }
  const loose = best!.loose.map((id) => ({
    node: g.get<ComponentData>(id)!,
    needs: [...new Set(edges.filter((e) => homeOf(e.to) === id && g.get(e.from)?.kind === 'component').map((e) => e.from))],
    neededBy: [...new Set(edges.filter((e) => homeOf(e.from) === id && g.get(e.to)?.kind === 'component').map((e) => e.to))],
  }));
  return { overview: overview(g, m, best!.diagrams, withInterfaces, ifs), diagrams: best!.diagrams, isolated, loose, own: m.own };
}

/** One box per system with its counts and the parts that draw it; arrows for dependencies (and interfaces) between systems. */
function overview(g: Graph, m: ComponentModel, parts: ComponentDiagram[], withInterfaces: boolean, ifs: GraphNode<InterfaceData>[]): ComponentDiagram {
  const comps = [...m.infos.values()].map((i) => i.node);
  const sysOf = (c: GraphNode<ComponentData>) => systemOf(g, c.data?.system);
  const systems = [...new Set(comps.map(sysOf))].sort((a, b) => systemRank(m, a) - systemRank(m, b) || comps.filter((c) => sysOf(c) === b).length - comps.filter((c) => sysOf(c) === a).length || a.localeCompare(b));
  const own = (s: string) => m.own.includes(s);
  // a team or organisation is a rounded box, as in the context diagram; the solution's own systems have a double outline
  const shaped = (nid: string, s: string, label: string) => (own(s) ? `  ${nid}[["${label}"]]` : ['people', 'organisation'].includes(systemKind(g, s) ?? '') ? `  ${nid}(["${label}"])` : `  ${nid}["${label}"]`);
  const id = new Map(systems.map((s, i) => [s, `sys${i}`] as const));
  const lines = ['flowchart LR'];
  for (const s of systems) {
    const cs = comps.filter((c) => sysOf(c) === s);
    const by = (t: string) => cs.filter((c) => (c.data?.changeType ?? 'new') === t).length;
    const mix = ['new', 'changed', 'reused', 'retired'].map((t) => (by(t) ? `${by(t)} ${t}` : '')).filter(Boolean).join(', ');
    const inParts = parts.map((p, i) => (p.systems.includes(s) ? i + 1 : 0)).filter(Boolean);
    const where = inParts.length ? (inParts.length === 1 ? `part ${inParts[0]}` : inParts.length === inParts[inParts.length - 1] - inParts[0] + 1 ? `parts ${inParts[0]} to ${inParts[inParts.length - 1]}` : `parts ${listText(inParts.map(String))}`) : '';
    const label = `${mermaidText(s)}${own(s) ? ' (this solution)' : ''}<br/>${plural(cs.length, 'component')}: ${mix}${where ? `<br/>drawn in ${where}` : ''}`;
    lines.push(shaped(id.get(s)!, s, label));
  }
  // build dependencies between systems, counted
  const dep = new Map<string, number>();
  for (const info of m.infos.values()) for (const p of [...info.prerequisites, ...info.replacedBy]) {
    const a = sysOf(p); const b = sysOf(info.node);
    if (a !== b) dep.set(`${a}|${b}`, (dep.get(`${a}|${b}`) ?? 0) + 1);
  }
  for (const [k, n] of dep) { const [a, b] = k.split('|'); lines.push(`  ${id.get(a)} -->|"${plural(n, 'dependency', 'dependencies')}"| ${id.get(b)}`); }
  let ext = 0;
  if (withInterfaces) {
    const pair = new Map<string, string[]>();
    const extId = new Map<string, string>();
    const nodeFor = (party: string) => {
      if (id.has(party)) return id.get(party)!;
      if (!extId.has(party)) { extId.set(party, `ext${ext++}`); lines.push(shaped(extId.get(party)!, party, mermaidText(party))); }
      return extId.get(party)!;
    };
    for (const i of ifs.length ? g.kind<InterfaceData>('interface') : []) {
      // an interface end under the party model's name: "NVCA (UEP)" is NVCA, "Claims Operations queue" is Claims Operations
      const sa = systemOf(g, i.data?.source); const sb = systemOf(g, i.data?.target);
      if (sa === UNASSIGNED_SYSTEM || sb === UNASSIGNED_SYSTEM) continue;
      const a = nodeFor(sa); const b = nodeFor(sb);
      if (a === b) continue;
      (pair.get(`${a}|${b}`) ?? pair.set(`${a}|${b}`, []).get(`${a}|${b}`)!).push(i.id);
    }
    for (const [k, list] of pair) { const [a, b] = k.split('|'); lines.push(`  ${a} -.->|"${list.join(', ')}"| ${b}`); }
  }
  lines.push(...classDefs(['reused']), `  class ${systems.map((s) => id.get(s)).join(',')} reused`);
  return { title: 'Overview', code: lines.join('\n'), refs: comps.map((c) => c.id), nodes: systems.length + ext, own: systems.length + ext, ghosts: 0, systems };
}

/** What the overview's outlines mean: the solution's own systems, teams, and parties that only end an interface. */
function overviewKey(set: ComponentDiagramSet): string {
  const code = set.overview?.code ?? '';
  const own = (set.own ?? []).filter((s) => code.includes(`${mermaidText(s)} (this solution)`));
  const out: string[] = [];
  if (own.length) out.push(`A box with a double outline marked "(this solution)" is one of the solution's own systems (${listText(own)}), the same as in the High-Level Design's context diagram.`);
  if (/^\s+\w+\(\["/m.test(code)) out.push('A rounded box is a team or an organisation.');
  if (/^\s+ext\d+/m.test(code)) out.push('A box with no component count is another party at the end of an interface.');
  return out.length ? ` ${out.join(' ')}` : '';
}

/**
 * The component pictures with a paragraph before them that says what is drawn: the colours actually used, the shapes
 * and line styles, the overview and the number of parts. Used by the dependency map and the low-level design.
 */
export function componentSection(b: DocBuilder, g: Graph, set: ComponentDiagramSet, o: { prefix: string; interfaces: boolean; buildOnly?: boolean }): void {
  const { overview, diagrams, loose } = set;
  if (!diagrams.length) return;
  const code = diagrams.map((d) => d.code).join('\n');
  const has = (k: string) => new RegExp(`class [\\w,]+ ${k}$`, 'm').test(code);
  const colours = [has('new') ? 'green is new' : '', has('changed') ? 'amber is changed' : '', has('reused') ? 'grey is reused' : '', has('retired') ? 'red with a dashed outline is retired' : ''].filter(Boolean);
  const parts = diagrams.length > 1;
  const text = [
    o.buildOnly ? 'These pictures show build dependency, not how the components work together at run time: an arrow points from the component that must be built first to the component that needs it. Data flows between systems are in the High-Level Design.' : 'An arrow points from the component needed first to the component that needs it.',
    colours.length ? `Each box is a component, coloured by its change: ${listText(colours)}.` : '',
    o.interfaces && /\{\{/.test(code) ? 'A six-sided shape is an interface, placed beside the component that sends or receives it.' : '',
    /replaces/.test(code) ? 'A dotted arrow points from a replacement to the retired component it replaces.' : '',
    parts ? `The whole picture does not fit on one page, so an overview comes first: one box per system, with its number of components and the parts that draw it, and arrows for the dependencies${o.interfaces ? ' and, dotted, the interfaces' : ''} between systems.${overviewKey(set)} Then come ${diagrams.length} parts, grouped by system and by components that depend on each other. A white box with a dashed outline is a component drawn in another part; one such box can stand for several components of the same part.` : '',
    diagrams.some((d) => /subgraph key/.test(d.code)) ? 'Each picture carries a small key.' : '',
  ].filter(Boolean).join(' ');
  b.p(`${o.prefix}-intro`, text, { refs: diagrams.flatMap((d) => d.refs).filter((id) => g.get(id)) });
  if (parts && overview) {
    b.h(`${o.prefix}:overview`, 2, 'Overview of all systems');
    b.mermaid(`${o.prefix}:overview`, overview.code, { refs: overview.refs });
  }
  diagrams.forEach((d, i) => {
    if (parts && d.title) b.h(`${o.prefix}:part:${i + 1}`, 2, d.title);
    b.mermaid(`${o.prefix}:${i + 1}`, d.code, { refs: d.refs });
  });
  if (loose.length) {
    b.p(`${o.prefix}-loose`, `${loose.length === 1 ? 'One component links' : `${loose.length} components link`} only to components of other parts, so ${loose.length === 1 ? 'it has' : 'they have'} no part of ${loose.length === 1 ? 'its' : 'their'} own. ${loose.length === 1 ? 'It is' : 'They are'} drawn with a dashed outline in the parts of ${loose.length === 1 ? 'its' : 'their'} neighbours and listed here.`, { nodes: loose.map((l) => l.node) });
    b.table(`${o.prefix}-loose`, ['Component', 'System', 'Needs', 'Needed by'], loose.map((l) => ({
      cells: [`${l.node.id} ${l.node.title}`, systemOf(g, l.node.data?.system), l.needs.join(', ') || 'Nothing', l.neededBy.join(', ') || 'Nothing'],
    })));
  }
}

export function render(b: DocBuilder, g: Graph): void {
  const plan = computePlan(g);
  purpose(b, `This map shows which components and stories of ${g.project.name} depend on which, so that work is sequenced correctly and the longest chain of dependent work, and how far it can slip, is visible.`);

  const comps = g.kind<ComponentData>('component');
  const storyDeps = plan.dependencies.filter((d) => d.kind === 'story');
  if (!comps.length && !storyDeps.length) {
    b.h('components', 1, 'Component Dependencies');
    const hasWork = g.kind('backlog').length;
    if (hasWork) b.p('none', 'No dependencies between stories or components have been recorded; the work can be sequenced freely.', { nodes: g.kind('backlog').slice(0, 50) });
    else b.missing('deps', 'No stories or components have been identified yet.', `${PRODUCED_BY.backlog} Components are produced by the Design stage.`);
    return;
  }
  const view0 = dependencyView(g, plan);
  const view = view0;
  const byStory = new Map(view.stories.map((s) => [s.id, s] as const));
  // the same chain analysis the Plan > Dependencies screen uses: the chain, its slack and the verdict
  const chain = planChain(plan);
  const critical = chain?.ids ?? [];
  const isCritical = !!chain && chain.slack === 0;
  const chainName = isCritical ? 'critical path' : 'longest chain';
  const span = chain ? chain.lastSprint - chain.firstSprint + 1 : 0;
  const verdict = !chain ? '' : isCritical
    ? `Go-live is set by ${critical[critical.length - 1]} in sprint ${chain.lastSprint}, which waits on ${critical[critical.length - 2]}. No story on it has slack: a delay to any of them delays the last sprint and go-live.`
    : `No chain without slack reaches the last sprint, so it is not critical: its first story can slip ${plural(chain.slack, 'sprint')}, with everything after it, before the last sprint moves, and later stories on it have at least that much room.`;
  const m = componentModel(g, plan);
  const compDeps = [...m.infos.values()].filter((i) => i.prerequisites.length || i.replacedBy.length);

  b.h('summary', 1, 'Summary');
  const epicsWithDeps = new Set(view.stories.filter((s) => s.waitsOn.length).map((s) => s.epic ?? ''));
  b.p('summary', `${plural(compDeps.reduce((a, i) => a + i.prerequisites.length + i.replacedBy.length, 0), 'component dependency', 'component dependencies')} link ${plural(compDeps.length, 'component')}. ${plural(storyDeps.length, 'story dependency', 'story dependencies')} link ${plural(view.stories.filter((s) => s.waitsOn.length).length, 'story', 'stories')} that wait on others, across ${plural(epicsWithDeps.size, 'epic')}.${chain ? ` The ${chainName} runs through ${plural(critical.length, 'story', 'stories')} totalling ${chain.points} points over ${plural(span, 'sprint')}${isCritical ? `, with no slack; go-live is set by ${critical[critical.length - 1]}` : `; its first story can slip ${plural(chain.slack, 'sprint')}`}.` : ''}`, { refs: [...compDeps.map((i) => i.node.id), ...critical] });

  // ---- components
  b.h('components', 1, 'Component Dependencies');
  const early = startsBefore(m);
  if (comps.length) {
    const set = componentDiagrams(g, m, true);
    const { isolated } = set;
    componentSection(b, g, set, { prefix: 'components', interfaces: true });
    if (isolated.length) b.p('components-isolated', `${isolated.length === 1 ? 'One component has' : `${isolated.length} components have`} no dependency and no interface, so ${isolated.length === 1 ? 'it is' : 'they are'} not drawn: ${isolated.map((c) => `${c.id} ${c.title}`).join('; ')}.`, { nodes: isolated });
    if (!compDeps.length) b.p('components-none', 'No component depends on another.', { nodes: comps });
    // the build order itself is in the Component Inventory; here only the plans that contradict it
    b.h('sequence', 2, 'Components Planned Before What They Need');
    if (early.size) {
      const rows = buildOrder(m).order.filter((c) => early.has(c.id));
      b.p('sequence', `${plural(early.size, 'component')} ${early.size === 1 ? 'is' : 'are'} planned to start in an earlier sprint than a component ${early.size === 1 ? 'it needs' : 'they need'}. Each needs its work moved, or a stub to build against.`, { nodes: rows });
      b.table('sequence', ['Component', 'Sprint', 'Starts before', 'Which is planned in'], rows.map((c) => ({
        cells: [`${c.id} ${c.title}`, sprintText(m.infos.get(c.id)!.sprints), `${listText(early.get(c.id)!.map((d) => d.id))}, which it needs`, early.get(c.id)!.map((d) => `${d.id}: ${sprintText(m.infos.get(d.id)!.sprints)}`).join('\n')],
        assumption: c.assumption || undefined, tag: 'STARTS EARLY',
      })));
      b.callout('sequence', 'question', `To be confirmed by ${roleFor(g, [/project manager|delivery manager/i, /scrum master/i], 'Project Manager')}: the sprint order of ${listText(rows.map((c) => c.id))}, which start before a component they need.`, rows.map((c) => c.id));
    } else b.p('sequence-none', 'Every component is planned to start no earlier than the components it needs.', { nodes: comps });
  } else b.missing('components', 'No components have been identified yet.', PRODUCED_BY.component);

  // ---- critical path, or the longest chain when it has slack
  b.h('critical', 1, isCritical || !chain ? 'Critical Path' : 'Longest Chain');
  if (chain && critical.length) {
    const nodes = critical.map((id) => g.get(id)!).filter(Boolean);
    const unplaced = plan.unplaceable.length;
    const afterLive = view.stories.filter((s) => s.lane === 'after-go-live').length;
    const unestimated = g.kind<BacklogData>('backlog').filter((n) => n.data?.level === 3 && !n.data?.estimate?.points).length;
    const ignores = [
      'component dependencies (shown above)',
      'team capacity and the wait between sprints (so the path can span more sprints than its points suggest)',
      ...(unplaced ? [`${plural(unplaced, 'story', 'stories')} that cannot be placed in a sprint`] : []),
      ...(afterLive ? [`${plural(afterLive, 'story', 'stories')} planned after go-live`] : []),
      ...(unestimated ? [`${plural(unestimated, 'story', 'stories')} without an estimate`] : []),
    ];
    b.p('critical', `The ${chainName} is ${isCritical ? 'the heaviest chain of dependent stories in which no story has slack, ending in the last sprint' : 'the heaviest chain of dependent stories by story points'}: ${plural(critical.length, 'story', 'stories')}, ${chain.points} points from sprint ${chain.firstSprint} to sprint ${chain.lastSprint}. Each story waits on the one before it. ${verdict}`, { nodes });
    b.p('critical-ignores', `The chain counts only stories placed in a sprint and the dependencies between them. It ignores ${listText(ignores)}.`, { refs: plan.unplaceable.map((u) => u.id) });
    b.table('critical', ['Order', 'Story', 'Title', 'Epic', 'Sprint', 'Estimate'], critical.map((id, i) => {
      const s = byStory.get(id);
      const n = g.get(id)!;
      return {
        cells: [i + 1, id, n?.title ?? id, s?.epic ? `${s.epic} ${g.get(s.epic)?.title ?? ''}`.trim() : 'None', s?.sprint ?? 'Not placed', s?.points ?? 'Not estimated'],
        assumption: n?.assumption || undefined,
      };
    }));
    tableHints(b, { units: [null, null, null, null, null, 'points'], sheet: isCritical ? 'Critical path' : 'Longest chain' });
    // the chain on a sprint axis: the same chain the sprint plan and release plan draw
    const pics = criticalChainDiagrams(g, plan, chain);
    if (pics.length) {
      const gated = pics.some((p) => /-\.->/.test(p.code));
      b.p('critical-diagram', `The picture puts the ${chainName} on a sprint axis, read left to right. Each sprint is a column holding the stories of the chain planned in it, in order; each box gives the story, its points and its full title. An arrow points from a story to the story that waits on it.${pics.some((p) => /no story on the path/.test(p.code)) ? ' A narrow grey column stands for sprints with no story on the chain.' : ''}${gated ? ' A blue flag is a dated delivery from another party that the story needs, and a white flag with a red outline is an external dependency with no date yet; a dotted arrow leads from it to the story.' : ''}${plan.release.goLive ? ` The last box is go-live on ${plan.release.goLive}.` : ''}${pics.length > 1 ? ` The chain is drawn in ${pics.length} parts so that each fits on one page; a dashed box is the story the part continues from.` : ''}`, { refs: critical });
      pics.forEach((p, i) => {
        if (pics.length > 1) b.h(`critical:part:${i + 1}`, 2, p.title);
        b.mermaid(pics.length > 1 ? `critical:${i + 1}` : 'critical', p.code, { refs: p.refs });
      });
    }
  } else if (plan.sprints?.length && !view.edges.length) b.p('critical-none', 'No placed story waits on another, so there is no chain of dependent work.', { nodes: g.kind('backlog').slice(0, 20) });
  else b.missing('critical', 'No critical path can be worked out because no story can be placed in a sprint yet.', PRODUCED_BY.plan);

  // ---- stories by epic: counts per epic, then a table only of the stories whose order needs watching
  const waiting = view.stories.filter((s) => s.waitsOn.length);
  if (waiting.length) {
    b.h('stories', 1, 'Story Dependencies by Epic');
    const critSet = new Set(critical);
    const epicKey = (s: { epic?: string }) => s.epic ?? '';
    const epicIds = [...new Set(view.stories.map(epicKey))].sort((a, c) => (a === '') !== (c === '') ? (a === '' ? 1 : -1) : byNodeId({ id: a }, { id: c }));
    const neededBy = new Set(waiting.flatMap((s) => s.waitsOn));
    // a story is settled when everything it waits on is in the same epic and planned in an earlier sprint
    const settled = (s: (typeof waiting)[number]) => !critSet.has(s.id) && s.sprint != null && s.waitsOn.every((d) => {
      const o = byStory.get(d);
      return o && epicKey(o) === epicKey(s) && o.sprint != null && o.sprint < s.sprint!;
    });
    const listed = waiting.filter((s) => !settled(s));
    b.p('stories-intro', `${plural(view.stories.length, 'story', 'stories')}: ${waiting.length} wait on another story and ${view.stories.filter((s) => !s.waitsOn.length && !neededBy.has(s.id)).length} neither wait nor are waited on, so they can be sequenced freely. Of the ${waiting.length} that wait, ${waiting.length - listed.length} wait only on stories of the same epic planned in an earlier sprint, so the plan already keeps them in order; they are counted below but not listed. The tables after the counts list the other ${listed.length}: stories that wait on a story in the same sprint, a later sprint or another epic, or that are on the ${chainName} (marked "(${chainName})").`, { refs: epicIds.filter(Boolean) });
    b.table('epic-counts', ['Epic', 'Stories', 'Wait, listed below', 'Wait, already in order', 'Waited on only', 'Free'], epicIds.map((e) => {
      const ss = view.stories.filter((s) => epicKey(s) === e);
      const w = ss.filter((s) => s.waitsOn.length);
      const l = w.filter((s) => listed.includes(s)).length;
      const only = ss.filter((s) => !s.waitsOn.length && neededBy.has(s.id)).length;
      return { cells: [e ? `${e} ${g.get(e)?.title ?? ''}`.trim() : 'Stories outside an epic', ss.length, l, w.length - l, only, ss.length - w.length - only] };
    }));
    for (const epic of epicIds) {
      const rows = listed.filter((s) => epicKey(s) === epic).sort((a, c) => (a.sprint ?? 999) - (c.sprint ?? 999) || byNodeId(a, c));
      if (!rows.length) continue;
      b.h(`epic:${epic || 'none'}`, 2, epic ? `${epic} ${g.get(epic)?.title ?? ''}`.trim() : 'Stories outside an epic');
      b.table(`epic:${epic || 'none'}`, ['Story', 'Title', 'Sprint', 'Waits on'], rows.map((s) => ({
        cells: [critSet.has(s.id) ? `${s.id} (${chainName})` : s.id, s.title, s.sprint ?? (s.lane === 'after-go-live' ? 'After go-live' : 'Not placed'),
          s.waitsOn.map((d) => { const o = byStory.get(d); return o && o.sprint != null && o.sprint === s.sprint ? `${d} (same sprint)` : o && epicKey(o) !== epicKey(s) ? `${d} (${o.epic ?? 'no epic'})` : d; }).join(', ')],
        assumption: g.get(s.id)?.assumption || undefined, tag: critSet.has(s.id) ? 'CRITICAL' : undefined,
      })));
    }
  } else if (g.kind('backlog').length) {
    b.h('stories', 1, 'Story Dependencies by Epic');
    b.p('stories-none', 'No story waits on another; the stories can be sequenced freely.', { nodes: g.kind('backlog').slice(0, 20) });
  }

  // ---- problems
  const problems: { text: string; refs: string[] }[] = [];
  for (const u of plan.unplaceable) problems.push({ text: `${u.id} ${u.title}: ${u.reason}`, refs: [u.id] });
  for (const e of view.analysis.backwards) problems.push({ text: `${e.after} (sprint ${byStory.get(e.after)?.sprint}) waits on ${e.before}, which is planned later (sprint ${byStory.get(e.before)?.sprint}).`, refs: [e.after, e.before] });
  for (const c of [...view.analysis.cycles, ...view.unplacedCycles]) problems.push({ text: `These stories wait on each other in a loop: ${c.join(', ')}. Break the loop before planning.`, refs: c });
  if (problems.length) {
    b.h('blocked', 1, 'Dependency Problems');
    b.list('blocked', problems);
  }
}
