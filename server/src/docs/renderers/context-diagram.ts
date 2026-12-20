// The one context diagram the technical specification, the high-level design and the interface control document all
// show, and the HLD's one-page component view. Both are built from the project data at render time, so the three
// documents always draw the same parties and interfaces, and the HLD's Systems and Parties table lists the same ones.
//
// Rules (from the diagram audit):
// - a party is named once (parties.ts): a bracketed qualifier ("NVCA (UEP)"), an own system's named part ("ENB
//   balancing control") or a place-of-work suffix ("Enrollment Operations work queue") is folded into the party and
//   kept on the arrow label instead;
// - every party is drawn by its kind, decided once in parties.ts: a rectangle is a system, a rounded shape a team or
//   role of people, a six-sided shape an organisation; a system or team named after an organisation's code ("NVCA EDR")
//   is drawn inside a frame named for that organisation;
// - the solution's own parts are the systems in which this project builds new code or configuration (ownSystems), all
//   drawn inside the frame, in every document;
// - a system whose components are all retired is drawn with the retired style and a "replaced by this project" link;
//   an interface the data says is being retired is drawn as a red dotted arrow.
import type { GraphNode, ComponentData, InterfaceData, FlowData, ComponentType } from '../../../../shared/types.ts';
import type { Graph } from '../graph.ts';
import type { DocBuilder } from '../builder.ts';
import { listText, plural } from '../builder.ts';
import { mermaidId, mermaidText, shortLabel } from './common.ts';
import { partyIndex, partyName, isPlaceholder, type PartyKind } from './parties.ts';
import { tooLargeToDraw } from '../../export/diagram.ts';

export { partyName } from './parties.ts';

/** Most boxes one context picture carries before it is split into data in and data out. */
export const CONTEXT_MAX_BOXES = 18;

export interface ContextParty {
  name: string;
  /** changed: has new or changed components for this project; plain: exchanges data and is not changed. */
  change: 'changed' | 'plain';
  interfaces: string[];
  kind: PartyKind;
  /** The organisation it is drawn inside ("NVCA" for "NVCA EDR"). */
  parent?: string;
  /** Other names the data uses for it ("Enrollment Operations queue"). */
  aliases: string[];
}

export interface ContextEdge {
  id: string;
  title: string;
  from: string;
  to: string;
  /** What the bracketed qualifier, own-part or place suffix said ("via MUI", "UEP", "balancing control", "queue"). */
  qualifier?: string;
  /** Into the solution, out of it, or between two other parties. */
  way: 'in' | 'out' | 'between' | 'inside';
  /** The data says this interface is being retired. */
  retired?: boolean;
}

export interface ContextModel {
  /** The main own system (the one most interfaces touch). */
  main: string;
  /** Every own system drawn inside the solution frame, the main one first. */
  own: string[];
  parties: ContextParty[];
  /** Teams, roles and organisations that work with the solution and carry no interface. */
  people: string[];
  retired: { name: string; components: string[] }[];
  /** Systems this project changes or uses that no interface names (SXG): drawn joined to the solution by a dotted line. */
  unlinked: { name: string; change: 'changed' | 'plain'; via: string[]; components: string[] }[];
  edges: ContextEdge[];
  /** The kind of every name drawn. */
  kinds: Record<string, PartyKind>;
  /** The organisation a drawn party, team or system belongs to. */
  parents: Record<string, string>;
  /** Other names the data uses for a drawn party, team or system. */
  aliases: Record<string, string[]>;
}

const RETIRING = /\b(?:retir(?:e|ed|es|ing)|decommission(?:ed|ing)?|switched off|switch(?:es)? off)\b/i;

/** The context model: who is drawn, how, and which interface runs where. Deterministic, from the graph only. */
export function contextModel(g: Graph): ContextModel | undefined {
  const ix = partyIndex(g);
  const ifs = g.kind<InterfaceData>('interface');
  const comps = g.kind<ComponentData>('component');
  const ownSet = new Set([...ix.own].map((s) => ix.canonical(s).name));
  const infoOf = (name: string) => ix.canonical(name).info;
  // an interface the data marks as being retired: its own title says so, or a retired interface component of one of
  // its ends comes from the same requirement as the interface
  const derivedFrom = (id: string) => new Set(g.edges.filter((e) => e.type === 'derives' && e.to === id).map((e) => e.from));
  const retiredIfComps = comps.filter((c) => c.data?.changeType === 'retired' && c.data?.type === 'interface');
  const retiring = (i: GraphNode<InterfaceData>, from: string, to: string): boolean => {
    if (RETIRING.test(i.title)) return true;
    const reqs = derivedFrom(i.id);
    return retiredIfComps.some((c) => [from, to].includes(ix.canonical(c.data?.system).name) && [...derivedFrom(c.id)].some((r) => reqs.has(r)));
  };
  const ends = ifs.map((i) => {
    const s = ix.canonical(i.data?.source); const t = ix.canonical(i.data?.target);
    return { i, from: s.name, to: t.name, qualifier: [s.qualifier, t.qualifier].filter(Boolean).join(', ') || undefined };
  }).filter((e) => !isPlaceholder(e.from) && !isPlaceholder(e.to));
  // the main system: the own system most interfaces touch; without any own system, the most connected end
  const touch = new Map<string, number>();
  for (const e of ends) for (const s of new Set([e.from, e.to])) touch.set(s, (touch.get(s) ?? 0) + 1);
  const ranked = (list: string[]) => [...list].sort((a, b) => (touch.get(b) ?? 0) - (touch.get(a) ?? 0) || a.localeCompare(b));
  const ownTouched = ranked([...ownSet].filter((s) => touch.has(s)));
  const main = ownTouched[0] ?? ranked([...touch.keys()])[0];
  if (!main) return undefined;
  // every own system is part of the solution, also one no interface names (a new SFTP server built for it)
  const own = ownTouched.length ? [...ownTouched, ...[...ownSet].filter((s) => !touch.has(s)).sort((a, b) => a.localeCompare(b))] : [main];
  const inOwn = (s: string) => own.includes(s);

  // components by party, for colour, the retired list and the systems no interface names
  const bySys = new Map<string, GraphNode<ComponentData>[]>();
  for (const c of comps) {
    if (isPlaceholder(partyName(c.data?.system).name)) continue;
    const s = ix.canonical(c.data?.system).name;
    (bySys.get(s) ?? bySys.set(s, []).get(s)!).push(c);
  }
  const external = (c: GraphNode<ComponentData>) => /\b(?:external (?:dependency|party|supplier|vendor|organi[sz]ation)|not built by this project|outside (?:the scope of )?this project)\b/i.test(c.data?.description ?? '');
  const changedHere = (s: string) => (bySys.get(s) ?? []).some((c) => (c.data?.changeType === 'new' || c.data?.changeType === 'changed') && !external(c));

  const kinds: Record<string, PartyKind> = {};
  const parents: Record<string, string> = {};
  const aliases: Record<string, string[]> = {};
  const remember = (name: string) => {
    const info = infoOf(name);
    kinds[name] = info?.kind ?? 'system';
    if (info?.parent) parents[name] = info.parent;
    if (info?.aliases.length) aliases[name] = info.aliases.filter((a) => a !== name);
  };
  own.forEach(remember);

  const partyNames: string[] = [];
  for (const e of ends) for (const s of [e.from, e.to]) if (!inOwn(s) && !partyNames.includes(s)) partyNames.push(s);
  partyNames.forEach(remember);
  const parties: ContextParty[] = partyNames.map((name) => ({
    name, change: changedHere(name) ? 'changed' : 'plain',
    interfaces: ends.filter((e) => e.from === name || e.to === name).map((e) => e.i.id),
    kind: kinds[name], ...(parents[name] ? { parent: parents[name] } : {}), aliases: aliases[name] ?? [],
  }));

  const taken = new Set([...own, ...partyNames]);
  const retired = [...bySys.entries()]
    .filter(([s, cs]) => !taken.has(s) && cs.length > 0 && cs.every((c) => c.data?.changeType === 'retired'))
    .map(([name, cs]) => ({ name, components: cs.map((c) => c.id) }))
    .sort((a, b) => a.name.localeCompare(b.name));
  retired.forEach((r) => { taken.add(r.name); remember(r.name); kinds[r.name] = 'retired'; });

  // systems this project changes or uses that no interface names; a team with only working practices is people
  const unlinked: ContextModel['unlinked'] = [];
  const people: string[] = [];
  for (const [s, cs] of [...bySys.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
    if (taken.has(s)) continue;
    taken.add(s);
    remember(s);
    if (kinds[s] === 'people' || kinds[s] === 'organisation') { people.push(s); continue; }
    const via = ends.filter((e) => e.qualifier && new RegExp(`\\bvia ${s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i').test(e.qualifier)).map((e) => e.i.id);
    unlinked.push({ name: s, change: changedHere(s) ? 'changed' : 'plain', via, components: cs.map((c) => c.id) });
  }

  // people: people and organisation lanes that are not already drawn
  for (const f of g.kind<FlowData>('flow')) for (const st of f.data?.steps ?? []) {
    if (st.laneType !== 'people') continue;
    const c = ix.canonical(st.lane);
    const n = c.name;
    if (!n || isPlaceholder(n) || taken.has(n)) continue;
    if (c.info && c.info.kind !== 'people' && c.info.kind !== 'organisation') continue;
    taken.add(n);
    remember(n);
    people.push(n);
  }
  people.sort((a, b) => a.localeCompare(b));

  const edges: ContextEdge[] = ends.map((e) => ({
    id: e.i.id, title: e.i.title, from: e.from, to: e.to, qualifier: e.qualifier,
    way: inOwn(e.from) && inOwn(e.to) ? 'inside' : inOwn(e.to) ? 'in' : inOwn(e.from) ? 'out' : 'between',
    ...(retiring(e.i, e.from, e.to) ? { retired: true } : {}),
  }));
  return { main, own, parties, people, retired, unlinked, edges, kinds, parents, aliases };
}

/** "IF-02 VCDP monthly full audit file (UEP)": one line; Mermaid does the wrapping. */
function edgeLabel(e: ContextEdge): string {
  const q = e.qualifier && !e.title.toLowerCase().includes(e.qualifier.toLowerCase()) ? ` (${e.qualifier})` : '';
  return mermaidText(shortLabel(`${e.id} ${e.title}${q}`, 30, 3));
}

/** A node in the shape of its kind: rectangle system, rounded people, six-sided organisation. */
function node(id: string, name: string, kind: PartyKind | undefined, suffix = ''): string {
  const t = `${mermaidText(shortLabel(name, 30, 2))}${suffix}`;
  return kind === 'people' ? `${id}(["${t}"])` : kind === 'organisation' ? `${id}{{"${t}"}}` : `${id}["${t}"]`;
}

/** The front-matter title the exported figure is captioned with. */
function titled(title: string, code: string): string {
  return `---\ntitle: "${mermaidText(title)}"\n---\n${code}`;
}

/** One picture: the solution frame, the parties at the ends of the given interfaces, and optionally people and retired. */
function picture(m: ContextModel, edges: ContextEdge[], withPeople: boolean): string {
  const lines = ['flowchart LR'];
  const ids = new Map<string, string>();
  const used = new Set(edges.flatMap((e) => [e.from, e.to]));
  const frame = [`  subgraph sol["This solution"]`];
  m.own.forEach((s, i) => { ids.set(s, `own${i}`); frame.push(`    own${i}["${mermaidText(shortLabel(s, 30, 2))}"]`); });
  frame.push('  end');
  const ps = m.parties.filter((p) => used.has(p.name));
  const gets = (n: string) => edges.filter((e) => e.to === n).length;
  ps.forEach((p, i) => ids.set(p.name, `p${i}`));
  const people = withPeople ? m.people : [];
  const unlinked = withPeople ? m.unlinked : [];
  people.forEach((p, i) => ids.set(p, `h${i}`));
  unlinked.forEach((u, i) => ids.set(u.name, `u${i}`));
  // an organisation with members drawn here gets a frame named for it, holding the organisation itself (when it is a
  // party) and its members; arrows end on the boxes inside, so Mermaid still ranks senders left and receivers right
  const drawn = [...ps.map((p) => p.name), ...people, ...unlinked.map((u) => u.name)];
  const orgs = [...new Set(drawn.map((n) => m.parents[n]).filter((o): o is string => !!o))];
  let gi = 0;
  const frameId = new Map<string, string>();
  for (const o of orgs) { frameId.set(o, `g${gi++}`); if (!ids.has(o)) ids.set(o, frameId.get(o)!); }
  const grouped = new Set(drawn.filter((n) => m.parents[n]));
  const decl = (n: string): string => {
    const p = ps.find((x) => x.name === n);
    return node(ids.get(n)!, n, m.kinds[n], p?.kind === 'retired' ? ' (retired)' : '');
  };
  const after: string[] = [];
  for (const p of ps) if (!grouped.has(p.name) && !orgs.includes(p.name)) after.push(`  ${decl(p.name)}`);
  for (const o of orgs) {
    const to = after;
    to.push(`  subgraph ${frameId.get(o)}["${mermaidText(shortLabel(o, 30, 2))} (organisation)"]`);
    // inside its own frame the organisation is a plain box: the frame already says it is an organisation
    if (ps.some((p) => p.name === o)) to.push(`    ${node(ids.get(o)!, o, 'system')}`);
    for (const n of drawn) if (m.parents[n] === o) to.push(`    ${decl(n)}`);
    to.push('  end');
  }
  lines.push(...frame, ...after);
  const links: string[] = [];
  const retiredLinks: number[] = [];
  const link = (s: string, retired = false) => { if (retired) retiredLinks.push(links.length); links.push(s); };
  // inbound first so that Mermaid ranks the senders on the left
  const order = { in: 0, between: 1, inside: 2, out: 3 } as const;
  for (const e of [...edges].sort((a, b) => order[a.way] - order[b.way])) link(`  ${ids.get(e.from)} ${e.retired ? '-.->' : '-->'}|"${edgeLabel(e)}${e.retired && !/retir/i.test(edgeLabel(e)) ? ' (retiring)' : ''}"| ${ids.get(e.to)}`, e.retired);
  lines.push(...links.splice(0));
  const main = ids.get(m.main) ?? 'own0';
  // people and systems without an interface go in the emptier column: the left one (beside the senders and any
  // retired system) unless more parties only send than receive; a member of an organisation stays by its frame
  const senders = ps.filter((p) => !gets(p.name)).length + (withPeople ? m.retired.length : 0);
  const left = senders <= ps.length - senders + (withPeople ? m.retired.length : 0);
  const dotted = (id: string, label = '', member = false) => (left && !member ? `  ${id} -.-${label} ${main}` : `  ${main} -.-${label} ${id}`);
  if (withPeople) {
    people.forEach((p, i) => {
      if (!grouped.has(p)) lines.push(`  ${node(`h${i}`, p, m.kinds[p])}`);
      lines.push(dotted(`h${i}`, '', grouped.has(p)));
    });
    unlinked.forEach((u, i) => {
      if (!grouped.has(u.name)) lines.push(`  ${node(`u${i}`, u.name, m.kinds[u.name])}`);
      lines.push(dotted(`u${i}`, `|"${u.via.length ? mermaidText(`${idRunsText(u.via)} pass${u.via.length === 1 ? 'es' : ''} through it`) : 'no interface named'}"|`, grouped.has(u.name)));
    });
    // people go in the left-hand column when a retired system already makes one, else on the right with the receivers
    m.retired.forEach((r, i) => { lines.push(`  r${i}["${mermaidText(shortLabel(r.name, 30, 2))} (retired)"]`); lines.push(`  r${i} -.->|"replaced by this project"| ${main}`); });
  }
  lines.push('  classDef own fill:#e0f2fe,stroke:#0369a1,stroke-width:2px');
  lines.push('  classDef changed fill:#dcfce7,stroke:#15803d');
  lines.push('  classDef plain fill:#f1f5f9,stroke:#64748b');
  lines.push('  classDef person fill:#ffffff,stroke:#64748b');
  lines.push('  classDef retired fill:#fee2e2,stroke:#b91c1c,stroke-dasharray:4 3');
  lines.push(`  class ${m.own.map((_, i) => `own${i}`).join(',')} own`);
  const cls = (c: ContextParty['change']) => ps.map((p, i) => (p.change === c && p.kind !== 'retired' ? `p${i}` : '')).filter(Boolean);
  const changed = [...cls('changed'), ...unlinked.map((u, i) => (u.change === 'changed' ? `u${i}` : '')).filter(Boolean)];
  const plain = [...cls('plain'), ...unlinked.map((u, i) => (u.change === 'plain' ? `u${i}` : '')).filter(Boolean)];
  if (changed.length) lines.push(`  class ${changed.join(',')} changed`);
  if (plain.length) lines.push(`  class ${plain.join(',')} plain`);
  if (people.length) lines.push(`  class ${people.map((_, i) => `h${i}`).join(',')} person`);
  const retiredIds = [...ps.map((p, i) => (p.kind === 'retired' ? `p${i}` : '')).filter(Boolean), ...(withPeople ? m.retired.map((_, i) => `r${i}`) : [])];
  if (retiredIds.length) lines.push(`  class ${retiredIds.join(',')} retired`);
  for (const o of orgs) lines.push(`  style ${frameId.get(o)} fill:#fffbeb,stroke:#a16207,stroke-dasharray:6 3`);
  if (retiredLinks.length) lines.push(`  linkStyle ${retiredLinks.join(',')} stroke:#b91c1c,stroke-width:2px`);
  return lines.join('\n');
}

const idRunsText = (ids: string[]) => listText(ids);

export interface ContextPicture { title?: string; code: string; interfaces: string[] }

/** The figure title: the solution and what surrounds it. */
export function contextTitle(m: ContextModel): string {
  return `Context diagram: who and what surrounds ${listText(m.own)}`;
}

/** The context diagram, or two (data in, data out) when one would be too large to read on a page. */
export function contextPictures(m: ContextModel): ContextPicture[] {
  const boxes = m.own.length + m.parties.length + m.people.length + m.retired.length + m.unlinked.length;
  const whole = picture(m, m.edges, true);
  if (boxes <= CONTEXT_MAX_BOXES && !tooLargeToDraw(whole)) return [{ code: titled(contextTitle(m), whole), interfaces: m.edges.map((e) => e.id) }];
  const inbound = m.edges.filter((e) => e.way === 'in' || e.way === 'inside');
  const outbound = m.edges.filter((e) => e.way === 'out' || e.way === 'between');
  const parts = [
    { title: `Part 1 of 2: data into ${m.main}, with the people who work with it`, code: picture(m, inbound, true), interfaces: inbound.map((e) => e.id) },
    { title: `Part 2 of 2: data out of ${m.main}`, code: picture(m, outbound, false), interfaces: outbound.map((e) => e.id) },
  ];
  return parts.map((p) => ({ ...p, code: titled(`${contextTitle(m)}, ${p.title.charAt(0).toLowerCase()}${p.title.slice(1)}`, p.code) }));
}

/** The one-line lead-in kept on the page with the diagram: what the picture is. */
export function contextLead(m: ContextModel): string {
  return `The context diagram shows ${listText(m.own)} inside the frame marked "This solution", each system, team or organisation ${m.own.length > 1 ? 'they exchange' : 'it exchanges'} data with, drawn once, and the ${plural(m.edges.length, 'interface')} between them.`;
}

/** How to read the diagram: says exactly what is drawn, and nothing that is not. */
export function contextIntro(m: ContextModel, split = false): string {
  const changed = [...m.parties.filter((p) => p.change === 'changed' && p.kind !== 'retired'), ...m.unlinked.filter((u) => u.change === 'changed')];
  const plain = [...m.parties.filter((p) => p.change === 'plain' && p.kind !== 'retired'), ...m.unlinked.filter((u) => u.change === 'plain')];
  const framed = new Set(Object.values(m.parents));
  const kindsDrawn = new Set(Object.entries(m.kinds).filter(([n]) => !m.own.includes(n)).map(([, k]) => k));
  const s: string[] = [];
  s.push(`The solution's own ${m.own.length > 1 ? 'systems are' : 'system is'} in the blue frame. Each arrow is one interface, labelled with its id and name, and points the way the data flows; a word in brackets on an arrow says which queue, area or part of a party it reaches.`);
  const shapes = ['a rectangle is a system'];
  if (kindsDrawn.has('people')) shapes.push('a rounded shape is a team or role of people');
  if (kindsDrawn.has('organisation')) shapes.push('a six-sided shape is an organisation');
  s.push(`${shapes.join(', ').replace(/^a/, 'A')}.`);
  const orgs = [...framed];
  if (orgs.length) s.push(`A dashed amber frame groups an organisation with the systems and teams named after it (${listText(orgs)}); the six-sided box inside it, when there is one, is the organisation itself.`);
  if (changed.length && plain.length) s.push('A green box is a system or team changed for this project; a grey box is a system or party that is not changed.');
  else if (changed.length) s.push('A green box is a system or team changed for this project.');
  else if (plain.length) s.push('A grey box is a system or party that is not changed by this project.');
  if (m.people.length) s.push(`A white rounded shape joined by a dotted line is a team or role of people who work with the solution (${listText(m.people)}); it carries no interface.`);
  if (m.unlinked.length) s.push(`A box joined to the solution by a dotted line is a system this project changes or uses that no interface names as an end (${listText(m.unlinked.map((u) => u.name))}); its label says which interfaces pass through it, if any.`);
  const retiredParties = m.parties.filter((p) => p.kind === 'retired').map((p) => p.name);
  if (m.retired.length || retiredParties.length) s.push(`A red dashed box is a system being retired (${listText([...m.retired.map((r) => r.name), ...retiredParties])})${m.retired.length ? ': the dotted arrow marked "replaced by this project" points to what takes over its work' : ''}.`);
  const retiredEdges = m.edges.filter((e) => e.retired);
  if (retiredEdges.length) s.push(`A red dotted arrow marked "retiring" is an interface being retired (${listText(retiredEdges.map((e) => e.id))}).`);
  if (split) s.push('The picture is drawn in two parts so that each fits on a page: data in, then data out.');
  s.push('The interface table lists each interface in full.');
  return s.join(' ');
}

/** Every system and party the context diagram draws, in the order a table lists them: the solution first. */
export interface ContextRow {
  name: string;
  kind: PartyKind;
  /** solution: inside the frame; party: an interface end; people: works with it, no interface; unlinked: no interface names it; retired. */
  place: 'solution' | 'party' | 'people' | 'unlinked' | 'retired';
  parent?: string;
  aliases: string[];
  interfaces: string[];
}

export function contextRows(m: ContextModel): ContextRow[] {
  const row = (name: string, place: ContextRow['place']): ContextRow => ({
    name, kind: m.kinds[name] ?? 'system', place, ...(m.parents[name] ? { parent: m.parents[name] } : {}), aliases: m.aliases[name] ?? [],
    interfaces: m.edges.filter((e) => e.from === name || e.to === name).map((e) => e.id),
  });
  return [
    ...m.own.map((s) => row(s, 'solution')),
    ...[...m.parties].sort((a, b) => Number(b.change === 'changed') - Number(a.change === 'changed') || a.name.localeCompare(b.name)).map((p) => row(p.name, p.kind === 'retired' ? 'retired' : 'party')),
    ...m.unlinked.map((u) => row(u.name, 'unlinked')),
    ...m.people.map((p) => row(p, 'people')),
    ...m.retired.map((r) => row(r.name, 'retired')),
  ];
}

/** The canonical party a component's system or an interface end belongs to, as the context diagram names it. */
export function contextPartyOf(g: Graph, raw: string | undefined): string {
  return partyIndex(g).canonical(raw).name;
}

/**
 * Adds the diagram (or its two parts) to a document, with the paragraph that says how to read it under the picture:
 * a reading key above a landscape diagram was left alone on an otherwise blank page, and a short lead-in above it
 * costs the picture print size (the exporter keeps it on the diagram's page). Returns false when there is nothing
 * to draw.
 */
export function addContextDiagram(b: DocBuilder, g: Graph, key: string, intro?: (text: string) => string): boolean {
  const m = contextModel(g);
  if (!m || !m.edges.length) return false;
  const pics = contextPictures(m);
  const text = contextIntro(m, pics.length > 1);
  const refs = m.edges.map((e) => e.id);
  pics.forEach((p, i) => {
    if (p.title) b.p(`${key}-title:${i + 1}`, p.title, { refs: p.interfaces, assumption: false });
    b.mermaid(i === 0 ? key : `${key}:${i + 1}`, p.code, { refs: p.interfaces });
  });
  b.p(`${key}-intro`, `${contextLead(m)} ${intro ? intro(text) : text}`, { refs, assumption: false });
  return true;
}

// ---------------------------------------------------------------- component view (HLD)

const TYPE_WORDS: Record<ComponentType, [string, string]> = {
  code: ['program', 'programs'],
  'stored-procedure': ['stored procedure', 'stored procedures'],
  configuration: ['configuration item', 'configuration items'],
  'business-process': ['working practice', 'working practices'],
  training: ['training item', 'training items'],
  access: ['access control', 'access controls'],
  data: ['data structure', 'data structures'],
  infrastructure: ['platform item', 'platform items'],
  interface: ['interface part', 'interface parts'],
  report: ['report', 'reports'],
};
const TYPE_ORDER: ComponentType[] = ['infrastructure', 'access', 'interface', 'code', 'stored-procedure', 'data', 'configuration', 'report', 'business-process', 'training'];
const CHANGE_ORDER = ['new', 'changed', 'reused', 'retired'] as const;
/** Up to this many components, each is drawn; above it, one count box per system, type and change type. */
export const COMPONENT_VIEW_MAX_BOXES = 16;
/** Boxes a row inside one system of the component view. */
const GRID_COLUMNS = 3;
/** The key and unlinked systems are laid out in rows of this many, so they neither stack in one column nor run in one long row. */
const LOOSE_PER_ROW = 3;

export interface ComponentView { code: string; counted: boolean; systems: string[]; boxes: number }

/** "IF-05 to IF-08, IF-10": runs of three or more consecutive ids folded, so an arrow label stays short. */
export function idRuns(ids: string[]): string {
  const parsed = ids.map((id) => { const m = /^(.*?)(\d+)$/.exec(id); return m ? { id, pre: m[1], n: Number(m[2]), w: m[2].length } : { id, pre: id, n: NaN, w: 0 }; });
  const out: string[] = [];
  for (let i = 0; i < parsed.length;) {
    let j = i;
    while (j + 1 < parsed.length && !Number.isNaN(parsed[i].n) && parsed[j + 1].pre === parsed[i].pre && parsed[j + 1].w === parsed[i].w && parsed[j + 1].n === parsed[j].n + 1) j++;
    out.push(j - i >= 2 ? `${parsed[i].id} to ${parsed[j].id}` : parsed.slice(i, j + 1).map((x) => x.id).join(', '));
    i = j + 1;
  }
  return out.join(', ');
}

/** One subgraph per system (the solution's own first), components by type, coloured by change type; interfaces between. */
export function componentView(g: Graph): ComponentView | undefined {
  const comps = g.kind<ComponentData>('component').filter((c) => !isPlaceholder(partyName(c.data?.system).name));
  if (!comps.length) return undefined;
  const m = contextModel(g);
  const own = m?.own ?? [];
  const bySys = new Map<string, GraphNode<ComponentData>[]>();
  for (const c of comps) {
    const s = partyName(c.data?.system).name;
    (bySys.get(s) ?? bySys.set(s, []).get(s)!).push(c);
  }
  const allRetired = (s: string) => bySys.get(s)!.every((c) => c.data?.changeType === 'retired');
  const systems = [...bySys.keys()].sort((a, b) => Number(own.includes(b)) - Number(own.includes(a)) || own.indexOf(a) - own.indexOf(b)
    || Number(allRetired(a)) - Number(allRetired(b)) || a.localeCompare(b));
  const counted = comps.length > COMPONENT_VIEW_MAX_BOXES;
  const tIdx = (t?: string) => { const i = TYPE_ORDER.indexOf(t as ComponentType); return i < 0 ? 99 : i; };
  const cIdx = (c?: string) => { const i = CHANGE_ORDER.indexOf(c as typeof CHANGE_ORDER[number]); return i < 0 ? 9 : i; };
  // left to right, the way the data flows; inside a system the boxes stand in columns of GRID_COLUMNS
  const lines = ['flowchart LR'];
  const classes: Record<string, string[]> = { newC: [], changedC: [], reusedC: [], retiredC: [] };
  const sysId = new Map<string, string>();
  let boxes = 0;
  systems.forEach((s, si) => {
    const sid = `s${si}`;
    sysId.set(s, sid);
    lines.push(`  subgraph ${sid}["${mermaidText(s)}${own.includes(s) ? ' (this solution)' : allRetired(s) ? ' (retired)' : ''}"]`);
    const cs = [...bySys.get(s)!].sort((a, b) => tIdx(a.data?.type) - tIdx(b.data?.type) || cIdx(a.data?.changeType) - cIdx(b.data?.changeType) || a.id.localeCompare(b.id, 'en', { numeric: true }));
    const ids: string[] = [];
    if (counted) {
      // one box per type: "15 code components: 14 new, 1 changed", coloured by its newest work
      const groups = new Map<string, GraphNode<ComponentData>[]>();
      for (const c of cs) { const k = c.data?.type ?? 'code'; (groups.get(k) ?? groups.set(k, []).get(k)!).push(c); }
      let gi = 0;
      for (const [type, list] of groups) {
        const words = TYPE_WORDS[type as ComponentType] ?? ['component', 'components'];
        const per = CHANGE_ORDER.map((ch) => [ch, list.filter((c) => (c.data?.changeType ?? 'new') === ch).length] as const).filter(([, n]) => n > 0);
        const colour = per.length === 1 ? per[0][0] : per.some(([ch]) => ch === 'changed') ? 'changed' : per.some(([ch]) => ch === 'new') ? 'new' : per[0][0];
        const id = `${sid}_${gi++}`;
        const split = per.length === 1 ? `, ${per[0][0]}` : `: ${per.map(([ch, n]) => `${n} ${ch}`).join(', ')}`;
        lines.push(`    ${id}["${list.length} ${list.length === 1 ? words[0] : words[1]}${split}"]`);
        classes[`${colour}C`]?.push(id);
        ids.push(id);
        boxes++;
      }
    } else {
      for (const c of cs) {
        const id = mermaidId(c.id);
        lines.push(`    ${id}["${mermaidText(shortLabel(`${c.id} ${c.title}`, 28, 2))}"]`);
        classes[`${c.data?.changeType ?? 'new'}C`]?.push(id);
        ids.push(id);
        boxes++;
      }
    }
    // columns of up to GRID_COLUMNS boxes (an invisible link starts the next column), so a big system stays compact
    for (let k = GRID_COLUMNS; k < ids.length; k++) lines.push(`    ${ids[k - GRID_COLUMNS]} ~~~ ${ids[k]}`);
    lines.push('  end');
  });
  // interface ends that are not a component system: grouped into at most three plain boxes outside the systems (parties
  // that only send, only receive, or both), each naming its parties, so that the picture stays on one page
  const ifList = g.kind<InterfaceData>('interface');
  const sysOf = (raw?: string): string | undefined => {
    if (isPlaceholder(partyName(raw).name)) return undefined;
    const n = contextPartyOf(g, raw); // the party as the context diagram names it ("Claims Operations queue" is Claims Operations)
    return sysId.get(n) ?? [...sysId.keys()].filter((s) => own.includes(s)).map((s) => (n.toLowerCase().startsWith(`${s.toLowerCase()} `) ? sysId.get(s) : undefined)).find(Boolean);
  };
  const sends = new Set<string>(); const gets = new Set<string>();
  for (const i of ifList) {
    const a = contextPartyOf(g, i.data?.source); const b = contextPartyOf(g, i.data?.target);
    if (!isPlaceholder(a) && !sysOf(i.data?.source)) sends.add(a);
    if (!isPlaceholder(b) && !sysOf(i.data?.target)) gets.add(b);
  }
  const ends = new Map<string, string>(); // party -> box id
  for (const n of [...new Set([...sends, ...gets])]) ends.set(n, sends.has(n) && gets.has(n) ? 'x2' : sends.has(n) ? 'x0' : 'x1');
  const endId = (raw?: string): string | undefined => {
    const sys = sysOf(raw);
    if (sys) return sys;
    const n = contextPartyOf(g, raw);
    return isPlaceholder(n) ? undefined : ends.get(n);
  };
  const edgeLines: string[] = [];
  const pair = new Map<string, string[]>();
  for (const i of ifList) {
    const a = endId(i.data?.source); const b = endId(i.data?.target);
    if (!a || !b || a === b) continue;
    const k = `${a}>${b}`;
    (pair.get(k) ?? pair.set(k, []).get(k)!).push(i.id);
  }
  for (const [k, list] of pair) { const [a, b] = k.split('>'); edgeLines.push(`  ${a} -->|"${idRuns(list)}"| ${b}`); }
  for (const box of ['x0', 'x2', 'x1']) {
    const names = [...ends.entries()].filter(([, id]) => id === box).map(([n]) => n);
    if (!names.length) continue;
    lines.push(`  ${box}["${mermaidText(`${names.length === 1 ? 'Other party' : 'Other parties'}: ${names.join('; ')}`)}"]`);
    classes.reusedC.push(box);
  }
  lines.push(...edgeLines);
  // A key is drawn only with one box per component: a counted box already says its change type in words ("15
  // programs, new"), and a key there pushed the largest projects below the legibility floor (VEEF 0.40).
  const used = CHANGE_ORDER.filter((c) => classes[`${c}C`].length);
  const keyed = !counted && used.length > 0;
  if (keyed) {
    lines.push('  subgraph legend["Key"]');
    for (const c of used) lines.push(`    k_${c}["${c === 'new' ? 'New' : c === 'changed' ? 'Changed' : c === 'reused' ? 'Reused or not changed' : 'Retired'}"]`);
    for (let k = 2; k < used.length; k++) lines.push(`    k_${used[k - 2]} ~~~ k_${used[k]}`);
    lines.push('  end');
    for (const c of used) classes[`${c}C`].push(`k_${c}`);
  }
  // The systems no interface reaches (and the key) would all stack in the first column: short chains of invisible
  // links lay them out in rows instead.
  const linked = new Set([...pair.keys()].flatMap((k) => k.split('>')));
  const loose = [...(keyed ? ['legend'] : []), ...systems.map((s) => sysId.get(s)!).filter((id) => !linked.has(id))];
  // one or two of them hang after the main system, in the space beside the systems it feeds; more go in rows of their own
  const head = sysId.get(systems[0])!;
  const chain = loose.length && loose.length <= 2 && !loose.includes(head) ? [head, ...loose] : loose;
  for (let k = 0; k < chain.length; k += LOOSE_PER_ROW) if (chain.length - k > 1) lines.push(`  ${chain.slice(k, k + LOOSE_PER_ROW).join(' ~~~ ')}`);
  lines.push('  classDef newC fill:#dcfce7,stroke:#15803d,stroke-width:2px');
  lines.push('  classDef changedC fill:#fef3c7,stroke:#b45309,stroke-width:2px');
  lines.push('  classDef reusedC fill:#f1f5f9,stroke:#64748b');
  lines.push('  classDef retiredC fill:#fee2e2,stroke:#b91c1c,stroke-dasharray:4 3');
  for (const [c, ids] of Object.entries(classes)) if (ids.length) lines.push(`  class ${ids.join(',')} ${c}`);
  return { code: lines.join('\n'), counted, systems, boxes };
}
