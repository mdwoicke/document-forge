// Training and change plan: every affected group (people in the flows, requirement actors, parties that send or
// receive data, leads and approvers), what changes for each including what stops, what users will notice, a training
// curriculum per audience, a communications plan dated from the release milestones, readiness checks and support.
import type { Graph } from '../graph.ts';
import type { DocBuilder } from '../builder.ts';
import type { GraphNode, FlowData, FlowStep, ComponentData, InterfaceData, RequirementData, TestData, QuestionData } from '../../../../shared/types.ts';
import { purpose, PRODUCED_BY } from './common.ts';
import { plural, listText } from '../builder.ts';
import { questionState } from '../signals.ts';
import { people as tcPeople, externalOrgTokens } from './testing-common.ts';
import {
  endSentence, longDate, addWorkingDays, releaseDates, people, findPerson, roleText, ROLE, interfaceKind, partnerOf,
  hubSystem, replacesText, legacyName, isTestOnly, known, sourceSentences, ownerOfSystem,
} from './release-common.ts';

export interface LaneInfo { lane: string; flows: GraphNode<FlowData>[]; steps: { flow: GraphNode<FlowData>; step: FlowStep }[] }

/** People lanes across all flows, with their new and changed steps. */
export function peopleLanes(g: Graph): LaneInfo[] {
  const m = new Map<string, LaneInfo>();
  for (const f of g.kind<FlowData>('flow')) for (const s of f.data?.steps ?? []) {
    if (s.laneType !== 'people') continue;
    const info = m.get(s.lane) ?? m.set(s.lane, { lane: s.lane, flows: [], steps: [] }).get(s.lane)!;
    if (!info.flows.includes(f)) info.flows.push(f);
    if (s.change !== 'unchanged') info.steps.push({ flow: f, step: s });
  }
  return [...m.values()].sort((a, c) => a.lane.localeCompare(c.lane));
}

type Relation = 'process' | 'data' | 'receives' | 'actor' | 'lead';
const EXCHANGE = ['file', 'event', 'load', 'service', 'poll'];
const exchanges = (a: { ifs: GraphNode<InterfaceData>[] }) => a.ifs.filter((i) => EXCHANGE.includes(interfaceKind(i)));
export interface Audience {
  name: string; relations: Set<Relation>; lane?: LaneInfo; aliases: string[];
  ifs: GraphNode<InterfaceData>[]; reqs: GraphNode<RequirementData>[]; refs: Set<string>;
  /** An outside organisation: it is briefed and confirms readiness, it does not check our procedures. */
  external?: boolean;
}

const key = (s: string) => s.toLowerCase().replace(/[^a-z0-9 ]+/g, ' ').replace(/\b(?:the|a|an|team|teams|staff)\b/g, ' ').replace(/s\b/g, '').replace(/\s+/g, ' ').trim();
const PEOPLE_WORDS = /\b(?:team|operations|managers?|analysts?|staff|groups?|relations|management|security|officer|desk|support|users?|employers?|practices?|providers?|account|directory team)\b/i;
const SYSTEM_WORDS = /\b(?:system|solution|service|interface|dashboard|programs?|platform|scheduler|database|api)\b/i;

/** Everyone the change touches, merged by name: people lanes, requirement actors, data partners and leads. */
export function audiences(g: Graph): Audience[] {
  const out: Audience[] = [];
  const hub = hubSystem(g);
  // exact names first; a longer or shorter form of a name ("Network Management" and "Cedar Ridge Network Management")
  // joins it, but two people lanes in the flows are always separate groups
  const find = (name: string, rel?: Relation) => {
    const k = key(name);
    const exact = out.find((a) => [a.name, ...a.aliases].some((n) => key(n) === k));
    if (exact) return exact;
    return out.find((a) => !(rel === 'process' && a.lane) && [a.name, ...a.aliases].some((n) => { const x = key(n); return x.length > 4 && k.length > 4 && (x.startsWith(`${k} `) || k.startsWith(`${x} `) || x.endsWith(` ${k}`) || k.endsWith(` ${x}`)); }));
  };
  const add = (name: string, rel: Relation) => {
    const hit = find(name, rel);
    if (hit) { hit.relations.add(rel); if (!hit.aliases.includes(name) && hit.name !== name) hit.aliases.push(name); return hit; }
    const a: Audience = { name, relations: new Set([rel]), aliases: [], ifs: [], reqs: [], refs: new Set() };
    out.push(a);
    return a;
  };
  for (const l of peopleLanes(g)) { const a = add(l.lane, 'process'); a.lane = l; l.flows.forEach((f) => a.refs.add(f.id)); }
  for (const r of g.kind<RequirementData>('requirement')) {
    const actor = (r.data?.actor ?? '').replace(/^the\s+/i, '').trim();
    // a statement the source documents make as an assumption is not a change anyone must make
    if (!actor || SYSTEM_WORDS.test(actor) || !PEOPLE_WORDS.test(actor) || actor === hub || /^(?:it is assumed|[^.]*\bis assumed to\b)/i.test(r.data?.statement ?? '')) continue;
    const a = add(actor[0].toUpperCase() + actor.slice(1), 'actor');
    a.reqs.push(r); a.refs.add(r.id);
  }
  // a data partner is an audience only when it is an organisation that must change how it sends or receives (an outside
  // party, or a group already named in the requirements); a system we read or call (ProvMaster, an address service) is not
  const ext = externalOrgTokens(g);
  const extPeople = tcPeople(g).filter((x) => x.external);
  for (const i of g.kind<InterfaceData>('interface')) {
    const p0 = partnerOf(i);
    if (!p0 || p0 === hub || ['alert', 'work-item'].includes(interfaceKind(i))) continue;
    const p = p0.replace(/\s*\(\[to be confirmed\]\)\s*/i, '').replace(/\s+(?:reporting area|file contact)$/i, '');
    const exchange = EXCHANGE.includes(interfaceKind(i));
    const tok = p.split(/\s+/)[0];
    let a: Audience | undefined;
    if (ext.has(tok)) { a = add(tok, exchange ? 'data' : 'receives'); a.external = true; }
    else if (extPeople.some((x) => new RegExp(`^${p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i').test(`${x.organisation ?? ''} ${x.role}`.trim()) || new RegExp(p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i').test(x.role))) { a = add(p, exchange ? 'data' : 'receives'); a.external = true; }
    else if (!exchange || PEOPLE_WORDS.test(p)) a = add(p, exchange ? 'data' : 'receives');
    else a = find(`${p} team`) ?? out.find((x) => x.relations.has('actor') && key(x.name).startsWith(key(p)));
    if (!a) continue;
    if (exchange) a.relations.add('data');
    a.ifs.push(i); a.refs.add(i.id);
  }
  // lanes of outside organisations ("NVCA Directory Team") are external too
  for (const a of out) if (!a.external && ext.has(a.name.split(/\s+/)[0])) a.external = true;
  const leadNames = [...new Set(people(g).filter((p) => /sponsor|\bdirector\b|manager|product owner|officer|lead\b/i.test(p.role) && !find(p.role) && !ext.has(p.role.split(/\s+/)[0])).map(roleText))];
  if (leadNames.length) {
    const a = add('Leads and approvers', 'lead');
    for (const n of leadNames) if (!a.aliases.includes(n)) a.aliases.push(n);
  }
  return out;
}

/** New and changed steps a group carries out; a decision box in a flow is not a change in itself. */
export function changeSteps(a: Audience): LaneInfo['steps'] {
  return (a.lane?.steps ?? []).filter((s) => s.step.kind !== 'decision');
}

/** A requirement that asks a group to do something once (issue keys, provide a test region), not a change to its daily work. */
const OBLIGATION = /\b(?:must|shall|will)\s+(?:issue|provide|supply|approve the firewall|confirm the file contact|sign|deliver|arrange|grant)\b|\bbefore go-live\b/i;
/** A requirement about the group's own daily work in the new solution. */
const DAILY_WORK = /\bbe able to\b|\bscreen\b|\bqueue\b|\bcorrect\b|\bresubmit|\breview|\bapprov|\boverride|\bmatch|\bwork(?:s|ed)?\b|\bconfirm(?:s)? each\b|\bevery \d+ days\b|\bset up\b/i;

/** Daily-work requirements of a group (actor is the group), leaving out one-off obligations. */
export function workReqs(a: Audience): GraphNode<RequirementData>[] {
  return a.reqs.filter((r) => !OBLIGATION.test(r.data.statement) && DAILY_WORK.test(r.data.statement));
}

/**
 * Screens, queues, reports, procedures and controls a group uses in its daily work: components whose description
 * names the group (or its people, "analysts"), plus the topics its training component lists.
 */
export function workItems(g: Graph, a: Audience): { text: string; node: GraphNode; topics?: string[] }[] {
  if (a.external || a.relations.has('lead')) return [];
  const names = [a.name, ...a.aliases].filter(Boolean);
  const people = names.filter((n) => key(n).startsWith(`${key(a.name)} `)).map((n) => n.split(/\s+/).slice(-1)[0]);
  const re = new RegExp(`\\b(?:${[...names, ...people].map((n) => n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})\\b`, 'i');
  const out: { text: string; node: GraphNode; topics?: string[] }[] = [];
  const stem = (x: string) => key(x).split(' ').map((w) => w.replace(/(?:ment|ers|er|s)$/, '')).join(' ');
  const sameGroup = (sys: string) => stem(sys) === stem(a.name);
  for (const c of g.kind<ComponentData>('component')) {
    if (!c.data || c.data.changeType === 'retired' || c.data.changeType === 'reused' || isTestOnly(c)) continue;
    const d = c.data.description ?? '';
    if (c.data.type === 'training') {
      // "Training for Network Management on the data queue ..., and for integration support on failed event replay"
      const clauses = [...d.split(/(?<=\.)\s+/)[0].matchAll(/(?:\btrains|\btraining for|\band for|^for)\s+(?:the\s+)?(.+?)\s+on\s+(?:the\s+)?(.+?)(?=,?\s+and for\b|\.\s*$|$)/gi)];
      const mineClauses = clauses.filter((m) => re.test(m[1]) || names.some((n) => key(m[1]).length > 4 && key(n).includes(key(m[1]))) || (sameGroup(c.data.system) && clauses.length === 1));
      if (!mineClauses.length && !(sameGroup(c.data.system) && !clauses.length)) continue;
      const topics = mineClauses.flatMap((m) => m[2].split(/,\s*(?:and\s+)?|\s+and\s+/)).map((x) => x.replace(/^(?:the|and)\s+/i, '').replace(/\.$/, '').trim()).filter(Boolean);
      out.push({ text: c.title, node: c as GraphNode, topics });
      continue;
    }
    const uses = ['report', 'business-process', 'access'].includes(c.data.type) || /\bscreen\b|\bqueue\b|\blets\b|\bdashboard\b|\boverride\b|\bapproval\b/i.test(`${c.title} ${d}`);
    if (!uses) continue;
    // a component the group sets up once for us ("Information Security issues the SFTP keys") is not their daily work
    if (new RegExp(`^(?:${names.map((n) => n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})\\s+(?:issues|approves|provides|supplies|builds|installs)\\b`, 'i').test(d)) continue;
    if (!re.test(d) && !sameGroup(c.data.system)) continue;
    out.push({ text: `${c.title}: ${endSentence(d.split(/(?<=\.)\s+/)[0])}`, node: c as GraphNode });
  }
  return out;
}

/** How much of a group's daily work changes: new or changed steps, the screens and queues it works, its exchanges. */
function impactScore(g: Graph, a: Audience): number {
  return changeSteps(a).length + workItems(g, a).filter((w) => !w.topics).length + workReqs(a).length + a.ifs.length;
}

function impact(g: Graph, a: Audience): 'High' | 'Medium' | 'Low' {
  const n = impactScore(g, a);
  if (n >= 5) return 'High';
  if (n >= 2) return 'Medium';
  return 'Low';
}

/** Steps that go away for an audience: retired items and replaced ways of working that belong to the same group or system. */
export function stopsFor(g: Graph, a: Audience, others?: Audience[]): { text: string; node: GraphNode }[] {
  const names = [a.name, ...a.aliases].map(key).filter(Boolean);
  const mine = (s: string) => { const k = key(s); return names.some((n) => k.includes(n) || (k.length > 4 && n.includes(k))); };
  const out: { text: string; node: GraphNode }[] = [];
  for (const c of g.kind<ComponentData>('component')) {
    if (!mine(c.data?.system ?? '') && !mine(c.title)) continue;
    if (c.data?.changeType === 'retired') out.push({ text: `${legacyName(c)} stops.`, node: c as GraphNode });
    else if (replacesText(c)) out.push({ text: `No more ${replacesText(c)!.replace(/^the\s+/i, '')} (replaced by ${c.title}).`, node: c as GraphNode });
  }
  for (const r of removedSteps(g)) if (names.some((n) => key(r.who).includes(n) || n.includes(key(r.who))) && !(a.relations.has('data') && !a.lane && others?.some((o) => o !== a && o.lane && key(o.name).startsWith(`${key(r.who)} `)))) {
    // skip a step that only restates a line already listed ("Monthly manual count reconciliation in spreadsheet")
    const w = (t: string) => t.toLowerCase().split(/[^a-z0-9]+/).filter((x) => x.length > 3);
    const mine2 = w(r.text);
    const same = out.some((o) => { const ow = new Set(w(o.text)); return mine2.filter((x) => ow.has(x)).length >= Math.ceil(mine2.length * 0.6); });
    if (!same) out.push({ text: r.text, node: r.node });
  }
  return out;
}

const STOP_WORDS = new Set(['monthly', 'weekly', 'daily', 'manual', 'process', 'transfer', 'with', 'and', 'the', 'current', 'legacy', 'old']);

/**
 * The individual steps of a retired way of working, from the source documents' description of today's process
 * ("An analyst cleans the output in a spreadsheet", "NVCA staff load it into PDS by hand"), each with who does it today.
 */
export function removedSteps(g: Graph): { text: string; who: string; node: GraphNode }[] {
  const ext = externalOrgTokens(g);
  const out: { text: string; who: string; node: GraphNode }[] = [];
  for (const c of g.kind<ComponentData>('component').filter((x) => x.data?.changeType === 'retired')) {
    const words = legacyName(c).toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length >= 3 && !STOP_WORDS.has(w));
    if (!words.length) continue;
    const kw = new RegExp(`\\b(?:${words.join('|')})`, 'i');
    const ACTION = /by hand|manual(?:ly)?|spreadsheet|e-?mail|\bsen[dt]s?\b|\bload(?:s|ed)?\b|\bclean|\bkey(?:s|ed)? in|upload|download|reconcil|\bcopies|\bcopy\b/i;
    // today's process only: not requirements, not the new solution
    const hub = hubSystem(g);
    const hubRe = hub ? new RegExp(`\\b${hub.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`) : undefined;
    const hits = sourceSentences(g, ACTION, 400).filter((h) => !/\bshall\b|\bmust\b|\bwill\b|\bnew (?:feed|solution|process)\b|future/i.test(h.text) && !(hubRe && hubRe.test(h.text)));
    // keep sentences about this legacy item, and the steps that follow them in the same description
    const TABLE_ROW = /^[A-Z][\w .]*: [^;]+; [A-Z][\w ]*: /;
    const clean = hits.filter((h) => !TABLE_ROW.test(h.text) && !/^(?:this project|known weaknesses|the project)\b/i.test(h.text) && !/\bno \w+ (?:is )?sent\b/i.test(h.text));
    const current = clean.filter((h) => /current/i.test(h.where));
    const pool = current.some((h) => kw.test(h.text)) ? current : clean;
    const near = pool.filter((h) => kw.test(h.text) || /\b(?:it|the output|the file|the list)\b/i.test(h.text) && pool.some((k) => kw.test(k.text) && k.where === h.where));
    for (const h of near) {
      const text = endSentence(h.text.replace(/\s*\(next:.*$/, '').trim());
      if (out.some((o) => o.text.toLowerCase() === text.toLowerCase() || o.text.toLowerCase().includes(text.toLowerCase().replace(/\.$/, '')))) continue;
      const tok = /^(?:the\s+)?([A-Z]{2,})\b/.exec(text)?.[1];
      out.push({ text, who: tok && ext.has(tok) ? tok : c.data.system, node: c as GraphNode });
    }
  }
  return out;
}

/** Who is alerted or works the queues and failed runs: alert targets, people with on-call or support roles and support teams in the flows. */
export function onCallGroups(g: Graph): string[] {
  const out = new Set<string>();
  for (const i of g.kind<InterfaceData>('interface')) if (interfaceKind(i) === 'alert' && i.data?.target) out.add(i.data.target);
  for (const l of peopleLanes(g)) if (/support|on-?call|operations desk|service desk/i.test(l.lane)) out.add(l.lane);
  for (const p of people(g)) if (/on-?call|support lead|production operations|service desk/i.test(p.role)) out.add(roleText(p));
  return [...out];
}

export function render(b: DocBuilder, g: Graph): void {
  const comps = g.kind<ComponentData>('component');
  const ps = people(g);
  const dates = releaseDates(g);
  const pm = findPerson(ps, ...ROLE.delivery);
  const sponsor = findPerson(ps, ...ROLE.business);
  const tech = findPerson(ps, ...ROLE.technical);
  const who = (p?: ReturnType<typeof findPerson>, fallback = 'the project manager') => (p ? roleText(p) : fallback);
  const auds = audiences(g);
  // our own people check our procedures; an outside organisation's lead never does
  const extTok = externalOrgTokens(g);
  const ips = ps.filter((p) => !extTok.has(p.role.split(/\s+/)[0]));
  const training = comps.filter((c) => c.data?.type === 'training' && c.data.changeType !== 'retired');
  const procedures = comps.filter((c) => c.data?.type === 'business-process' && c.data.changeType !== 'retired');
  purpose(b, `This plan describes who is affected by ${g.project.name}, what changes for each group (including what they stop doing), how each group will be trained, how and when the change is communicated, how readiness is checked and how people are supported after go-live.`);

  // ----- audiences
  b.h('affected', 1, 'Affected groups');
  if (!auds.length) {
    b.missing('affected', 'No process flows, people named in requirements or interface partners exist yet, so the affected groups are not known.', PRODUCED_BY.flow);
    return;
  }
  const relText: Record<Relation, string> = { process: 'Works in the new process', data: 'Sends or receives data', receives: 'Receives reports or notices', actor: 'Named in the requirements', lead: 'Approves, sponsors or leads a team' };
  b.table('affected', ['Group', 'How they are affected', 'Impact'], auds.map((a) => ({
    cells: [a.name === 'Leads and approvers' ? `Leads and approvers: ${a.aliases.join('; ')}` : a.name, [...a.relations].map((r) => relText[r]).join('; '), a.relations.has('lead') ? 'Low' : impact(g, a)],
    refs: [...a.refs],
  })));

  // ----- what changes for each group
  b.h('changes', 1, 'What changes for each group');
  for (const a of auds.filter((x) => !x.relations.has('lead'))) {
    const items: { text: string; refs?: string[]; nodes?: GraphNode[] }[] = [];
    for (const s of changeSteps(a)) items.push({ text: `${s.step.change === 'new' ? 'New' : 'Changed'} step (${s.flow.title.replace(/\s*\(future state\)\s*$/i, '')}): ${endSentence(s.step.label)}`, nodes: [s.flow as GraphNode] });
    for (const i of a.ifs) {
      const d = i.data;
      const verb = d.direction === 'inbound' ? 'Sends' : 'Receives';
      items.push({ text: `${verb} ${i.title}: ${known(d.format, 'format to be confirmed')}; ${known(d.protocol, 'method to be confirmed')}; ${known(d.frequency, 'timing to be confirmed')}.`.replace(/\.\./g, '.'), nodes: [i as GraphNode] });
    }
    for (const w of workItems(g, a).filter((x) => !x.topics)) items.push({ text: `Works with ${w.text}`, nodes: [w.node] });
    for (const r of a.reqs.slice(0, 6)) items.push({ text: `${r.data.priority === 'must' ? 'Must' : r.data.priority === 'should' ? 'Should' : 'May'}: ${endSentence(r.data.statement)}`, nodes: [r as GraphNode] });
    if (a.reqs.length > 6) items.push({ text: `${plural(a.reqs.length - 6, 'further requirement')} name this group: ${a.reqs.slice(6).map((r) => r.id).join(', ')}.`, refs: a.reqs.slice(6).map((r) => r.id) });
    const stops = stopsFor(g, a, auds);
    if (!items.length && !stops.length) continue;
    b.h(`group:${a.name}`, 2, a.name);
    if (items.length) b.list(`group:${a.name}`, items);
    if (stops.length) {
      b.p(`stops:${a.name}`, 'What stops:');
      b.list(`stops-list:${a.name}`, stops.map((s) => ({ text: s.text, nodes: [s.node] })));
    }
  }
  const quiet = auds.filter((a) => !a.relations.has('lead') && !changeSteps(a).length && !a.ifs.length && !a.reqs.length);
  if (quiet.length) b.p('changes-quiet', `No change to the steps of ${listText(quiet.map((a) => a.name))}; they appear in the flows but do nothing differently.`);

  // ----- what users will notice
  b.h('notice', 1, 'What users will notice');
  const visible = comps.filter((c) => c.data?.changeType !== 'retired' && c.data?.changeType !== 'reused' && !isTestOnly(c) && (['report', 'business-process'].includes(c.data?.type) || /screen|dashboard|work queue|notice|report|\blist\b|alert/i.test(c.title)));
  const notice = [
    ...visible.map((c) => ({ text: `${c.title}: ${endSentence((c.data.description ?? '').split(/(?<=\.)\s+/)[0])}`, nodes: [c as GraphNode] })),
    ...g.kind<InterfaceData>('interface').filter((i) => interfaceKind(i) === 'notice').map((i) => ({ text: `${i.data.target} receives a new message: ${i.title} (${endSentence(known(i.data.frequency, 'timing to be confirmed')).replace(/\.$/, '')}).`, nodes: [i as GraphNode] })),
  ];
  if (notice.length) b.list('notice', notice);
  else b.p('notice-none', 'Nothing changes on screen or in what people receive; the change is inside the systems.');

  // ----- curriculum
  b.h('training', 1, 'Training curriculum');
  const uatScripts = g.kind<TestData>('test').filter((t) => t.data?.uat);
  const rows: { cells: string[]; refs: string[]; assumption?: boolean }[] = [];
  const beforeUat = dates.uatStart ? `Before user acceptance testing starts (by ${longDate(addWorkingDays(dates.uatStart, -1))})` : 'Before user acceptance testing starts';
  const beforeSit = dates.sitStart ? `Before system integration testing starts (by ${longDate(addWorkingDays(dates.sitStart, -1))})` : 'Before system integration testing starts';
  const twoWeeks = dates.goLive ? `Two weeks before go-live (by ${longDate(addWorkingDays(dates.goLive, -10))})` : 'Two weeks before go-live';
  for (const a of auds) {
    if (a.relations.has('lead')) {
      rows.push({ cells: ['Leads and approvers', 'What changes, the go-live date, the go/no-go decision and the rollback criteria', 'Briefing', 'About 30 minutes (estimate)', 'Release Notes; Cutover and Rollback Plan', twoWeeks], refs: [] });
      continue;
    }
    const steps = changeSteps(a);
    const work = workItems(g, a);
    const wreqs = workReqs(a);
    if (steps.length || work.length || wreqs.length) {
      const byFlow = new Map<string, typeof steps>();
      for (const s of steps) (byFlow.get(s.flow.id) ?? byFlow.set(s.flow.id, []).get(s.flow.id)!).push(s);
      const reqIds = new Set(a.reqs.map((r) => r.id));
      const scripts = uatScripts.filter((t) => g.out(t.id, 'verifies').some((r) => reqIds.has(r.id)));
      const trainingComps = work.filter((w) => w.topics);
      const tools = work.filter((w) => !w.topics);
      const mats = [
        ...[...byFlow.keys()].map((id) => `${id} future-state flow`),
        ...tools.filter((w) => (w.node.data as ComponentData).type === 'business-process').map((w) => `${w.node.id} ${w.node.title}`),
        ...trainingComps.map((w) => `${w.node.id} ${w.node.title}`),
        ...(scripts.length ? [`UAT scripts ${scripts.slice(0, 3).map((t) => t.id).join(', ')}${scripts.length > 3 ? ` and ${scripts.length - 3} more` : ''}`] : []),
      ];
      // one line per topic: new steps by flow, each screen, queue, report or procedure they work, each training topic
      // the training component names, and each daily-work requirement that none of those already covers
      const topics: string[] = [
        ...[...byFlow.values()].map((ss) => `${ss[0].flow.title.replace(/\s*\(future state\)\s*$/i, '')}: ${ss.map((s) => s.step.label.replace(/[.?]$/, '')).join('; ')}`),
        ...tools.map((w) => w.node.title),
      ];
      const covered = (t: string) => topics.some((x) => { const xs = new Set(key(x).split(' ').filter((y) => y.length > 3)); const ts = key(t).split(' ').filter((y) => y.length > 3); return ts.length > 0 && ts.filter((y) => xs.has(y.replace(/s$/, '')) || xs.has(y) || xs.has(`${y}s`)).length >= Math.ceil(ts.length * 0.6); });
      for (const w of trainingComps) for (const t of w.topics ?? []) if (!covered(t)) topics.push(t[0].toUpperCase() + t.slice(1));
      for (const r of wreqs) if (!covered(r.data.statement)) topics.push(endSentence(r.data.statement).replace(/\.$/, ''));
      const n = topics.length;
      const hours = Math.min(14, Math.max(1, Math.ceil(n * 0.75)));
      const duration = hours > 7 ? 'Two days (estimate)' : hours >= 6 ? 'One day (estimate)' : `About ${plural(hours, 'hour')} (estimate)`;
      rows.push({
        cells: [a.name, topics.map((t) => endSentence(t).replace(/\.$/, '')).join('. ') + '.',
          a.external ? 'Briefing call with their team lead' : n >= 3 ? 'Hands-on workshop in the test environment, with practice cases' : 'Walkthrough with worked examples', duration, mats.join('; ') || 'Release Notes', beforeUat],
        refs: [...byFlow.keys(), ...work.map((w) => w.node.id), ...wreqs.map((r) => r.id)],
      });
    }
    if (exchanges(a).length) {
      rows.push({ cells: [a.name, `Changes to ${listText(exchanges(a).map((i) => i.title))}: format, timing, error handling and contacts`, 'Technical briefing, then a connection test', 'About 1 hour, plus testing (estimate)', 'Interface Control Document; Data Dictionary; test files', beforeSit], refs: exchanges(a).map((i) => i.id) });
    }
    if (!steps.length && !work.length && !wreqs.length && !exchanges(a).length && a.ifs.length) {
      rows.push({ cells: [a.name, `What ${listText(a.ifs.map((i) => i.title))} tells them and what to do when it arrives`, 'Short written note', 'About 15 minutes to read (estimate)', 'Release Notes', twoWeeks], refs: a.ifs.map((i) => i.id) });
    }
    // a one-off obligation on another team ("issue SFTP keys") is a readiness item, not training
  }
  // the people who run the service day to day: on-call, first line and production operations
  const ops = onCallGroups(g);
  if (ops.length) rows.push({ cells: [`On-call and production operations: ${listText(ops)}`, 'The Operations Runbook: what runs and when, normal run checks, start, stop, restart and re-run, alerts and what to do, work queues, known errors, escalation contacts', 'Hands-on walkthrough of the runbook in the test environment, including one simulated failure and restart', 'Half a day (estimate)', 'Operations Runbook; Cutover and Rollback Plan', dates.goLive ? `Before the go/no-go meeting (by ${longDate(addWorkingDays(dates.goLive, -2))})` : 'Before the go/no-go meeting'], refs: [] });
  b.table('training', ['Audience', 'Topic', 'Format', 'Duration', 'Materials', 'When'], rows);
  const trainer = training.length ? (findPerson(ips, /training/i) ?? ownerOfSystem(ips, training[0].data.system) ?? findPerson(ips, /operations manager|network management lead|\bdirector\b/i)) : findPerson(ips, /operations manager|network management lead|\bdirector\b/i);
  b.callout('training-tbc', 'question', `Formats and durations are proposed from the number of new steps, screens, queues and procedures for each group (about 45 minutes a topic)${training.length ? ` and from ${listText(training.map((c) => `${c.id} ${c.title}`))}` : '; the design has no training component'}. To be confirmed by ${who(trainer ?? sponsor, 'the business owner')}.`, training.map((c) => c.id));

  // ----- communications
  b.h('communication', 1, 'Communications plan');
  const userGroups = auds.filter((a) => !a.external && (changeSteps(a).length || a.reqs.length)).map((a) => a.name);
  const partners = auds.filter((a) => exchanges(a).length).map((a) => a.name);
  const all = 'All affected groups';
  const at = (iso: string | undefined, n: number) => (iso ? longDate(addWorkingDays(iso, n)) : 'Date set once the release plan exists');
  const retiredComps = comps.filter((c) => c.data?.changeType === 'retired');
  const comms: { cells: string[]; refs?: string[] }[] = [
    { cells: [`Start of system integration testing: ${at(dates.sitStart, 0)}`, 'What is changing, why, and the planned go-live date', all, 'E-mail and team meetings', who(sponsor, 'Project sponsor')] },
    ...(partners.length ? [{ cells: [`Start of system integration testing: ${at(dates.sitStart, 0)}`, 'Interface changes, test dates, test files and contacts', listText(partners), 'E-mail and a joint call', who(tech, 'Technical lead')] }] : []),
    ...(userGroups.length ? [{ cells: [`One week before user acceptance testing: ${at(dates.uatStart, -5)}`, 'Training invitations and the user acceptance testing schedule', listText(userGroups), 'E-mail and calendar invitations', who(pm)] }] : []),
    { cells: [`Ten working days before go-live: ${at(dates.goLive, -10)}`, 'Go-live details: the date, what stops, what starts and who to call', all, 'E-mail and team meetings', who(pm)] },
    { cells: [`Go/no-go meeting: ${at(dates.goLive, -1)}`, 'The go/no-go decision and any change to the date', all, 'E-mail', who(sponsor, 'Project sponsor')] },
    { cells: [`Go-live: ${at(dates.goLive, 0)}`, 'The new process is live; support contacts for hypercare', all, 'E-mail', who(pm)] },
    { cells: [`Each working day of hypercare${dates.hypercareStart ? `: ${longDate(dates.hypercareStart)} to ${longDate(dates.hypercareEnd)}` : ''}`, 'Daily status: issues raised, fixed and open', 'Leads and the first-line support team', 'Short daily call and e-mail', who(pm)] },
    ...(retiredComps.length ? [{ cells: [`End of hypercare: ${dates.hypercareEnd ? longDate(dates.hypercareEnd) : 'date to be set'}`, `What stops for good: ${listText(retiredComps.map((c) => legacyName(c)))}`, all, 'E-mail', who(sponsor, 'Project sponsor')], refs: retiredComps.map((c) => c.id) }] : []),
  ];
  b.table('communication', ['When', 'Message', 'Audience', 'Channel', 'From'], comms);
  b.p('communication-note', 'Dates follow the release plan and move with it. Channels are proposed; confirm them with each group lead.');

  // ----- readiness
  b.h('readiness', 1, 'Readiness checks');
  const ready: { cells: string[]; refs?: string[]; assumption?: boolean }[] = [];
  // the lead of the team that runs the procedure, never someone from another team
  const procOwner = (c: GraphNode<ComponentData>) => {
    const p = ownerOfSystem(ips, c.data.system);
    if (p) return roleText(p);
    const shared = (x: string, y: string) => { const u = key(x).split(' '), v = key(y).split(' '); let n = 0; while (n < u.length && n < v.length && u[n] === v[n]) n++; return n; };
    const team = auds.filter((a) => !a.external && a.lane && shared(a.name, c.data.system) >= 2).sort((x, y) => shared(y.name, c.data.system) - shared(x.name, c.data.system) || y.name.length - x.name.length)[0];
    return team ? `${team.name} team lead` : who(pm);
  };
  for (const a of auds.filter((x) => changeSteps(x).length)) {
    if (a.external) ready.push({ cells: [a.name, 'Has been briefed on its new steps and confirms it is ready for the go-live date', 'Confirmation in writing', who(pm)] });
    else ready.push({ cells: [a.name, 'Everyone who does the new steps has attended training', 'Attendance against the team list: 100% before go-live', who(ownerOfSystem(ips, a.name) ?? findPerson(ips, new RegExp(`^${a.name.split(/\s+/)[0]}`, 'i')), `${a.name} team lead`)] });
  }
  if (ops.length) ready.push({ cells: ['On-call and production operations', 'Everyone on the on-call rota has walked through the Operations Runbook and has access to the alerts and queues', 'Rota checked against the attendance list', who(findPerson(ips, /support lead|operations manager/i) ?? tech ?? pm)] });
  for (const c of procedures) ready.push({ cells: [c.title, 'Procedure published and walked through with the team', 'Team lead confirms', procOwner(c)], refs: [c.id] });
  for (const c of comps.filter((x) => x.data?.type === 'access' && x.data.changeType !== 'retired' && /role|user|access/i.test(x.title))) ready.push({ cells: [c.title, 'Every named user has the access they need on day one, and no one else', 'Access list checked against the team list', who(findPerson(ps, ...ROLE.security) ?? pm)], refs: [c.id] });
  for (const a of auds.filter((x) => exchanges(x).length)) ready.push({ cells: [a.name, 'Has sent or received a test exchange in the new form and confirmed the go-live date', 'Confirmation in writing', who(tech, 'Technical lead')], refs: exchanges(a).map((i) => i.id) });
  ready.push({ cells: ['User acceptance testing', 'Business users have run their scripts and signed off', `Sign-off${dates.uatEnd ? ` by ${longDate(dates.uatEnd)}` : ''}`, who(sponsor, 'Project sponsor')] });
  b.table('readiness', ['Group or item', 'Ready when', 'Measured by', 'Checked by'], ready);

  // ----- support
  b.h('support', 1, 'Support after go-live');
  if (dates.hypercareStart) b.p('support', `Hypercare runs from ${longDate(dates.hypercareStart)} to ${longDate(dates.hypercareEnd)}. During hypercare the delivery team meets the affected groups every working day to triage issues; after it, support passes to the operations team named in the Operations Runbook.`);
  else b.missing('support', 'Hypercare dates are set once the release plan exists.', PRODUCED_BY.plan);
  const support = [
    ...(pm ? [{ text: `Questions about the change and training: ${roleText(pm)}.` }] : []),
    ...(tech ? [{ text: `Technical problems and failed runs: ${roleText(tech)}.` }] : []),
    ...(sponsor ? [{ text: `Decisions and escalations: ${roleText(sponsor)}.` }] : []),
  ];
  if (support.length) b.list('support-contacts', support);
  b.callout('support-tbc', 'question', `How people report an issue during hypercare (service desk queue, mailbox or phone line) is not in the source documents. To be confirmed by ${who(pm)}.`);

  const names = auds.filter((a) => !a.relations.has('lead')).flatMap((a) => [a.name, ...a.aliases]).map(key);
  const qs = g.kind<QuestionData>('question').filter((q) => questionState(q) !== 'answered' && names.some((n) => n && key(q.data?.addressedTo ?? '').includes(n)));
  if (qs.length) {
    b.h('questions', 1, 'Open questions that affect the training content');
    b.questions('questions', qs.map((q) => ({ ...q, data: { ...q.data, answer: undefined } })) as GraphNode<QuestionData>[]);
  }
}
