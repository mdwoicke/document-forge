// Diagrams for the release and assurance documents, built from the same rows the documents' tables show:
// the cutover timeline and the rollback decision tree (cutover and rollback plan), and the data flow across the
// organisation's trust boundary (security and privacy assessment). Each builder returns Mermaid flowcharts, or
// nothing when there is no data to draw; the caller prints one plain sentence instead.
import type { GraphNode, InterfaceData, ComponentData } from '../../../../shared/types.ts';
import type { Graph } from '../graph.ts';
import { listText } from '../builder.ts';
import { personalData, dataFlowOf, recordCarriers } from '../facts.ts';
import { componentModel, systemRoles, systemOf, UNASSIGNED_SYSTEM } from './component-inventory.ts';
import { mermaidText, shortLabel } from './common.ts';

/** A titled Mermaid flowchart. */
export const titled = (title: string, code: string): string => `---\ntitle: "${mermaidText(title)}"\n---\n${code}`;

/** "1 to 5", "3", or "2, 4 and 7": step numbers written compactly. */
export function stepRange(ns: number[]): string {
  const s = [...new Set(ns)].sort((a, b) => a - b);
  if (!s.length) return '';
  const runs: string[] = [];
  for (let i = 0; i < s.length;) {
    let j = i;
    while (j + 1 < s.length && s[j + 1] === s[j] + 1) j++;
    runs.push(j === i ? String(s[i]) : j === i + 1 ? `${s[i]}, ${s[j]}` : `${s[i]} to ${s[j]}`);
    i = j + 1;
  }
  return listText(runs.join(', ').split(', '));
}

/** "a, b or c". */
const orList = (items: string[]) => (items.length <= 1 ? items.join('') : `${items.slice(0, -1).join(', ')} or ${items[items.length - 1]}`);

const steps = (ns: number[]) => (ns.length === 1 ? `Step ${ns[0]}` : `Steps ${stepRange(ns)}`);

// ---------------------------------------------------------------- cutover timeline

/** The part of the cutover a step belongs to, in time order. */
export type CutoverPhase = 'prepare' | 'deploy' | 'open' | 'first' | 'periodic' | 'retire';
/**
 * A go/no-go point on a step: gate1 and gate2 are checks (the step is the decision); load is decided after its step;
 * retire before its step; ponr marks the step after which a rollback no longer undoes what was sent.
 */
export type CutoverGate = 'gate1' | 'gate2' | 'load' | 'retire' | 'ponr';
export interface TimelineStep { n: number; phase: CutoverPhase; window: string; gate?: CutoverGate }

export const PHASE_NAME: Record<CutoverPhase, string> = {
  prepare: 'Prepare production', deploy: 'Deploy, configure and load', open: 'Open to live traffic',
  first: 'First live deliveries', periodic: 'First periodic runs', retire: 'Retire the old route',
};

/** One time window for a run of steps: the shared window, or "first to last" without repeating the shared words. */
export function phaseWindow(windows: string[]): string {
  const w = [...new Set(windows)];
  if (w.length <= 1) return w[0] ?? '';
  const split = w.map((x) => x.replace(/,/g, '').split(/\s+/));
  let k = 0;
  while (split.every((s) => s[k] !== undefined && s[k] === split[0][k])) k++;
  const common = split[0].slice(0, k).join(' ');
  if (common && w.some((x) => x.replace(/,/g, '') === common)) return common;
  const last = w[w.length - 1].replace(/,/g, '').split(/\s+/).slice(k).join(' ');
  return `${w[0]} to ${last || w[w.length - 1]}`;
}

type Seg =
  | { t: 'group'; phase: CutoverPhase; steps: TimelineStep[] }
  | { t: 'gate'; gate: Exclude<CutoverGate, 'ponr'>; step: TimelineStep }
  | { t: 'ponr'; final: boolean };

/** The timeline as a sequence of phase boxes, go/no-go decisions and point-of-no-return markers, in step order. */
export function timelineSegments(rows: TimelineStep[]): Seg[] {
  const out: Seg[] = [];
  let cur: { t: 'group'; phase: CutoverPhase; steps: TimelineStep[] } | undefined;
  const close = () => { if (cur?.steps.length) out.push(cur); cur = undefined; };
  const add = (s: TimelineStep) => { if (!cur || cur.phase !== s.phase) { close(); cur = { t: 'group', phase: s.phase, steps: [] }; } cur.steps.push(s); };
  let retireSeen = false;
  for (const s of rows) {
    if (s.gate === 'gate1' || s.gate === 'gate2') { close(); out.push({ t: 'gate', gate: s.gate, step: s }); continue; }
    if (s.gate === 'load') { add(s); close(); out.push({ t: 'gate', gate: 'load', step: s }); continue; }
    if (s.gate === 'retire') {
      // one decision before all the retirement steps
      if (!retireSeen) { close(); out.push({ t: 'gate', gate: 'retire', step: s }); retireSeen = true; }
      add(s);
      continue;
    }
    add(s);
    if (s.gate === 'ponr') { close(); out.push({ t: 'ponr', final: false }); }
  }
  close();
  if (retireSeen) out.push({ t: 'ponr', final: true });
  return out;
}

export interface TimelineInput {
  rows: TimelineStep[];
  /** Parties that accept the first live deliveries (the point of no return), if any. */
  ponrParties: string[];
  /** What the old routes are, when something is retired. */
  retired: string[];
  /** "Rollback steps 1 to 13 and 16". */
  rollbackText: string;
}

/** Up to how many boxes and decisions one left-to-right picture holds and stays legible on a landscape page. */
const TIMELINE_PER_PART = 4;

/**
 * The cutover timeline, left to right: one box per phase with its step numbers and time window, a decision at each
 * go/no-go point ("Go" goes on, "No go" leads to the rollback steps), and the point of no return as a dark marker.
 * Split into two pictures at go/no-go 2 (before go-live, then go-live and after) when one would not fit.
 */
export function cutoverTimeline(input: TimelineInput): string[] {
  const segs = timelineSegments(input.rows);
  if (segs.filter((s) => s.t === 'group').length < 1 || input.rows.length < 2) return [];
  const g2 = segs.findIndex((s) => s.t === 'gate' && s.gate === 'gate2');
  // split first at go/no-go 2 (go-live), then any part still too long into even pieces
  const first = segs.length > TIMELINE_PER_PART && g2 > 0 && g2 < segs.length - 1 ? [segs.slice(0, g2 + 1), segs.slice(g2 + 1)] : [segs];
  const parts = first.flatMap((p) => {
    const k = Math.ceil(p.length / TIMELINE_PER_PART);
    if (k <= 1) return [p];
    const size = Math.ceil(p.length / k);
    return Array.from({ length: k }, (_, i) => p.slice(i * size, (i + 1) * size)).filter((x) => x.length);
  });
  const goLivePart = g2 >= 0 ? parts.findIndex((p) => p.includes(segs[g2])) : -1;
  return parts.map((part, pi) => {
    const lines = ['flowchart LR'];
    const ids: string[] = [];
    const extra: string[] = [];
    let usesRollback = false;
    let usesStop = false;
    let usesKeep = false;
    const classes: Record<string, string[]> = { phase: [], gate: [], ponr: [], rollback: [], stop: [] };
    part.forEach((s, i) => {
      const id = `t${pi}_${i}`;
      ids.push(id);
      if (s.t === 'group') {
        const ns = s.steps.map((x) => x.n);
        lines.push(`  ${id}["${mermaidText(`${PHASE_NAME[s.phase]}<br/>${steps(ns)}<br/>${phaseWindow(s.steps.map((x) => x.window))}`)}"]`);
        classes.phase.push(id);
        if (s.phase === 'open') { extra.push(`  ${id} -.->|"${mermaidText('A rollback condition is met')}"| rb${pi}`); usesRollback = true; }
      } else if (s.t === 'gate') {
        // short questions keep the diamonds small enough for a page
        const q = s.gate === 'gate1' ? `Go/no-go 1, step ${s.step.n}:<br/>checklist met?`
          : s.gate === 'gate2' ? `Go/no-go 2, step ${s.step.n}:<br/>smoke tests pass?`
          : s.gate === 'load' ? `Step ${s.step.n}:<br/>load accepted?`
          : 'Go/no-go 3:<br/>retire old route?';
        lines.push(`  ${id}{"${mermaidText(q)}"}`);
        classes.gate.push(id);
        if (s.gate === 'gate1') { extra.push(`  ${id} -->|"No go"| stop${pi}`); usesStop = true; }
        else if (s.gate === 'retire') { extra.push(`  ${id} -->|"No go"| keep${pi}`); usesKeep = true; }
        else { extra.push(`  ${id} -->|"No go"| rb${pi}`); usesRollback = true; }
      } else {
        const text = s.final
          ? `Final point of no return: once retired, the old route cannot be brought back`
          : `Point of no return: after ${listText(input.ponrParties)} ${input.ponrParties.length === 1 ? 'accepts' : 'accept'} live data, changes are corrected at the receiving side`;
        lines.push(`  ${id}{{"${mermaidText(shortLabel(text, 40, 5))}"}}`);
        classes.ponr.push(id);
      }
    });
    // the main line, in time order: a decision continues with "Go"
    for (let i = 0; i + 1 < part.length; i++) {
      const s = part[i];
      lines.push(s.t === 'gate' ? `  ${ids[i]} -->|"Go"| ${ids[i + 1]}` : `  ${ids[i]} --> ${ids[i + 1]}`);
    }
    if (pi < parts.length - 1) {
      const lastSeg = part[part.length - 1];
      lines.push(`  next${pi}(["${mermaidText(`${pi === goLivePart ? 'Go-live: c' : 'C'}ontinued in part ${pi + 2}`)}"])`);
      lines.push(lastSeg.t === 'gate' ? `  ${ids[ids.length - 1]} -->|"Go"| next${pi}` : `  ${ids[ids.length - 1]} --> next${pi}`);
      classes.stop.push(`next${pi}`);
    }
    lines.push(...extra);
    if (usesRollback) { lines.push(`  rb${pi}[["${mermaidText(`Roll back: ${input.rollbackText}`)}"]]`); classes.rollback.push(`rb${pi}`); }
    if (usesStop) { lines.push(`  stop${pi}(["${mermaidText('Cutover does not start; nothing has changed in production yet')}"])`); classes.stop.push(`stop${pi}`); }
    if (usesKeep) { lines.push(`  keep${pi}(["${mermaidText('Keep the old route available')}"])`); classes.stop.push(`keep${pi}`); }
    lines.push('  classDef phase fill:#ffffff,stroke:#475569');
    lines.push('  classDef gate fill:#fef3c7,stroke:#b45309');
    lines.push('  classDef ponr fill:#1e293b,stroke:#0f172a,color:#ffffff,stroke-width:2px');
    lines.push('  classDef rollback fill:#fee2e2,stroke:#b91c1c,stroke-width:2px');
    lines.push('  classDef stop fill:#f1f5f9,stroke:#64748b');
    for (const [k, v] of Object.entries(classes)) if (v.length) lines.push(`  class ${v.join(',')} ${k}`);
    const all = part.flatMap((s) => (s.t === 'group' ? s.steps.map((x) => x.n) : s.t === 'gate' ? [s.step.n] : []));
    const range = Math.min(...all) === Math.max(...all) ? `step ${Math.min(...all)}` : `steps ${Math.min(...all)} to ${Math.max(...all)}`;
    const when = goLivePart < 0 ? '' : pi <= goLivePart ? 'before go-live, ' : 'go-live and after, ';
    const title = parts.length > 1 ? `Cutover timeline, part ${pi + 1} of ${parts.length}: ${when}${range}` : `Cutover timeline (${range})`;
    return titled(title, lines.join('\n'));
  });
}

// ---------------------------------------------------------------- rollback decision tree

/** One "roll back when" row: its text, who decides, its kind (rows of one kind share a question) and when it applies. */
export interface RollbackCondition { text: string; decidedBy: string; kind: 'smoke' | 'data' | 'partner' | 'target'; party?: string; target?: string; after: boolean }

export interface TreeInput {
  conditions: RollbackCondition[];
  /** Rollback step numbers that correct what was already sent (empty when nothing leaves the solution). */
  correctionSteps: number[];
  /** Every rollback step number. */
  allSteps: number[];
  /** Parties whose acceptance of live data is the point of no return. */
  ponrParties: string[];
}

/** A question for a run of rows of one kind: one row is asked as written; several are asked together, each named. */
function question(cs: RollbackCondition[], sameDecider: boolean): string {
  const who = sameDecider ? '' : ` (decided by ${listText([...new Set(cs.map((c) => c.decidedBy))])})`;
  const c0 = cs[0];
  switch (c0.kind) {
    case 'smoke': return `Does a smoke test fail, with no fix possible within the cutover window?${who}`;
    case 'data': return `Is data processed or loaded incorrectly, or does a load stop part way and cannot be restarted?${who}`;
    case 'partner': return `Can ${orList(cs.map((c) => c.party ?? ''))} not send or receive in production, with no fix possible the same day?${who}`;
    case 'target': {
      // "REQ-049, REQ-050 or REQ-051 (within one business day)" when the targets share a measure
      const m = cs.map((c) => /^(\S+)\s*(\(.*\))?$/.exec(c.target ?? '') ?? [c.target ?? '', c.target ?? '', '']);
      const shared = m.every((x) => x[2] && x[2] === m[0][2]);
      const what = shared ? `${orList(m.map((x) => x[1]))} ${m[0][2]}` : orList(cs.map((c) => c.target ?? ''));
      return `Do the first live runs miss the target in ${what}?${who}`;
    }
    default: return `${c0.text.replace(/\.$/, '')}?${who}`;
  }
}

/**
 * The rollback decision tree: each "roll back when" row, in the table's order, as a question. Rows of one kind that
 * lead to the same action are asked together (each still named). "Yes" leads to the rollback steps before the point
 * of no return, and after it to the rollback with corrections at the receiving side; "No" leads to the next check
 * and, after the last, to continuing the cutover.
 */
export function rollbackTree(input: TreeInput): string {
  const cs = input.conditions;
  if (!cs.length || !input.allSteps.length) return '';
  const deciders = [...new Set(cs.map((c) => c.decidedBy))];
  const same = deciders.length === 1;
  // the point of no return only splits the tree when a condition is checked after it
  const hasPonr = input.correctionSteps.length > 0 && input.ponrParties.length > 0 && cs.some((c) => c.after);
  // consecutive rows of the same kind and the same side of the point of no return form one question
  const qs: RollbackCondition[][] = [];
  for (const c of cs) {
    const last = qs[qs.length - 1];
    const after = hasPonr && c.after;
    if (last && last[0].kind === c.kind && (c.kind === 'partner' || c.kind === 'target') && (hasPonr && last[0].after) === after) last.push(c);
    else qs.push([c]);
  }
  const lines = ['flowchart TB'];
  const plain = input.allSteps.filter((n) => !input.correctionSteps.includes(n));
  const by = same ? `<br/>Decided by ${deciders[0]}` : '';
  lines.push(`  rbA[["${mermaidText(`Roll back: rollback steps ${stepRange(plain)}`)}${by ? mermaidText(by) : ''}"]]`);
  if (hasPonr) lines.push(`  rbB[["${mermaidText(`Roll back and correct at the receiving side: rollback steps ${stepRange(input.allSteps)}, with the corrections in ${steps(input.correctionSteps).toLowerCase()}`)}${by ? mermaidText(by) : ''}"]]`);
  lines.push(`  go(["${mermaidText('Continue cutover')}"])`);
  const ids: string[] = [];
  let ponrAt = -1;
  qs.forEach((q, i) => {
    if (hasPonr && q[0].after && ponrAt < 0) ponrAt = i;
    ids.push(`c${i + 1}`);
    // a question box rather than a diamond: these questions are long, and a diamond grows with its text
    lines.push(`  c${i + 1}["${mermaidText(question(q, same))}"]`);
  });
  const chain: string[] = [];
  ids.forEach((id, i) => {
    if (i === ponrAt) chain.push('ponr');
    chain.push(id);
  });
  if (ponrAt >= 0) lines.push(`  ponr{{"${mermaidText(shortLabel(`Point of no return: ${listText(input.ponrParties)} ${input.ponrParties.length === 1 ? 'has' : 'have'} accepted live data`, 40, 3))}"}}`);
  chain.push('go');
  for (let i = 0; i + 1 < chain.length; i++) lines.push(chain[i].startsWith('c') ? `  ${chain[i]} -->|"No"| ${chain[i + 1]}` : `  ${chain[i]} --> ${chain[i + 1]}`);
  qs.forEach((q, i) => lines.push(`  ${ids[i]} -->|"Yes"| ${hasPonr && q[0].after ? 'rbB' : 'rbA'}`));
  lines.push('  classDef gate fill:#fef3c7,stroke:#b45309');
  lines.push('  classDef ponr fill:#1e293b,stroke:#0f172a,color:#ffffff,stroke-width:2px');
  lines.push('  classDef rollback fill:#fee2e2,stroke:#b91c1c,stroke-width:2px');
  lines.push('  classDef stop fill:#f1f5f9,stroke:#64748b');
  lines.push(`  class ${ids.join(',')} gate`);
  lines.push(`  class ${hasPonr ? 'rbA,rbB' : 'rbA'} rollback`);
  lines.push('  class go stop');
  if (ponrAt >= 0) lines.push('  class ponr ponr');
  return titled(`Rollback decision: ${cs.length} ${cs.length === 1 ? 'condition' : 'conditions'} from the table above, in the order they are checked`, lines.join('\n'));
}

// ---------------------------------------------------------------- data flow across the trust boundary

/** One party per box: "NVCA (UEP)" is NVCA, "DENTRAC (via MUI)" is DENTRAC. */
export function partyName(p: string): string {
  return (p ?? '').replace(/\s*\((?:[^()]|\([^()]*\))*\)\s*$/, '').replace(/\s*\[[^\]]*\]\s*$/, '').trim() || (p ?? '').trim();
}

/**
 * Which parties are inside the organisation. The rule follows the high-level design's context diagram, read from the
 * same party model (parties.ts): the solution's own systems are inside, and so is a system where this project builds,
 * changes or uses components (not only an interface agreement) and that is not an external party. A queue, area,
 * contact or named part of a party is that party ("Enrollment Operations queue" is Enrollment Operations, "ENB
 * balancing control" is ENB), so it is drawn once, on its party's side. Everything else is an external party.
 */
export function insideParties(g: Graph): Set<string> {
  const m = componentModel(g);
  const inside = new Set<string>(m.own);
  for (const r of systemRoles(g, m)) {
    if (r.solution) inside.add(r.system);
    else if (!r.external && r.components.some((c: GraphNode<ComponentData>) => c.data?.type !== 'interface' && c.data?.changeType !== 'retired')) inside.add(r.system);
  }
  const out = new Set<string>();
  for (const p of trustParties(g)) if (inside.has(p)) out.add(p);
  return out;
}

/** An interface end under the party model's name. */
const endParty = (g: Graph, raw: string): string => {
  const n = systemOf(g, raw);
  return n === UNASSIGNED_SYSTEM ? partyName(raw) : n;
};

/** Every party at the end of an interface, under the party model's names, in the order first met. */
function trustParties(g: Graph): string[] {
  return [...new Set(g.kind<InterfaceData>('interface').flatMap((i) => [i.data?.source, i.data?.target]).filter(Boolean).map((p) => endParty(g, p!)))];
}

const TRANSPORT_WORD = /\b(SFTP|FTPS|FTP|HTTPS|HTTP|SXG|MQ|AS2|SOAP|REST|API|e-?mail|JDBC|ODBC)\b/i;
const CONTROLS: [RegExp, string][] = [
  [/mutual tls|\bmtls\b/i, 'mutual TLS'],
  [/(?<!mutual )\btls\b/i, 'TLS'],
  [/oauth/i, 'OAuth'],
  [/\bpgp\b/i, 'PGP'],
  [/encrypt\w*\s+in transit(?:\s+and\s+at rest)?|in transit and at rest/i, 'encrypted'],
  [/\bat rest\b|\baes-?\d*/i, 'encrypted at rest'],
  [/\bssh\b|key-based|\bkeys?\b/i, 'keys'],
  [/certificate/i, 'certificates'],
  [/firewall/i, 'firewall rules'],
  [/service account/i, 'service account'],
  [/read-only/i, 'read-only'],
  [/\broles?\b|role-based/i, 'role-based access'],
  [/access logged|logged/i, 'access logged'],
];

/** The transport in a few words: "SFTP", "HTTPS", or "protocol to be confirmed". */
export function transportOf(protocol?: string): string {
  // a protocol that starts "to be confirmed" names no transport yet, whatever it mentions after
  if (/^\s*\[?to be confirmed\]?/i.test(protocol ?? '')) return 'protocol to be confirmed';
  const m = TRANSPORT_WORD.exec(protocol ?? '');
  return m ? (/e-?mail/i.test(m[1]) ? 'e-mail' : m[1].toUpperCase()) : 'protocol to be confirmed';
}

/** The recorded controls in a few words: "keys, encrypted at rest". */
export function controlsOf(security?: string, protocol?: string): string {
  const t = `${security ?? ''} ${protocol ?? ''}`;
  const found: string[] = [];
  for (const [re, w] of CONTROLS) if (re.test(t) && !found.includes(w)) found.push(w);
  // "encrypted" (in transit and at rest) already says at rest
  const out = found.includes('encrypted') && /at rest/i.test(t) ? found.filter((w) => w !== 'encrypted at rest').map((w) => (w === 'encrypted' ? 'encrypted in transit and at rest' : w)) : found.map((w) => (w === 'encrypted' ? 'encrypted in transit' : w));
  return out.slice(0, 4).join(', ');
}

export interface TrustFlow {
  /** Pictures, one or two (inbound and outbound) when one would not fit a page. */
  codes: string[];
  /** Interfaces drawn red and dashed (no confirmed control), in order. */
  unconfirmed: string[];
  /** Interfaces marked as carrying personal data, and those carrying health or coverage details. */
  personal: string[];
  health: string[];
  inside: string[];
  outside: string[];
}

/** Up to how many interfaces one picture holds. */
const FLOWS_PER_PICTURE = 8;

/**
 * Data flow across the trust boundary: one box per party (names normalised), the organisation's systems and teams
 * in one group and external parties in another, one arrow per interface labelled with its id, transport and recorded
 * control. An interface with no confirmed control is red and dashed; one that carries personal or health data says so
 * and is drawn thicker.
 */
export function trustBoundaryFlow(g: Graph, confirmed: (i: GraphNode<InterfaceData>) => boolean): TrustFlow {
  const ifs = g.kind<InterfaceData>('interface').filter((i) => i.data?.source && i.data?.target);
  const empty: TrustFlow = { codes: [], unconfirmed: [], personal: [], health: [], inside: [], outside: [] };
  if (!ifs.length) return empty;
  const inside = insideParties(g);
  const pers = new Set<string>();
  const health = new Set<string>();
  for (const x of personalData(g)) {
    const f = dataFlowOf(g, x.d);
    for (const i of [...f.from, ...f.to]) { pers.add(i.id); if (x.kind === 'health') health.add(i.id); }
  }
  for (const i of recordCarriers(g)) pers.add(i.id);
  const unconfirmed = ifs.filter((i) => !confirmed(i)).map((i) => i.id);
  // one box per party, named as the context diagram names it; each interface keeps its own arrow (linkStyle counts them)
  const end = (raw: string) => endParty(g, raw);
  const parties = [...new Set(ifs.flatMap((i) => [end(i.data.source), end(i.data.target)]))];
  const sets = ifs.length > FLOWS_PER_PICTURE
    ? [{ name: 'data coming in', list: ifs.filter((i) => i.data.direction === 'inbound') }, { name: 'data going out', list: ifs.filter((i) => i.data.direction !== 'inbound') }].filter((s) => s.list.length)
    : [{ name: '', list: ifs }];
  const codes = sets.map((set, si) => {
    const used = parties.filter((p) => set.list.some((i) => end(i.data.source) === p || end(i.data.target) === p));
    const id = new Map(used.map((p, k) => [p, `p${k}`] as const));
    const lines = ['flowchart LR'];
    const ins = used.filter((p) => inside.has(p));
    const outs = used.filter((p) => !inside.has(p));
    if (ins.length) {
      lines.push(`  subgraph org["${mermaidText('Inside the organisation')}"]`);
      for (const p of ins) lines.push(`    ${id.get(p)}["${mermaidText(shortLabel(p, 30, 2))}"]`);
      lines.push('  end');
    }
    if (outs.length) {
      lines.push(`  subgraph ext["${mermaidText('External parties')}"]`);
      for (const p of outs) lines.push(`    ${id.get(p)}["${mermaidText(shortLabel(p, 30, 2))}"]`);
      lines.push('  end');
    }
    const styles: string[] = [];
    set.list.forEach((i, k) => {
      const ok = confirmed(i);
      const ctl = ok ? controlsOf(i.data.security, i.data.protocol) || 'control recorded' : 'control not confirmed';
      const data = health.has(i.id) ? 'personal and health data' : pers.has(i.id) ? 'personal data' : '';
      const label = `${i.id} ${transportOf(i.data.protocol)}, ${ctl}${data ? `; ${data}` : ''}`;
      lines.push(`  ${id.get(end(i.data.source))} -->|"${mermaidText(label)}"| ${id.get(end(i.data.target))}`);
      const width = data ? 'stroke-width:3px' : 'stroke-width:1.5px';
      styles.push(ok ? `  linkStyle ${k} stroke:#475569,${width}` : `  linkStyle ${k} stroke:#b91c1c,${width},stroke-dasharray:6 4`);
    });
    lines.push(...styles);
    lines.push('  classDef party fill:#ffffff,stroke:#475569');
    lines.push('  classDef outside fill:#f1f5f9,stroke:#64748b');
    if (ins.length) lines.push(`  class ${ins.map((p) => id.get(p)).join(',')} party`);
    if (outs.length) lines.push(`  class ${outs.map((p) => id.get(p)).join(',')} outside`);
    lines.push('  style org fill:#f8fafc,stroke:#0369a1,stroke-width:2px');
    if (outs.length) lines.push('  style ext fill:#ffffff,stroke:#64748b,stroke-dasharray:4 3');
    if (!ins.length) lines.splice(lines.indexOf('  style org fill:#f8fafc,stroke:#0369a1,stroke-width:2px'), 1);
    const title = sets.length > 1 ? `Data flow across the trust boundary, part ${si + 1} of ${sets.length}: ${set.name}` : 'Data flow across the trust boundary';
    return titled(title, lines.join('\n'));
  });
  return {
    codes, unconfirmed, personal: ifs.filter((i) => pers.has(i.id)).map((i) => i.id), health: ifs.filter((i) => health.has(i.id)).map((i) => i.id),
    inside: parties.filter((p) => inside.has(p)), outside: parties.filter((p) => !inside.has(p)),
  };
}
