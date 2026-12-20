// API calls for Plan > Review gates (routes/gates.ts; contract in shared/gates.ts), through the client's `request` so
// errors read the same as everywhere else. The offline preview (VITE_MOCK=1) shows a small invented project from here
// and says plainly that decisions need the server.
import { gateCounts, gateLines, GATE_ASSUMPTION, type GateAction, type GateRow, type GatesReport, type GateState, type GateType, type GateTypeId } from '@shared/gates.ts';
import { ApiError, downloadUrl, MOCK, request } from '../../api/client.ts';

const path = (p: string, rest = '') => `/projects/${encodeURIComponent(p)}/gates${rest}`;

export const gatesApi = {
  get: (p: string) => (MOCK ? Promise.resolve(preview()) : request<GatesReport>('GET', path(p))),
  /** A lead time saved here is confirmed, even when the number stays the same. */
  setType: (p: string, id: GateTypeId, body: { leadDays?: number; enabled?: boolean }) => (MOCK ? offline() : request<GatesReport>('PUT', path(p, `/types/${id}`), body)),
  flag: (p: string, body: { itemId: string; typeId: GateTypeId; action: GateAction; reason?: string; textHash?: string; expectedState?: GateState }) => (MOCK ? offline() : request<GatesReport>('POST', path(p, '/flags'), body)),
  /** Confirms only the rows the person saw. */
  bulkConfirm: (p: string, typeId: GateTypeId, seen: { itemId: string; textHash: string }[]) => (MOCK ? offline() : request<GatesReport>('POST', path(p, '/flags/bulk-confirm'), { typeId, seen })),
  csvUrl: (p: string) => downloadUrl(path(p, '/export.csv')),
};

function offline(): Promise<never> {
  return Promise.reject(new ApiError('invalid', 'The offline preview does not save anything. Run Document Forge with its server to decide about reviews and set lead times.', 400));
}

// ---------- offline preview data (invented) ----------
function preview(): GatesReport {
  const type = (id: GateTypeId, name: string, extra: Partial<GateType> = {}): GateType => ({ id, name, leadDays: 10, leadConfirmed: false, enabled: true, ...extra });
  const types = [
    type('compliance', 'Compliance review'), type('privacy', 'Privacy review'),
    type('security', 'Security review', { leadDays: 15, leadConfirmed: true, leadSetByRole: 'author', leadSetAt: '2026-12-10T09:00:00.000Z' }),
    type('legal', 'Legal review'), type('database', 'Database review'), type('vendor', 'Vendor review'),
  ];
  const S1 = { number: 1, start: '2027-01-04' }; const S3 = { number: 3, start: '2027-02-01' };
  const base = { kind: 'story' as const, origin: 'rules' as const, textHash: 'preview' };
  const rows: GateRow[] = [
    { ...base, typeId: 'privacy', itemId: 'STO-002', title: 'Encrypt resident data', requirements: ['REQ-003'], state: 'suggested', sprint: S1, requestBy: '2026-12-10', timing: 'overdue', leadConfirmed: false,
      hits: [{ itemId: 'REQ-003', field: 'statement', quote: 'The locker hub shall encrypt resident personal data.', marks: [{ at: 38, length: 13, phrase: 'personal data' }] }] },
    { ...base, typeId: 'security', itemId: 'STO-002', title: 'Encrypt resident data', requirements: ['REQ-003'], state: 'confirmed', decidedRole: 'reviewer', decidedAt: '2026-12-11T09:00:00.000Z', sprint: S1, requestBy: '2026-12-03', timing: 'overdue', leadConfirmed: true,
      hits: [{ itemId: 'STO-002', field: 'title', quote: 'Encrypt resident data', marks: [{ at: 0, length: 7, phrase: 'encrypt' }] }] },
    { ...base, typeId: 'database', itemId: 'STO-005', title: 'Record each opening', requirements: ['REQ-010'], state: 'suggested', sprint: S3, requestBy: '2027-01-15', timing: 'later', leadConfirmed: false,
      hits: [{ itemId: 'REQ-010', field: 'statement', quote: 'Every opening is kept in the hub database.', marks: [{ at: 33, length: 8, phrase: 'database' }] }] },
    { ...base, typeId: 'vendor', itemId: 'REQ-008', kind: 'requirement', title: 'The Courier Partner must issue a delivery manifest for every trip', requirements: ['REQ-008'], state: 'suggested', noDate: 'No story yet, so no sprint and no date', timing: 'no-date', leadConfirmed: false,
      hits: [{ itemId: 'REQ-008', field: 'group', quote: 'REQ-008 is an obligation on another party.', marks: [] }] },
  ];
  const lines = gateLines(types, rows);
  return {
    projectKey: 'PREVIEW', projectName: 'Juniper Row Lockers', today: '2026-12-19', types, rows, lines, counts: gateCounts(types, rows, lines), hidden: [],
    items: rows.map((r) => ({ id: r.itemId, title: r.title, kind: r.kind })).filter((x, i, a) => a.findIndex((y) => y.id === x.id) === i),
    notes: [GATE_ASSUMPTION, 'This is the offline preview with an invented project.'],
  };
}
