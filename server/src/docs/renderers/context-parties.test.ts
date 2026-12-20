// Who a party is (parties.ts) and how the shared context diagram and the HLD's Systems and Parties table draw it
// (context-diagram.ts, hld.ts). Graphs are small and shaped like the four sample projects.
import { describe, it, expect } from 'vitest';
import type { GraphNode, GraphEdge, NodeKind, EdgeType, Project } from '../../../../shared/types.ts';
import { buildGraph, type Graph } from '../graph.ts';
import { renderFromGraph } from '../registry.ts';
import { fixtureSettings } from '../fixture.ts';
import { canonicalParty, partyKind, partyLabel, partyIndex } from './parties.ts';
import { contextModel, contextPictures, contextIntro, contextRows } from './context-diagram.ts';

const AT = '2027-01-04T09:00:00.000Z';

function graph(build: (n: (id: string, kind: NodeKind, title: string, data: unknown) => void, e: (from: string, to: string, type: EdgeType) => void) => void): Graph {
  const nodes: GraphNode[] = [];
  const edges: GraphEdge[] = [];
  build(
    (id, kind, title, data) => nodes.push({ id, projectId: 'p', kind, title, data, status: 'draft', origin: 'generated', confidence: 'high', assumption: false, citations: [], humanEdited: false, stage: 'design', createdAt: AT, updatedAt: AT, updatedBy: 'u', rev: 1 }),
    (from, to, type) => edges.push({ id: `e${edges.length}`, projectId: 'p', from, to, type }),
  );
  const project: Project = { id: 'p', key: 'TST', name: 'Test', description: 'x', createdAt: AT, updatedAt: AT, createdBy: 'u', settings: fixtureSettings() };
  return buildGraph({ project, nodes, edges });
}

const ifd = (source: string, target: string) => ({ direction: 'outbound', source, target, protocol: 'SFTP', format: 'File', frequency: 'Daily', errorHandling: 'x', security: 'x' });
const cmp = (system: string, changeType: string, type = 'code') => ({ type, description: 'Does the work.', system, changeType });
const step = (id: string, lane: string, laneType: string) => ({ id, lane, laneType, label: `Step ${id}`, kind: 'step', change: 'new', next: [] });

/** VEEF and HEFI in miniature: one operations team reached through its queue, reporting area and on-call analyst. */
function intake(): Graph {
  return graph((n) => {
    n('IF-01', 'interface', 'Daily change file', ifd('NVCA', 'EIS'));
    n('IF-02', 'interface', 'Reconciliation report', ifd('EIS', 'Enrollment Operations reporting area'));
    n('IF-03', 'interface', 'Work item creation', ifd('EIS', 'Enrollment Operations work queue ([to be confirmed])'));
    n('IF-04', 'interface', 'Missing-file alert', ifd('EIS', 'Enrollment Operations on-call analyst'));
    n('IF-05', 'interface', 'Recovery work items', ifd('EIS', 'Claims Operations queue'));
    n('IF-06', 'interface', 'Member update', ifd('EIS', 'DENTRAC (via MUI)'));
    n('IF-07', 'interface', 'Suspense notice', ifd('EIS', 'Employer group file contact'));
    n('IF-08', 'interface', 'Failed event alert', ifd('EIS', 'Integration support team'));
    n('IF-09', 'interface', 'Held-file notice', ifd('EIS', 'Ops queue'));
    n('CMP-01', 'component', 'Intake', cmp('EIS', 'new'));
    n('CMP-02', 'component', 'Rules', cmp('EIS', 'new', 'configuration'));
    n('CMP-03', 'component', 'Reconciliation procedure', cmp('Enrollment Operations', 'new', 'business-process'));
    n('CMP-04', 'component', 'Recovery procedure', cmp('Claims Operations', 'new', 'business-process'));
    n('CMP-05', 'component', 'Coverage data', cmp('DENTRAC', 'changed', 'data'));
    n('CMP-06', 'component', 'Gateway route', cmp('SXG', 'changed', 'infrastructure'));
    n('CMP-07', 'component', 'Old extract', cmp('VEES', 'retired', 'interface'));
    n('FLW-01', 'flow', 'Main', { state: 'future', description: 'x', steps: [
      step('S1', 'NVCA', 'people'), step('S2', 'EIS', 'system'), step('S3', 'NVCA Identity Management', 'people'),
      step('S4', 'Enrollment Operations', 'people'), step('S5', 'Enrollment Operations exception queue', 'process'),
      step('S6', 'DENTRAC on-call engineer', 'people'), step('S7', 'Employer Group', 'people'), step('S8', 'Held-file review', 'process'),
      step('S9', 'Network Management data queue', 'process'), step('S10', 'Business sponsor', 'people'),
    ] });
  });
}

/** VPDF and VCEF in miniature: systems named after an organisation's code, and an interface being retired. */
function outbound(): Graph {
  return graph((n, e) => {
    n('IF-01', 'interface', 'Directory event API', ifd('DPUB', 'NVCA PDS'));
    n('IF-02', 'interface', 'Adequacy extract', ifd('DPUB', 'NVCA'));
    n('IF-03', 'interface', 'Encounter file', ifd('DPUB', 'NVCA EDR (via SXG)'));
    n('IF-04', 'interface', 'Address service call', ifd('DPUB', 'Cedar Ridge address service'));
    n('IF-05', 'interface', 'Licence expiry list', ifd('DPUB', 'Cedar Ridge Network Management'));
    n('IF-06', 'interface', 'Weekly warehouse feed', ifd('DENTRAC', 'Warehouse'));
    n('IF-07', 'interface', 'Payment register', ifd('DENTRAC', 'DPUB balancing control'));
    n('CMP-01', 'component', 'Publisher', cmp('DPUB', 'new'));
    n('CMP-02', 'component', 'EDR intake', cmp('NVCA EDR', 'new', 'interface'));
    n('CMP-03', 'component', 'Network procedure', cmp('Cedar Ridge Network Management', 'new', 'business-process'));
    n('CMP-04', 'component', 'Claims data', cmp('DENTRAC', 'reused', 'data'));
    n('CMP-05', 'component', 'Retire weekly extract and warehouse feed', cmp('DENTRAC', 'retired', 'interface'));
    n('CMP-06', 'component', 'Gateway route', cmp('SXG', 'changed', 'infrastructure'));
    n('REQ-001', 'requirement', 'r', { statement: 'The daily feed shall replace the weekly warehouse feed.', type: 'constraint', priority: 'must' });
    e('REQ-001', 'CMP-05', 'derives'); e('REQ-001', 'IF-06', 'derives');
    n('FLW-01', 'flow', 'Main', { state: 'future', description: 'x', steps: [
      step('S1', 'NVCA PDS', 'system'), step('S2', 'NVCA Directory Team', 'people'), step('S3', 'DPUB', 'system'), step('S4', 'Integration support team', 'people'),
    ] });
  });
}

describe('party names: one real party, one name (parties.ts)', () => {
  it('folds a queue, reporting area, on-call analyst or file contact of a known party into that party, keeping the qualifier', () => {
    const g = intake();
    expect(canonicalParty('Enrollment Operations reporting area', g)).toMatchObject({ name: 'Enrollment Operations', qualifier: 'reporting area' });
    expect(canonicalParty('Enrollment Operations work queue ([to be confirmed])', g)).toMatchObject({ name: 'Enrollment Operations', qualifier: 'to be confirmed, work queue' });
    expect(canonicalParty('Enrollment Operations on-call analyst', g)).toMatchObject({ name: 'Enrollment Operations', qualifier: 'on-call analyst' });
    expect(canonicalParty('Claims Operations queue', g)).toMatchObject({ name: 'Claims Operations', qualifier: 'queue' });
    expect(canonicalParty('Employer group file contact', g)).toMatchObject({ name: 'Employer Group', qualifier: 'file contact' });
    expect(canonicalParty('Enrollment Operations exception queue', g).name).toBe('Enrollment Operations'); // a process lane too
    expect(canonicalParty('DENTRAC (via MUI)', g)).toMatchObject({ name: 'DENTRAC', qualifier: 'via MUI' });
  });

  it('does not fold a name whose head is not a known party, or a system\'s people into the system', () => {
    const g = intake();
    expect(canonicalParty('Ops queue', g).name).toBe('Ops queue');
    expect(canonicalParty('Integration support team', g).name).toBe('Integration support team');
    expect(canonicalParty('Network Management data queue', g).name).toBe('Network Management data queue');
    expect(canonicalParty('DENTRAC on-call engineer', g).name).toBe('DENTRAC on-call engineer');
    expect(canonicalParty('NVCA Identity Management', g).name).toBe('NVCA Identity Management');
    const o = outbound();
    expect(canonicalParty('NVCA PDS', o).name).toBe('NVCA PDS');
    expect(canonicalParty('NVCA EDR (via SXG)', o).name).toBe('NVCA EDR');
    expect(canonicalParty('Cedar Ridge address service', o).name).toBe('Cedar Ridge address service');
    expect(canonicalParty('Cedar Ridge Network Management', o).name).toBe('Cedar Ridge Network Management');
  });

  it('folds a named part of an own system into it, but never a route through one', () => {
    const o = outbound();
    expect(canonicalParty('DPUB balancing control', o)).toMatchObject({ name: 'DPUB', qualifier: 'balancing control' });
    expect(partyIndex(o).all().find((p) => p.name === 'DPUB')!.own).toBe(true);
  });

  it('decides each party\'s kind once: system, people, organisation or retired system', () => {
    const g = intake();
    expect(partyKind('NVCA', g)).toBe('organisation'); // other parties are named after it
    expect(partyKind('NVCA Identity Management', g)).toBe('people');
    expect(partyKind('Enrollment Operations queue', g)).toBe('people');
    expect(partyKind('DENTRAC', g)).toBe('system');
    expect(partyKind('DENTRAC on-call engineer', g)).toBe('people');
    expect(partyKind('Employer Group', g)).toBe('organisation'); // exchanges data, and its people act in the flows
    expect(partyKind('VEES', g)).toBe('retired');
    expect(partyKind('Held-file review', g)).toBeUndefined(); // a process lane is not a party
    const o = outbound();
    expect(partyKind('NVCA', o)).toBe('organisation');
    expect(partyKind('NVCA PDS', o)).toBe('system');
    expect(partyKind('NVCA Directory Team', o)).toBe('people');
    expect(partyKind('Cedar Ridge address service', o)).toBe('system');
    expect(partyKind('Warehouse', o)).toBe('system'); // the feed retires, the warehouse does not
    expect(partyIndex(o).all().find((p) => p.name === 'NVCA EDR')!.parent).toBe('NVCA');
  });

  it('labels a lane by the party and its kind', () => {
    const g = intake();
    expect(partyLabel('NVCA', g)).toBe('NVCA (organisation)');
    expect(partyLabel('Enrollment Operations work queue', g)).toBe('Enrollment Operations (people)');
    expect(partyLabel('NVCA Identity Management', g)).toBe('NVCA Identity Management (people, NVCA)');
    expect(partyLabel('Held-file review', g)).toBe('Held-file review');
  });
});

describe('the context diagram draws each party once, by its kind', () => {
  it('draws one Enrollment Operations, reached by three interfaces, as a team', () => {
    const m = contextModel(intake())!;
    expect(m.parties.map((p) => p.name).sort()).toEqual(['Claims Operations', 'DENTRAC', 'Employer Group', 'Enrollment Operations', 'Integration support team', 'NVCA', 'Ops queue']);
    expect(m.parties.find((p) => p.name === 'Enrollment Operations')).toMatchObject({ kind: 'people', interfaces: ['IF-02', 'IF-03', 'IF-04'] });
    const code = contextPictures(m)[0].code;
    expect(code.match(/Enrollment Operations/g)).toHaveLength(1);
    expect(code).toMatch(/p\d+\(\["Enrollment Operations"\]\)/);
    expect(code).toContain('IF-02 Reconciliation report (reporting area)');
    expect(code).not.toMatch(/"Claims Operations queue"|"Enrollment Operations work queue"/);
  });

  it('draws a team named after an organisation inside that organisation\'s frame, never as a separate person', () => {
    const m = contextModel(intake())!;
    expect(m.people).toEqual(['Business sponsor', 'DENTRAC on-call engineer', 'NVCA Identity Management']);
    const code = contextPictures(m)[0].code;
    expect(code).toMatch(/subgraph g0\["NVCA \(organisation\)"\]\n {4}p\d+\["NVCA"\]\n {4}h\d+\(\["NVCA Identity Management"\]\)\n {2}end/);
    expect(code).toMatch(/p\d+ -->\|"IF-01 Daily change file"\| own0/);
    expect(contextIntro(m)).toContain('groups an organisation with the systems and teams named after it (NVCA)');
  });

  it('groups NVCA PDS and NVCA EDR with NVCA, and draws a system no interface names on a dotted line', () => {
    const m = contextModel(outbound())!;
    const code = contextPictures(m)[0].code;
    expect(code).toMatch(/subgraph g0\["NVCA \(organisation\)"\]\n(?: {4}\w+(?:\["NVCA(?: PDS| EDR)?"\]|\(\["NVCA Directory Team"\]\))\n){4} {2}end/);
    expect(m.unlinked).toEqual([{ name: 'SXG', change: 'changed', via: ['IF-03'], components: ['CMP-06'] }]);
    expect(code).toMatch(/(?:own0|u0) -\.-\|"IF-03 passes through it"\| (?:u0|own0)/);
  });

  it('draws an interface being retired as a red dotted arrow, without making its receiver a retired system', () => {
    const m = contextModel(outbound())!;
    expect(m.edges.find((e) => e.id === 'IF-06')).toMatchObject({ retired: true, way: 'between' });
    expect(m.parties.find((p) => p.name === 'Warehouse')!.kind).toBe('system');
    const code = contextPictures(m)[0].code;
    expect(code).toMatch(/p\d+ -\.->\|"IF-06 Weekly warehouse feed \(retiring\)"\| p\d+/);
    expect(code).toMatch(/linkStyle \d+ stroke:#b91c1c/);
    expect(contextIntro(m)).toContain('an interface being retired (IF-06)');
  });

  it('captions the figure with a real title, not the section heading', () => {
    expect(contextPictures(contextModel(outbound())!)[0].code).toMatch(/^---\ntitle: "Context diagram: who and what surrounds DPUB"\n---\nflowchart LR/);
  });
});

describe('the HLD Systems and Parties table comes from the same model as the diagram', () => {
  it('lists exactly the diagram\'s systems and parties, with the same names, kinds and solution', () => {
    const g = intake();
    const doc = renderFromGraph(g, 'hld');
    const t = doc.blocks.find((b) => b.id === 'hld:table:systems');
    if (!t || t.t !== 'table') throw new Error('no systems table');
    expect(t.columns).toEqual(['System or party', 'Kind', 'Role in this project', 'Components', 'Interfaces']);
    const names = t.rows.map((r) => r.cells[0].replace(/ \(also named .*\)$/, ''));
    expect(names).toEqual(contextRows(contextModel(g)!).map((r) => r.name));
    expect(t.rows.filter((r) => r.cells[1] === 'System (this solution)').map((r) => r.cells[0])).toEqual(['EIS']);
    expect(t.rows.find((r) => r.cells[0].startsWith('Enrollment Operations'))!.cells[0]).toBe('Enrollment Operations (also named Enrollment Operations reporting area, Enrollment Operations work queue and Enrollment Operations on-call analyst)');
    expect(names).not.toContain('Claims Operations queue');
    expect(names).not.toContain('DENTRAC (via MUI)');
    expect(t.rows.find((r) => r.cells[0] === 'VEES')!.cells[1]).toBe('Retired system');
  });

  it('never calls a system outside the frame the solution', () => {
    // DENTRAC has the most components, but the frame holds DPUB, where the code is built
    const g = graph((n) => {
      n('IF-01', 'interface', 'Claims data', ifd('DENTRAC', 'DPUB'));
      n('CMP-01', 'component', 'Publisher', cmp('DPUB', 'new'));
      for (let i = 2; i <= 6; i++) n(`CMP-0${i}`, 'component', `Access ${i}`, cmp('DENTRAC', 'changed', 'data'));
    });
    const doc = renderFromGraph(g, 'hld');
    const t = doc.blocks.find((b) => b.id === 'hld:table:systems');
    if (!t || t.t !== 'table') throw new Error('no systems table');
    for (const r of t.rows) expect(r.cells[2].startsWith('This solution') || r.cells[2].startsWith('The solution')).toBe(r.cells[0] === 'DPUB');
  });
});
