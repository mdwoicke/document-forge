// The check as an Excel workbook (design 4.3) that product owners work through: sheet "Findings" with one line per
// finding and row, and sheet "How to read this". Every cell is a string written through safeCell (cells are untrusted
// spreadsheet text); the header is frozen and filters are on. Rules only: nothing here asks a model.
import ExcelJS from 'exceljs';
import { capabilityByNumber, effectiveCapability, type Finding, type LintDismissal, type RegisterCapability, type RegisterRow } from '../../../shared/reqregister.ts';
import { RULE_ACTION, RULE_TITLE } from '../../../shared/reqregister-lint.ts';
import type { CheckResult } from './lint-store.ts';
import { safeCell } from './verbatim.ts';

export const FINDINGS_HEADER = ['Rule', 'Severity', 'Row id', 'Sheet', 'Row', 'Capability', 'What is wrong', 'Requirement text', 'What to do', 'State'] as const;

/** The longest text an Excel cell holds. */
const CELL_MAX = 32767;
const CUT_NOTE = ' ... (cut here: Excel holds at most 32,767 characters in a cell; the register has the whole text)';

function fit(s: string): string {
  return s.length <= CELL_MAX ? s : s.slice(0, CELL_MAX - CUT_NOTE.length - 1) + CUT_NOTE;
}

/** Every value goes through safeCell and is written as a string, never a formula or a number. */
const cell = (s: string | number | null | undefined): string => fit(safeCell(String(s ?? '')));

function stateOf(f: Finding, dismissal: LintDismissal | undefined, acknowledged: boolean): string {
  if (dismissal) return `Dismissed by the ${dismissal.byRole} role on ${dismissal.at.slice(0, 10)}: ${dismissal.reason}`;
  if (f.severity === 'error') return 'Open: blocks the Jira file';
  return acknowledged ? 'Open: acknowledged' : 'Open: needs acknowledging';
}

export interface FindingLine { values: string[]; severity: 'error' | 'warning' }

/** The lines of the Findings sheet: one per finding and row (a finding with no row gets one line), open ones first. */
export function findingLines(check: CheckResult, rows: RegisterRow[], caps: RegisterCapability[]): FindingLine[] {
  const byId = new Map(rows.map((r) => [r.id, r]));
  const acknowledged = check.gate.state === 'passes-with-warnings';
  const out: FindingLine[] = [];
  const add = (f: Finding, d?: LintDismissal) => {
    const ids = f.rowIds.length ? f.rowIds : [''];
    for (const id of ids) {
      const r = id ? byId.get(id) : undefined;
      const n = r ? effectiveCapability(r) : null;
      const c = capabilityByNumber(caps, n);
      out.push({
        severity: f.severity,
        values: [
          cell(RULE_TITLE[f.rule]), cell(f.severity === 'error' ? 'Error' : 'Warning'), cell(id), cell(r?.sheet ?? ''), cell(r ? String(r.rowNo) : ''),
          cell(n ? `${n}${c ? ` ${c.title}` : ' (not on the map)'}` : ''), cell(f.message), cell(r?.requirement ?? ''), cell(RULE_ACTION[f.rule]),
          cell(stateOf(f, d, acknowledged)),
        ],
      });
    }
  };
  for (const f of check.open) add(f);
  for (const f of check.dismissed) add(f, f.dismissal);
  return out;
}

export const HOW_TO_READ: string[] = [
  'Jira debt check of the requirements register.',
  'Each line of the Findings sheet is one finding about one row of the register. A finding about two rows (a near-duplicate) has two lines.',
  'Severity Error: the Jira file cannot be made until it is fixed. Severity Warning: it can be made once a person with the reviewer, author or admin role acknowledges the open warnings.',
  'State says whether the finding is open, acknowledged or dismissed. A dismissed finding has the role that dismissed it, the date and the reason.',
  'Row id is the register row id in Document Forge (R-0001 and up). Sheet and Row are where the row is in your workbook.',
  'Requirement text is the requirement exactly as stored, apart from a leading apostrophe on text that starts with =, +, -, @, a tab or a carriage return, so a spreadsheet does not run it as a formula.',
  'Fix rows in the register workbook and upload a newer copy on Register > Set up, or use the fix buttons on Register > Check. Then the check runs again.',
  'The check uses rules only. No model reads the register.',
];

/** The check as an .xlsx file. `now` is the time written on the "How to read this" sheet. */
export async function checkWorkbook(check: CheckResult, rows: RegisterRow[], caps: RegisterCapability[], meta: { projectKey: string; projectName: string; now: Date }): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  wb.creator = 'Document Forge';
  wb.created = meta.now;
  const ws = wb.addWorksheet('Findings', { views: [{ state: 'frozen', ySplit: 1 }] });
  const widths = [26, 10, 10, 14, 7, 30, 60, 70, 50, 34];
  ws.columns = FINDINGS_HEADER.map((h, i) => ({ header: h, key: `c${i}`, width: widths[i] }));
  ws.getRow(1).font = { bold: true };
  const lines = findingLines(check, rows, caps);
  for (const l of lines) {
    const row = ws.addRow(l.values);
    row.alignment = { vertical: 'top', wrapText: true };
    row.eachCell((c) => { c.numFmt = '@'; });
  }
  ws.autoFilter = { from: { row: 1, column: 1 }, to: { row: Math.max(1, lines.length + 1), column: FINDINGS_HEADER.length } };

  const how = wb.addWorksheet('How to read this');
  how.columns = [{ header: 'How to read this', key: 'a', width: 120 }];
  how.getRow(1).font = { bold: true };
  const g = check.gate;
  const facts = [
    `Project: ${meta.projectKey} ${meta.projectName}`,
    `Made on ${meta.now.toISOString().slice(0, 10)} at register revision ${check.rev}.`,
    `Rows checked: ${check.checked}. Rows left out of Jira (not checked): ${check.excluded}.`,
    `Errors: ${g.errors}. Open warnings: ${g.warnings}. Dismissed: ${g.dismissed}.`,
    `Gate: ${g.state === 'blocked' ? 'blocked by errors' : g.state === 'needs-acknowledging' ? 'passes with warnings, not yet acknowledged' : g.state === 'passes-with-warnings' ? 'passes with warnings (acknowledged)' : 'passes'}.`,
    '',
    ...HOW_TO_READ,
  ];
  for (const t of facts) how.addRow([cell(t)]).alignment = { wrapText: true, vertical: 'top' };
  return Buffer.from(await wb.xlsx.writeBuffer());
}
