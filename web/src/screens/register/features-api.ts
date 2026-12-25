// API calls for Register > Features (server/src/routes/reqfeatures.ts; contract in shared/reqregister-group.ts), through
// the client's `request` so errors read the same as everywhere else. The offline preview (VITE_MOCK=1) shows a small
// invented register from here, with its proposals worked out by the same rules, and says plainly that changes need the
// server.
import {
  capabilityTitles, proposeFeatures, rowText, type FeatureRowInfo, type FeaturesPage, type FeatureWriteResult, type GroupRow,
} from '../../../../shared/reqregister-group.ts';
import type { RegisterCapability, RegisterFeature, RegisterFlow, SignoffState, Size } from '../../../../shared/reqregister.ts';
import { ApiError, MOCK, request } from '../../api/client.ts';

const path = (p: string, rest = '') => `/projects/${encodeURIComponent(p)}/register/features${rest}`;
const id = (s: string) => encodeURIComponent(s);

export const featuresApi = {
  get: (p: string) => (MOCK ? Promise.resolve(preview()) : request<FeaturesPage>('GET', path(p))),
  create: (p: string, body: { name: string; rowIds: string[]; anchor?: string; fromProposal?: string }) => (MOCK ? offline() : request<FeatureWriteResult>('POST', path(p), body)),
  /** Confirms only the proposals the person saw, with any names typed on their cards. */
  confirmAll: (p: string, keys: string[], names: Record<string, string>) => (MOCK ? offline() : request<FeatureWriteResult>('POST', path(p, '/confirm-all'), { keys, names })),
  patch: (p: string, f: string, body: { name?: string; size?: Size; wave?: number | null; ownerRole?: string; rev: number }) => (MOCK ? offline() : request<FeatureWriteResult>('PATCH', path(p, `/${id(f)}`), body)),
  rows: (p: string, f: string, body: { add?: string[]; remove?: string[]; rev?: number }) => (MOCK ? offline() : request<FeatureWriteResult>('POST', path(p, `/${id(f)}/rows`), body)),
  merge: (p: string, body: { into: string; from: string[]; rev?: number }) => (MOCK ? offline() : request<FeatureWriteResult>('POST', path(p, '/merge'), body)),
  split: (p: string, f: string, body: { rowIds: string[]; name: string; rev?: number }) => (MOCK ? offline() : request<FeatureWriteResult>('POST', path(p, `/${id(f)}/split`), body)),
  signoff: (p: string, f: string, body: { state: SignoffState; rev?: number }) => (MOCK ? offline() : request<FeatureWriteResult>('PUT', path(p, `/${id(f)}/signoff`), body)),
  remove: (p: string, f: string, rev?: number) => (MOCK ? offline() : request<FeatureWriteResult>('DELETE', path(p, `/${id(f)}`), rev === undefined ? {} : { rev })),
};

function offline(): Promise<never> {
  return Promise.reject(new ApiError('invalid', 'The offline preview does not save anything. Run Document Forge with its server to confirm, change or delete features.', 400));
}

// ---------- offline preview data (invented: an orchard cooperative's register) ----------
function preview(): FeaturesPage {
  const cap = (number: string, title: string): RegisterCapability => ({
    number, title, level: number.split('.').length, parent: number.includes('.') ? number.slice(0, number.lastIndexOf('.')) : null,
    struck: false, descoped: false, descopedWith: null, partlyStruck: false, sheet: 'Blueprint', rowNo: 1, ord: 1,
  });
  const caps = [cap('4', 'Harvest'), cap('4.1', 'Picking'), cap('4.1.1', 'Crew scheduling'), cap('4.1.2', 'Bin tracking'), cap('4.2', 'Packing'), cap('4.2.1', 'Grading line')];
  const flows: RegisterFlow[] = [{ ord: 1, name: 'Bin to packhouse', ref: 'OF-02', link: '', capability: '4.1.2', sheet: 'Flow Inventory', rowNo: 3 }];
  const line = (n: number, capability: string, requirement: string, extra: Partial<GroupRow> = {}): GroupRow & { ord: number } => ({
    id: `R-${String(n).padStart(4, '0')}`, capabilityNo: capability, capabilityOverride: null, solutionText: 'Dev', excluded: false,
    featureRaw: '', techItem: '', futureMap: '', requirement, ord: n, ...extra,
  });
  const rows = [
    line(1, '4.1.1', 'The system shall build a picking crew roster for each orchard block every morning.', { featureRaw: 'Crew roster' }),
    line(2, '4.1.1', 'The system shall warn the field lead when a crew is short by more than two pickers.', { featureRaw: 'Crew roster' }),
    line(3, '4.1.2', 'The system shall record each bin with its block, variety and the time it left the orchard.', { futureMap: 'OF-02' }),
    line(4, '4.1.2', 'The system shall show the packhouse every bin on its way and when it is expected.', { futureMap: 'Bin to packhouse' }),
    line(5, '4.2.1', 'The system shall grade each apple by size and colour on the line camera.', { techItem: 'Line camera' }),
    line(6, '4.2.1', 'The system shall count rejected apples per bin for the grower statement.', { techItem: 'Line camera' }),
    line(7, '4.2.1', 'The system shall print a carton label with the grade and the grower number.'),
    line(8, '4.2.1', 'The system shall print a pallet label listing every carton on the pallet.'),
  ];
  const features: RegisterFeature[] = [{
    id: 'F-4.2.1-01', anchor: '4.2.1', seq: 1, name: 'Packhouse labels', size: 'S', wave: 2, dayOne: null, ownerRole: 'Packhouse product owner',
    signoff: 'sent', signoffSetByRole: 'reviewer', signoffSetAt: '2026-12-15T10:00:00.000Z', jiraKey: '', createdAt: '2026-12-14T09:00:00.000Z',
    updatedAt: '2026-12-15T10:00:00.000Z', rev: 2, rowIds: ['R-0007', 'R-0008'],
  }];
  const featureByRow = new Map(features.flatMap((f) => f.rowIds.map((r) => [r, f.id] as const)));
  const proposals = proposeFeatures({ rows, capabilities: caps, flows, featureByRow });
  const info: Record<string, FeatureRowInfo> = {};
  for (const r of rows) {
    const t = rowText(r.requirement);
    info[r.id] = { id: r.id, sheet: 'Register', rowNo: r.ord + 3, ord: r.ord, capability: r.capabilityNo, text: t.text, more: t.more, featureId: featureByRow.get(r.id) ?? null, problem: null };
  }
  return {
    features, proposals, rows: info, titles: capabilityTitles(caps, caps.map((c) => c.number)),
    counts: { dev: 8, inFeature: 2, notInFeature: 6, notGroupable: 0, features: 1, linkedWithProblem: 0 }, rev: 4,
  };
}
