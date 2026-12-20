// Shared pieces used by several renderers: standard tables, flow diagrams, empty-state sentences.
import type {
  GraphNode, RequirementData, InterfaceData, DataElementData, MappingData, FlowData, FlowStep, QuestionData,
  ComponentData, RiskData, TestData, BacklogData,
} from '../../../../shared/types.ts';
import type { Graph } from '../graph.ts';
import { DocBuilder, cap } from '../builder.ts';
import { sourceIdText, provenanceOf, PROVENANCE_TEXT } from '../signals.ts';
import { raidId, raidTitle, raidOwner } from './delivery.ts';
import { readerText } from './plan-facts.ts';
import { personalKind } from '../facts.ts';

/** Which stage produces each kind of content, for empty-state sentences. */
export const PRODUCED_BY = {
  requirement: 'They are produced by the Understand stage.',
  quality: 'They are produced by the Quality gate stage.',
  question: 'They are raised by the Quality gate stage.',
  capability: 'They are produced by the Design stage.',
  component: 'They are produced by the Design stage.',
  interface: 'They are produced by the Design stage.',
  'data-element': 'They are produced by the Design stage.',
  mapping: 'They are produced by the Design stage.',
  flow: 'They are produced by the Design stage.',
  risk: 'They are produced by the Design stage.',
  term: 'They are produced by the Design stage.',
  backlog: 'They are produced by the Backlog stage.',
  test: 'They are produced by the Test cases stage.',
  section: 'They are drafted by the Documents stage.',
  plan: 'It is produced by the Plan stage from estimated stories.',
  results: 'They appear once test results are uploaded or recorded in Test progress.',
} as const;

export function purpose(b: DocBuilder, text: string): void {
  b.p('purpose', text);
}

export function label(n: GraphNode): string {
  return `${n.id} ${n.title}`;
}

export function moscow(p?: string): string {
  return ({ must: 'Must', should: 'Should', could: 'Could', wont: "Won't" } as Record<string, string>)[p ?? ''] ?? 'Unset';
}

export function requirementsTable(b: DocBuilder, key: string, reqs: GraphNode<RequirementData>[]): void {
  b.table(key, ['ID', 'Source id', 'Requirement', 'Type', 'Priority'], reqs.map((r) => {
    const prov = provenanceOf(b.g, r);
    return {
      cells: [r.id, sourceIdText(b.g, r), `${r.data?.statement ?? r.title}${prov ? ` (${PROVENANCE_TEXT[prov]})` : ''}`, r.data?.type ?? '', moscow(r.data?.priority)], nodes: [r],
      assumption: prov === 'stated-assumption' ? true : undefined, tag: prov === 'not-in-primary' ? 'CONFIRM SCOPE' : undefined,
    };
  }));
}

export function interfaceTable(b: DocBuilder, key: string, ifs: GraphNode<InterfaceData>[]): void {
  b.table(key, ['ID', 'Interface', 'Direction', 'Source', 'Target', 'Protocol', 'Format', 'Frequency'], ifs.map((i) => ({
    cells: [i.id, i.title, cap(i.data?.direction ?? ''), i.data?.source, i.data?.target, i.data?.protocol, i.data?.format, i.data?.frequency], nodes: [i],
  })));
}

export function dataElementTable(b: DocBuilder, key: string, des: GraphNode<DataElementData>[]): void {
  b.table(key, ['ID', 'Element', 'Record', 'Type', 'Length', 'Position', 'Required', 'Format or values', 'PII', 'Rule'], des.map((d) => {
    const x = d.data ?? ({} as DataElementData);
    return {
      cells: [d.id, x.name ?? d.title, x.record ?? '', x.dataType, x.length, x.position ? `${x.position.start}-${x.position.end}` : '', x.required ? 'Yes' : 'No',
        x.format ?? (x.allowedValues?.length ? x.allowedValues.join(', ') : ''), personalKind(d) ? 'Yes' : 'No', x.rule ?? ''], // shared personal data rule (facts.ts)
      nodes: [d],
    };
  }));
}

export function mappingTable(b: DocBuilder, key: string, maps: GraphNode<MappingData>[]): void {
  b.table(key, ['ID', 'Source', 'Target', 'Transformation', 'Default', 'Change'], maps.map((m) => {
    const x = m.data ?? ({} as MappingData);
    return {
      cells: [m.id, `${x.sourceSystem}: ${x.sourceField}`, `${x.targetSystem}: ${x.targetField}`, x.transformation, x.defaultValue ?? '', cap(x.changeFromCurrent ?? '')],
      nodes: [m], tag: x.changeFromCurrent === 'new' || x.changeFromCurrent === 'changed' ? x.changeFromCurrent.toUpperCase() : undefined,
    };
  }));
}

/** With the graph, owners are shown as the RAID log shows them (named holder, or the meeting action's owner). */
export function riskTable(b: DocBuilder, key: string, risks: GraphNode<RiskData>[], g?: Graph): void {
  // the id the RAID log shows (DEP-10 for a dependency stored as RSK-10); the row's own id is not repeated as a source
  b.table(key, ['ID', 'Type', 'Title', 'Description', 'Probability', 'Impact', 'Mitigation', 'Owner'], risks.map((r) => ({
    cells: [raidId(r), cap(r.data?.raidType ?? 'risk'), raidTitle(r), readerText(r.data?.description ?? ''), cap(r.data?.probability ?? ''), cap(r.data?.impact ?? ''), readerText(r.data?.mitigation ?? ''), g ? raidOwner(g, r) : r.data?.owner],
    assumption: r.assumption || undefined,
  })));
}

export function openQuestions(g: Graph, filter?: (q: GraphNode<QuestionData>) => boolean): GraphNode<QuestionData>[] {
  return g.kind<QuestionData>('question').filter((q) => !q.data?.answer && (!filter || filter(q)));
}

/** Questions raised by any of the given requirement ids. */
export function questionsFor(g: Graph, reqIds: string[]): GraphNode<QuestionData>[] {
  const ids = new Set(reqIds);
  return openQuestions(g, (q) => g.in(q.id, 'raises').some((r) => ids.has(r.id)));
}

export function testsOf(g: Graph, reqId: string): GraphNode<TestData>[] {
  return g.in<TestData>(reqId, 'verifies').filter((n) => n.kind === 'test');
}

export function storiesOf(g: Graph, reqId: string): GraphNode<BacklogData>[] {
  return g.out<BacklogData>(reqId, 'derives').filter((n) => n.kind === 'backlog');
}

export function componentsBySystem(g: Graph): Map<string, GraphNode<ComponentData>[]> {
  const m = new Map<string, GraphNode<ComponentData>[]>();
  for (const c of g.kind<ComponentData>('component')) {
    const sys = c.data?.system || 'Unassigned system';
    (m.get(sys) ?? m.set(sys, []).get(sys)!).push(c);
  }
  return new Map([...m.entries()].sort((a, b) => a[0].localeCompare(b[0])));
}

// ---------- mermaid ----------

export function mermaidId(id: string): string {
  return id.replace(/[^A-Za-z0-9_]/g, '_');
}

export function mermaidText(s: string): string {
  // a line break written by the label wrapper survives; every other bracket or angle is markup and is dropped
  return (s ?? '').split('<br/>').map((part) => part.replace(/"/g, "'").replace(/[\[\]{}<>|]/g, ' ').trim()).join('<br/>').trim();
}

/**
 * A diagram label on one logical line: Mermaid does the only wrapping (its wrappingWidth), so no word is left alone on
 * a line by a second wrap. Whitespace is collapsed. Text longer than about `max` x `lines` characters is cut at a word
 * boundary and ends in "..." (the full text is in the table under the diagram). A cut never leaves an open bracket.
 * The signature matches the older wrapping helper so callers keep compiling.
 */
export function shortLabel(s: string, max = 30, lines = 3): string {
  const t = (s ?? '').replace(/<br\/>/g, ' ').replace(/\s+/g, ' ').trim();
  const room = Math.max(8, max * Math.max(1, lines));
  if (t.length <= room) return t;
  let l = t.slice(0, room - 3);
  const sp = l.lastIndexOf(' ');
  if (sp > room / 3) l = l.slice(0, sp);
  l = l.replace(/[\s,;:.(/-]+$/, '');
  const open = l.lastIndexOf('(');
  if (open > 0 && l.indexOf(')', open) < 0) l = l.slice(0, open).trimEnd();
  return `${l.replace(/[\s,;:.(/-]+$/, '')}...`;
}

/** A component diagram: one subgraph per system, depends-on edges between components. */
export function componentDiagram(g: Graph): string {
  const lines = ['flowchart LR'];
  let i = 0;
  for (const [sys, comps] of componentsBySystem(g)) {
    lines.push(`  subgraph sys${i++}["${mermaidText(sys)}"]`);
    for (const c of comps) lines.push(`    ${mermaidId(c.id)}["${mermaidText(`${c.id} ${c.title}`)}${c.data?.changeType && c.data.changeType !== 'reused' ? ` (${c.data.changeType.toUpperCase()})` : ''}"]`);
    lines.push('  end');
  }
  for (const c of g.kind('component')) for (const d of g.out(c.id, 'depends-on').filter((x) => x.kind === 'component')) lines.push(`  ${mermaidId(c.id)} --> ${mermaidId(d.id)}`);
  return lines.join('\n');
}

/** One flowchart per flow: swimlane subgraphs per lane, NEW and CHANGED steps styled and labelled. */
export function flowMermaid(flow: GraphNode<FlowData>): string {
  const steps = flow.data?.steps ?? [];
  const lanes: string[] = [];
  for (const s of steps) if (!lanes.includes(s.lane)) lanes.push(s.lane);
  const nid = (s: FlowStep) => `${mermaidId(flow.id)}_${mermaidId(s.id)}`;
  const shape = (s: FlowStep) => {
    const tag = s.change === 'new' ? ' [NEW]' : s.change === 'changed' ? ' [CHANGED]' : '';
    const t = mermaidText(s.label) + tag.replace(/[\[\]]/g, '').replace(/^ /, ' - ');
    switch (s.kind) {
      case 'decision': return `{"${t}"}`;
      case 'start': case 'end': return `(["${t}"])`;
      case 'error': return `[/"${t}"/]`;
      default: return `["${t}"]`;
    }
  };
  const lines = ['flowchart LR'];
  lanes.forEach((lane, i) => {
    const laneType = steps.find((s) => s.lane === lane)?.laneType;
    lines.push(`  subgraph lane${i}["${mermaidText(lane)}${laneType ? ` (${laneType})` : ''}"]`);
    lines.push('    direction LR');
    for (const s of steps.filter((x) => x.lane === lane)) lines.push(`    ${nid(s)}${shape(s)}`);
    lines.push('  end');
  });
  const ids = new Set(steps.map((s) => s.id));
  for (const s of steps) for (const n of s.next ?? []) {
    if (!ids.has(n.to)) continue;
    const to = steps.find((x) => x.id === n.to)!;
    lines.push(n.label ? `  ${nid(s)} -->|"${mermaidText(n.label)}"| ${nid(to)}` : `  ${nid(s)} --> ${nid(to)}`);
  }
  lines.push('  classDef newStep fill:#dcfce7,stroke:#15803d,stroke-width:2px');
  lines.push('  classDef changedStep fill:#fef3c7,stroke:#b45309,stroke-width:2px');
  const news = steps.filter((s) => s.change === 'new').map(nid);
  const changed = steps.filter((s) => s.change === 'changed').map(nid);
  if (news.length) lines.push(`  class ${news.join(',')} newStep`);
  if (changed.length) lines.push(`  class ${changed.join(',')} changedStep`);
  return lines.join('\n');
}

/** Rows for a readable step table (lane, step, change, next): used beside every flow diagram. */
export function flowStepRows(flow: GraphNode<FlowData>): { cells: string[]; tag?: string; refs: string[]; assumption: boolean }[] {
  const steps = flow.data?.steps ?? [];
  const byId = new Map(steps.map((s) => [s.id, s] as const));
  return steps.map((s) => ({
    cells: [s.lane, s.label, s.kind === 'step' ? 'Step' : cap(s.kind), s.change === 'unchanged' ? 'Unchanged' : s.change.toUpperCase(),
      (s.next ?? []).map((n) => `${byId.get(n.to)?.label ?? n.to}${n.label ? ` (${n.label})` : ''}`).join('; ') || 'None'],
    tag: s.change === 'unchanged' ? undefined : s.change.toUpperCase(),
    refs: [flow.id],
    assumption: flow.assumption,
  }));
}

export const FLOW_STEP_COLUMNS = ['Lane', 'Step', 'Kind', 'Change', 'Next'];

// ---------- data element layout tables (data dictionary, interface control document) ----------

/** Allowed values as one readable cell: "M = male; F = female". */
export function validValuesText(d: DataElementData | undefined): string {
  return (d?.allowedValues ?? []).map((v) => String(v).trim()).filter(Boolean).join('; ');
}

/** Start and end position cells: numbers, "n/a" when the layout has no positions (JSON, XML), "Not specified" otherwise. */
export function positionCells(d: DataElementData | undefined, layoutHasPositions: boolean): [string, string] {
  if (d?.position && Number.isFinite(d.position.start)) return [String(d.position.start), String(d.position.end)];
  return layoutHasPositions ? ['Not specified', 'Not specified'] : ['n/a', 'n/a'];
}

export const ELEMENT_LAYOUT_COLUMNS = ['ID', 'Element', 'Type', 'Length', 'Start', 'End', 'Required', 'Format', 'Valid values', 'PII'];

/** One row per element: type, length and positions as numbers, format and valid values in separate columns. */
export function elementLayoutTable(b: DocBuilder, key: string, des: GraphNode<DataElementData>[], sheet?: string,
  fill?: (d: GraphNode<DataElementData>) => { format: string; values: string; open: boolean }): void {
  const withPos = des.some((d) => d.data?.position);
  b.table(key, ELEMENT_LAYOUT_COLUMNS, des.map((d) => {
    const x = d.data ?? ({} as DataElementData);
    const [start, end] = positionCells(x, withPos);
    const f = fill?.(d);
    return {
      cells: [d.id, x.name ?? d.title, cap(x.dataType ?? ''), x.length ?? 'Not specified', start, end, x.required ? 'Yes' : 'No', f ? f.format : x.format ?? '', f ? f.values : validValuesText(x), x.pii ? 'Yes' : 'No'],
      nodes: [d],
      ...(f?.open ? { assumption: true, tag: 'TO CONFIRM' } : {}),
    };
  }));
  if (sheet) nameLastTable(b, sheet);
}

/** Give the table just added a short Excel sheet name (the exporter keeps names unique). */
export function nameLastTable(b: DocBuilder, sheet: string): void {
  const last = b.blocks[b.blocks.length - 1];
  if (last?.t !== 'table') return;
  const s = sheet.replace(/[\[\]:*?\/\\]/g, ' ').replace(/\s+/g, ' ').trim();
  last.sheet = s.length <= 31 ? s : s.slice(0, 32).replace(/\s+\S*$/, '').trim() || s.slice(0, 31);
}
