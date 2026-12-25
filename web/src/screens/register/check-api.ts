// API calls for Register > Check (server/src/routes/reqcheck.ts), through the client's `request` so errors read the
// same as everywhere else. Fixes call the row routes of server/src/routes/reqregister.ts, the one way to fix a row.
// The offline preview (VITE_MOCK=1) shows a small invented check from here and says plainly that changes need the server.
import type { Finding, Gate, LintDismissal } from '../../../../shared/reqregister.ts';
import { LINT_DISMISSIBLE, LINT_SEVERITY } from '../../../../shared/reqregister.ts';
import type { CheckReport, CheckWriteResult } from '../../../../shared/reqregister-lint.ts';
import { ApiError, downloadUrl, MOCK, request } from '../../api/client.ts';

const path = (p: string, rest = '') => `/projects/${encodeURIComponent(p)}/register${rest}`;

/** What the row routes answer (RowWriteResult); only the count is used here. */
interface RowWrite { count: number; rev: number }

export const checkApi = {
  get: (p: string) => (MOCK ? Promise.resolve(preview()) : request<CheckReport>('GET', path(p, '/check'))),
  dismiss: (p: string, key: string, reason: string) => (MOCK ? offline() : request<CheckWriteResult>('POST', path(p, '/check/dismiss'), { key, reason })),
  restore: (p: string, key: string) => (MOCK ? offline() : request<CheckWriteResult>('POST', path(p, '/check/restore'), { key })),
  /** Acknowledges the open warnings the person saw, by their hash. */
  acknowledge: (p: string, warningsHash: string) => (MOCK ? offline() : request<CheckWriteResult>('POST', path(p, '/check/acknowledge'), { warningsHash })),
  exportUrl: (p: string) => downloadUrl(path(p, '/check/export.xlsx')),
  // ---- fixes, through the existing row routes ----
  normalise: (p: string, rev: number) => (MOCK ? offline() : request<RowWrite>('POST', path(p, '/rows/normalise-solution'), { rev })),
  setSolutionFromText: (p: string, fromText: string, solution: string, rev: number) => (MOCK ? offline() : request<RowWrite>('POST', path(p, '/rows/solution'), { fromText, solution, rev })),
  decide: (p: string, ids: string[], action: 'exclude' | 'move', rev: number, opts: { capability?: string; reason?: string } = {}) => (MOCK ? offline() : request<RowWrite>('POST', path(p, '/rows/decision'), {
    ids, action, rev, ...(opts.capability ? { capability: opts.capability } : {}), ...(opts.reason ? { reason: opts.reason } : {}),
  })),
};

function offline(): Promise<never> {
  return Promise.reject(new ApiError('invalid', 'The offline preview does not save anything. Run Document Forge with its server to fix rows, dismiss findings or acknowledge warnings.', 400));
}

// ---------- offline preview data (invented) ----------
function finding(rule: Finding['rule'], rowIds: string[], message: string, fix?: Finding['fix']): Finding {
  return { key: `${rule}:preview-${rowIds.join('-')}`, rule, severity: LINT_SEVERITY[rule], rowIds, message, dismissible: LINT_DISMISSIBLE[rule], ...(fix ? { fix } : {}) };
}

export function preview(): CheckReport {
  const open: Finding[] = [
    finding('solution-unknown', ['R-0004'], '1 row has Solution typed as "Development". It is not Dev, Config or Business Process, and Forge never maps it.', { kind: 'set-solution', fromText: 'Development', count: 1 }),
    finding('descoped-undecided', ['R-0007'], 'R-0007 is under 1.2.2, which is descoped. No decision yet.', { kind: 'decide', count: 1 }),
    finding('requirement-struck', ['R-0009'], 'R-0009: the Final Requirement is struck through in the register (sheet Register, row 12). Leave it out of Jira, or remove the strike-through in the register and upload it again.', { kind: 'exclude', count: 1 }),
    finding('solution-spelling', ['R-0002', 'R-0003'], '2 rows have a Solution that differs from Dev, Config or Business Process only in case or spacing.', { kind: 'normalise', count: 2 }),
    finding('near-duplicate', ['R-0005', 'R-0006'], 'R-0005 and R-0006 are 90% alike by their words (same capability, 1.1.2).'),
    finding('new-for-new-blank', ['R-0006'], 'R-0006 has New for new system blank.'),
  ];
  const dismissal: LintDismissal = { key: 'person-name:preview-R-0008', reason: 'This is the name of a system, not a person.', byRole: 'author', at: '2026-12-18T10:00:00.000Z' };
  const dismissed = [{ ...finding('person-name', ['R-0008'], "R-0008: Technical Inventory Item holds what reads as a person's name."), dismissal }];
  const gate: Gate = { state: 'blocked', errors: 3, warnings: 3, dismissed: 1, warningsHash: '0'.repeat(64), acknowledged: null };
  const row = (rowNo: number, capability: string, text: string) => ({ sheet: 'Register', rowNo, capability, text });
  return {
    projectKey: 'PREVIEW', hasRegister: true, rev: 3, gate, open, dismissed,
    counts: { checked: 9, excluded: 0, errors: 3, warnings: 3, dismissed: 1 },
    rows: {
      'R-0002': row(5, '1.1.1', 'The system shall give every application a tracking number when it is received.'),
      'R-0003': row(6, '1.1.1', 'The system shall refuse an application with no date of birth and say why.'),
      'R-0004': row(7, '1.1.2', 'The system shall let a member ask for a replacement card.'),
      'R-0005': row(8, '1.1.2', 'The system shall store the cover start and end dates sent by the county.'),
      'R-0006': row(9, '1.1.2', 'The system shall store the cover start and end dates sent by the county office.'),
      'R-0007': row(10, '1.2.2', 'The system shall post a welcome pack to each new household.'),
      'R-0008': row(11, '2.1.1', 'The system shall track each dentist licence renewal date.'),
      'R-0009': row(12, '2.1.1', 'The system shall fax each licence renewal to the state board.'),
    },
    moveTargets: [{ number: '1.1.1', title: 'Application intake' }, { number: '1.1.2', title: 'Cover checks' }, { number: '2.1.1', title: 'Dentist licences' }],
  };
}
