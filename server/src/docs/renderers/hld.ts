// High-level design: context (diagram and narrative), systems and their roles, capabilities, interfaces, components
// by layer, deployment and runtime, security architecture, key design decisions, quality targets, the main flow
// and the key risks. Everything is derived from the project data; gaps are shown as items to confirm.
import type {
  GraphNode, RequirementData, CapabilityData, InterfaceData, ComponentData, FlowData, FlowStep, RiskData, BacklogData, QuestionData,
} from '../../../../shared/types.ts';
import type { Graph } from '../graph.ts';
import { byNodeId } from '../graph.ts';
import type { DocBuilder } from '../builder.ts';
import { MAX_DIAGRAM_NODES, shortLabel } from './dependency-map.ts';
import { cap, listText, plural, sentence } from '../builder.ts';
import { PRODUCED_BY, purpose, interfaceTable, riskTable, label, mermaidId, mermaidText, moscow, openQuestions } from './common.ts';
import { readerText } from './plan-facts.ts';
import { flowPictures, stagingNote, FLOW_READING } from './flow-diagrams.ts';
import { laneKindOf } from './parties.ts';
import { addContextDiagram, contextModel, componentView, contextRows, contextPartyOf, type ContextRow } from './context-diagram.ts';
import {
  componentModel, systemRoles, roleFor, rowSource, someIds, isGenericActor, lowerFirst, type ComponentModel, type SystemRole,
} from './component-inventory.ts';

// ---------------------------------------------------------------- text helpers

/** Fold whitespace. Body text is never shortened; `_max` is ignored and kept only for callers. */
export function clip(s: string, _max?: number): string {
  return (s ?? '').replace(/\s+/g, ' ').trim();
}

/** The first sentence of a description. */
export function firstSentence(s: string): string {
  const t = (s ?? '').replace(/\s+/g, ' ').trim();
  const m = /^(.+?[.!?])(?:\s+[A-Z(]|$)/.exec(t);
  return m ? m[1] : t;
}

function sentences(s: string): string[] {
  return (s ?? '').replace(/\s+/g, ' ').trim().split(/(?<=[.!?])\s+(?=[A-Z(])/).filter(Boolean);
}

// ---------------------------------------------------------------- measurable targets

const TARGETS: RegExp[] = [
  /\b\d+(?:\.\d+)?\s?%/g,
  /\b(?:within|under|less than|no more than|at least|up to|over|after|for|every)\s+(?:\d[\d,.]*|one|two|three|four|five|six|seven|eight|ten|twelve|thirty|sixty|ninety)\s+(?:business |calendar |working )?(?:seconds?|minutes?|hours?|days?|weeks?|months?|years?)\b/gi,
  /\b\d[\d,.]*[- ](?:year|month|day|hour|minute|second)s?\b/gi,
  /\b\d{1,2}:\d{2}(?:\s*(?:to|and|-)\s*\d{1,2}:\d{2})?(?:\s*(?:ET|Eastern Time|UTC|GMT))?/g,
  /\b\d[\d,.]*\s*(?:KB|MB|GB|TB)\b/g,
  /\b\d{1,3}(?:,\d{3})+\s+[a-z]+(?:\s+(?:records?|events?|rows?|files?|members?|transactions?))?/gi,
  /\b(?:up to\s+)?\d[\d,]*\s+(?:records?|events?|transactions?|files?|requests?)\s+(?:an?|per)\s+(?:second|minute|hour|day)\b/gi,
  /\b(?:AES-\d+|TLS\s?1\.\d|mutual TLS|SFTP|OAuth[\w\s]*credentials)\b/g,
  /\b(?:zero|no)\s+(?:high|critical|truncated|duplicated|duplicate|lost|missed)\b[\w\s]{0,30}?(?=[,.;]|$|\s(?:are|is|before|after)\b)/gi,
];

/** Words that make a requirement impossible to test as written. */
const VAGUE = /\b(?:easy|easily|user-friendly|timely|appropriate(?:ly)?|where possible|as soon as possible|fast|quick(?:ly)?|adequate|sufficient|robust|minimal|accurate|intuitive|efficient(?:ly)?)\b/i;

/** Measurable targets stated in a requirement: percentages, durations, clock times, sizes, volumes, named standards. */
export function targetsIn(text: string): string[] {
  const found: { at: number; v: string }[] = [];
  for (const re of TARGETS) for (const m of (text ?? '').matchAll(re)) found.push({ at: m.index ?? 0, v: m[0].trim() });
  found.sort((a, b) => a.at - b.at || b.v.length - a.v.length);
  const out: { at: number; v: string }[] = [];
  for (const f of found) if (!out.some((o) => f.at >= o.at && f.at < o.at + o.v.length)) out.push(f);
  return [...new Set(out.map((o) => o.v))];
}

const NFR_CATEGORIES: [string, RegExp][] = [
  ['Availability', /availab|uptime|recover|failover|resilien|outage/i],
  ['Security', /encrypt|secur|access|role|authori|authenti|audit|tls|oauth|certificate|privacy|pii|residen/i],
  ['Retention', /retain|retention|destroy|destruction|purge|archiv/i],
  ['Performance and volume', /within|minute|second|hour|throughput|volume|records|events|performance|latency|response|median|time from/i],
  ['Usability', /easy|user-friendly|usab|intuitive/i],
  ['Accuracy and quality', /accura|quality|zero|complete|100%|detect/i],
];

function nfrCategory(text: string): string {
  return NFR_CATEGORIES.find(([, re]) => re.test(text))?.[0] ?? 'Other';
}

// ---------------------------------------------------------------- security areas

const SECURITY_AREAS: { area: string; test: RegExp; comp: RegExp }[] = [
  { area: 'Transport security', test: /in transit|transport|\btls\b|mutual tls|sftp|ssh|https|certificate|pgp|vpn|firewall|key-based/i, comp: /certificate|tls|sftp|firewall|key/i },
  { area: 'Access control', test: /\baccess\b|\brole\b|authori[sz]|authenticat|permission|privilege|credential|oauth|login|password/i, comp: /access|role|credential|oauth|permission/i },
  { area: 'Data protection', test: /(?<!in transit.*)(?:encrypt(?!.*in transit)|at rest|mask|\bpii\b|\bphi\b|personal data|residen|privacy|data centre|data center|tenancy|retain|retention|destroy|destruction|purge)/i, comp: /encrypt|mask|residen|retention|destruction|privacy/i },
  { area: 'Audit and monitoring', test: /\baudit|\blog(?:s|ged|ging)?\b|trail|record every|security review|monitor/i, comp: /audit|log|monitor/i },
];

// ---------------------------------------------------------------- schedules and environments

const SCHEDULE = /\b(?:every \d+\s*(?:seconds?|minutes?|hours?)|every (?:night|day|hour|minute)|nightly|each night|daily|weekly|monthly|quarterly|annually|hourly|real[- ]time|on demand|business days?|\d{1,2}:\d{2}|quarter end|end-of-day|scheduled?|schedule|poll(?:s|ed|ing)?)\b/i;
const ENVIRONMENT = /\b(?:production|test region|test environment|test and production|staging|pre-?production|uat environment|development environment|disaster recovery|dr site|cloud tenancy|data centre|data center|runtime environment|hosting)\b/gi;

function scheduleLines(text: string): string[] {
  return sentences(text).filter((s) => SCHEDULE.test(s));
}

// ---------------------------------------------------------------- renderer

const LAYERS: { title: string; types: string[] }[] = [
  { title: 'Platform and infrastructure', types: ['infrastructure'] },
  { title: 'Interfaces and access', types: ['interface', 'access'] },
  { title: 'Processing logic', types: ['code', 'stored-procedure'] },
  { title: 'Data and configuration', types: ['data', 'configuration'] },
  { title: 'Reporting', types: ['report'] },
  { title: 'Working practices and training', types: ['business-process', 'training'] },
];

export function render(b: DocBuilder, g: Graph): void {
  const reqs = g.kind<RequirementData>('requirement');
  const caps = g.kind<CapabilityData>('capability');
  const ifs = g.kind<InterfaceData>('interface');
  const comps = g.kind<ComponentData>('component');
  const flows = g.kind<FlowData>('flow');
  const risks = g.kind<RiskData>('risk');

  purpose(b, `This high-level design describes the shape of the ${g.project.name} solution for architects and delivery leads: its context and the parties it exchanges data with, the capabilities delivered, the components and where they run, the security architecture, the key design decisions and the quality targets, the main process flow and the key risks.`);

  const m = componentModel(g);
  const roles = systemRoles(g, m);
  const architect = roleFor(g, [/architect/i, /technical lead|tech lead|integration lead/i], 'Solution Architect');

  // ---- context
  b.h('context', 1, 'Solution Context');
  if (roles.length) {
    contextNarrative(b, g, m, roles);
    addContextDiagram(b, g, 'context'); // the same picture as the technical specification and the interface control document
    b.h('systems', 2, 'Systems and Parties');
    const rows = systemsTable(g, roles);
    b.table('systems', ['System or party', 'Kind', 'Role in this project', 'Components', 'Interfaces'], rows.rows.map((r) => ({
      cells: [r.name, r.kind, r.role, r.components.length ? `${r.components.length}: ${someIds(r.components, 8)}` : 'None', someIds(r.interfaces, 8)],
      refs: [...r.components, ...r.interfaces].map((n) => n.id),
      assumption: [...r.components, ...r.interfaces].length > 0 && [...r.components, ...r.interfaces].every((n) => n.assumption) ? true : undefined,
    })));
    if (rows.unplaced.length) b.p('systems-unplaced', `${listText(rows.unplaced.map((c) => c.id))} ${rows.unplaced.length === 1 ? 'names' : 'name'} no system yet, so ${rows.unplaced.length === 1 ? 'it is' : 'they are'} in neither the context diagram nor this table.`, { refs: rows.unplaced.map((c) => c.id) });
    componentViewSection(b, g);
  } else b.missing('systems', 'No systems have been identified yet.', PRODUCED_BY.component);

  // ---- capabilities, rolled up
  b.h('capabilities', 1, 'Capabilities');
  if (caps.length) {
    const direct = (c: GraphNode<CapabilityData>) => reqs.filter((r) => g.out(r.id, 'derives').some((x) => x.id === c.id) || (!!c.data?.number && r.data?.capabilityRef === c.data.number));
    const descendants = (c: GraphNode<CapabilityData>, seen = new Set<string>()): GraphNode<CapabilityData>[] => {
      const kids = g.out<CapabilityData>(c.id, 'parent').filter((k) => k.kind === 'capability' && !seen.has(k.id));
      kids.forEach((k) => seen.add(k.id));
      return [...kids, ...kids.flatMap((k) => descendants(k, seen))];
    };
    const anyParent = caps.some((c) => descendants(c).length);
    b.table('capabilities', ['Capability', 'Description', 'Requirements', 'Must-haves', 'Stories'], caps.map((c) => {
      const kids = descendants(c);
      const rs = [...new Map([c, ...kids].flatMap(direct).map((r) => [r.id, r] as const)).values()];
      const st = new Set(rs.flatMap((r) => g.out<BacklogData>(r.id, 'derives').filter((n) => n.kind === 'backlog' && n.data?.level === 3)).map((n) => n.id));
      return {
        cells: [label(c), c.data?.description, rs.length, rs.filter((r) => r.data?.priority === 'must').length, st.size],
        ...rowSource(c, kids.length ? kids : rs),
      };
    }));
    if (anyParent) b.p('capabilities-rollup', 'A parent capability counts the requirements and stories of all its sub-capabilities as well as its own.');
  } else b.missing('capabilities', 'No capabilities have been identified yet.', PRODUCED_BY.capability);

  // ---- interfaces
  b.h('interfaces', 1, 'Interfaces');
  if (ifs.length) {
    b.p('interfaces-summary', `The solution has ${plural(ifs.filter((i) => i.data?.direction === 'inbound').length, 'inbound interface')} and ${plural(ifs.filter((i) => i.data?.direction === 'outbound').length, 'outbound interface')}. The Interface Control Document gives the detail of each.`, { nodes: ifs });
    interfaceTable(b, 'interfaces', ifs);
  } else b.missing('interfaces', 'No interfaces have been identified yet.', PRODUCED_BY.interface);

  // ---- components by layer
  b.h('components', 1, 'Component Overview');
  if (comps.length) {
    const counts = new Map<string, number>();
    for (const c of comps) counts.set(c.data?.changeType ?? 'new', (counts.get(c.data?.changeType ?? 'new') ?? 0) + 1);
    b.p('components-summary', `The design has ${plural(comps.length, 'component')}: ${listText([...counts.entries()].map(([k, n]) => `${n} ${k}`))}. They are grouped below by layer, one line each; the Low-Level Design describes each component in full.`, { nodes: comps });
    const known = new Set(LAYERS.flatMap((l) => l.types));
    for (const layer of [...LAYERS, { title: 'Other components', types: [...new Set(comps.map((c) => c.data?.type ?? ''))].filter((t) => !known.has(t)) }]) {
      const cs = comps.filter((c) => layer.types.includes(c.data?.type ?? ''));
      if (!cs.length) continue;
      b.h(`layer:${layer.title}`, 2, layer.title);
      b.list(`layer:${layer.title}`, cs.map((c) => {
        const info = m.infos.get(c.id)!;
        return { text: `${c.id} ${c.title} (${c.data?.changeType ?? 'new'}, ${c.data?.system || 'unassigned system'}): ${clip(firstSentence(c.data?.description ?? ''), 130)}`, refs: info.reqs.map((r) => r.id), assumption: c.assumption || undefined };
      }));
    }
  } else b.missing('components', 'No components have been identified yet.', PRODUCED_BY.component);

  // ---- deployment and runtime
  b.h('deployment', 1, 'Deployment and Runtime View');
  const placed = roles.filter((r) => r.components.some((c) => c.data?.changeType !== 'retired'));
  if (placed.length) {
    b.p('deployment-intro', 'Where each component runs, the schedules and timings it keeps and the environments the data mentions.', { nodes: comps });
    const envAll = new Set<string>();
    b.table('deployment', ['Runs in', 'Components', 'Hosted on', 'Schedules and timing', 'Environments'], placed.map((r) => {
      const live = r.components.filter((c) => c.data?.changeType !== 'retired');
      const types = new Map<string, number>();
      for (const c of live) types.set((c.data?.type ?? 'other').replace(/-/g, ' '), (types.get((c.data?.type ?? 'other').replace(/-/g, ' ')) ?? 0) + 1);
      const infra = live.filter((c) => c.data?.type === 'infrastructure');
      const hostWords = infra.filter((c) => /host|platform|runtime|server|scheduler|cluster|tenancy|environment/i.test(c.title));
      const hosts = hostWords.length ? hostWords : infra;
      const sched = [
        ...live.flatMap((c) => scheduleLines(c.data?.description ?? '').map((s) => `${c.id}: ${clip(s, 110)}`)),
        ...r.interfaces.filter((i) => i.data?.source === r.system && i.data?.frequency).map((i) => `${i.id}: ${clip(i.data.frequency, 90)}`),
      ];
      const envText = [...live.map((c) => `${c.title}. ${c.data?.description ?? ''}`), ...live.flatMap((c) => m.infos.get(c.id)!.reqs.map((q) => q.data?.statement ?? ''))].join(' ');
      const envs = [...new Set([...envText.matchAll(ENVIRONMENT)].map((x) => x[0].toLowerCase()))];
      envs.forEach((e) => envAll.add(e));
      return {
        cells: [r.system, `${live.length} (${listText([...types.entries()].map(([t, n]) => `${n} ${t}`))})`, hosts.map((h) => `${h.id} ${h.title}`).join('; ') || (r.solution ? `To be confirmed by ${architect}` : /^Business area/.test(r.role) ? 'Not applicable: working practice' : 'Its own platform, not changed by this project'),
          sched.join('\n') || 'None stated', envs.map(cap).join(', ') || 'None stated'],
        refs: live.map((c) => c.id),
      };
    }));
    const sol = placed.find((r) => r.solution);
    const gaps: string[] = [];
    if (sol && !sol.components.some((c) => c.data?.type === 'infrastructure')) gaps.push(`the hosting platform ${sol.system} runs on`);
    if (!envAll.size) gaps.push('the environments (for example development, test, production and any disaster recovery site)');
    else if (![...envAll].some((e) => /production/.test(e))) gaps.push('the production environment');
    const tbcSched = comps.filter((c) => scheduleLines(c.data?.description ?? '').some((s) => /to be confirmed/i.test(s)));
    if (tbcSched.length) gaps.push(`the schedule details still open in ${tbcSched.map((c) => c.id).join(', ')}`);
    if (!comps.some((c) => SCHEDULE.test(c.data?.description ?? ''))) gaps.push('when each component runs (schedules, polling intervals and batch windows)');
    if (gaps.length) b.callout('deployment-gaps', 'question', `To be confirmed by ${architect}: ${listText(gaps)}.`, tbcSched.map((c) => c.id));
  } else b.missing('deployment', 'No components have been identified yet, so the runtime view cannot be drawn.', PRODUCED_BY.component);

  // ---- security architecture
  b.h('security', 1, 'Security Architecture');
  const secRole = roleFor(g, [/security/i, /compliance|privacy/i], 'Information Security');
  if (reqs.length || ifs.length) {
    b.p('security-intro', 'How the solution protects data, built from the security requirements, the components that deliver them and the security stated for each interface.', { nodes: reqs.filter((r) => SECURITY_AREAS.some((a) => a.test.test(r.data?.statement ?? ''))) });
    const missing: string[] = [];
    b.table('security', ['Area', 'How it is met', 'Requirements', 'Components'], SECURITY_AREAS.map((a) => {
      const rs = reqs.filter((r) => r.data?.type !== 'assumption' && !SCOPE_ONLY.test(r.data?.statement ?? '') && a.test.test(r.data?.statement ?? '') && (r.data?.type === 'non-functional' || r.data?.type === 'constraint' || /secur|encrypt|access|audit|role|tls|oauth/i.test(r.data?.statement ?? '')));
      const cs = comps.filter((c) => c.data?.changeType !== 'retired' && (m.infos.get(c.id)!.reqs.some((r) => rs.includes(r)) && (c.data?.type === 'access' || a.comp.test(c.title))));
      const ifSec = a.area === 'Transport security' ? ifs.filter((i) => i.data?.security && !/to be confirmed/i.test(i.data.security)).map((i) => `${i.id}: ${clip(i.data.security, 80)}`) : [];
      const how = [...rs.map((r) => `${r.id}: ${clip(r.data?.statement ?? r.title)}`), ...ifSec];
      if (!how.length) missing.push(a.area.toLowerCase());
      return {
        cells: [a.area, how.join('\n') || `Not stated. To be confirmed by ${secRole}`, someIds(rs, 6), someIds(cs, 6)],
        refs: [...rs, ...cs].map((n) => n.id),
      };
    }));
    const openSec = ifs.filter((i) => !i.data?.security || /to be confirmed/i.test(i.data.security));
    if (missing.length || openSec.length) {
      b.callout('security-gaps', 'question', `To be confirmed by ${secRole}: ${listText([
        ...(missing.length ? [`the ${listText(missing)} controls, which no requirement states`] : []),
        ...(openSec.length ? [`the security of ${openSec.map((i) => `${i.id} ${i.title}`).join(', ')}`] : []),
      ])}.`, openSec.map((i) => i.id));
    }
  } else b.missing('security', 'No requirements or interfaces have been identified yet.', PRODUCED_BY.requirement);

  // ---- design decisions
  b.h('decisions', 1, 'Key Design Decisions');
  const decisions = designDecisions(g, m);
  if (decisions.length) {
    b.p('decisions-intro', 'The decisions that shape the design, each with the requirement or risk that drove it.');
    b.table('decisions', ['Decision', 'Driven by', 'Components affected'], decisions.map((d) => ({
      cells: [d.text, d.drivers.map((x) => x.kind === 'requirement' && d.text === sentence((x.data as RequirementData)?.statement ?? x.title)
        ? `${x.id} (${((x.data as RequirementData)?.type ?? 'requirement').replace(/-/g, ' ')})`
        : `${x.id} ${clip(x.kind === 'requirement' ? ((x.data as RequirementData)?.statement ?? x.title) : x.title, 70)}`).join('\n'), someIds(d.comps, 6)],
      refs: [...d.drivers, ...d.comps].map((n) => n.id),
      assumption: d.drivers.every((x) => x.assumption) || undefined,
    })));
  } else b.p('decisions-none', 'No design decisions can be derived yet: there are no constraints, reused or retired components or high-impact risks.');
  const designIds = new Set([...m.infos.values()].flatMap((i) => i.reqs.map((r) => r.id)));
  for (const i of ifs) for (const r of g.in(i.id, 'derives')) designIds.add(r.id);
  const openDesign = openQuestions(g, (q) => g.in(q.id, 'raises').some((r) => designIds.has(r.id)))
    .sort((a, c) => Number(!!c.data?.blocking) - Number(!!a.data?.blocking));
  b.h('design-questions', 2, 'Open Design Questions');
  if (openDesign.length) {
    const shown = openDesign.slice(0, 12);
    b.p('design-questions-intro', `${plural(openDesign.length, 'open question')} ${openDesign.length === 1 ? 'affects' : 'affect'} the design. ${openDesign.length > shown.length ? `The first ${shown.length} are below; the Open Questions document lists them all.` : 'Each needs an answer before the affected components are built.'}`);
    b.questions('design-q', shown as GraphNode<QuestionData>[]);
  } else b.p('design-questions-none', 'No open question affects the design.');

  // ---- NFR summary
  b.h('nfr', 1, 'Quality Targets');
  const nfrs = reqs.filter((r) => r.data?.type === 'non-functional');
  if (nfrs.length) {
    const po = roleFor(g, [/product owner/i, /business owner|sponsor/i], 'Product Owner');
    const rows = nfrs.map((r) => {
      const t = targetsIn(r.data?.statement ?? '');
      return { r, t, cat: nfrCategory(r.data?.statement ?? r.title) };
    }).sort((a, c) => Number(a.cat === 'Other') - Number(c.cat === 'Other') || a.cat.localeCompare(c.cat) || a.r.id.localeCompare(c.r.id, 'en', { numeric: true }));
    const vague = rows.filter((x) => !x.t.length && VAGUE.test(x.r.data?.statement ?? ''));
    const conflicts = nfrConflicts(g, nfrs);
    b.p('nfr-summary', `${plural(nfrs.length, 'non-functional requirement')}, by category, with the measurable target each states. Where a requirement states no figure but can be tested as written, it passes or fails as stated. ${vague.length ? `${vague.length} cannot be tested as written.` : 'Every one can be tested as written.'} The Non-Functional Requirements document gives the verifying tests.`, { nodes: nfrs });
    b.table('nfr', ['ID', 'Category', 'Requirement', 'Target', 'Priority'], rows.map((x) => ({
      cells: [x.r.id, x.cat, clip(x.r.data?.statement ?? x.r.title), [x.t.join('; ') || (vague.includes(x) ? `No measurable target. To be confirmed by ${po}` : 'Pass or fail as stated'), ...conflicts.filter((c) => c.a.id === x.r.id || c.b.id === x.r.id).map((c) => `Conflicts with ${c.a.id === x.r.id ? c.b.id : c.a.id}${c.raised.length ? ` (see ${c.raised.map((n) => n.id).join(', ')})` : ''}`)].join('\n'), moscow(x.r.data?.priority)],
      ...rowSource(x.r, g.in(x.r.id, 'verifies').filter((n) => n.kind === 'test')),
      tag: conflicts.some((c) => c.a.id === x.r.id || c.b.id === x.r.id) ? 'CONFLICT' : vague.includes(x) ? 'NO TARGET' : undefined,
    })));
    // one amber item per group of requirements that conflict with each other
    const groups: Conflict[][] = [];
    for (const c of conflicts) {
      const hit = groups.filter((gr) => gr.some((x) => [x.a.id, x.b.id].some((id) => id === c.a.id || id === c.b.id)));
      const merged = [...hit.flat(), c];
      for (const h of hit) groups.splice(groups.indexOf(h), 1);
      groups.push(merged);
    }
    groups.forEach((gr, i) => {
      const rs = [...new Map(gr.flatMap((c) => [c.a, c.b]).map((r) => [r.id, r] as const)).values()].sort(byNodeId);
      const raised = [...new Map(gr.flatMap((c) => c.raised).map((n) => [n.id, n] as const)).values()].sort(byNodeId);
      const tgt = (r: GraphNode<RequirementData>) => targetsIn(r.data?.statement ?? '').join('; ') || 'no figure';
      const musts = rs.filter((r) => r.data?.priority === 'must').length;
      b.callout(`nfr-conflict:${i + 1}`, 'question', `To be confirmed by ${po}: ${listText(rs.map((r) => `${r.id} (${tgt(r)})`))} set conflicting targets${musts > 1 ? `, and ${musts === rs.length ? 'all are' : `${musts} are`} must-haves` : ''}. Only one target can be built and tested. ${raised.length ? `Raised as ${listText(raised.map((n) => n.id))}.` : 'No question or risk records it yet.'}`, [...rs, ...raised].map((n) => n.id));
    });
    if (vague.length) b.callout('nfr-vague', 'question', `To be confirmed by ${po}: a measurable target for ${vague.map((x) => x.r.id).join(', ')}.`, vague.map((x) => x.r.id));
  } else b.missing('nfr', 'No non-functional requirements have been identified yet.', PRODUCED_BY.requirement);

  // ---- main flow
  b.h('flow', 1, 'Main Process Flow');
  const main = flows.find((f) => f.data?.state === 'future') ?? flows[0];
  if (main) {
    b.p(`flow:${main.id}`, `${main.title}: ${sentence(main.data?.description ?? '')}`, { nodes: [main] });
    // the same overview and stages as the Process Flows document, so a reader sees one drawing of the flow everywhere
    const pictures = flowPictures(main, { laneKind: laneKindOf(g) });
    b.p(`flow-parts:${main.id}`, `${FLOW_READING}${stagingNote(main.data?.steps ?? [])}`, { nodes: [main] });
    for (const p of pictures) b.mermaid(p.key, p.code, { refs: [main.id], flowId: p.flowId });
    if (flows.length > 1) b.p('flow-more', `The Process Flows document holds all ${flows.length} flows.`, { nodes: flows });
  } else b.missing('flow', 'No process flows have been identified yet.', PRODUCED_BY.flow);

  // ---- risks
  b.h('risks', 1, 'Key Risks');
  const key = risks.filter((r) => r.data?.impact === 'high' || r.data?.probability === 'high');
  const shown = key.length ? key : risks;
  if (shown.length) riskTable(b, 'risks', shown, g);
  else b.missing('risks', 'No risks have been identified yet.', PRODUCED_BY.risk);
}

// ---------------------------------------------------------------- conflicts and flow

interface Conflict { a: GraphNode<RequirementData>; b: GraphNode<RequirementData>; raised: GraphNode[]; both: boolean }

/** Pairs of the given requirements recorded as conflicting, with the questions and risks both of them raise. */
export function nfrConflicts(g: Graph, reqs: GraphNode<RequirementData>[]): Conflict[] {
  const ids = new Set(reqs.map((r) => r.id));
  const seen = new Set<string>();
  const out: Conflict[] = [];
  for (const r of reqs) {
    for (const o of g.out<RequirementData>(r.id, 'conflicts')) {
      if (!ids.has(o.id) || seen.has(`${r.id}|${o.id}`)) continue;
      seen.add(`${r.id}|${o.id}`);
      const mine = new Set(g.out(r.id, 'raises').map((n) => n.id));
      const raised = g.out(o.id, 'raises').filter((n) => mine.has(n.id) && (n.kind === 'question' || n.kind === 'risk'));
      out.push({ a: r, b: o, raised, both: r.data?.priority === 'must' && o.data?.priority === 'must' });
    }
  }
  return out;
}

// ---------------------------------------------------------------- context

/** People and teams named as requirement actors that are not the solution and not a system already shown. */
export function contextActors(g: Graph, systems: string[]): { actor: string; reqs: GraphNode<RequirementData>[] }[] {
  const sysLow = systems.map((s) => s.toLowerCase());
  const by = new Map<string, GraphNode<RequirementData>[]>();
  for (const r of g.kind<RequirementData>('requirement')) {
    const a = r.data?.actor?.trim();
    if (!a || isGenericActor(a)) continue;
    const low = a.toLowerCase();
    if (sysLow.some((s) => low === s || low.startsWith(`${s} `) || s.startsWith(`${low} `))) continue;
    (by.get(a) ?? by.set(a, []).get(a)!).push(r);
  }
  return [...by.entries()].map(([actor, reqs]) => ({ actor, reqs })).sort((a, b) => b.reqs.length - a.reqs.length || a.actor.localeCompare(b.actor));
}

interface SystemsRow { name: string; kind: string; role: string; solution: boolean; components: GraphNode<ComponentData>[]; interfaces: GraphNode<InterfaceData>[] }

const KIND_TEXT: Record<ContextRow['kind'], string> = { system: 'System', people: 'Team or role of people', organisation: 'Organisation', retired: 'Retired system' };

/**
 * The Systems and Parties table: exactly the systems and parties the context diagram draws, under the same names and
 * kinds (contextRows), so the table and the picture never disagree on who is the solution. The role wording comes
 * from systemRoles for each name the party folds together. Without a context model it falls back to systemRoles.
 */
export function systemsTable(g: Graph, roles: SystemRole[]): { rows: SystemsRow[]; unplaced: GraphNode<ComponentData>[] } {
  const cm = contextModel(g);
  const comps = g.kind<ComponentData>('component');
  const ifs = g.kind<InterfaceData>('interface');
  if (!cm) {
    return { rows: roles.map((r) => ({ name: r.system, kind: r.solution ? 'System (this solution)' : r.external ? 'Party' : 'System', role: r.role, solution: r.solution, components: r.components, interfaces: r.interfaces })), unplaced: [] };
  }
  // another document may still call a different system "the solution" (component-inventory's single solution); the
  // context model decides it here, so that wording is restated for a system outside the frame
  const notSolution = (role: string) => role.replace(/^The solution: built or changed by this project/, 'Changed by this project')
    .replace(/^The solution: an existing system this project uses/, 'Existing system, used unchanged');
  const compsOf = (name: string) => comps.filter((c) => contextPartyOf(g, c.data?.system) === name);
  const rows: SystemsRow[] = contextRows(cm).map((r) => {
    const mine = roles.filter((x) => contextPartyOf(g, x.system) === r.name && x.components.length);
    const roleText = [...new Set(mine.map((x) => notSolution(x.role)))].join('; ');
    let role: string;
    if (r.place === 'solution') role = `This solution: ${roleText ? lowerFirst(roleText.replace(/^Changed by this project/, 'built or changed by this project')) : 'built or changed by this project'}`;
    else if (r.place === 'retired') role = roleText || 'Retired by this project';
    else if (r.place === 'people') role = roleText ? `${roleText}; works with the solution and carries no interface` : 'Works with the solution in the process flows; carries no interface';
    else if (r.place === 'unlinked') role = `${roleText || 'Used by this project'}; no interface names it as an end`;
    else role = roleText || 'Exchanges data with the solution; not changed by this project';
    const kind = `${r.place === 'solution' ? 'System (this solution)' : KIND_TEXT[r.kind]}${r.parent ? `, part of ${r.parent}` : ''}`;
    const name = r.aliases.length ? `${r.name} (also named ${listText(r.aliases)})` : r.name;
    return { name, kind, role, solution: r.place === 'solution', components: compsOf(r.name), interfaces: ifs.filter((i) => r.interfaces.includes(i.id)) };
  });
  const placed = new Set(rows.flatMap((r) => r.components.map((c) => c.id)));
  return { rows, unplaced: comps.filter((c) => !placed.has(c.id)) };
}

function contextNarrative(b: DocBuilder, g: Graph, m: ComponentModel, roles: SystemRole[]): void {
  // the same solution, parties and people as the context diagram (context-diagram.ts), so text and picture agree
  const ifs = g.kind<InterfaceData>('interface');
  const cm = contextModel(g);
  const own = cm?.own ?? roles.filter((r) => r.solution).map((r) => r.system);
  const name = cm?.main ?? own[0] ?? g.project.name;
  const edges = cm?.edges ?? [];
  const parts: string[] = [];
  const live = g.kind<ComponentData>('component').filter((c) => own.includes(c.data?.system ?? '') && c.data?.changeType !== 'retired');
  const also = own.filter((s) => s !== name);
  parts.push(`${name} is the solution at the centre of this design${also.length ? `, with ${listText(also)} as ${also.length === 1 ? 'another of its parts' : 'other parts of it'}` : ''}${live.length ? `: ${plural(live.length, 'of its components is', 'of its components are')} built, changed or reused by this project` : ''}.`);
  const into = edges.filter((e) => e.way === 'in');
  const outof = edges.filter((e) => e.way === 'out');
  const between = edges.filter((e) => e.way === 'between');
  if (into.length) parts.push(`Data in: ${into.map((e) => `${e.id} ${e.title} from ${e.from}${also.length ? ` to ${e.to}` : ''}`).join('; ')}.`);
  if (outof.length) parts.push(`Data out: ${outof.map((e) => `${e.id} ${e.title} to ${e.to}`).join('; ')}.`);
  if (between.length) parts.push(`Between other parties: ${between.map((e) => `${e.id} ${e.title} from ${e.from} to ${e.to}`).join('; ')}.`);
  // the same rows as the Systems and Parties table, so the narrative names no other solution
  const others = systemsTable(g, roles).rows.filter((r) => !r.solution && r.components.length);
  if (others.length) parts.push(`Around it: ${others.map((r) => `${r.name.replace(/ \(also named .*\)$/, '')} (${lowerFirst(r.role)})`).join('; ')}.`);
  if (cm?.people.length) parts.push(`The process flows name these teams and roles of people as working with it: ${listText(cm.people)}.`);
  b.p('context-narrative', parts.join(' '), { refs: [...ifs.map((i) => i.id), ...others.flatMap((r) => r.components.map((c) => c.id))] });
  void m;
}

/** The HLD's one-page component view: one box per system, components by type, coloured by change type. */
function componentViewSection(b: DocBuilder, g: Graph): void {
  const v = componentView(g);
  if (!v || v.systems.length < 1 || v.boxes < 2) return;
  const comps = g.kind<ComponentData>('component');
  b.h('component-view', 2, 'Component View');
  const order = 'The solution\'s own systems come first, then the systems around them.';
  const how = v.counted
    ? `Each outlined area is a system. Inside it, one box counts its components of one type and says how many are new, changed, reused or retired (for example "15 programs, new"), so that all ${plural(comps.length, 'component')} fit on one page. The Low-Level Design and the Dependency Map list each component.`
    : 'Each outlined area is a system. Inside it is one box per component, grouped by type.';
  const colours = v.counted
    ? 'A box is amber when any of its components is changed, otherwise green when any is new, otherwise grey when any is reused, and red with a dashed outline when all are retired.'
    : 'A green box is new, amber is changed, grey is reused and red with a dashed outline is retired; the key repeats this.';
  b.p('component-view-intro', `${how} ${order} ${colours} An arrow is an interface, labelled with its id, and points the way the data flows. A grey box outside every system names the other parties at the end of an interface.`, { nodes: comps, assumption: false });
  b.mermaid('component-view', v.code, { refs: g.kind<InterfaceData>('interface').map((i) => i.id) });
}

// ---------------------------------------------------------------- decisions

interface Decision { text: string; drivers: GraphNode[]; comps: GraphNode<ComponentData>[] }

const DELIVER = /\b(?:must|shall|will)\s+(?:build|provide|install|issue|supply|deliver|confirm|approve)\b/i;
const SCOPE_ONLY = /\bout of scope\b|\bwill not\b|\bnot (?:handle|change|provide|make)\b/i;

/** Decisions from constraints, reuse, retirement, configurable components and high-impact risk mitigations. */
export function designDecisions(g: Graph, m: ComponentModel): Decision[] {
  const out: Decision[] = [];
  const infos = [...m.infos.values()];
  const compsFor = (reqId: string) => infos.filter((i) => i.reqs.some((r) => r.id === reqId)).map((i) => i.node);
  for (const r of g.kind<RequirementData>('requirement').filter((x) => x.data?.type === 'constraint')) {
    const cs = compsFor(r.id);
    if (SCOPE_ONLY.test(r.data?.statement ?? '') && !cs.length) continue;
    // "<Party> must build / provide ..." is a dependency on another party, shown with the systems, not a design decision
    if (r.data?.actor && !isGenericActor(r.data.actor) && DELIVER.test(r.data?.statement ?? '')) continue;
    if (!cs.length && !g.out(r.id, 'derives').some((n) => n.kind === 'interface')) continue;
    out.push({ text: sentence(r.data?.statement ?? r.title), drivers: [r], comps: cs });
  }
  for (const i of infos.filter((x) => x.node.data?.changeType === 'reused')) {
    out.push({ text: `Reuse ${i.node.title} (${i.node.data?.system || 'existing system'}) rather than build it.`, drivers: i.reqs.slice(0, 3), comps: [i.node] });
  }
  for (const i of infos.filter((x) => x.node.data?.changeType === 'retired')) {
    out.push({ text: `${/^retire\b/i.test(i.node.title) ? i.node.title : `Retire ${lowerFirst(i.node.title, g)}`}${i.replacedBy.length ? `; replaced by ${listText(i.replacedBy.map((c) => `${c.id} ${c.title}`))}` : ''}.`, drivers: i.reqs.slice(0, 3), comps: [i.node, ...i.replacedBy] });
  }
  for (const i of infos.filter((x) => x.node.data?.type === 'configuration' && x.node.data?.changeType !== 'retired' && /without (?:a )?code release|maintain|configur|table/i.test(x.node.data?.description ?? ''))) {
    out.push({ text: `Hold ${lowerFirst(i.node.title, g)} as configuration: ${lowerFirst(clip(firstSentence(i.node.data?.description ?? ''), 140), g)}`, drivers: i.reqs.slice(0, 3), comps: [i.node] });
  }
  for (const r of g.kind<RiskData>('risk').filter((x) => x.data?.impact === 'high' && x.data?.mitigation && (x.data.raidType === 'risk' || x.data.raidType === 'issue'))) {
    const cs = infos.filter((i) => i.risks.some((k) => k.id === r.id)).map((i) => i.node);
    const mit = readerText(r.data.mitigation);
    if (!mit) continue;
    out.push({ text: `${r.title}: ${sentence(mit)}`, drivers: [r], comps: cs });
  }
  return out.filter((d) => d.drivers.length);
}
