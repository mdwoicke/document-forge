// API calls for Register > Set up and Register > Rows (server/src/routes/reqregister.ts; contract in
// shared/reqregister.ts), through the client's `request` so errors read the same as everywhere else. The offline
// preview (VITE_MOCK=1) shows a small invented register from here and says plainly that changes need the server.
import {
  REGISTER_FIELDS, ROW_FILTERS, SOLUTION_FILTERS, FIELD_LABELS, solutionOf, capabilityNodes, descopedBy, effectiveCapability, isUnder,
  type ImportPreview, type RegisterCapability, type RegisterCapabilityCount, type RegisterMapping, type RegisterRow, type RegisterSummary,
  type RowDetail, type RowFilter, type RowTotals, type RowWriteResult, type RowsPage, type SolutionFilter,
} from '../../../../shared/reqregister.ts';
import { ApiError, MOCK, request } from '../../api/client.ts';
import { filterRowsLocal, rowsQueryString, solutionFilterOf, PAGE_SIZE, type MappingBody, type RowQuery } from './rows-logic.ts';

const path = (p: string, rest = '') => `/projects/${encodeURIComponent(p)}/register${rest}`;

export interface ConfirmAnswer { result: { rows: number; stay: number; added: number; gone: number; first: boolean; capabilities: number; flows: number }; summary: RegisterSummary }
export interface CapabilitiesAnswer { capabilities: RegisterCapabilityCount[]; rev: number }

export const rowsApi = {
  summary: (p: string) => (MOCK ? Promise.resolve(previewSummary()) : request<RegisterSummary>('GET', path(p))),
  /** The upload waiting for its mapping, or null when there is none (the server answers 404). */
  pending: async (p: string): Promise<ImportPreview | null> => {
    if (MOCK) return null;
    try { return await request<ImportPreview>('GET', path(p, '/import/pending')); }
    catch (e) { if (e instanceof ApiError && e.status === 404) return null; throw e; }
  },
  /** Saves the mapping. With no upload waiting, the kept workbook is opened again as a new upload. */
  putMapping: (p: string, body: MappingBody) => (MOCK ? offline() : request<ImportPreview>('PUT', path(p, '/mapping'), body)),
  confirm: (p: string) => (MOCK ? offline() : request<ConfirmAnswer>('POST', path(p, '/import/confirm'))),
  discard: (p: string) => (MOCK ? offline() : request<RegisterSummary>('DELETE', path(p, '/import/pending'))),
  remove: (p: string) => (MOCK ? offline() : request<RegisterSummary>('DELETE', path(p))),
  rows: (p: string, q: RowQuery) => (MOCK ? Promise.resolve(previewPage(q)) : request<RowsPage>('GET', path(p, `/rows?${rowsQueryString(q)}`))),
  /** Every row a filter matches, up to the server's page limit (the descoped panel). */
  rowsUpTo: (p: string, q: RowQuery, limit: number) => (MOCK ? Promise.resolve(previewPage(q, limit)) : request<RowsPage>('GET', path(p, `/rows?${rowsQueryString(q, limit)}`))),
  row: (p: string, id: string) => (MOCK ? previewRow(id) : request<RowDetail>('GET', path(p, `/rows/${encodeURIComponent(id)}`))),
  capabilities: (p: string) => (MOCK ? Promise.resolve(previewCaps()) : request<CapabilitiesAnswer>('GET', path(p, '/capabilities'))),
  setSolution: (p: string, ids: string[], solution: string, rev: number) => (MOCK ? offline() : request<RowWriteResult>('POST', path(p, '/rows/solution'), { ids, solution, rev })),
  decide: (p: string, body: { ids: string[]; action: 'exclude' | 'include' | 'move'; capability?: string; reason?: string; rev: number }) => (MOCK ? offline() : request<RowWriteResult>('POST', path(p, '/rows/decision'), body)),
};

export const OFFLINE_MESSAGE = 'The offline preview does not save anything. Run Document Forge with its server to import a register or change rows.';
function offline(): Promise<never> {
  return Promise.reject(new ApiError('invalid', OFFLINE_MESSAGE, 400));
}

// ---------- offline preview data (invented, synthetic) ----------
function cap(number: string, title: string, extra: Partial<RegisterCapability> = {}): RegisterCapability {
  const level = number.split('.').length;
  return { number, title, level, parent: level > 1 ? number.slice(0, number.lastIndexOf('.')) : null, struck: false, descoped: false, descopedWith: null, partlyStruck: false, sheet: 'Blueprint', rowNo: 0, ord: 0, ...extra };
}
const CAPS: RegisterCapability[] = [
  cap('1', 'Member Services'), cap('1.1', 'Enrollment'), cap('1.1.1', 'Enrollment intake'),
  cap('1.2', 'Member letters', { struck: true, descoped: true, descopedWith: '1.2' }), cap('1.2.1', 'Welcome pack', { descoped: true, descopedWith: '1.2' }),
  cap('2', 'Provider Care'), cap('2.1', 'Provider onboarding'), cap('2.1.1', 'Licence checks', { partlyStruck: true }), cap('2.2', 'Provider search'),
].map((c, i) => ({ ...c, ord: i + 1, rowNo: i + 2 }));

function row(n: number, capNo: string | null, requirement: string, solution: string, extra: Partial<RegisterRow> = {}): RegisterRow {
  const id = `R-${String(n).padStart(4, '0')}`;
  return {
    id, sheet: 'Register', rowNo: n + 3, ord: n, capabilityRaw: '', blueprintRaw: capNo ?? '', capabilityNo: capNo, capabilityOverride: null,
    source: `Workshop ${n}`, requirementRaw: requirement, requirement, textHash: id, solutionRaw: solution, solutionText: solution, solution: solutionOf(solution) ?? null,
    solutionSetByRole: null, solutionSetAt: null, futureMap: '', techItem: '', featureRaw: '', newForNew: 'Yes', notes: '', jiraKey: '',
    cellFlags: {}, excluded: false, excludedReason: null, trimmed: null, featureId: null, ...extra,
  };
}
const ROWS: RegisterRow[] = [
  row(1, '1.1.1', 'The system shall take enrollment forms from the employer portal in one queue.', 'Dev', { featureId: 'F-1.1.1-01', featureRaw: 'Intake queue' }),
  row(2, '1.1.1', 'The system shall check each form for a member date of birth.', 'dev'),
  row(3, '1.1', 'Clerks shall key paper forms the same day they arrive.\nEach keyed form shall show:\n- the clerk\n- the time keyed', 'Business Process'),
  row(4, '1.2.1', 'The welcome pack shall list the nearest three dental offices.', 'Config'),
  row(5, '1.2', 'Letters shall be printed in large type on request.', 'Development'),
  row(6, '2.1.1', 'The system shall hold each provider licence number and its end date.', 'Dev', { featureId: 'F-2.1.1-01', featureRaw: 'Licence register' }),
  row(7, '2.1.1', 'Licence checks shall be repeated every three years.', 'Config', { requirementRaw: '  Licence checks shall be repeated every three years.\r\n', trimmed: { lineEndings: 1, controlChars: 0, leading: 2, trailing: 1 } }),
  row(8, '2.1', 'The system shall send a reminder sixty days before a licence ends.', ''),
  row(9, '2.2', 'Members shall search providers by language spoken.', 'Dev', { cellFlags: { cells: { solution: ['formula'] } } }),
  row(10, '2.2', 'Members shall search providers by distance from home.', 'Config', { excluded: false }),
  row(11, '2.4', 'The system shall rank providers by distance to the member.', 'TBD'),
  row(12, null, 'Search results shall show whether the office takes new patients.', 'Dev', { cellFlags: { hidden: true } }),
];

function totals(rows: RegisterRow[]): RowTotals {
  const bySolution = Object.fromEntries(SOLUTION_FILTERS.map((s) => [s, 0])) as Record<SolutionFilter, number>;
  const byFilter = Object.fromEntries(ROW_FILTERS.map((s) => [s, 0])) as Record<RowFilter, number>;
  for (const r of rows) {
    bySolution[solutionFilterOf(r)]++;
    for (const f of ROW_FILTERS) if (filterRowsLocal([r], CAPS, { capability: null, solution: null, filter: f, q: '' }).length) byFilter[f]++;
  }
  return { all: rows.length, bySolution, byFilter };
}

function previewPage(q: RowQuery, limit = PAGE_SIZE): RowsPage {
  const hits = filterRowsLocal(ROWS, CAPS, q);
  return { rows: hits.slice(q.offset, q.offset + limit), total: hits.length, offset: q.offset, limit, totals: totals(ROWS), rev: 3 };
}

function previewCaps(): CapabilitiesAnswer {
  const exact = new Map<string, number>();
  for (const r of ROWS) { const n = effectiveCapability(r); if (n) exact.set(n, (exact.get(n) ?? 0) + 1); }
  return {
    capabilities: CAPS.map((c) => ({ ...c, rows: exact.get(c.number) ?? 0, rowsBelow: [...exact.entries()].reduce((a, [n, k]) => a + (isUnder(n, c.number) ? k : 0), 0) })),
    rev: 3,
  };
}

function previewRow(id: string): Promise<RowDetail> {
  const r = ROWS.find((x) => x.id === id);
  if (!r) return Promise.reject(new ApiError('not-found', 'There is no such row in this register.', 404));
  const featureName = r.featureId === 'F-1.1.1-01' ? 'Intake queue' : r.featureId === 'F-2.1.1-01' ? 'Licence register' : '';
  return Promise.resolve({
    row: r, chain: capabilityNodes(CAPS, effectiveCapability(r)), descopedWith: descopedBy(CAPS, r.capabilityNo) ?? null,
    feature: r.featureId ? { id: r.featureId, name: featureName } : null, rev: 3,
  });
}

const MAPPING: RegisterMapping = {
  registerSheet: 'Register', capabilitySheet: 'Blueprint', flowSheet: 'Flow Inventory', headerRow: 3,
  columns: Object.fromEntries(REGISTER_FIELDS.filter((f) => f !== 'jiraKey').map((f, i) => [f, i + 1])),
  headerTexts: Object.fromEntries(REGISTER_FIELDS.filter((f) => f !== 'jiraKey').map((f) => [f, FIELD_LABELS[f]])),
  capabilityNumberColumn: 1,
};

function previewSummary(): RegisterSummary {
  const t = totals(ROWS);
  return {
    hasRegister: true, fileName: 'requirements-register.xlsx', uploadedAt: '2026-12-18T10:30:00.000Z',
    sheets: [{ name: 'Blueprint', rows: 10, columns: 3, hidden: false }, { name: 'Register', rows: 15, columns: 10, hidden: false }, { name: 'Flow Inventory', rows: 4, columns: 4, hidden: false }],
    mapping: MAPPING,
    counts: { rows: ROWS.length, excluded: t.byFilter.excluded, bySolution: t.bySolution, capabilities: CAPS.length, descoped: 2, partlyStruck: 1, flows: 3, undecided: t.byFilter.undecided, features: 2 },
    rev: 3,
    mode: { register: true, sharedJira: true, teamLabel: 'team-preview', teamLabelIsDefault: true },
    pending: null,
  };
}
