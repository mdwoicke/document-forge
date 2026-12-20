// Impact pins on the fixture flow FLW-01: candidates and trays, a clear placement and its reason, an item left on the
// whole flow, numbering, amber, a person's move, set-aside, a move whose step is gone, stable output, and the draw.io
// option (off: the file is unchanged; on: pin cells that parse as XML).
import { describe, it, expect } from 'vitest';
import { createHash } from 'node:crypto';
import { XMLParser, XMLValidator } from 'fast-xml-parser';
import { eligibilityFixture } from '../docs/fixture.ts';
import { buildGraph, type Graph } from '../docs/graph.ts';
import type { ComponentData, FlowData, GraphNode } from '../../../shared/types.ts';
import { flowCandidates, flowPins, allPins, dayWords } from './pins.ts';
import type { PinMove } from './moves.ts';
import { flowsToDrawio } from '../export/drawio.ts';

/** The fixture as it is: only REQ-001 derives FLW-01. */
function baseGraph(): Graph {
  const f = eligibilityFixture();
  return buildGraph({ project: f.project, nodes: f.repo.nodeList, edges: f.repo.edgeList });
}

/** Every requirement derives FLW-01, plus a business-process component with no citation behind it. */
function fullGraph(): Graph {
  const f = eligibilityFixture();
  for (let i = 2; i <= 12; i++) f.repo.addEdge(f.project.id, `REQ-${String(i).padStart(3, '0')}`, 'FLW-01', 'derives');
  f.repo.createNode<ComponentData>(f.project.id, {
    id: 'CMP-09', kind: 'component', title: 'Daily summary routine', stage: 'design',
    data: { type: 'business-process', description: 'Operations read the daily intake summary each morning.', system: 'Enrollment Operations', changeType: 'new' },
  }, 'u-author');
  f.repo.addEdge(f.project.id, 'REQ-012', 'CMP-09', 'derives');
  return buildGraph({ project: f.project, nodes: f.repo.nodeList, edges: f.repo.edgeList });
}

const flowOf = (g: Graph) => g.get<FlowData>('FLW-01') as GraphNode<FlowData>;
const itemOf = (g: Graph, id: string, moves: PinMove[] = []) => {
  const fp = flowPins(g, flowOf(g), moves);
  for (const p of fp.pins) { const i = p.items.find((x) => x.id === id); if (i) return { pin: p, item: i, fp }; }
  return { pin: undefined, item: fp.setAside.find((x) => x.id === id), fp };
};

describe('impact pins', () => {
  it('finds the items tied to the flow through its requirements', () => {
    const g = baseGraph();
    const c = flowCandidates(g, flowOf(g));
    expect(c.map((x) => x.node.id)).toEqual(['CMP-01', 'IF-01', 'STO-001']);
    expect(c.every((x) => x.item.reqIds.join() === 'REQ-001')).toBe(true);
  });

  it('sorts candidates into trays and leaves out answered questions, data elements and unrelated items', () => {
    const g = fullGraph();
    const c = flowCandidates(g, flowOf(g));
    const ids = c.map((x) => x.node.id);
    expect(ids).toEqual(expect.arrayContaining(['STO-001', 'STO-006', 'CMP-01', 'CMP-04', 'CMP-09', 'IF-01', 'IF-02', 'MAP-001', 'MAP-004', 'Q-01', 'Q-02', 'Q-03', 'RSK-01']));
    for (const gone of ['Q-04', 'RSK-02', 'RSK-03', 'DE-002', 'EPI-01', 'FEA-01', 'SUB-001', 'REQ-001', 'TC-0001']) expect(ids).not.toContain(gone);
    const tray = Object.fromEntries(c.map((x) => [x.node.id, x.item.tray]));
    expect(tray).toMatchObject({ 'CMP-01': 'config', 'MAP-001': 'config', 'CMP-09': 'business', 'CMP-02': 'technical', 'IF-01': 'technical', 'STO-002': 'technical', 'Q-01': 'irad', 'RSK-01': 'irad' });
    const q1 = c.find((x) => x.node.id === 'Q-01')!.item;
    expect(q1).toMatchObject({ open: true, blocking: true, reqIds: ['REQ-008'] });
    expect(c.find((x) => x.node.id === 'STO-002')!.item.reqIds).toEqual(['REQ-003', 'REQ-004', 'REQ-005', 'REQ-011']);
  });

  it('places an item on the step it clearly matches and says why', () => {
    const g = fullGraph();
    const { pin, item } = itemOf(g, 'STO-002');
    expect(pin!.stepId).toBe('s4');
    expect(item).toMatchObject({ placement: 'suggested', suggestedStepId: 's4' });
    expect(item!.why).toMatch(/^Shares 'validate'/);
    expect(item!.why).toContain('is validate work');
    const cmp = itemOf(g, 'CMP-03');
    expect(cmp.pin!.stepId).toBe('s6');
    expect(cmp.item!.why).toContain('sits in the Enrollment Database lane');
    // a mapping whose own words miss the step says the match came from its requirement
    const map = itemOf(g, 'MAP-001');
    expect(map.pin!.stepId).toBe('s5');
    expect(map.item!.why).toBe("Its requirement REQ-006 shares 'transform', 'records' and 'valid' with the step.");
  });

  it('leaves an item with no clear best step on the whole flow', () => {
    const g = fullGraph();
    const { pin, item } = itemOf(g, 'STO-001');
    expect(pin!.n).toBe(0);
    expect(pin!.stepId).toBeNull();
    expect(item).toMatchObject({ placement: 'unplaced', suggestedStepId: null });
    expect(item!.why).toMatch(/^No single step matched clearly/);
  });

  it('numbers pins in step order, whole flow first, and counts them', () => {
    const g = fullGraph();
    const fp = flowPins(g, flowOf(g));
    expect(fp.pins[0]).toMatchObject({ n: 0, stepId: null, stepLabel: 'Whole flow' });
    expect(fp.pins.map((p) => p.n)).toEqual(fp.pins.map((_, i) => i));
    const order = flowOf(g).data.steps.map((s) => s.id);
    const stepPins = fp.pins.filter((p) => p.stepId).map((p) => order.indexOf(p.stepId!));
    expect(stepPins).toEqual([...stepPins].sort((a, b) => a - b));
    expect(fp.pins.find((p) => p.stepId === 's4')!.lane).toBe('Intake Service');
    const all = fp.pins.flatMap((p) => p.items);
    expect(fp.placed + fp.unplaced).toBe(all.length);
    expect(fp.unplaced).toBe(fp.pins[0].items.length);
    expect(Object.values(fp.counts).reduce((a, b) => a + b, 0)).toBe(all.length);
    for (const p of fp.pins) {
      const trays = p.items.map((i) => ['business', 'technical', 'config', 'irad'].indexOf(i.tray));
      expect(trays).toEqual([...trays].sort((a, b) => a - b));
      expect(Object.values(p.trays).reduce((a, b) => a + b, 0)).toBe(p.items.length);
    }
  });

  it('shows a pin amber when an item on it has no source sentence', () => {
    const g = fullGraph();
    const if2 = itemOf(g, 'IF-02');
    expect(if2.item!.noSource).toBe(true); // an assumption
    expect(if2.pin!.amber).toBe(true);
    const cmp9 = itemOf(g, 'CMP-09');
    expect(cmp9.item!.noSource).toBe(true); // no citation of its own and its requirement cites nothing
    expect(itemOf(g, 'STO-002').item!.noSource).toBe(false);
    expect(itemOf(g, 'STO-002').pin!.amber).toBe(false);
  });

  it('puts an item where a person placed it, keeping the suggestion', () => {
    const g = fullGraph();
    const moves: PinMove[] = [
      { flowId: 'FLW-01', itemId: 'STO-001', stepId: 's2', setAside: false, movedBy: 'Pat', movedAt: '2026-12-15T10:00:00.000Z' },
      { flowId: 'FLW-01', itemId: 'STO-002', stepId: null, setAside: false, movedBy: 'Pat', movedAt: '2026-12-15T10:00:00.000Z' },
    ];
    const a = itemOf(g, 'STO-001', moves);
    expect(a.pin!.stepId).toBe('s2');
    expect(a.item).toMatchObject({ placement: 'person', suggestedStepId: null, movedBy: 'Pat', why: 'Placed by Pat on 15 Dec 2026.' });
    const b = itemOf(g, 'STO-002', moves);
    expect(b.pin!.n).toBe(0);
    expect(b.item).toMatchObject({ placement: 'person', suggestedStepId: 's4', why: 'Placed on the whole flow by Pat on 15 Dec 2026.' });
    expect(a.fp.byPerson).toBe(2);
  });

  it('lists a set-aside item apart and pins it nowhere', () => {
    const g = fullGraph();
    const moves: PinMove[] = [{ flowId: 'FLW-01', itemId: 'RSK-01', stepId: null, setAside: true, movedBy: 'Pat', movedAt: '2026-12-15T10:00:00.000Z' }];
    const { pin, item, fp } = itemOf(g, 'RSK-01', moves);
    expect(pin).toBeUndefined();
    expect(item).toMatchObject({ placement: 'set-aside', why: 'Set aside by Pat on 15 Dec 2026 as not about this flow.' });
    expect(fp.setAside.map((i) => i.id)).toEqual(['RSK-01']);
    expect(fp.pins.flatMap((p) => p.items).some((i) => i.id === 'RSK-01')).toBe(false);
    expect(fp.byPerson).toBe(1);
  });

  it('falls back to the suggestion when the step a person chose is gone', () => {
    const g = fullGraph();
    const moves: PinMove[] = [{ flowId: 'FLW-01', itemId: 'STO-002', stepId: 's99', setAside: false, movedBy: 'Pat', movedAt: '2026-12-15T10:00:00.000Z' }];
    const { pin, item } = itemOf(g, 'STO-002', moves);
    expect(pin!.stepId).toBe('s4');
    expect(item!.placement).toBe('suggested');
    expect(item!.movedBy).toBeUndefined();
  });

  it('gives the same output every time, quickly', () => {
    const g = fullGraph();
    const a = JSON.stringify(allPins(g));
    const t0 = performance.now();
    const b = JSON.stringify(allPins(g));
    expect(performance.now() - t0).toBeLessThan(100);
    expect(a).toBe(b);
    expect(dayWords('2027-01-04T09:00:00.000Z')).toBe('4 Jan 2027');
  });
});

describe('draw.io with pins', () => {
  it('is unchanged without the option', () => {
    const g = fullGraph();
    const flows = g.kind<FlowData>('flow');
    const plain = flowsToDrawio(flows);
    expect(flowsToDrawio(flows, undefined)).toBe(plain);
    expect(flowsToDrawio(flows, new Map())).toBe(plain);
    expect(plain).not.toMatch(/UserObject|-pin-|pins-trays/);
    // the fixture's file as it was before pins existed (sha256 taken from the unchanged exporter)
    const before = flowsToDrawio(baseGraph().kind<FlowData>('flow'));
    expect(createHash('sha256').update(before).digest('hex')).toBe('b178e920e79b889e881fa91ff2ab2373dfa96128de948c8842aee63ca86688b4');
  });

  it('draws the pins, the title with pin 0 and the trays, as valid XML', () => {
    const g = fullGraph();
    const flows = g.kind<FlowData>('flow');
    const fp = allPins(g).flows[0];
    const xml = flowsToDrawio(flows, new Map([[fp.flowId, fp]]));
    expect(XMLValidator.validate(xml)).toBe(true);
    const parsed = new XMLParser({ ignoreAttributes: false, attributeNamePrefix: '' }).parse(xml);
    const root = parsed.mxfile.diagram.mxGraphModel.root;
    const objects = ([] as { label: string; tooltip: string; id: string; mxCell: { style: string; parent: string } }[]).concat(root.UserObject);
    expect(objects.map((o) => String(o.label))).toEqual(fp.pins.map((p) => String(p.n)));
    const s4 = fp.pins.find((p) => p.stepId === 's4')!;
    const s4Cell = objects.find((o) => String(o.label) === String(s4.n))!;
    expect(s4Cell.tooltip).toContain('STO-002 Validate each member record');
    expect(s4Cell.mxCell.style).toContain('fillColor=#0d9488');
    const zero = objects.find((o) => String(o.label) === '0')!;
    expect(zero.mxCell.style).toContain('fillColor=#f59e0b');
    expect(zero.mxCell.parent).toBe('1');
    const cells = ([] as { id: string; value?: string }[]).concat(root.mxCell);
    expect(cells.find((c) => c.id === 'FLW-01-pins-title')!.value).toBe('FLW-01 Weekly eligibility file intake');
    const trays = String(cells.find((c) => c.id === 'FLW-01-pins-trays')!.value).replace(/&#xa;/g, '\n'); // the parser keeps numeric entities
    expect(trays).toMatch(/^Business \(1\)\n0  CMP-09 Daily summary routine/);
    expect(trays).toContain(`${s4.n}  STO-002 Validate each member record`);
    expect(trays).toContain('IRAD (');
  });
});
