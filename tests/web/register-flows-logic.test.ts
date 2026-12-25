// Pure helpers behind Register > Flows: who may change what, the file check before an upload, callout states and
// filters, paging, how a file's flow is described, the rows offered for a new feature and the features offered for a
// link. Also the view itself (buildFlowsView): coverage words and counts on a small invented register.
import { describe, expect, it } from 'vitest';
import { buildFlowsView, coverageSentence, nameFromCallout, type FlowsInput } from '../../server/src/reqregister/flow-coverage.ts';
import type { RegisterFeature, RegisterFlow, RegisterRow } from '../../shared/reqregister.ts';
import {
  bytesText, calloutState, candidateRows, canWriteFlows, featureOptions, fileFlowText, filterCallouts, flowsWhyNot, pageOf, removeWarning, uploadProblem,
} from '../../web/src/screens/register/flows-logic.ts';

const flows: RegisterFlow[] = [
  { ord: 1, name: 'Bin to packhouse', ref: 'OF-02', link: '', capability: '4.1.2', sheet: 'Flow Inventory', rowNo: 2 },
  { ord: 2, name: 'Grading line', ref: 'OF-03', link: '', capability: '4.2.1', sheet: 'Flow Inventory', rowNo: 3 },
  { ord: 3, name: 'Grower statement', ref: 'OF-05', link: '', capability: '4.3', sheet: 'Flow Inventory', rowNo: 4 },
];
const row = (n: number, futureMap: string, solution = 'Dev', excluded = false) => ({
  id: `R-${String(n).padStart(4, '0')}`, capabilityNo: '4.2.1', capabilityOverride: null, futureMap, solutionText: solution, excluded, requirement: `Requirement ${n}`,
}) as unknown as RegisterRow;
const feature = (id: string, rowIds: string[], name = 'Line camera grading') => ({ id, anchor: '4.2.1', name, rowIds }) as unknown as RegisterFeature;
const file = (id: string, flowOrd: number | null, extra: object = {}) => ({ id, fileName: `${id}.drawio`, sha256: '', bytes: 100, rawPath: '/secret/path', flowOrd, matchedBy: flowOrd === null ? null : 'link' as const, uploadedAt: '2026-12-18T10:00:00Z', uploadedByRole: 'author', flowGone: false, ...extra });
const co = (id: string, fileId: string, flowOrd: number | null, ref: string, text = `tech-dev ${ref} do it`) => ({ id, fileId, flowOrd, ref, text, shapeId: id, page: 'P', ord: 1 });
const cites = (cell: string, fl: readonly RegisterFlow[]) => cell.split(/[,;]/).flatMap((p) => fl.filter((f) => f.ref.toLowerCase() === p.trim().toLowerCase() || f.name.toLowerCase() === p.trim().toLowerCase()).map((f) => f.ord));

function input(over: Partial<FlowsInput> = {}): FlowsInput {
  return {
    hasRegister: true, rev: 3, marker: { marker: 'tech-dev', saved: false }, flows,
    files: [file('FF-001', 1), file('FF-002', 2), file('FF-003', null)],
    callouts: [co('CO-0001', 'FF-001', 1, 'TD-1'), co('CO-0002', 'FF-001', 1, ''), co('CO-0003', 'FF-002', 2, 'TD-3'), co('CO-0004', 'FF-002', 2, 'TD-3'), co('CO-0005', 'FF-003', null, 'TD-9')],
    links: [{ calloutId: 'CO-0003', flowOrd: 2, ref: 'TD-3', featureId: 'F-4.2.1-01', byRole: 'author', at: 'x' }, { calloutId: 'CO-0099', flowOrd: 2, ref: 'TD-7', featureId: 'F-4.2.1-01', byRole: 'author', at: 'x' }],
    linkFile: new Map([['CO-0099', 'FF-002']]),
    rows: [row(1, 'OF-02'), row(2, 'Bin to packhouse'), row(3, 'OF-03'), row(4, 'OF-03; OF-02'), row(5, 'OF-03', 'Config'), row(6, 'OF-03', 'Dev', true), row(7, '')],
    features: [feature('F-4.2.1-01', ['R-0003']), feature('F-4.1.2-01', ['R-0001'], 'Bin scan')],
    cites, ...over,
  };
}

describe('the view and its coverage', () => {
  const v = buildFlowsView(input());
  it('lists the Dev rows citing each flow (not excluded, Solution Dev) and their features', () => {
    expect(v.flows.map((f) => [f.label, f.rowIds, f.featureIds])).toEqual([
      ['OF-02 Bin to packhouse', ['R-0001', 'R-0002', 'R-0004'], ['F-4.1.2-01']],
      ['OF-03 Grading line', ['R-0003', 'R-0004'], ['F-4.2.1-01']],
      ['OF-05 Grower statement', [], []],
    ]);
    expect(Object.keys(v.rows).sort()).toEqual(['R-0001', 'R-0002', 'R-0003', 'R-0004']);
  });
  it('counts per flow: linked, no feature, features with rows citing it but no callout, and the unmatched files', () => {
    expect(v.coverage.perFlow.map((p) => [p.label, p.callouts, p.linked, p.noFeature, p.featuresWithoutCallout])).toEqual([
      ['OF-02 Bin to packhouse', 2, 0, 2, ['F-4.1.2-01']],
      ['OF-03 Grading line', 2, 1, 1, []],
      ['OF-05 Grower statement', 0, 0, 0, []],
      ['Not matched to a Flow Inventory entry', 1, 0, 1, []],
    ]);
    expect(v.coverage.counts).toEqual({ flows: 3, files: 3, callouts: 5, linked: 1, noFeature: 4, noRef: 1, featuresWithoutCallout: 1, flowsWithoutFile: 1, filesWithoutCallout: 0, unmatchedFiles: 1, goneLinks: 1 });
    expect(v.sentence).toBe('3 flow files hold 5 tech-dev callouts: 1 linked to a feature, 4 with no feature. 1 feature has rows citing a flow but no callout linked. 1 of 3 flows in the Flow Inventory has no file. 1 file is not matched to a flow. 1 link points to a callout that is gone.');
  });
  it('marks a reference used twice in a file, keeps the gone link with its file, and never serves the stored path', () => {
    expect(v.callouts.filter((c) => c.duplicate).map((c) => c.id)).toEqual(['CO-0003', 'CO-0004']);
    expect(v.goneLinks).toEqual([expect.objectContaining({ calloutId: 'CO-0099', ref: 'TD-7', fileId: 'FF-002', fileName: 'FF-002.drawio', flowOrd: 2 })]);
    expect(JSON.stringify(v)).not.toContain('/secret/path');
  });
  it('a link to a deleted feature counts as no feature', () => {
    const w = buildFlowsView(input({ features: [] }));
    expect(w.callouts.find((c) => c.id === 'CO-0003')).toMatchObject({ featureGone: true, featureName: null });
    expect(w.coverage.counts.linked).toBe(0);
  });
  it('says plainly when nothing is uploaded', () => {
    expect(coverageSentence({ flows: 3, files: 0, callouts: 0, linked: 0, noFeature: 0, noRef: 0, featuresWithoutCallout: 0, flowsWithoutFile: 3, filesWithoutCallout: 0, unmatchedFiles: 0, goneLinks: 0 }))
      .toBe('No flow file is uploaded yet. The Flow Inventory lists 3 flows: upload their draw.io or Visio files to read the tech-dev callouts.');
  });
  it('a feature name from callout text: white space joined, cut at a word to the limit', () => {
    expect(nameFromCallout('tech-dev  TD-1\nrecord\tit')).toBe('tech-dev TD-1 record it');
    const long = nameFromCallout(`${'word '.repeat(60)}end`);
    expect(long.length).toBeLessThanOrEqual(200);
    expect(long.endsWith('word')).toBe(true);
  });
});

describe('helpers of the tab', () => {
  const v = buildFlowsView(input());
  it('only authors and admins change things; the others are told why', () => {
    expect(['author', 'admin'].map(canWriteFlows)).toEqual([true, true]);
    expect(['viewer', 'reviewer', undefined].map(canWriteFlows)).toEqual([false, false, false]);
    expect(flowsWhyNot('viewer')).toMatch(/^Your role is viewer\. Only an author or an admin/);
    expect(flowsWhyNot('admin')).toBeUndefined();
  });
  it('checks a file before it is sent', () => {
    expect(uploadProblem('a.drawio', 10)).toBeUndefined();
    expect(uploadProblem('a.drawio.xml', 10)).toBeUndefined();
    expect(uploadProblem('a.VSDX', 10)).toBeUndefined();
    expect(uploadProblem('a.png', 10)).toMatch(/not a flow file/);
    expect(uploadProblem('a.drawio', 21 * 1024 * 1024)).toMatch(/20 MB/);
    expect(uploadProblem('a.drawio', 0)).toMatch(/empty/);
    expect(bytesText(900)).toBe('900 bytes');
    expect(bytesText(20_480)).toBe('20 KB');
  });
  it('filters callouts by state and flow, and pages them', () => {
    expect(calloutState({ featureId: null, featureGone: false })).toBe('none');
    expect(filterCallouts(v.callouts, 'linked', 'all').map((c) => c.id)).toEqual(['CO-0003']);
    expect(filterCallouts(v.callouts, 'none', 2).map((c) => c.id)).toEqual(['CO-0004']);
    expect(filterCallouts(v.callouts, 'all', 'unmatched').map((c) => c.id)).toEqual(['CO-0005']);
    const p = pageOf([1, 2, 3, 4, 5], 9, 2);
    expect(p).toEqual({ items: [5], page: 2, pages: 3, from: 5, to: 5 });
    expect(pageOf([], 0, 2)).toMatchObject({ items: [], pages: 1, from: 0, to: 0 });
  });
  it('describes a file\'s flow in words', () => {
    expect(fileFlowText(v, v.files[0])).toBe('OF-02 Bin to packhouse (matched by its Flow Inventory link)');
    expect(fileFlowText(v, { flowOrd: null, matchedBy: null, flowGone: false })).toBe('Not matched');
    expect(fileFlowText(v, { flowOrd: null, matchedBy: 'person', flowGone: false })).toBe('Not matched, as a person chose');
    expect(fileFlowText(v, { flowOrd: null, matchedBy: 'link', flowGone: true })).toMatch(/no longer in the Flow Inventory/);
    expect(fileFlowText(v, { flowOrd: 2, matchedBy: 'person', flowGone: false })).toBe('OF-03 Grading line (chosen by a person)');
  });
  it('offers the free Dev rows of the callout\'s flow for a new feature, and suggested features first for a link', () => {
    const c = v.callouts.find((x) => x.id === 'CO-0001')!;
    const rows = candidateRows(v, c);
    expect(rows.free.map((r) => r.id)).toEqual(['R-0002', 'R-0004']);
    expect(rows.inFeature.map((r) => r.id)).toEqual(['R-0001']);
    expect(candidateRows(v, v.callouts.find((x) => x.id === 'CO-0005')!)).toEqual({ free: [], inFeature: [] });
    expect(featureOptions(v, c).map((o) => [o.id, o.suggested])).toEqual([['F-4.1.2-01', true], ['F-4.2.1-01', false]]);
    expect(featureOptions(v, c)[0].label).toBe('F-4.1.2-01 Bin scan (rows cite this flow)');
  });
  it('warns before a removal what happens to the links', () => {
    expect(removeWarning(v, 'FF-002')).toMatch(/^Its 2 callouts go with it\. 1 link to a feature is kept/);
    expect(removeWarning(v, 'FF-003')).toMatch(/^Its 1 callout goes with it\. To replace/);
  });
});
