// API calls for Register > Set up > write-back (server/src/routes/reqwriteback.ts), through the client's `request` so
// errors read the same as everywhere else. The offline preview (VITE_MOCK=1) shows invented counts and says plainly
// that files and keys need the server.
import { ApiError, downloadUrl, MOCK, request } from '../../api/client.ts';
import type { KeyConfirm, KeyPreview, WritebackInfo } from './writeback-logic.ts';

const path = (p: string, rest = '') => `/projects/${encodeURIComponent(p)}/register/writeback${rest}`;

function form(file: File, fields: Record<string, string> = {}): FormData {
  const fd = new FormData();
  for (const [k, v] of Object.entries(fields)) fd.append(k, v);
  fd.append('file', file, file.name);
  return fd;
}

export const writebackApi = {
  info: (p: string) => (MOCK ? Promise.resolve(previewInfo()) : request<WritebackInfo>('GET', path(p))),
  xlsxUrl: (p: string) => downloadUrl(path(p, '.xlsx')),
  preview: (p: string, file: File) => (MOCK ? offline() : request<KeyPreview>('POST', path(p, '/keys/preview'), form(file))),
  confirm: (p: string, file: File, o: { rev: number; planHash: string; replace: string[]; replaceAll: boolean }) => (MOCK
    ? offline()
    : request<KeyConfirm>('POST', path(p, '/keys/confirm'), form(file, { rev: String(o.rev), planHash: o.planHash, replace: JSON.stringify(o.replace), ...(o.replaceAll ? { replaceAll: '1' } : {}) }))),
};

function offline(): Promise<never> {
  return Promise.reject(new ApiError('invalid', 'The offline preview reads no files and records nothing. Run Document Forge with its server to record Jira keys.', 400));
}

// ---------- offline preview data (invented: Juniper Row Lockers, no real organisation) ----------
function previewInfo(): WritebackInfo {
  return {
    hasRegister: true, available: true, why: null, fileName: 'juniper-row-register.xlsx', downloadName: 'PREVIEW-juniper-row-register-with-forge-changes.xlsx',
    sheet: 'Register', headerRow: 3, rev: 4,
    plan: {
      counts: { solution: 3, feature: 4, jiraKey: 0, registerId: 24, headers: 2, skipped: 1 },
      columns: { solution: { col: 5, letter: 'E', header: 'Solution', added: false }, feature: { col: 8, letter: 'H', header: 'Feature', added: false, why: 'The register\'s own Feature column, as mapped on Set up.' }, jiraKey: { col: 11, letter: 'K', header: 'Jira key', added: true, why: 'Added after the last used column of the sheet.' }, registerId: { col: 12, letter: 'L', header: 'Register ID', added: true, why: 'Added after the last used column of the sheet.' } },
      rows: 24, missingRows: [],
    },
    changesSheet: 'Forge changes', fillWords: 'light yellow',
    skipped: [{ registerId: 'R-0009', field: 'solution', row: 12, letter: 'E', reason: 'the cell holds a formula' }],
    rowsWithKeys: 0, featuresWithKeys: 0, features: 2,
    survives: ['Every cell Document Forge does not write, value for value, with its rich text and strike-through'],
    lost: ['a note on an empty cell is dropped'],
    notVerified: ['charts, pivot tables, slicers, shapes and text boxes'],
    inYourFile: [],
    jiraExportAssumed: 'The layout of a Jira export is ASSUMED from Jira\'s usual CSV export until your own site\'s export is tried.',
    joinOrder: ['The write-back workbook: by its Register ID column.', 'A Jira export: a Register ID column, then the Description line, then an exact Summary. A line joined by an ID must also agree by its Summary, Description or team label.'],
    keyFileLimitMb: 20,
  };
}
