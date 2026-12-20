// Who a named party is, decided once for every diagram: the context diagram (context-diagram.ts) today, and the lane
// labels of the process flows. Pure and deterministic, from the graph only (components, interface ends, flow lanes);
// the stakeholder register is not read.
//
// One party, one name. A name is folded into another only by a rule that can be explained in one line:
// - a bracketed qualifier is dropped from the name ("NVCA (UEP)" is NVCA, "DENTRAC (via MUI)" is DENTRAC);
// - a named part of one of the solution's own systems is that system ("ENB procedure list table" is ENB);
// - a known party's name plus a place-of-work suffix is that party: queue, work queue, exception queue, data queue,
//   reporting area, inbox, mailbox, alerts, alerts list ("Enrollment Operations work queue" is Enrollment Operations);
// - a known non-system party's name plus a people suffix is that party: team, on-call analyst, on-call engineer,
//   on-call team, analyst, contact, file contact ("Employer group file contact" is Employer Group). A system's on-call
//   engineer is a person, not the system, so "DENTRAC on-call engineer" stays its own party.
// "Known" means the head is itself a component's system, an interface end or a people or system lane: a suffix alone
// never makes a party ("Integration support team" and "Ops queue" stay as they are). Nothing is fuzzy-matched.
//
// A party named after an organisation's code ("NVCA EDR", "NVCA Directory Team") is not merged into it: it keeps its
// own name and kind and records the organisation as its parent, so a diagram can group it with that organisation.
import type { GraphNode, ComponentData, InterfaceData, FlowData } from '../../../../shared/types.ts';
import type { Graph } from '../graph.ts';
import { ownSystems, isOwnParty } from '../facts.ts';

/** person or team / organisation / system / retired system. */
export type PartyKind = 'system' | 'people' | 'organisation' | 'retired';

export interface PartyInfo {
  /** The one name the party is drawn under. */
  name: string;
  kind: PartyKind;
  /** One of the solution's own systems (new code or configuration is built in it). */
  own: boolean;
  /** The organisation this party belongs to ("NVCA" for "NVCA EDR"), when its name starts with that organisation's code. */
  parent?: string;
  /** Other names in the data that resolve to this party (brackets already stripped), in the order first met. */
  aliases: string[];
  /** Why it has this kind, in a few words. */
  why: string;
}

export interface CanonicalParty {
  name: string;
  /** What the dropped bracket, own-part or suffix said ("UEP", "via MUI", "work queue", "balancing control"). */
  qualifier?: string;
  /** Set when the name is a known party (or folds into one). */
  info?: PartyInfo;
}

/** Suffixes naming where a party's work lands; folded into the party for any kind of head. */
export const PLACE_SUFFIXES = ['queue', 'work queue', 'exception queue', 'data queue', 'reporting area', 'inbox', 'mailbox', 'alerts', 'alerts list'];
/** Suffixes naming a party's people; folded only into a head that is not a system. */
export const PEOPLE_SUFFIXES = ['team', 'on-call analyst', 'on-call engineer', 'on-call team', 'analyst', 'contact', 'file contact'];

const BRACKET = /\s*[(\[]\s*\[?([^()\[\]]*?)\]?\s*[)\]]\s*$/;

/** "NVCA (UEP)" -> { name: "NVCA", qualifier: "UEP" }; "Queue ([to be confirmed])" -> qualifier "to be confirmed". */
export function partyName(raw: string | undefined): { name: string; qualifier?: string } {
  let t = (raw ?? '').replace(/\s+/g, ' ').trim();
  const quals: string[] = [];
  for (let m = BRACKET.exec(t); m && m.index > 0; m = BRACKET.exec(t)) {
    if (m[1].trim()) quals.unshift(m[1].trim());
    t = t.slice(0, m.index).trim();
  }
  return quals.length ? { name: t, qualifier: quals.join(', ') } : { name: t };
}

export const isPlaceholder = (s: string) => !s || /^\[?\s*(to be confirmed|tbc|tbd|not stated|unassigned system)\s*\]?$/i.test(s);

const PEOPLE_TYPES = new Set(['business-process', 'training']);
/** The last word of a name that says it is people: "Integration support team", "VCDP leadership", "Business sponsor". */
const PEOPLE_WORD = /\b(?:teams?|operations|ops|analysts?|managers?|management|contacts?|committee|sponsors?|leadership|engineers?|staff|desk|officers?|leads?|owners?|clerks?|reviewers?|approvers?|directors?|support|practice)$/i;
/** An organisation's code: one capitalised token such as NVCA. */
const CODE = /^[A-Z][A-Z0-9&]{1,9}$/;

const keyOf = (s: string) => s.toLowerCase().replace(/\s+/g, ' ').trim();

export interface PartyIndex {
  /** The party a raw name (an interface end, a component's system, a lane) resolves to. */
  canonical(raw: string | undefined): CanonicalParty;
  /** Every known party, in the order first met. */
  all(): PartyInfo[];
  /** The solution's own systems (placeholders left out). */
  own: Set<string>;
}

const cache = new WeakMap<Graph, { nodes: unknown[]; n: number; index: PartyIndex }>();

/** The party index of a graph: built once per graph (rebuilt if its node list changes). */
export function partyIndex(g: Graph): PartyIndex {
  const hit = cache.get(g);
  if (hit && hit.nodes === g.nodes && hit.n === g.nodes.length) return hit.index;
  const index = buildIndex(g);
  cache.set(g, { nodes: g.nodes, n: g.nodes.length, index });
  return index;
}

function buildIndex(g: Graph): PartyIndex {
  const own = new Set([...ownSystems(g)].filter((s) => !isPlaceholder(s)));
  const comps = g.kind<ComponentData>('component');
  const ifs = g.kind<InterfaceData>('interface');
  const lanes = g.kind<FlowData>('flow').flatMap((f) => f.data?.steps ?? []);

  // ---- names the data states, and how it states them
  const display = new Map<string, { name: string; rank: number }>(); // key -> spelling (component 0, interface 1, lane 2)
  const note = (name: string, rank: number) => {
    if (isPlaceholder(name)) return;
    const k = keyOf(name);
    const d = display.get(k);
    if (!d || rank < d.rank) display.set(k, { name, rank });
  };
  const compsOf = new Map<string, GraphNode<ComponentData>[]>();
  for (const c of comps) {
    const n = partyName(c.data?.system).name;
    if (isPlaceholder(n)) continue;
    note(n, 0);
    (compsOf.get(keyOf(n)) ?? compsOf.set(keyOf(n), []).get(keyOf(n))!).push(c);
  }
  const ends: string[] = [];
  for (const i of ifs) for (const raw of [i.data?.source, i.data?.target]) { const n = partyName(raw).name; if (!isPlaceholder(n)) { note(n, 1); ends.push(raw!); } }
  const laneTypes = new Map<string, Set<string>>();
  for (const s of lanes) {
    if (s.laneType === 'process') continue;
    const n = partyName(s.lane).name;
    if (isPlaceholder(n)) continue;
    note(n, 2);
    (laneTypes.get(keyOf(n)) ?? laneTypes.set(keyOf(n), new Set()).get(keyOf(n))!).add(s.laneType);
  }
  const ownKeys = new Set([...own].map(keyOf));
  const technical = (k: string) => (compsOf.get(k) ?? []).some((c) => !PEOPLE_TYPES.has(c.data?.type ?? 'code'));
  const systemEvidence = (k: string) => ownKeys.has(k) || technical(k) || !!laneTypes.get(k)?.has('system');

  // ---- folding a name into the party it names
  const longOwn = [...own].sort((a, b) => b.length - a.length);
  const suffixes = [...PLACE_SUFFIXES.map((s) => ({ s, people: false })), ...PEOPLE_SUFFIXES.map((s) => ({ s, people: true }))]
    .sort((a, b) => b.s.length - a.s.length);
  const fold = (raw: string | undefined): { key: string; qualifier?: string } | undefined => {
    const p = partyName(raw);
    if (isPlaceholder(p.name)) return undefined;
    const quals = p.qualifier ? [p.qualifier] : [];
    const k = keyOf(p.name);
    const result = (key: string, extra?: string) => ({ key, qualifier: [...quals, ...(extra ? [extra] : [])].join(', ') || undefined });
    // a named part of an own system ("ENB balancing control"), never a route through one ("X (via ENB)")
    if (!ownKeys.has(k) && isOwnParty(own, raw ?? '')) {
      const sys = longOwn.find((o) => k.startsWith(keyOf(o)));
      if (sys) return result(keyOf(sys), p.name.slice(sys.length).trim() || undefined);
    }
    // a component's own system name is never folded into another party
    if (!compsOf.has(k)) {
      for (const { s, people } of suffixes) {
        if (!k.endsWith(` ${s}`)) continue;
        const head = k.slice(0, -(s.length + 1)).trim();
        if (!display.has(head) || head === k) continue;
        if (people && systemEvidence(head)) continue;
        return result(head, p.name.slice(p.name.length - s.length));
      }
    }
    return result(k);
  };

  // ---- evidence per party
  interface Ev { key: string; aliases: string[]; comps: GraphNode<ComponentData>[]; lanes: Set<string>; end: boolean; order: number }
  const ev = new Map<string, Ev>();
  let order = 0;
  const evOf = (key: string): Ev => ev.get(key) ?? ev.set(key, { key, aliases: [], comps: [], lanes: new Set(), end: false, order: order++ }).get(key)!;
  const alias = (e: Ev, raw: string | undefined) => {
    const n = partyName(raw).name;
    if (keyOf(n) !== e.key && !e.aliases.some((a) => keyOf(a) === keyOf(n))) e.aliases.push(n);
  };
  for (const c of comps) { const f = fold(c.data?.system); if (f) { const e = evOf(f.key); e.comps.push(c); alias(e, c.data?.system); } }
  for (const raw of ends) { const f = fold(raw); if (f) { const e = evOf(f.key); e.end = true; alias(e, raw); } }
  for (const s of lanes) {
    if (s.laneType === 'process') continue;
    const f = fold(s.lane);
    if (f) { const e = evOf(f.key); e.lanes.add(s.laneType); alias(e, s.lane); }
  }
  const nameOf = (key: string) => display.get(key)?.name ?? key;
  const keys = [...ev.keys()];
  const childrenOf = (key: string) => keys.filter((k) => k !== key && k.startsWith(`${key} `));

  // ---- the kind, by the first rule that holds
  const infos = new Map<string, PartyInfo>();
  for (const e of [...ev.values()].sort((a, b) => a.order - b.order)) {
    const name = nameOf(e.key);
    const cs = e.comps;
    let kind: PartyKind; let why: string;
    if (ownKeys.has(e.key)) { kind = 'system'; why = 'one of the solution\'s own systems'; }
    else if (cs.length && cs.every((c) => c.data?.changeType === 'retired')) { kind = 'retired'; why = 'every component is retired'; }
    else if (cs.some((c) => !PEOPLE_TYPES.has(c.data?.type ?? 'code'))) { kind = 'system'; why = 'has technical components'; }
    else if (cs.length) { kind = 'people'; why = 'its components are working practices and training'; }
    else if (e.lanes.has('system')) { kind = 'system'; why = 'a system lane in the process flows'; }
    else if (CODE.test(name) && childrenOf(e.key).length) { kind = 'organisation'; why = `other parties are named after it (${childrenOf(e.key).map(nameOf).join(', ')})`; }
    else if (PEOPLE_WORD.test(name)) { kind = 'people'; why = 'named as a team or role'; }
    else if (e.lanes.has('people') && e.end) { kind = 'organisation'; why = 'exchanges data through interfaces and its people act in the process flows'; }
    else if (e.lanes.has('people')) { kind = 'people'; why = 'a people lane in the process flows'; }
    else { kind = 'system'; why = 'an interface end with no sign of people'; }
    infos.set(e.key, { name, kind, own: ownKeys.has(e.key), aliases: e.aliases, why });
  }
  // an organisation's code at the start of a name makes that organisation its parent
  for (const [k, info] of infos) {
    const head = k.split(' ')[0];
    const org = head !== k ? infos.get(head) : undefined;
    if (org && org.kind === 'organisation' && CODE.test(org.name)) info.parent = org.name;
  }

  return {
    own,
    all: () => [...infos.values()],
    canonical(raw) {
      const f = fold(raw);
      if (!f) return { name: partyName(raw).name };
      const info = infos.get(f.key);
      return { name: info?.name ?? partyName(raw).name, qualifier: f.qualifier, info };
    },
  };
}

/** The party a raw name stands for: "Enrollment Operations work queue ([to be confirmed])" -> Enrollment Operations. */
export function canonicalParty(raw: string | undefined, g: Graph): CanonicalParty {
  return partyIndex(g).canonical(raw);
}

/** The party's kind, or undefined when the name is not a party the data knows (a process lane such as "Held-file review"). */
export function partyKind(raw: string | undefined, g: Graph): PartyKind | undefined {
  return partyIndex(g).canonical(raw).info?.kind;
}

/** The kind in words for a label: "system", "people", "organisation", "retired system". */
export function partyKindLabel(kind: PartyKind): string {
  return kind === 'retired' ? 'retired system' : kind;
}

/** A lane or box label that says who the party is: "NVCA (organisation)", "NVCA EDR (system, NVCA)". Unknown names unchanged. */
export function partyLabel(raw: string | undefined, g: Graph): string {
  const c = canonicalParty(raw, g);
  if (!c.info) return partyName(raw).name;
  return `${c.name} (${partyKindLabel(c.info.kind)}${c.info.parent ? `, ${c.info.parent}` : ''})`;
}

/**
 * The kind to print beside a flow lane, when the lane is itself a party of the context diagram ("NVCA" is an
 * organisation, not "people"). A lane that only folds into a party (a team's queue) keeps the kind the flow recorded.
 */
export function laneKindOf(g: Graph): (lane: string) => string | undefined {
  return (lane) => {
    const c = canonicalParty(lane, g);
    if (!c.info || c.qualifier || c.name !== partyName(lane).name) return undefined;
    return partyKindLabel(c.info.kind);
  };
}
