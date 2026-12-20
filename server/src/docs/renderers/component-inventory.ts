// Component inventory: every component in build order (dependencies first, ties by sprint), with its interfaces,
// sprint, change type and effort, and a total. Also home of the component model the design documents share
// (HLD, LLD, inventory, dependency map): who delivers each component, the role of each system, the build order.
import type {
  GraphNode, ComponentData, RequirementData, InterfaceData, DataElementData, MappingData, BacklogData, TestData, QuestionData, RiskData,
} from '../../../../shared/types.ts';
import type { Graph } from '../graph.ts';
import { byNodeId } from '../graph.ts';
import type { DocBuilder } from '../builder.ts';
import { cap, listText, plural } from '../builder.ts';
import { computePlan, type SprintPlan } from '../../plan/planner.ts';
import { PRODUCED_BY, purpose } from './common.ts';
import { contextModel } from './context-diagram.ts';
import { partyIndex, isPlaceholder, type PartyKind } from './parties.ts';

// ---------------------------------------------------------------- shared component model

/** Actors that name the solution itself rather than a party ("The system", "solution", "directory"). */
const GENERIC_ACTOR = /^(?:the\s+)?(?:system|solution|service|intake(?: service| solution)?|plan|directory|application|platform|tool|event interface|interface|operations dashboard|dashboard|it|we|project)$/i;

export function isGenericActor(a: string): boolean {
  return !a.trim() || GENERIC_ACTOR.test(a.trim());
}

/** Requirement statements in which a named party must build, provide or confirm something. */
const DELIVER_VERB = /\b(?:must|shall|will|is to|are to)\s+(?:build|provide|install|issue|supply|deliver|confirm|approve|host|operate|make available|set up)\b/i;
/** Descriptions that say a component is outside this project's own build. */
const EXTERNAL_TEXT = /\b(?:external (?:dependency|party|supplier|vendor|organi[sz]ation)|not built by this project|outside (?:the scope of )?this project)\b/i;

export interface ComponentInfo {
  node: GraphNode<ComponentData>;
  reqs: GraphNode<RequirementData>[];
  stories: GraphNode<BacklogData>[];
  tests: GraphNode<TestData>[];
  interfaces: GraphNode<InterfaceData>[];
  dataElements: GraphNode<DataElementData>[];
  mappings: GraphNode<MappingData>[];
  /** Live components this one needs first. For a retired component this is empty: see replacedBy. */
  prerequisites: GraphNode<ComponentData>[];
  /** For a retired component: the live components it waits on, which take over its work. */
  replacedBy: GraphNode<ComponentData>[];
  /** Live components that need this one. */
  usedBy: GraphNode<ComponentData>[];
  questions: GraphNode<QuestionData>[];
  risks: GraphNode<RiskData>[];
  sprints: number[];
  /** A party other than the project team that the requirements say must build or provide it. */
  deliveredBy?: string;
  /** True when its description says it is an external dependency. */
  externalText: boolean;
}

export interface ComponentModel {
  infos: Map<string, ComponentInfo>;
  plan: SprintPlan;
  /** The main system of the solution, as the context diagram names it (contextModel().main). */
  solution?: string;
  /** Every system of the solution, the main one first: the systems the context diagram draws inside "This solution". */
  own: string[];
}

/** What a component with no system named is grouped under. */
export const UNASSIGNED_SYSTEM = 'Unassigned system';

/**
 * The system a component belongs to, under the name the party model gives it (parties.ts): "ENB balancing control" is
 * ENB, "Claims Operations queue" is Claims Operations. A component with no system (or a placeholder) is unassigned.
 */
export function systemOf(g: Graph, raw: string | undefined): string {
  const t = raw?.trim() ?? '';
  if (!t || isPlaceholder(t)) return UNASSIGNED_SYSTEM;
  const n = partyIndex(g).canonical(t).name;
  return n && !isPlaceholder(n) ? n : UNASSIGNED_SYSTEM;
}

/** A party's kind as the party model decides it, or undefined when the data does not know the name. */
export function systemKind(g: Graph, name: string): PartyKind | undefined {
  return partyIndex(g).canonical(name).info?.kind;
}

/**
 * The solution's systems, decided once for every document by the context diagram (context-diagram.ts): the systems in
 * which this project builds new code or configuration, the one most interfaces touch first. Without interfaces there
 * is no context model, and the system most interfaces or new components name stands alone.
 */
export function solutionSystems(g: Graph): string[] {
  const cm = contextModel(g);
  if (cm) return [...cm.own];
  const s = solutionSystem(g);
  return s ? [systemOf(g, s)] : [];
}

function uniq<T extends { id: string }>(list: T[]): T[] {
  return [...new Map(list.map((n) => [n.id, n] as const)).values()].sort(byNodeId);
}

/** The system most interfaces start or end at; ties go to the system with the most new or changed components. */
export function solutionSystem(g: Graph): string | undefined {
  const count = new Map<string, number>();
  for (const i of g.kind<InterfaceData>('interface')) for (const s of new Set([i.data?.source, i.data?.target])) if (s) count.set(s, (count.get(s) ?? 0) + 1);
  const built = new Map<string, number>();
  for (const c of g.kind<ComponentData>('component')) if (c.data?.system && (c.data.changeType === 'new' || c.data.changeType === 'changed')) built.set(c.data.system, (built.get(c.data.system) ?? 0) + 1);
  const ranked = [...new Set([...count.keys(), ...built.keys()])].sort((a, b) =>
    (count.get(b) ?? 0) - (count.get(a) ?? 0) || (built.get(b) ?? 0) - (built.get(a) ?? 0) || a.localeCompare(b));
  return ranked[0];
}

export function componentModel(g: Graph, plan: SprintPlan = computePlan(g)): ComponentModel {
  const sprintOf = new Map<string, number>();
  for (const sp of plan.sprints) for (const s of sp.stories) sprintOf.set(s.id, sp.number);
  const comps = g.kind<ComponentData>('component');
  const ifs = g.kind<InterfaceData>('interface');
  const des = g.kind<DataElementData>('data-element');
  const maps = g.kind<MappingData>('mapping');
  const reqsOf = (id: string) => new Set(g.in(id, 'derives').filter((n) => n.kind === 'requirement').map((n) => n.id));
  const ifReqs = new Map(ifs.map((i) => [i.id, reqsOf(i.id)] as const));
  const deReqs = new Map(des.map((d) => [d.id, reqsOf(d.id)] as const));
  const mapReqs = new Map(maps.map((m) => [m.id, reqsOf(m.id)] as const));
  const shares = (a: Set<string>, b?: Set<string>) => !!b && [...a].some((x) => b.has(x));
  const infos = new Map<string, ComponentInfo>();
  for (const c of comps) {
    const reqs = g.in<RequirementData>(c.id, 'derives').filter((n) => n.kind === 'requirement');
    const rs = new Set(reqs.map((r) => r.id));
    const stories = g.in<BacklogData>(c.id, 'implements').filter((n) => n.kind === 'backlog');
    const tests = uniq([...stories.flatMap((s) => g.in<TestData>(s.id, 'tests')), ...reqs.flatMap((r) => g.in<TestData>(r.id, 'verifies'))].filter((n) => n.kind === 'test'));
    const deps = g.out<ComponentData>(c.id, 'depends-on').filter((n) => n.kind === 'component');
    const retired = c.data?.changeType === 'retired';
    let deliveredBy: string | undefined;
    for (const r of reqs) {
      const actor = r.data?.actor?.trim();
      if (actor && !isGenericActor(actor) && DELIVER_VERB.test(r.data?.statement ?? '') && (r.data?.type === 'constraint' || r.data?.type === 'assumption')) { deliveredBy = actor; break; }
    }
    infos.set(c.id, {
      node: c, reqs, stories, tests,
      interfaces: ifs.filter((i) => shares(rs, ifReqs.get(i.id))),
      dataElements: des.filter((d) => shares(rs, deReqs.get(d.id))),
      mappings: maps.filter((m) => shares(rs, mapReqs.get(m.id))),
      prerequisites: retired ? [] : deps.filter((d) => d.data?.changeType !== 'retired'),
      replacedBy: retired ? deps.filter((d) => d.data?.changeType !== 'retired') : [],
      usedBy: [],
      questions: uniq(reqs.flatMap((r) => g.out<QuestionData>(r.id, 'raises').filter((q) => q.kind === 'question' && !q.data?.answer))),
      risks: uniq(reqs.flatMap((r) => g.out<RiskData>(r.id, 'raises').filter((x) => x.kind === 'risk'))),
      sprints: [...new Set(stories.map((s) => sprintOf.get(s.id)).filter((x): x is number => x !== undefined))].sort((a, b) => a - b),
      deliveredBy,
      externalText: EXTERNAL_TEXT.test(c.data?.description ?? ''),
    });
  }
  for (const i of infos.values()) for (const p of i.prerequisites) infos.get(p.id)?.usedBy.push(i.node);
  for (const i of infos.values()) i.usedBy = uniq(i.usedBy);
  const own = solutionSystems(g);
  return { infos, plan, solution: own[0], own };
}

/** "Sprint 3", "Sprints 2 to 4" or "" when no implementing story is planned. */
export function sprintText(sprints: number[]): string {
  if (!sprints.length) return '';
  const lo = sprints[0]; const hi = sprints[sprints.length - 1];
  return lo === hi ? `Sprint ${lo}` : `Sprints ${lo} to ${hi}`;
}

/**
 * Build order: a topological sort of the component dependencies (prerequisites first). Among components that are
 * ready at the same time, the one whose stories start in the earliest sprint goes first, then the stored sequence,
 * then the id. A retired component comes after the components that replace it. Components on a cycle go last.
 */
export function buildOrder(m: ComponentModel): { order: GraphNode<ComponentData>[]; cyclic: GraphNode<ComponentData>[] } {
  const infos = [...m.infos.values()];
  const before = new Map<string, Set<string>>();
  for (const i of infos) before.set(i.node.id, new Set([...i.prerequisites, ...i.replacedBy].map((d) => d.id).filter((id) => m.infos.has(id))));
  const key = (i: ComponentInfo) => [i.sprints[0] ?? 999, i.node.data?.sequence ?? 999] as const;
  const cmp = (a: ComponentInfo, b: ComponentInfo) => key(a)[0] - key(b)[0] || key(a)[1] - key(b)[1] || byNodeId(a.node, b.node);
  const done = new Set<string>();
  const order: GraphNode<ComponentData>[] = [];
  for (;;) {
    const ready = infos.filter((i) => !done.has(i.node.id) && [...before.get(i.node.id)!].every((d) => done.has(d))).sort(cmp);
    if (!ready.length) break;
    done.add(ready[0].node.id);
    order.push(ready[0].node);
  }
  const cyclic = infos.filter((i) => !done.has(i.node.id)).sort(cmp).map((i) => i.node);
  return { order: [...order, ...cyclic], cyclic };
}

/** Rank of a system for listing: the solution's systems first (in the context diagram's order), unassigned last. */
export function systemRank(m: ComponentModel, s: string): number {
  const i = m.own.indexOf(s);
  return i >= 0 ? i : s === UNASSIGNED_SYSTEM ? 1e6 : 1e3;
}

/** Components grouped by system (party-model names), the solution's systems first, each group in build order. */
export function componentsBySystemOrdered(g: Graph, m: ComponentModel): [string, GraphNode<ComponentData>[]][] {
  const { order } = buildOrder(m);
  const groups = new Map<string, GraphNode<ComponentData>[]>();
  for (const c of order) {
    const s = systemOf(g, c.data?.system);
    (groups.get(s) ?? groups.set(s, []).get(s)!).push(c);
  }
  return [...groups.entries()].sort((a, b) => systemRank(m, a[0]) - systemRank(m, b[0]) || a[0].localeCompare(b[0]));
}

/**
 * A role named in the project (question addressees and RAID owners) matching the first pattern that matches any,
 * the most often named first; otherwise the fallback.
 */
export function roleFor(g: Graph, patterns: RegExp | RegExp[], fallback: string): string {
  const names: string[] = [];
  for (const q of g.kind<QuestionData>('question')) if (q.data?.addressedTo?.trim()) names.push(q.data.addressedTo.trim());
  for (const r of g.kind<RiskData>('risk')) if (r.data?.owner?.trim()) names.push(r.data.owner.trim());
  for (const pattern of Array.isArray(patterns) ? patterns : [patterns]) {
    // spellings that differ only in case count as one role, shown in its most capitalised spelling
    const count = new Map<string, { n: number; shown: string }>();
    const caps = (x: string) => (x.match(/\b[A-Z]/g) ?? []).length;
    for (const n of names) {
      if (!pattern.test(n)) continue;
      const k = n.toLowerCase();
      const cur = count.get(k) ?? { n: 0, shown: n };
      cur.n++;
      if (caps(n) > caps(cur.shown)) cur.shown = n;
      count.set(k, cur);
    }
    const best = [...count.values()].sort((a, b) => b.n - a.n || a.shown.localeCompare(b.shown))[0];
    if (best) return best.shown;
  }
  return fallback;
}

const lowerWords = new WeakMap<Graph, Set<string>>();

/**
 * "Monthly roster process" -> "monthly roster process" for use mid-sentence. The first word is lowered only when the
 * project's requirements use it in lower case, so names ("Tidewater ...", "PlanCore 6 ...") keep their capital.
 */
export function lowerFirst(s: string, g?: Graph): string {
  const m = /^([A-Z][a-z]+)\b/.exec(s);
  if (!m) return s;
  if (g) {
    let words = lowerWords.get(g);
    if (!words) {
      words = new Set<string>();
      for (const r of g.kind<RequirementData>('requirement')) for (const w of (r.data?.statement ?? '').match(/\b[a-z][a-z-]+\b/g) ?? []) words.add(w);
      lowerWords.set(g, words);
    }
    if (!words.has(m[1].toLowerCase())) return s;
  }
  return m[1].toLowerCase() + s.slice(m[1].length);
}

export interface SystemRole {
  /** The party-model name (parties.ts): the same name the context diagram and the HLD's Systems and Parties table use. */
  system: string;
  role: string;
  external: boolean;
  /** One of the solution's own systems (ComponentModel.own). */
  solution: boolean;
  /** The party's kind from the party model; undefined for an unassigned system. */
  kind?: PartyKind;
  components: GraphNode<ComponentData>[];
  interfaces: GraphNode<InterfaceData>[];
}

const PEOPLE_TYPES = new Set(['business-process', 'training']);

/**
 * The role of every system and party: from its components' change types and who delivers them, never from merely
 * having components. Parties that only appear at the end of an interface exchange data and are not changed. Names
 * are the party model's (a queue, an own system's named part or a bracketed qualifier is folded into its party) and
 * the solution is the context diagram's, so every document names the same solution and the same parties.
 */
export function systemRoles(g: Graph, m: ComponentModel): SystemRole[] {
  const ifs = g.kind<InterfaceData>('interface');
  const bySys = new Map<string, GraphNode<ComponentData>[]>();
  for (const c of g.kind<ComponentData>('component')) {
    const s = systemOf(g, c.data?.system);
    (bySys.get(s) ?? bySys.set(s, []).get(s)!).push(c);
  }
  const endOf = (raw?: string) => (raw && !isPlaceholder(raw.trim()) ? systemOf(g, raw) : undefined);
  const parties = new Set<string>();
  for (const i of ifs) for (const s of [endOf(i.data?.source), endOf(i.data?.target)]) if (s && s !== UNASSIGNED_SYSTEM) parties.add(s);
  const out: SystemRole[] = [];
  const ifsOf = (s: string) => ifs.filter((i) => endOf(i.data?.source) === s || endOf(i.data?.target) === s);
  const kindOf = (s: string) => (s === UNASSIGNED_SYSTEM ? undefined : systemKind(g, s));
  for (const [sys, cs] of bySys) {
    const infos = cs.map((c) => m.infos.get(c.id)!);
    const retired = cs.filter((c) => c.data?.changeType === 'retired');
    const live = infos.filter((i) => i.node.data?.changeType !== 'retired');
    const sysLow = sys.toLowerCase();
    const byOthers = live.filter((i) => i.deliveredBy && i.deliveredBy.toLowerCase().includes(sysLow.split(/[\s(/]/)[0]));
    const builtHere = live.filter((i) => (i.node.data?.changeType === 'new' || i.node.data?.changeType === 'changed') && !byOthers.includes(i) && !i.externalText);
    const reused = live.filter((i) => i.node.data?.changeType === 'reused');
    const isSolution = m.own.includes(sys);
    const external = !isSolution && live.length > 0 && !builtHere.length && !reused.length
      && (live.some((i) => i.externalText) || (byOthers.length === live.length && parties.has(sys)));
    let role: string;
    if (isSolution) role = builtHere.length ? 'The solution: built or changed by this project' : 'The solution: an existing system this project uses';
    else if (!live.length) role = 'Retired by this project';
    else if (external) role = 'External party: delivers its own changes, tracked as a dependency';
    else if (!builtHere.length && byOthers.length) role = `${byOthers.every((i) => PEOPLE_TYPES.has(i.node.data?.type ?? '')) ? 'Business area' : 'Existing system'}: the work this project needs is done by ${byOthers[0].deliveredBy}, tracked as a dependency`;
    else if (!builtHere.length && reused.length) role = 'Existing system, used unchanged';
    else if (builtHere.every((i) => PEOPLE_TYPES.has(i.node.data?.type ?? ''))) role = 'Business area: working practices changed by this project';
    else role = 'Changed by this project';
    if (live.length && retired.length) role += `; ${listText(retired.map((c) => lowerFirst(c.title.replace(/^retire\s+/i, ''), g)))} retired`;
    out.push({ system: sys, role, external, solution: isSolution, kind: kindOf(sys), components: cs, interfaces: ifsOf(sys) });
  }
  for (const p of [...parties].filter((p) => !bySys.has(p)).sort()) {
    const isSolution = m.own.includes(p);
    out.push({ system: p, role: isSolution ? 'The solution: an existing system this project uses' : 'Exchanges data with the solution; not changed by this project', external: !isSolution, solution: isSolution, kind: kindOf(p), components: [], interfaces: ifsOf(p) });
  }
  return out.sort((a, b) => Number(b.solution) - Number(a.solution) || systemRank(m, a.system) - systemRank(m, b.system)
    || Number(!!b.components.length) - Number(!!a.components.length) || a.system.localeCompare(b.system));
}

/** Refs for a row about `n`: the nodes it rests on, never the row's own id; assumption when `n` or all of them are. */
export function rowSource(n: GraphNode, upstream: GraphNode[]): { refs: string[]; assumption?: boolean } {
  const refs = [...new Set(upstream.map((u) => u.id))].filter((id) => id !== n.id);
  const assumption = n.assumption || (upstream.length > 0 && upstream.every((u) => u.assumption));
  return assumption ? { refs, assumption: true } : { refs };
}

/** Requirement ids shown compactly: the first few, then how many more. */
/** Every id, with runs of consecutive numbers folded: "TC-0184 to TC-0189, TC-0201". Nothing is left out. */
export function idRanges(ids: string[]): string {
  const parsed = [...new Set(ids)].map((id) => {
    const mm = /^(.*?)(\d+)$/.exec(id);
    return mm ? { id, pre: mm[1], n: Number(mm[2]), w: mm[2].length } : { id, pre: id, n: NaN, w: 0 };
  });
  const out: string[] = [];
  for (let i = 0; i < parsed.length;) {
    let j = i;
    while (j + 1 < parsed.length && !Number.isNaN(parsed[i].n) && parsed[j + 1].pre === parsed[i].pre && parsed[j + 1].w === parsed[i].w && parsed[j + 1].n === parsed[j].n + 1) j++;
    out.push(j - i >= 2 ? `${parsed[i].id} to ${parsed[j].id}` : parsed.slice(i, j + 1).map((x) => x.id).join(', '));
    i = j + 1;
  }
  return out.join(', ');
}

/** All the ids, folded into ranges; `max` is kept for callers but nothing is dropped. */
export function someIds(nodes: { id: string }[], _max = 6, none = 'None'): string {
  if (!nodes.length) return none;
  return idRanges(nodes.map((n) => n.id));
}

/** Components planned to start before a component they need (or, for a retired one, before what replaces it). */
export function startsBefore(m: ComponentModel): Map<string, GraphNode<ComponentData>[]> {
  const out = new Map<string, GraphNode<ComponentData>[]>();
  const first = (xs: number[]) => (xs.length ? Math.min(...xs) : undefined);
  for (const info of m.infos.values()) {
    const mine = first(info.sprints);
    if (mine === undefined) continue;
    const needs = [...info.prerequisites, ...info.replacedBy].filter((p) => {
      const theirs = first(m.infos.get(p.id)?.sprints ?? []);
      return theirs !== undefined && mine < theirs;
    });
    if (needs.length) out.set(info.node.id, needs);
  }
  return out;
}

/** Set the exporters' layout hints on the table just added: numeric units per column, landscape page. */
export function tableHints(b: DocBuilder, hints: { units?: (string | null)[]; wide?: boolean; sheet?: string }): void {
  const t = b.blocks[b.blocks.length - 1];
  if (t?.t !== 'table') return;
  if (hints.units) t.units = hints.units;
  if (hints.wide) t.wide = true;
  if (hints.sheet) t.sheet = hints.sheet;
}

// ---------------------------------------------------------------- renderer

export function render(b: DocBuilder, g: Graph): void {
  const comps = g.kind<ComponentData>('component');
  purpose(b, `This inventory lists every component ${g.project.name} builds, changes, reuses or retires, including configuration, process, training and access work, in the order it can be built, with its interfaces, sprint and estimated effort.`);

  b.h('summary', 1, 'Summary');
  if (!comps.length) {
    b.missing('components', 'No components have been identified yet.', PRODUCED_BY.component);
    return;
  }
  const m = componentModel(g);
  const { order, cyclic } = buildOrder(m);
  const byChange = new Map<string, number>();
  for (const c of comps) byChange.set(c.data?.changeType ?? 'new', (byChange.get(c.data?.changeType ?? 'new') ?? 0) + 1);
  const effort = comps.reduce((a, c) => a + (c.data?.effortDays ?? 0), 0);
  const unestimated = comps.filter((c) => c.data?.effortDays === undefined);
  const early = startsBefore(m);
  const earlyText = (id: string) => early.has(id) ? `Starts before ${listText(early.get(id)!.map((d) => d.id))}, which it needs` : '';
  b.p('summary', `There are ${plural(comps.length, 'component')} (${listText([...byChange.entries()].map(([k, n]) => `${n} ${k}`))}) with ${effort} days of estimated effort${unestimated.length ? `; ${unestimated.length} ${unestimated.length === 1 ? 'is' : 'are'} not yet estimated` : ''}. The order below builds every component after the components it depends on; components that are ready at the same time are ordered by the sprint their stories start in.${early.size ? ` ${early.size === 1 ? 'One component is' : `${early.size} components are`} planned to start before a component ${early.size === 1 ? 'it needs' : 'they need'}; ${early.size === 1 ? 'it is' : 'they are'} flagged below.` : ' Every component is planned to start no earlier than the components it needs.'}`, { nodes: comps });

  // the same solution and the same party names as the context diagram and the HLD's Systems and Parties table
  if (m.own.length) {
    const named = [...new Set(comps.map((c) => systemOf(g, c.data?.system)))].filter((s) => s !== UNASSIGNED_SYSTEM);
    const others = named.filter((s) => !m.own.includes(s)).sort((a, c) => a.localeCompare(c));
    b.p('summary-systems', `The solution's own ${m.own.length === 1 ? 'system is' : 'systems are'} ${listText(m.own)}, as in the High-Level Design's context diagram${others.length ? `; the other components belong to ${listText(others)}` : ''}. The System column names each system or team as the context diagram does.`, { nodes: comps, assumption: false });
  }

  b.h('inventory', 1, 'Inventory in Build Order');
  b.table('inventory', ['Order', 'ID', 'Component', 'System', 'Change', 'Sprint', 'Interfaces', 'Depends on', 'Effort'], [
    ...order.map((c, i) => {
      const info = m.infos.get(c.id)!;
      const x = c.data ?? ({} as ComponentData);
      const deps = x.changeType === 'retired'
        ? (info.replacedBy.length ? `Replaced by ${info.replacedBy.map((d) => d.id).join(', ')}` : 'None')
        : info.prerequisites.map((d) => d.id).join(', ') || 'None';
      const flag = earlyText(c.id);
      return {
        cells: [i + 1, c.id, c.title, systemOf(g, x.system), `${cap(x.changeType ?? 'new')} ${(x.type ?? '').replace(/-/g, ' ')}`.trim(), sprintText(info.sprints) || 'Not planned',
          info.interfaces.map((f) => f.id).join(', ') || 'None', flag ? `${deps}\n${flag}` : deps, x.effortDays ?? 'Not estimated'],
        assumption: c.assumption || undefined,
        tag: flag ? 'STARTS EARLY' : x.changeType === 'new' || x.changeType === 'changed' ? x.changeType.toUpperCase() : undefined,
      };
    }),
    { cells: ['', '', `Total${unestimated.length ? ` (${unestimated.length} not estimated)` : ''}`, '', '', '', '', '', effort] },
  ]);
  tableHints(b, { units: [null, null, null, null, null, null, null, null, 'days'], wide: true, sheet: 'Inventory' });
  if (early.size) {
    const pm = roleFor(g, [/project manager|delivery manager/i, /scrum master/i], 'Project Manager');
    b.callout('starts-early', 'question', `To be confirmed by ${pm}: ${plural(early.size, 'component')} ${early.size === 1 ? 'is' : 'are'} planned to start before something ${early.size === 1 ? 'it needs' : 'they need'}. ${order.filter((c) => early.has(c.id)).map((c) => `${c.id} (${sprintText(m.infos.get(c.id)!.sprints)}) ${earlyText(c.id).replace(/^Starts/, 'starts')} (${early.get(c.id)!.map((d) => sprintText(m.infos.get(d.id)!.sprints)).join('; ')})`).join('; ')}. Move the work, or confirm it can start against a stub.`, [...early.keys()]);
  }
  if (cyclic.length) b.callout('cycle', 'risk', `${cyclic.map((c) => c.id).join(', ')} depend on each other in a loop, so no order satisfies every dependency. They are listed last; break the loop before build.`, cyclic.map((c) => c.id));

  const unplanned = order.filter((c) => c.data?.changeType !== 'retired' && !m.infos.get(c.id)!.sprints.length);
  if (unplanned.length) b.callout('unplanned', 'question', `To be confirmed by ${roleFor(g, [/project manager|delivery manager/i, /scrum master/i], 'Project Manager')}: no planned story builds ${unplanned.map((c) => c.id).join(', ')}, so ${unplanned.length === 1 ? 'its sprint is' : 'their sprints are'} not known. Add or plan the stories, or confirm the work is done outside the sprints.`, unplanned.map((c) => c.id));
  if (unestimated.length) b.callout('unestimated', 'question', `To be confirmed by ${roleFor(g, [/architect/i, /technical lead|tech lead/i], 'Solution Architect')}: effort for ${unestimated.map((c) => c.id).join(', ')}, which ${unestimated.length === 1 ? 'has' : 'have'} no estimate. ${unestimated.some((c) => m.infos.get(c.id)!.deliveredBy) ? 'Some are delivered by another party; record their dates as dependencies instead.' : ''}`.trim(), unestimated.map((c) => c.id));
  const noOwner = comps.filter((c) => !c.data?.owner);
  if (noOwner.length) b.callout('no-owner', 'question', `To be confirmed by ${roleFor(g, [/project manager|delivery manager/i], 'Project Manager')}: an owner for ${noOwner.length === comps.length ? 'every component' : noOwner.map((c) => c.id).join(', ')}. No owner is recorded yet; assign one before sprint planning.`, noOwner.map((c) => c.id));
}
