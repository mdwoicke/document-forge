// API calls for Register > Baseline (server/src/routes/reqbaseline.ts), through the client's `request` so errors read
// the same as everywhere else. The offline preview (VITE_MOCK=1) shows a small invented compare from here and says
// plainly that changes need the server.
import type { BaselineMapping, BaselineTagValue } from '../../../../shared/reqregister.ts';
import { CHANGED_THRESHOLD, type BaselineRowLine, type BaselineRowsPage, type BaselineSummary, type BaselineWriteResult, type RowStateFilter, type RowTagFilter } from '../../../../shared/reqregister-baseline.ts';
import { ApiError, downloadUrl, MOCK, request } from '../../api/client.ts';

const path = (p: string, rest = '') => `/projects/${encodeURIComponent(p)}/register${rest}`;

export interface RowsQuery { tag: RowTagFilter; state: RowStateFilter; offset: number; limit: number; q?: string }

export const baselineApi = {
  get: (p: string) => (MOCK ? Promise.resolve(previewSummary()) : request<BaselineSummary>('GET', path(p, '/baseline'))),
  rows: (p: string, q: RowsQuery) => {
    if (MOCK) return Promise.resolve(previewRows(q));
    const s = new URLSearchParams({ tag: q.tag, state: q.state, offset: String(q.offset), limit: String(q.limit), ...(q.q ? { q: q.q } : {}) });
    return request<BaselineRowsPage>('GET', path(p, `/baseline/rows?${s.toString()}`));
  },
  upload: (p: string, file: File, rev: number) => {
    if (MOCK) return offline();
    const fd = new FormData();
    fd.append('rev', String(rev));
    fd.append('file', file, file.name);
    return request<{ rev: number; message: string }>('POST', path(p, '/baseline/upload'), fd);
  },
  confirm: (p: string, m: Pick<BaselineMapping, 'sheet' | 'headerRow' | 'columns'>, rev: number) => (MOCK ? offline() : request<BaselineWriteResult>('POST', path(p, '/baseline/confirm'), { sheet: m.sheet, headerRow: m.headerRow, columns: m.columns, rev })),
  remove: (p: string, rev: number) => (MOCK ? offline() : request<BaselineWriteResult>('DELETE', path(p, '/baseline'), { rev })),
  tags: (p: string, body: { rowIds: string[]; tag?: BaselineTagValue; itemId?: string; confirmed: boolean; rev: number }) => (MOCK ? offline() : request<BaselineWriteResult>('PUT', path(p, '/baseline/tags'), body)),
  clearOrphans: (p: string, rev: number) => (MOCK ? offline() : request<BaselineWriteResult>('DELETE', path(p, '/baseline/orphans'), { rev })),
  feature: (p: string, id: string, group: string | null, rev: number) => (MOCK ? offline() : request<BaselineWriteResult>('PUT', path(p, `/baseline/features/${encodeURIComponent(id)}`), { group, rev })),
  xlsxUrl: (p: string) => downloadUrl(path(p, '/baseline.xlsx')),
};

function offline(): Promise<never> {
  return Promise.reject(new ApiError('invalid', 'The offline preview does not save anything. Run Document Forge with its server to load a document or confirm tags.', 400));
}

// ---------- offline preview data (invented: Juniper Row Lockers, no real organisation) ----------
const ITEMS = {
  a: { id: 'B-0001', key: 'OLD-11', group: 'Locker desk', text: 'A resident shall book a locker for a parcel.', sheet: 'Current system', rowNo: 4 },
  b: { id: 'B-0002', key: 'OLD-12', group: 'Locker desk', text: 'The hub shall free a locker that is not used within 72 hours.', sheet: 'Current system', rowNo: 5 },
};
const LINES: BaselineRowLine[] = [
  { rowId: 'R-0004', sheet: 'Register', rowNo: 7, requirement: 'A resident shall book a locker for a parcel.', excluded: false, newForNew: 'Yes', featureId: 'F-2.1-01', tag: 'carried', state: 'confirmed', score: 1, item: ITEMS.a, suggestion: { tag: 'carried', score: 1, item: ITEMS.a, capped: false }, stored: { tag: 'carried', item: ITEMS.a, byRole: 'author', at: '2026-12-18T10:00:00.000Z' } },
  { rowId: 'R-0005', sheet: 'Register', rowNo: 8, requirement: 'The hub shall free a locker that is not used within 48 hours.', excluded: false, newForNew: 'No', featureId: 'F-2.1-01', tag: 'changed', state: 'suggested', score: 0.82, item: ITEMS.b, suggestion: { tag: 'changed', score: 0.82, item: ITEMS.b, capped: false }, stored: null },
  { rowId: 'R-0009', sheet: 'Register', rowNo: 12, requirement: 'The courier shall scan each parcel into its locker.', excluded: false, newForNew: 'Yes', featureId: null, tag: 'new', state: 'suggested', score: null, item: null, suggestion: { tag: 'new', score: null, item: null, capped: false }, stored: null },
];

function previewSummary(): BaselineSummary {
  return {
    projectKey: 'PREVIEW', hasRegister: true, rev: 4,
    file: { fileName: 'current-system-mapping.xlsx', bytes: 18200, uploadedAt: '2026-12-18T09:00:00.000Z', uploadedByRole: 'author', confirmed: true, mapping: { sheet: 'Current system', headerRow: 3, columns: { key: 1, summary: 2, description: 3, group: 4 } } },
    pending: null, items: 2, groups: ['Locker desk'],
    counts: { carried: { total: 1, confirmed: 1, suggested: 0 }, changed: { total: 1, confirmed: 0, suggested: 1 }, new: { total: 1, confirmed: 0, suggested: 1 } },
    rowsTotal: 3, stale: [], capped: 0, disagreements: [{ rowId: 'R-0004', cell: 'Yes', tag: 'carried' }],
    features: [{ featureId: 'F-2.1-01', name: 'Locker booking', rows: 2, suggestion: { group: 'Locker desk', matched: 2 }, matchedBy: [{ group: 'Locker desk', matched: 2 }], confirmed: null }],
    unfeatured: [], threshold: CHANGED_THRESHOLD, hasDecisions: true,
  };
}

function previewRows(q: RowsQuery): BaselineRowsPage {
  const hits = LINES.filter((l) => (q.tag === 'all' || l.tag === q.tag) && (q.state === 'all' || l.state === q.state));
  return { rows: hits.slice(q.offset, q.offset + q.limit), total: hits.length, offset: q.offset, limit: q.limit, suggestedIds: hits.filter((h) => h.state !== 'confirmed').map((h) => h.rowId), rev: 4 };
}
