// API calls for Register > Flows (server/src/routes/reqflows.ts), through the client's `request`. The offline preview
// (VITE_MOCK=1) shows a small invented register's flows (an orchard cooperative, no real organisation), worked out by the
// same pure function as the server, and says plainly that changes need the server.
import { buildFlowsView, type FlowsView, type FlowWriteResult } from '../../../../server/src/reqregister/flow-coverage.ts';
import type { RegisterFeature, RegisterFlow, RegisterRow } from '../../../../shared/reqregister.ts';
import { ApiError, MOCK, downloadUrl, request } from '../../api/client.ts';

const path = (p: string, rest = '') => `/projects/${encodeURIComponent(p)}/register/flows${rest}`;
const id = (s: string) => encodeURIComponent(s);

export const flowsApi = {
  get: (p: string) => (MOCK ? Promise.resolve(preview()) : request<FlowsView>('GET', path(p))),
  upload: (p: string, file: File, rev: number) => {
    if (MOCK) return offline();
    const fd = new FormData();
    fd.append('file', file, file.name);
    fd.append('rev', String(rev));
    return request<FlowWriteResult>('POST', path(p, '/files'), fd);
  },
  match: (p: string, fileId: string, flowOrd: number | null, rev: number) => (MOCK ? offline() : request<FlowWriteResult>('PUT', path(p, `/files/${id(fileId)}/match`), { flowOrd, rev })),
  remove: (p: string, fileId: string, rev: number) => (MOCK ? offline() : request<FlowWriteResult>('DELETE', path(p, `/files/${id(fileId)}`), { rev })),
  marker: (p: string, marker: string, rev: number) => (MOCK ? offline() : request<FlowWriteResult>('PUT', path(p, '/marker'), { marker, rev })),
  link: (p: string, calloutId: string, featureId: string | null, rev: number) => (MOCK ? offline() : request<FlowWriteResult>('PUT', path(p, `/callouts/${id(calloutId)}/feature`), { featureId, rev })),
  newFeature: (p: string, calloutId: string, body: { rowIds: string[]; name?: string; rev: number }) => (MOCK ? offline() : request<FlowWriteResult>('POST', path(p, `/callouts/${id(calloutId)}/feature`), body)),
  coverageUrl: (p: string) => downloadUrl(path(p, '/coverage.xlsx')),
};

function offline(): Promise<never> {
  return Promise.reject(new ApiError('invalid', 'The offline preview does not save anything. Run Document Forge with its server to upload flow files or link callouts.', 400));
}

// ---------- offline preview data (invented: an orchard cooperative's register) ----------
function preview(): FlowsView {
  const flows: RegisterFlow[] = [
    { ord: 1, name: 'Bin to packhouse', ref: 'OF-02', link: 'OF-02-bins.drawio', capability: '4.1.2', sheet: 'Flow Inventory', rowNo: 2 },
    { ord: 2, name: 'Grading line', ref: 'OF-03', link: 'OF-03-grading.drawio', capability: '4.2.1', sheet: 'Flow Inventory', rowNo: 3 },
    { ord: 3, name: 'Grower statement', ref: 'OF-05', link: '', capability: '4.3', sheet: 'Flow Inventory', rowNo: 4 },
  ];
  const row = (n: number, cap: string, futureMap: string, requirement: string): RegisterRow => ({
    id: `R-${String(n).padStart(4, '0')}`, sheet: 'Register', rowNo: n + 3, ord: n, capabilityRaw: cap, blueprintRaw: cap, capabilityNo: cap, capabilityOverride: null,
    source: 'Workshop', requirementRaw: requirement, requirement, textHash: '', solutionRaw: 'Dev', solutionText: 'Dev', solutionSetByRole: null, solutionSetAt: null,
    futureMap, techItem: '', featureRaw: '', newForNew: 'Yes', notes: '', jiraKey: '', flags: {}, excluded: false, excludedReason: null, featureId: null,
  } as unknown as RegisterRow);
  const rows = [
    row(3, '4.1.2', 'OF-02', 'The system shall record each bin with its block, variety and the time it left the orchard.'),
    row(4, '4.1.2', 'Bin to packhouse', 'The system shall show the packhouse every bin on its way and when it is expected.'),
    row(5, '4.2.1', 'OF-03', 'The system shall grade each apple by size and colour on the line camera.'),
    row(6, '4.2.1', 'OF-03', 'The system shall count rejected apples per bin for the grower statement.'),
  ];
  const features = [{ id: 'F-4.2.1-01', anchor: '4.2.1', seq: 1, name: 'Line camera grading', rowIds: ['R-0005', 'R-0006'] } as unknown as RegisterFeature];
  const file = (n: number, fileName: string, flowOrd: number | null) => ({
    id: `FF-00${n}`, fileName, sha256: '', bytes: 18_000 + n * 900, rawPath: '', flowOrd, matchedBy: flowOrd === null ? null : 'link' as const,
    uploadedAt: '2026-12-18T10:30:00.000Z', uploadedByRole: 'author', flowGone: false,
  });
  const co = (n: number, fileId: string, flowOrd: number | null, ref: string, text: string, page: string) => ({ id: `CO-000${n}`, fileId, flowOrd, ref, text, shapeId: `s${n}`, page, ord: n });
  return buildFlowsView({
    hasRegister: true, rev: 6, marker: { marker: 'tech-dev', saved: false }, flows,
    files: [file(1, 'OF-02-bins.drawio', 1), file(2, 'OF-03-grading.drawio', 2), file(3, 'packhouse-sketch.drawio', null)],
    callouts: [
      co(1, 'FF-001', 1, 'TD-101', 'tech-dev TD-101 scan the bin tag at the orchard gate', 'Bins'),
      co(2, 'FF-001', 1, '', 'tech-dev: show the expected arrival time', 'Bins'),
      co(3, 'FF-002', 2, 'TD-110', 'tech-dev TD-110 grade from the line camera picture', 'Grading'),
      co(4, 'FF-003', null, 'TD-190', 'tech-dev TD-190 a wall screen for the packhouse', 'Sketch'),
    ],
    links: [{ calloutId: 'CO-0003', flowOrd: 2, ref: 'TD-110', featureId: 'F-4.2.1-01', byRole: 'author', at: '2026-12-18T11:00:00.000Z' }],
    linkFile: new Map(), rows, features: features.map((f) => ({ ...f })),
    cites: (cell, fl) => fl.filter((f) => [f.ref, f.name].some((s) => s && s.toLowerCase() === cell.trim().toLowerCase())).map((f) => f.ord),
  });
}
