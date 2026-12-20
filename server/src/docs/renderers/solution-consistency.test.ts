// Every design document names the same solution and the same parties as the context diagram (context-diagram.ts,
// parties.ts): the component inventory, the dependency map, the low-level design and the trust-boundary diagram.
// The graph is VCEF in miniature: the system most interfaces touch (DENTRAC) is not one of the solution's own systems,
// and the interface ends include an own system's named part and a team's queue.
import { describe, it, expect } from 'vitest';
import type { DocBlock, GraphNode, GraphEdge, NodeKind, EdgeType, Project } from '../../../../shared/types.ts';
import { buildGraph, type Graph } from '../graph.ts';
import { renderFromGraph } from '../registry.ts';
import { fixtureSettings } from '../fixture.ts';
import { componentModel, systemRoles, componentsBySystemOrdered, UNASSIGNED_SYSTEM } from './component-inventory.ts';
import { componentDiagrams } from './dependency-map.ts';
import { insideParties, trustBoundaryFlow } from './release-diagrams.ts';
import { contextModel, contextRows } from './context-diagram.ts';

const AT = '2027-01-04T09:00:00.000Z';

function graph(build: (n: (id: string, kind: NodeKind, title: string, data: unknown) => void, e: (from: string, to: string, type: EdgeType) => void) => void): Graph {
  const nodes: GraphNode[] = [];
  const edges: GraphEdge[] = [];
  build(
    (id, kind, title, data) => nodes.push({ id, projectId: 'p', kind, title, data, status: 'draft', origin: 'generated', confidence: 'high', assumption: false, citations: [], humanEdited: false, stage: 'design', createdAt: AT, updatedAt: AT, updatedBy: 'u', rev: 1 }),
    (from, to, type) => edges.push({ id: `e${edges.length}`, projectId: 'p', from, to, type }),
  );
  const project: Project = { id: 'p', key: 'TST', name: 'Test Feed', description: 'x', createdAt: AT, updatedAt: AT, createdBy: 'u', settings: fixtureSettings() };
  return buildGraph({ project, nodes, edges });
}

const ifd = (direction: string, source: string, target: string) => ({ direction, source, target, protocol: 'SFTP', format: 'File', frequency: 'Daily', errorHandling: 'Retry once.', security: 'SFTP with keys' });
const cmp = (system: string, changeType: string, type = 'code') => ({ type, description: 'Does the work.', system, changeType, effortDays: 2 });

function feed(): Graph {
  return graph((n, e) => {
    n('IF-01', 'interface', 'Encounter file', ifd('outbound', 'ENB', 'NVCA EDR'));
    n('IF-02', 'interface', 'Acknowledgement', ifd('inbound', 'NVCA EDR', 'RSL'));
    n('IF-03', 'interface', 'Claims extract', ifd('inbound', 'DENTRAC', 'ENB'));
    n('IF-04', 'interface', 'Balancing totals', ifd('inbound', 'DENTRAC', 'ENB balancing control'));
    n('IF-05', 'interface', 'Warehouse feed', ifd('outbound', 'DENTRAC', 'Warehouse'));
    n('IF-06', 'interface', 'Rejected claims', ifd('outbound', 'DENTRAC', 'Claims Operations queue'));
    n('CMP-01', 'component', 'Encounter builder', cmp('ENB', 'new'));
    n('CMP-02', 'component', 'Balancing check', cmp('ENB', 'new'));
    n('CMP-03', 'component', 'Response loader', cmp('RSL', 'new'));
    n('CMP-04', 'component', 'Claims extract change', cmp('DENTRAC', 'changed', 'data'));
    n('CMP-05', 'component', 'Rejected-claims procedure', cmp('Claims Operations', 'new', 'business-process'));
    n('CMP-06', 'component', 'Archive', cmp('[to be confirmed]', 'new', 'infrastructure'));
    e('CMP-02', 'CMP-01', 'depends-on'); e('CMP-03', 'CMP-01', 'depends-on'); e('CMP-01', 'CMP-04', 'depends-on'); e('CMP-05', 'CMP-03', 'depends-on');
    // enough ENB and RSL work that the dependency pictures are split into parts, with an overview
    for (let k = 7; k <= 14; k++) {
      const id = `CMP-${String(k).padStart(2, '0')}`;
      n(id, 'component', `Step ${k}`, cmp(k <= 11 ? 'ENB' : 'RSL', 'new'));
      e(id, k === 7 || k === 12 ? 'CMP-02' : `CMP-${String(k - 1).padStart(2, '0')}`, 'depends-on');
    }
    for (const [r, c, i] of [['REQ-01', 'CMP-01', 'IF-01'], ['REQ-02', 'CMP-03', 'IF-02'], ['REQ-03', 'CMP-04', 'IF-03'], ['REQ-04', 'CMP-02', 'IF-04']] as const) {
      n(r, 'requirement', r, { statement: 'The system shall exchange the file.', type: 'functional', priority: 'must' });
      e(r, c, 'derives'); e(r, i, 'derives');
    }
  });
}

const rowsOf = (blocks: DocBlock[], id: string) => {
  const t = blocks.find((b) => b.id === id);
  if (!t || t.t !== 'table') throw new Error(`no table ${id}`);
  return t.rows;
};
const labels = (code: string) => [...code.matchAll(/^\s+\w+(?:\[\[|\(\[|\[)"([^"<]*)/gm)].map((m) => m[1].replace(/ \(this solution\)$/, ''));

describe('one solution and one set of parties across the design documents', () => {
  const g = feed();
  const cm = contextModel(g)!;
  const names = new Set(contextRows(cm).map((r) => r.name));

  it('the context diagram frames ENB and RSL, not the most connected system', () => {
    expect(cm.own).toEqual(['ENB', 'RSL']);
    expect(names.has('DENTRAC')).toBe(true);
    expect([...names].some((s) => /queue|balancing control/.test(s))).toBe(false);
  });

  it('the component model and the system roles take the solution from the context diagram', () => {
    const m = componentModel(g);
    expect(m.own).toEqual(cm.own);
    expect(m.solution).toBe(cm.main);
    const roles = systemRoles(g, m);
    expect(roles.filter((r) => r.solution).map((r) => r.system)).toEqual(cm.own);
    expect(roles.find((r) => r.system === 'DENTRAC')!.role).not.toMatch(/^The solution/);
    for (const r of roles) expect(r.system === UNASSIGNED_SYSTEM || names.has(r.system), r.system).toBe(true);
    expect(roles.find((r) => r.system === 'Claims Operations')!.kind).toBe('people');
    expect(componentsBySystemOrdered(g, m).map(([s]) => s)).toEqual(['ENB', 'RSL', 'Claims Operations', 'DENTRAC', UNASSIGNED_SYSTEM]);
  });

  it('the component inventory names the context diagram\'s systems and solution', () => {
    const blocks = renderFromGraph(g, 'component-inventory').blocks;
    const systems = new Set(rowsOf(blocks, 'component-inventory:table:inventory').map((r) => r.cells[3]).filter((s) => s !== ''));
    for (const s of systems) expect(s === UNASSIGNED_SYSTEM || names.has(String(s)), String(s)).toBe(true);
    const summary = blocks.find((b) => b.id === 'component-inventory:p:summary-systems');
    expect(summary && summary.t === 'p' && summary.text).toMatch(/^The solution's own systems are ENB and RSL, as in the High-Level Design's context diagram/);
  });

  it('the low-level design marks the same solution and names interface ends by their party', () => {
    const blocks = renderFromGraph(g, 'lld').blocks;
    const heads = blocks.filter((b) => b.t === 'h' && b.id.startsWith('lld:h:system:')).map((b) => (b.t === 'h' ? b.text : ''));
    expect(heads).toEqual(['ENB (this solution)', 'RSL (this solution)', 'Claims Operations', 'DENTRAC', UNASSIGNED_SYSTEM]);
    const cmp02 = rowsOf(blocks, 'lld:table:cmp:CMP-02');
    expect(cmp02.find((r) => r.cells[0] === 'Inputs')!.cells[1]).toBe('IF-04 Balancing totals (from DENTRAC)');
    const cmp04 = rowsOf(blocks, 'lld:table:cmp:CMP-04');
    expect(cmp04.find((r) => r.cells[0] === 'Outputs')!.cells[1]).toBe('IF-03 Claims extract (to ENB)');
  });

  it('the dependency map overview marks every own system and draws parties under the context diagram\'s names', () => {
    const m = componentModel(g);
    const set = componentDiagrams(g, m, true, 6);
    expect(set.diagrams.length).toBeGreaterThan(1);
    const code = set.overview!.code;
    expect(code).toMatch(/\[\["ENB \(this solution\)/);
    expect(code).toMatch(/\[\["RSL \(this solution\)/);
    expect(code).not.toMatch(/DENTRAC \(this solution\)/);
    expect(code).toMatch(/\(\["Claims Operations<br\/>/); // a team is a rounded box, as in the context diagram
    for (const l of labels(code)) expect(l === UNASSIGNED_SYSTEM || names.has(l), l).toBe(true);
    for (const d of set.diagrams) for (const s of d.systems) expect(s === UNASSIGNED_SYSTEM || names.has(s), s).toBe(true);
  });

  it('the trust-boundary diagram folds a named part and a queue into their party and keeps one arrow per interface', () => {
    const inside = insideParties(g);
    expect([...inside].sort()).toEqual(['Claims Operations', 'DENTRAC', 'ENB', 'RSL']);
    const flow = trustBoundaryFlow(g, () => true);
    for (const p of [...flow.inside, ...flow.outside]) expect(names.has(p), p).toBe(true);
    expect(flow.outside.sort()).toEqual(['NVCA EDR', 'Warehouse']);
    const code = flow.codes.join('\n');
    expect(code).not.toMatch(/queue|balancing control/);
    expect((code.match(/linkStyle \d+/g) ?? []).length).toBe(6);
  });
});
