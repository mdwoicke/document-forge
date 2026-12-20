// Design documents built from the uploaded files: field lists per interface, cover-sheet formats, valid values,
// lineage, data path hops and current-state flows read from a stored diagram.
import { describe, it, expect } from 'vitest';
import type { GraphNode, GraphEdge, Project, Sentence, FlowData } from '../../../shared/types.ts';
import { buildGraph, type Graph, type SourceFile } from './graph.ts';
import { renderFromGraph } from './registry.ts';
import { interfaceFields, currentStateFlows, compareFlows, exportFlows, elementFills, codesIn } from './uploads.ts';
import { flowStages } from './renderers/process-flows.ts';
import { fieldsFromRequirements } from './renderers/icd.ts';
import { derivedTargets, onwardTargets } from './renderers/source-to-target.ts';
import { shortLabel } from './renderers/dependency-map.ts';
import { mermaidText } from './renderers/common.ts';
import { parseDrawio } from '../intake/parse.ts';
import { segment } from '../intake/segment.ts';
import { lanePairs } from '../intake/lanes.ts';
import { flowsToDrawio, boxSize } from '../export/drawio.ts';
import { plainFlowTitle } from './renderers/process-flows.ts';

const project = { id: 'p1', key: 'TST', name: 'Test Feed', description: '', createdAt: '', updatedAt: '', createdBy: 'u', settings: {} } as unknown as Project;

function node<D>(id: string, kind: string, title: string, data: D, cites: string[] = []): GraphNode<D> {
  return { id, projectId: 'p1', kind, title, data, status: 'approved', origin: 'generated', confidence: 'high', assumption: false, citations: cites.map((sentenceId) => ({ sentenceId, quote: '' })), humanEdited: false, stage: 'design', createdAt: '', updatedAt: '', updatedBy: 'u', rev: 1 } as unknown as GraphNode<D>;
}

function row(v: string, idx: number, sheet: string, cells: Record<string, string>, kind: Sentence['kind'] = 'table-row'): Sentence {
  const headers = Object.keys(cells);
  return { id: `${v}:${idx}`, docId: v, docVersionId: v, idx, sectionPath: [sheet], kind, text: headers.map((h) => `${h}: ${cells[h]}`).join('; '), hash: '', table: kind === 'table-row' ? { row: idx, headers, cells: headers.map((h) => cells[h]) } : undefined };
}
function shape(v: string, idx: number, text: string): Sentence {
  return { id: `${v}:${idx}`, docId: v, docVersionId: v, idx, sectionPath: [], kind: 'shape', text, hash: '' };
}

const layout: Sentence[] = [
  row('lay', 0, 'Cover', { Item: 'Format', Value: 'JSON event per directory entry over HTTPS; nightly snapshot as JSON Lines file' }),
  row('lay', 1, 'Cover', { Item: 'Version', Value: '0.4' }),
  row('lay', 2, 'Envelope', { Seq: '1', Element: 'eventId', Type: 'AN', 'Max Length': '36' }),
  row('lay', 3, 'Provider', { Seq: '1', Element: 'gender', Type: 'A', 'Max Length': '1', Values: 'M, F' }),
  row('lay', 4, 'Legacy Columns', { Column: 'B', 'Legacy Header': 'Sex', 'New Element': 'gender' }),
];
const diagram: Sentence[] = [
  shape('dia', 0, 'Current-state directory update by monthly roster'),
  shape('dia', 1, 'Dental Practice'),
  shape('dia', 2, 'Network Team'),
  shape('dia', 3, 'Practice reports a change by fax (next: Analyst keys the change; checks done)'),
  shape('dia', 4, 'Analyst keys the change; checks done (next: Rows loaded?)'),
  shape('dia', 5, 'Rows loaded? (next: Listing shown (Yes); Rejected rows e-mailed back (No))'),
  shape('dia', 6, 'Listing shown'),
  shape('dia', 7, 'Rejected rows e-mailed back (next: Analyst keys the change; checks done (Next month))'),
];
const files: SourceFile[] = [
  { docId: 'd1', name: 'layout.xlsx', format: 'xlsx', versionId: 'lay', primary: false, sentences: () => layout },
  { docId: 'd2', name: 'current.drawio', format: 'drawio', versionId: 'dia', primary: false, sentences: () => diagram },
];
const all = new Map([...layout, ...diagram].map((s) => [s.id, s]));

function graph(): Graph {
  const nodes: GraphNode[] = [
    node('IF-01', 'interface', 'Change log read', { direction: 'inbound', source: 'Master', target: 'Hub', protocol: '[to be confirmed]', format: '[to be confirmed]', frequency: 'Every 5 minutes', errorHandling: 'Retry', security: '[to be confirmed]' }),
    node('IF-02', 'interface', 'Directory event API to PDS', { direction: 'outbound', source: 'Hub', target: 'NVCA PDS', protocol: 'HTTPS API call', format: '[to be confirmed]; event with type', frequency: 'Near real time', errorHandling: 'Retry', security: 'Mutual TLS' }),
    node('IF-03', 'interface', 'Nightly full directory snapshot to PDS', { direction: 'outbound', source: 'Hub', target: 'NVCA PDS', protocol: '[to be confirmed]', format: '[to be confirmed] file', frequency: 'Daily', errorHandling: '[to be confirmed]', security: '[to be confirmed]' }),
    node('DE-001', 'data-element', 'eventId', { name: 'eventId', description: 'Event id.', dataType: 'alphanumeric', length: 36, required: true, pii: false, record: 'Envelope' }, ['lay:2']),
    node('DE-002', 'data-element', 'gender', { name: 'gender', description: 'Gender.', dataType: 'alpha', length: 1, required: false, pii: false, record: 'Provider', allowedValues: ['M = male', 'F = female'] }, ['lay:3']),
    node('MAP-001', 'mapping', 'eventId', { sourceSystem: 'Legacy roster', sourceField: '(none)', targetSystem: 'NVCA PDS directory feed', targetField: 'Envelope.eventId', transformation: 'Generate a new UUID in Hub.', rule: 'Exactly one per event.', changeFromCurrent: 'new' }, ['lay:2']),
    node('MAP-002', 'mapping', 'gender', { sourceSystem: 'Legacy roster', sourceField: 'Sex (column B)', targetSystem: 'NVCA PDS directory feed', targetField: 'Provider.gender', transformation: 'Take from Master.', changeFromCurrent: 'changed' }, ['lay:4', 'lay:3']),
    node('FLW-01', 'flow', 'Directory change (future state)', { description: '', state: 'future', steps: [
      { id: 's1', lane: 'Dental Practice', laneType: 'people', label: 'Practice reports a change by fax', kind: 'start', change: 'unchanged', next: [{ to: 's2' }] },
      { id: 's2', lane: 'Hub', laneType: 'system', label: 'Send event to PDS', kind: 'end', change: 'new', next: [] },
    ] }, ['dia:3', 'dia:4']),
  ];
  return buildGraph({ project, nodes, edges: [] as GraphEdge[], sources: { primaryVersionIds: new Set(), sentence: (id) => all.get(id), glossary: [], files } });
}

const text = (g: Graph, type: Parameters<typeof renderFromGraph>[1]) => JSON.stringify(renderFromGraph(g, type).blocks);

describe('interface control document', () => {
  it('links fields to the interfaces that send their layout, never to the unrelated inbound interface', () => {
    const f = interfaceFields(graph());
    expect(f.get('IF-01')!.layouts).toHaveLength(0);
    expect(f.get('IF-02')!.layouts.map((l) => l.name)).toEqual(['NVCA PDS directory feed']);
    expect(f.get('IF-02')!.sharedWith).toEqual(['IF-03']);
  });
  it('says plainly when no field list was supplied and fills formats and version from the cover sheet', () => {
    const t = text(graph(), 'icd');
    expect(t).toContain('No field list was supplied for this interface');
    expect(t).toContain('JSON event per directory entry over HTTPS; event with type');
    expect(t).toContain('Nightly snapshot as JSON Lines file');
    expect(t).toContain('Layout version 0.4');
    expect(t).toContain('To be confirmed by Information Security');
  });
});

describe('data dictionary', () => {
  it('shows valid values apart from format, n/a positions for a layout without them, and legacy lineage', () => {
    const blocks = renderFromGraph(graph(), 'data-dictionary').blocks;
    const layoutTable = blocks.find((b) => b.t === 'table' && b.columns.includes('Valid values') && b.rows.some((r) => r.cells[0] === 'DE-002'));
    expect(layoutTable && layoutTable.t === 'table' && layoutTable.rows[0].cells).toEqual(['DE-002', 'gender', 'Alpha', '1', 'n/a', 'n/a', 'No', 'Text, up to 1 character', 'M = male; F = female', 'No']);
    const t = JSON.stringify(blocks);
    expect(t).toContain('Legacy roster: Sex (column B)');
    expect(t).toContain('New field, no legacy source');
    expect(t).toContain('"sheet":"Provider layout"');
  });
});

describe('source-to-target mapping', () => {
  it('names the real source, the legacy format, the data path and writes rules as sentences', () => {
    const t = text(graph(), 'source-to-target');
    expect(t).not.toContain('(none)');
    expect(t).toContain('Derived (Hub)');
    expect(t).toContain('column B, type and length not stated');
    expect(t).toContain('Master to Hub');
    expect(t).toContain('Not specified field by field');
    expect(t).toContain('Envelope.eventId (MAP-001): exactly one per event.');
  });
});

describe('process flows', () => {
  it('reads the current-state diagram into steps, arrows and lanes, and compares it with the future state', () => {
    const g = graph();
    const [c] = currentStateFlows(g);
    expect(c.flow.title).toBe('Current-state directory update by monthly roster');
    expect(c.lanes).toEqual(['Dental Practice', 'Network Team']);
    const steps = c.flow.data.steps;
    expect(steps.map((s) => s.label)).toEqual(['Practice reports a change by fax', 'Analyst keys the change; checks done', 'Rows loaded?', 'Listing shown', 'Rejected rows e-mailed back']);
    expect(steps[2].kind).toBe('decision');
    expect(steps[2].next).toEqual([{ to: 'c4', label: 'Yes' }, { to: 'c5', label: 'No' }]);
    expect(steps[4].next).toEqual([{ to: 'c2', label: 'Next month' }]);
    expect(steps[0].lane).toBe('Dental Practice');
    const changes = compareFlows(g, [c]);
    expect(changes.find((r) => r.current === 'Practice reports a change by fax')?.change).toBe('Kept');
    expect(changes.find((r) => r.current === 'Rows loaded?')?.change).toBe('Removed');
    expect(changes.find((r) => r.change === 'Added')?.future).toBe('Send event to PDS');
  });
  it('shows current state, what changes and future state without a doubled state in the heading', () => {
    const t = text(graph(), 'process-flows');
    expect(t).toContain('"text":"Current State"');
    expect(t).toContain('"text":"What Changes"');
    expect(t).toContain('"text":"FLW-01 Directory change"');
    expect(t).not.toMatch(/\(future state\) \(Future State\)/i);
    expect(plainFlowTitle('Eligibility file intake (future state)')).toBe('Eligibility file intake');
  });
  it('exports current-state pages to draw.io with boxes sized to their labels', () => {
    const xml = flowsToDrawio(exportFlows(graph()) as GraphNode<FlowData>[]);
    expect(xml).toContain('name="CS-1 Current-state directory update by monthly roster"');
    const long = boxSize({ id: 'x', lane: 'L', laneType: 'people', label: 'A very long step label that needs several lines to fit inside the box without spilling', kind: 'step', change: 'new', next: [] });
    expect(long.h).toBeGreaterThan(60);
  });
});

// ---------------------------------------------------------------- round 2: lanes, stages, never-blank cells, derived targets

function withNodes(extra: GraphNode[], opts: { lanes?: Map<number, number>; sheet?: Sentence[] } = {}): Graph {
  const g = graph();
  const lay = [...layout, ...(opts.sheet ?? [])];
  const fs2: SourceFile[] = [
    { ...files[0], sentences: () => lay },
    { ...files[1], lanes: opts.lanes ? () => opts.lanes! : undefined },
  ];
  const map = new Map([...lay, ...diagram].map((x) => [x.id, x]));
  return buildGraph({ project, nodes: [...g.nodes, ...extra], edges: [] as GraphEdge[], sources: { primaryVersionIds: new Set(), sentence: (id) => map.get(id), glossary: [], files: fs2 } });
}

describe('swimlanes kept at intake', () => {
  const xml = `<mxfile><diagram name="P"><mxGraphModel><root><mxCell id="0"/><mxCell id="1" parent="0"/>
    <mxCell id="lane-1" value="Clearinghouse" style="swimlane" vertex="1" parent="1"/>
    <mxCell id="a" value="Upload file" vertex="1" parent="lane-1"/>
    <mxCell id="b" value="Load file" vertex="1" parent="1"/>
    <mxCell id="e" edge="1" source="a" target="b" parent="1"/></root></mxGraphModel></diagram></mxfile>`;
  it('records which lane each shape sits in without changing the stored sentences', () => {
    const seg = segment(parseDrawio(xml), { docId: 'd', docVersionId: 'v' });
    expect(seg.sentences.map((x) => x.text)).toEqual(['Clearinghouse', 'Upload file (next: Load file)', 'Load file']);
    expect(lanePairs(seg.shapes)).toEqual([{ idx: 1, laneIdx: 0 }]);
  });
  it('uses the recorded lanes for current-state steps', () => {
    const [c] = currentStateFlows(withNodes([], { lanes: new Map([[3, 1], [4, 2], [5, 2], [6, 1], [7, 2]]) }));
    expect(c.laneUnknown).toEqual([]);
    expect(c.flow.data.steps.map((x) => x.lane)).toEqual(['Dental Practice', 'Network Team', 'Network Team', 'Dental Practice', 'Network Team']);
  });
  it('counts a current step with no matching future step as removed, even when a future flow cites it', () => {
    const g = graph();
    const rows = compareFlows(g, currentStateFlows(g));
    const r = rows.find((x) => x.current === 'Analyst keys the change; checks done')!;
    expect(r.change).toBe('Removed');
    expect(r.flows).toEqual(['FLW-01']);
  });
  it('splits a long list into even runs of at most 8 items', () => {
    expect(flowStages([...Array(21).keys()]).map((x) => x.length)).toEqual([7, 7, 7]);
    expect(flowStages([...Array(8).keys()])).toHaveLength(1);
  });
});

describe('never-blank format and valid values', () => {
  it('reads a "See <sheet>" code list, moves a format out of Values, and leaves open items amber', () => {
    const sheet = [
      row('lay', 10, 'Provider', { Seq: '2', Element: 'specialtyCode', Type: 'AN', 'Max Length': '4', Values: 'See Codes' }),
      row('lay', 11, 'Codes', { Old: 'GEN', Description: 'General', 'New Code': 'DS01' }),
      row('lay', 12, 'Codes', { Old: 'ORT', Description: 'Orthodontist' }),
      row('lay', 13, 'Envelope', { Seq: '2', Element: 'latitude', Type: 'DEC', 'Max Length': '10', Values: '5 decimal places' }),
    ];
    const g = withNodes([
      node('DE-010', 'data-element', 'specialtyCode', { name: 'specialtyCode', description: '', dataType: 'alphanumeric', length: 4, required: true, pii: false, record: 'Provider' }, ['lay:10']),
      node('DE-011', 'data-element', 'Specialty Code', { name: 'Specialty Code', description: '', dataType: 'alphanumeric', length: 4, required: true, pii: false, record: 'Extract' }),
      node('DE-012', 'data-element', 'latitude', { name: 'latitude', description: '', dataType: 'decimal', length: 10, required: true, pii: false, record: 'Envelope' }, ['lay:13']),
      node('DE-013', 'data-element', 'startDate', { name: 'startDate', description: '', dataType: 'date', length: 10, required: true, pii: false, record: 'Provider' }),
      node('DE-014', 'data-element', 'licenseState', { name: 'licenseState', description: '', dataType: 'alpha', length: 2, required: true, pii: false, record: 'Provider' }),
    ], { sheet });
    const fill = elementFills(g);
    const code = fill(g.get('DE-010')!);
    expect(code.values).toBe('DS01 = General; ORT has no New Code yet (to be confirmed by the Data Analyst)');
    expect(code.open).toBe(true);
    expect(fill(g.get('DE-011')!).values).toContain('(as specialtyCode, DE-010)');
    expect(fill(g.get('DE-012')!)).toEqual({ format: '5 decimal places', values: 'No fixed list', open: false });
    expect(fill(g.get('DE-013')!)).toEqual({ format: 'Not stated; to be confirmed by the Data Analyst', values: 'No fixed list', open: true });
    expect(fill(g.get('DE-014')!).values).toBe('Not stated; to be confirmed by the Data Analyst');
    expect(fill(g.get('DE-001')!).format).toBe('UUID'); // stated in its mapping: "Generate a new UUID"
  });
  it('reads code lists from mapping text', () => {
    expect(codesIn('Translate: GEN to DS01, PED to DS02. ORT is [to be confirmed].')).toEqual(['DS01', 'DS02']);
    expect(codesIn('Must be one of ADD, CHG or TRM.')).toEqual(['ADD', 'CHG', 'TRM']);
    expect(codesIn('Take from Master.')).toEqual([]);
  });
});

describe('fields and targets named by requirements', () => {
  const req = (id: string, statement: string) => node(id, 'requirement', statement, { statement, type: 'functional', priority: 'must' });
  it('seeds an interface field list from a requirement that names counts', () => {
    const f = fieldsFromRequirements([req('REQ-078', 'The system shall report in the acknowledgement file the number of detail records received, accepted, rejected and held in suspense.')] as never);
    expect(f.map((x) => x.name)).toEqual(['Detail records received', 'Detail records accepted', 'Detail records rejected', 'Detail records held in suspense']);
  });
  it('reads a derived target and its source fields', () => {
    const g = withNodes([req('REQ-043', 'The system shall derive the NVCA PDS benefit package from the plan code and employer group number on each record.')]);
    const [t] = derivedTargets(g, ['NVCA PDS', 'Hub', 'Master']);
    expect(t).toMatchObject({ system: 'NVCA PDS', field: 'benefit package', from: ['plan code', 'employer group number'] });
  });
});

describe('onward targets and paired flow changes', () => {
  it('takes a downstream column from a stored specification table and keeps it open', () => {
    const sec = node('SEC-6', 'section', '6. Mapping', { docType: 'tech-spec', sectionKey: '6', heading: '6. Mapping', order: 6, carried: 'new', body: [
      { id: 'h', t: 'h', level: 2, text: '6.3 Load to NVCA PDS' },
      { id: 't', t: 'table', columns: ['Field', 'NVCA PDS column', 'Load transformation'], rows: [
        { cells: ['gender', 'PRV.GENDER_CD', 'Translated (carried from the prior-generation specification; confirm)'], refs: ['MAP-002'] },
        { cells: ['eventId', 'Not defined', 'The graph does not say where it loads'], refs: ['MAP-001'] },
      ] },
    ] });
    const g = withNodes([sec]);
    const t = onwardTargets(g, 'NVCA PDS', g.kind('mapping') as never);
    expect(t.get('MAP-002')).toMatchObject({ target: 'PRV.GENDER_CD', rule: 'Translated', open: true, where: 'Technical specification section 6.3, carried from the prior-generation specification' });
    expect(t.get('MAP-001')).toMatchObject({ target: '', rule: 'The design does not say where it loads' });
  });
  it('pairs a CHANGED step with the current step in the same lane, so the table matches the diagram markers', () => {
    const g = withNodes([
      node('FLW-02', 'flow', 'Rejects (future state)', { description: '', state: 'future', steps: [
        { id: 'a', lane: 'Network Team', laneType: 'people', label: 'Analyst corrects record in work queue', kind: 'task', change: 'changed', next: [{ to: 'b' }] },
        { id: 'b', lane: 'Hub', laneType: 'system', label: 'Load record', kind: 'end', change: 'new', next: [] },
      ] }),
    ], { lanes: new Map([[3, 1], [4, 2], [5, 2], [6, 1], [7, 2]]) });
    const rows = compareFlows(g, currentStateFlows(g));
    const changed = rows.filter((r) => r.change === 'Changed');
    expect(changed).toHaveLength(1);
    expect(changed[0]).toMatchObject({ current: 'Analyst keys the change; checks done', future: 'Analyst corrects record in work queue' });
    expect(rows.filter((r) => r.change === 'Added')).toHaveLength(2);
  });
  it('keeps a long diagram label whole on one logical line (Mermaid wraps it) and cuts only past the room', () => {
    const l = shortLabel('Enrollment Operations Analyst Training and Work Queue Readiness', 28);
    expect(l).toBe('Enrollment Operations Analyst Training and Work Queue Readiness');
    expect(mermaidText(`CMP-36 ${l}`)).not.toContain('<br/>');
    expect(shortLabel('word '.repeat(40), 20)).toMatch(/\.\.\.$/);
  });
});
