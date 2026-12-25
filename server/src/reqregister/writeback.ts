// Write-back to the register (design 13.3): the team's own workbook, loaded from the kept copy with exceljs and written
// again with only these cells written, each one highlighted and listed on the sheet "Forge changes":
//   - Solution, where the standing text in Forge is one of the three values and differs from the cell (a blank or an
//     unknown value stays as typed; a row nobody changed in Forge keeps its cell, because its standing text is the cell);
//   - Feature, "<feature id> <name>" where the row is in a feature and the cell differs (rows in no feature keep their cell);
//   - Jira key and Register ID, in columns added after the last used column of the register sheet (or in the columns of
//     those names that a newer copy already has, so a second download adds nothing twice).
//
// Which column is used (fixer D, findings 2 and 3):
//   - an existing column is used again only when it is Forge's: a column headed "Forge Register ID" or "Forge Jira key"
//     (Forge's own headings), or a column headed "Register ID" whose every non-blank cell under the heading is the
//     Register ID of a register row on that sheet row (the live row there, or a gone row last read there: a row edited
//     after a download has a new id and its cell still holds the old one), or an unmapped "Jira key" or "Issue key"
//     column whose every non-blank cell under the heading is the key recorded on a register row on that sheet row.
//     Cells above the heading count too (they must be blank). Otherwise the column is the
//     team's: it is left as it is and Forge adds its own, headed "Forge Register ID" or "Forge Jira key" when the plain
//     heading is taken anywhere in the header row (else "Register ID" or "Jira key"). The mapped Jira key column of
//     Set up is always used (it is the register's own key column).
//   - added columns go after the last used column; when the sheet has no room left there (Excel ends at column XFD),
//     they go in the first wholly empty columns to the right of the register's mapped columns; when there are not
//     enough of those the write-back is refused with a plain sentence (a 409 on the download), never a column name that
//     does not exist.
//   - the changes sheet: an existing sheet is replaced only when it carries Forge's marker (its first cell starts with
//     CHANGES_MARKER) and is not the register, capability or flow sheet; otherwise the new sheet is named
//     "Forge changes (2)", "(3)" and so on.
// The Final Requirement cell is never written, nor any other cell. A cell that holds a formula, an error, a link, is
// merged or is struck through is not written either (writing would change what the register reader sees in it): it is
// listed as "not written" with the reason. safeCell is applied to every value Forge writes and to every cell of the
// changes sheet. Rules only: no model is called, nothing is sent to Jira.
//
// The plan (what would be written) is computed from the reader's view of the kept workbook (readCell), so the counts on
// Set up and the download always agree. A GET never writes: building the file reads the kept copy and writes nothing.
import ExcelJS from 'exceljs';
import JSZip from 'jszip';
import {
  REGISTER_FIELDS, SOLUTION_LABEL, columnLetter, normaliseHeader, solutionOf, trimCell,
  type CellFlag, type RegisterFeature, type RegisterMapping, type RegisterRow,
} from '../../../shared/reqregister.ts';
import { readCell, type RawCell, type RawWorkbook } from './workbook.ts';
import { safeCell } from './verbatim.ts';

/** The sheet Forge adds (and replaces on a second download, when that sheet carries CHANGES_MARKER). */
export const CHANGES_SHEET = 'Forge changes';
/** The first cell of Forge's changes sheet starts with this text: it is how Forge knows the sheet is its own. */
export const CHANGES_MARKER = 'Changes Document Forge wrote into this copy of the register';
/** Headers of the columns Forge adds. */
export const JIRA_KEY_HEADER = 'Jira key';
export const REGISTER_ID_HEADER = 'Register ID';
/** Used instead when the plain heading is already the team's column. */
export const FORGE_JIRA_KEY_HEADER = 'Forge Jira key';
export const FORGE_REGISTER_ID_HEADER = 'Forge Register ID';
export const FEATURE_HEADER = 'Forge feature';
/** The one fill colour of every cell Forge wrote (light yellow, readable with black text). */
export const CHANGED_FILL_ARGB = 'FFFFE699';
/** The one word for that colour, on the panel and on the changes sheet. */
export const FILL_WORDS = 'light yellow';
/** The last column Excel has (XFD). */
export const MAX_COLUMN = 16384;

const JIRA_KEY_HEADERS = ['jira key', 'issue key'];
const REGISTER_ID_HEADERS = ['register id'];
const FORGE_JIRA_KEY_HEADERS = ['forge jira key'];
const FORGE_REGISTER_ID_HEADERS = ['forge register id'];
const FEATURE_HEADERS = ['forge feature'];
const ROW_ID_RE = /^R-\d{4,}$/;

export type WriteField = 'solution' | 'feature' | 'jiraKey' | 'registerId' | 'header';
export const WRITE_FIELD_LABEL: Record<WriteField, string> = {
  solution: 'Solution', feature: 'Feature', jiraKey: 'Jira key', registerId: 'Register ID', header: 'Column heading',
};

export interface WriteCell {
  row: number; col: number; letter: string; field: WriteField;
  /** The register row, '' for a heading. */
  registerId: string;
  /** The cell's text before, as read. */
  before: string;
  /** What Forge writes (already through safeCell). */
  after: string;
  /** 'changed' when the cell existed in a column of the sheet, 'added' when it is in a column Forge added. */
  kind: 'changed' | 'added';
}

export interface SkippedCell { registerId: string; field: WriteField; row: number; letter: string; reason: string }

export interface ColumnUse {
  col: number; letter: string; header: string; added: boolean;
  /** Why this column, in plain words (shown on the panel). */
  why?: string;
}

export interface WritebackPlan {
  sheet: string;
  headerRow: number;
  cells: WriteCell[];
  skipped: SkippedCell[];
  columns: { solution: ColumnUse | null; feature: ColumnUse | null; jiraKey: ColumnUse; registerId: ColumnUse };
  /** Rows the plan looked at (live rows on the register sheet). */
  rows: number;
  /** Live rows that are not on the kept workbook's register sheet at the row the register says (should be none). */
  missingRows: string[];
  counts: { solution: number; feature: number; jiraKey: number; registerId: number; headers: number; skipped: number };
  /** Sheets never removed by the write-back: the register, capability and flow sheets. */
  keepSheets: string[];
}

/** What the plan knows of the register beyond the live rows: every row with where it was last read (gone rows too). */
export interface KnownValues { rows: Iterable<{ id: string; sheet: string; rowNo: number; jiraKey: string }> }

export class WritebackError extends Error {}

/** What the plan reads of a sheet: a cell by row and column (as the register reader sees it) and the header cells. */
export interface SheetView {
  name: string;
  /** Highest column with content anywhere on the sheet. */
  lastColumn: number;
  cell(row: number, col: number): RawCell | undefined;
  /** The rows with content in a column, in order. */
  rowsIn(col: number): number[];
}

function indexRows(rows: Iterable<[number, Iterable<number>]>): (col: number) => number[] {
  const byCol = new Map<number, number[]>();
  for (const [r, cols] of rows) for (const c of cols) { const l = byCol.get(c) ?? []; l.push(r); byCol.set(c, l); }
  for (const l of byCol.values()) l.sort((a, b) => a - b);
  return (col) => byCol.get(col) ?? [];
}

/** A view of a sheet the reader already read (the kept workbook's RawWorkbook). */
export function viewOfRaw(wb: RawWorkbook, sheet: string): SheetView | undefined {
  const s = wb.sheets.find((x) => x.name === sheet);
  if (!s) return undefined;
  const byRow = new Map(s.rows.map((r) => [r.rowNo, r]));
  const rowsIn = indexRows(s.rows.map((r) => [r.rowNo, r.cells.keys()] as [number, Iterable<number>]));
  return { name: s.name, lastColumn: s.columns, cell: (r, c) => byRow.get(r)?.cells.get(c), rowsIn };
}

/** A view of an exceljs worksheet, read cell by cell with the register reader's own readCell. */
export function viewOfSheet(ws: ExcelJS.Worksheet): SheetView {
  let last = 0;
  const used: [number, number[]][] = [];
  ws.eachRow({ includeEmpty: false }, (row, r) => {
    const cols: number[] = [];
    row.eachCell({ includeEmpty: false }, (cell, col) => { if (readCell(cell)) { cols.push(col); if (col > last) last = col; } });
    used.push([r, cols]);
  });
  return { name: ws.name, lastColumn: last, cell: (r, c) => readCell(ws.getCell(r, c)), rowsIn: indexRows(used) };
}

/** Why a cell is not written, or undefined when it may be. */
function blockOf(c: RawCell | undefined): string | undefined {
  if (!c) return undefined;
  const f = new Set<CellFlag>(c.flags);
  if (f.has('formula')) return 'the cell holds a formula';
  if (f.has('error')) return 'the cell holds an error value';
  if (f.has('hyperlink')) return 'the cell holds a link';
  if (f.has('merged')) return 'the cell is part of merged cells';
  if (f.has('struck') || f.has('partly-struck')) return 'the cell is struck through';
  return undefined;
}

/**
 * What a write-back would write, from the reader's view of the kept workbook and the register as stored. Pure: no
 * database, no file. Throws WritebackError with a plain message when the register sheet is not in the workbook.
 */
export function planWriteback(view: SheetView | undefined, mapping: RegisterMapping, rows: RegisterRow[], features: RegisterFeature[], known?: KnownValues): WritebackPlan {
  if (!view) throw new WritebackError(`The kept copy of the register has no sheet called "${mapping.registerSheet}", so nothing can be written back. Upload the register again on Set up.`);
  const headerRow = mapping.headerRow;
  const headerText = (c: number) => normaliseHeader(view.cell(headerRow, c)?.text ?? '');
  const mappedCols = new Set(REGISTER_FIELDS.map((f) => mapping.columns[f]).filter((c): c is number => !!c));
  // what Forge wrote, or would write, on each sheet row: the Register IDs and the recorded keys of the rows read there
  const atRow = new Map<number, { ids: Set<string>; keys: Set<string> }>();
  for (const r of [...rows, ...(known ? [...known.rows] : [])]) {
    if (r.sheet !== view.name) continue;
    const e = atRow.get(r.rowNo) ?? { ids: new Set<string>(), keys: new Set<string>() };
    e.ids.add(r.id);
    if (r.jiraKey) e.keys.add(r.jiraKey);
    atRow.set(r.rowNo, e);
  }
  /** Unmapped columns of the header row whose heading is one of `names`, left to right. */
  const byHeader = (names: string[]): number[] => {
    const out: number[] = [];
    for (let c = 1; c <= view.lastColumn; c++) if (!mappedCols.has(c) && names.includes(headerText(c))) out.push(c);
    return out;
  };
  /** The heading is in the header row anywhere (mapped or not). */
  const headingTaken = (names: string[]): number | undefined => {
    for (let c = 1; c <= view.lastColumn; c++) if (names.includes(headerText(c))) return c;
    return undefined;
  };
  /** Every non-blank cell of the column, other than its heading, passes `ok` for its own sheet row. */
  const onlyHolds = (col: number, ok: (text: string, row: number) => boolean): boolean =>
    view.rowsIn(col).every((r) => r === headerRow || !trimCell(view.cell(r, col)?.text ?? '').text || ok(trimCell(view.cell(r, col)!.text).text, r));
  const existing = (col: number, why: string): ColumnUse => ({ col, letter: columnLetter(col), header: view.cell(headerRow, col)?.text.trim() || '', added: false, why });

  const solCol = mapping.columns.solution;
  const solution: ColumnUse | null = solCol ? { col: solCol, letter: columnLetter(solCol), header: view.cell(headerRow, solCol)?.text.trim() || 'Solution', added: false } : null;

  // ---- Jira key: the mapped column; else Forge's own heading; else a plain heading holding only recorded keys; else add
  let jiraKeyUse: ColumnUse | undefined;
  let jiraKeyHeader = JIRA_KEY_HEADER;
  let jiraKeyWhy = '';
  if (mapping.columns.jiraKey) jiraKeyUse = existing(mapping.columns.jiraKey, 'The register\'s own Jira key column, as mapped on Set up.');
  else {
    const forge = byHeader(FORGE_JIRA_KEY_HEADERS)[0];
    const plain = byHeader(JIRA_KEY_HEADERS);
    const ours = plain.find((c) => onlyHolds(c, (t, r) => !!atRow.get(r)?.keys.has(t)));
    if (forge) jiraKeyUse = existing(forge, 'Document Forge added this column in an earlier download, so it is used again.');
    else if (ours) jiraKeyUse = existing(ours, 'Every value in this column is the Jira key recorded on the register row of its line (a copy Document Forge wrote before), so it is used again.');
    else {
      const taken = headingTaken(JIRA_KEY_HEADERS);
      if (taken) {
        jiraKeyHeader = FORGE_JIRA_KEY_HEADER;
        jiraKeyWhy = `The sheet has its own column headed "${view.cell(headerRow, taken)?.text.trim()}" (column ${columnLetter(taken)}) with other values, so it is left as it is and Document Forge adds its own column "${FORGE_JIRA_KEY_HEADER}".`;
      }
    }
  }
  // ---- Register ID: Forge's own heading; else a plain heading holding only Register IDs of this register; else add
  let registerIdUse: ColumnUse | undefined;
  let registerIdHeader = REGISTER_ID_HEADER;
  let registerIdWhy = '';
  {
    const forge = byHeader(FORGE_REGISTER_ID_HEADERS)[0];
    const ours = byHeader(REGISTER_ID_HEADERS).find((c) => onlyHolds(c, (t, r) => ROW_ID_RE.test(t) && !!atRow.get(r)?.ids.has(t)));
    if (forge) registerIdUse = existing(forge, 'Document Forge added this column in an earlier download, so it is used again.');
    else if (ours) registerIdUse = existing(ours, 'Every value in this column is the Register ID of the register row on its line (a copy Document Forge wrote before), so it is used again.');
    else {
      const taken = headingTaken(REGISTER_ID_HEADERS);
      if (taken) {
        registerIdHeader = FORGE_REGISTER_ID_HEADER;
        registerIdWhy = `The sheet has its own column headed "${view.cell(headerRow, taken)?.text.trim()}" (column ${columnLetter(taken)}) with other values, so it is left as it is and Document Forge adds its own column "${FORGE_REGISTER_ID_HEADER}".`;
      }
    }
  }
  const hasFeature = features.some((f) => f.rowIds.length > 0);
  const featCol = mapping.columns.feature ?? byHeader(FEATURE_HEADERS)[0];
  const featureUse: ColumnUse | undefined = featCol ? existing(featCol, mapping.columns.feature ? 'The register\'s own Feature column, as mapped on Set up.' : 'Document Forge added this column in an earlier download, so it is used again.') : undefined;

  // ---- columns to add, in this order; after the last used column, else in wholly empty columns right of the register's
  const toAdd: { header: string; why: string }[] = [];
  if (!jiraKeyUse) toAdd.push({ header: jiraKeyHeader, why: jiraKeyWhy });
  if (!registerIdUse) toAdd.push({ header: registerIdHeader, why: registerIdWhy });
  if (!featureUse && hasFeature) toAdd.push({ header: FEATURE_HEADER, why: '' });
  const placed: number[] = [];
  let where = 'Added after the last used column of the sheet.';
  if (view.lastColumn + toAdd.length <= MAX_COLUMN) {
    for (let i = 0; i < toAdd.length; i++) placed.push(view.lastColumn + 1 + i);
  } else if (toAdd.length) {
    const used = new Set([...mappedCols, ...[jiraKeyUse, registerIdUse, featureUse].filter((x): x is ColumnUse => !!x).map((x) => x.col)]);
    const start = Math.max(0, ...mappedCols) + 1;
    for (let c = start; c <= MAX_COLUMN && placed.length < toAdd.length; c++) if (!used.has(c) && view.rowsIn(c).length === 0) placed.push(c);
    if (placed.length < toAdd.length) {
      throw new WritebackError(`The register sheet "${view.name}" has no room for the ${toAdd.length === 1 ? 'column' : `${toAdd.length} columns`} Document Forge adds (${toAdd.map((t) => t.header).join(', ')}): its last column, XFD, is used, and there ${toAdd.length - placed.length === 1 && placed.length === 0 ? 'is no' : 'are not enough'} wholly empty column${toAdd.length === 1 ? '' : 's'} to the right of the register's columns. Clear ${toAdd.length === 1 ? 'a column' : `${toAdd.length} columns`} there, upload the register again as a newer copy, then download.`);
    }
    where = `The sheet's last column (XFD) is used, so this is the first wholly empty column to the right of the register's columns.`;
  }
  const added = toAdd.map((t, i): ColumnUse => ({ col: placed[i], letter: columnLetter(placed[i]), header: t.header, added: true, why: [t.why, where].filter(Boolean).join(' ') }));
  let k = 0;
  const jiraKey = jiraKeyUse ?? added[k++];
  const registerId = registerIdUse ?? added[k++];
  const feature: ColumnUse | null = featureUse ?? (hasFeature ? added[k++] : null);

  const cells: WriteCell[] = [];
  const skipped: SkippedCell[] = [];
  const headers = [jiraKey, registerId, ...(feature ? [feature] : [])].filter((c) => c.added);
  for (const h of headers) cells.push({ row: headerRow, col: h.col, letter: h.letter, field: 'header', registerId: '', before: '', after: safeCell(h.header), kind: 'added' });

  const featureById = new Map(features.map((f) => [f.id, f]));
  const missingRows: string[] = [];
  let seen = 0;
  const put = (r: RegisterRow, at: ColumnUse, field: WriteField, value: string) => {
    const c = at.added ? undefined : view.cell(r.rowNo, at.col);
    const before = c?.text ?? '';
    if (!at.added && trimCell(before).text === value) return;
    const why = at.added ? undefined : blockOf(c);
    if (why) { skipped.push({ registerId: r.id, field, row: r.rowNo, letter: at.letter, reason: why }); return; }
    cells.push({ row: r.rowNo, col: at.col, letter: at.letter, field, registerId: r.id, before, after: safeCell(value), kind: at.added ? 'added' : 'changed' });
  };
  for (const r of rows) {
    if (r.sheet !== view.name || r.rowNo <= headerRow) { missingRows.push(r.id); continue; }
    seen++;
    // Solution: only where what stands in Forge is one of the three and differs from the cell
    if (solution && solutionOf(r.solutionText)) put(r, solution, 'solution', r.solutionText);
    // Feature: "<id> <name>" where the row is in a feature
    const f = r.featureId ? featureById.get(r.featureId) : undefined;
    if (feature && f) put(r, feature, 'feature', `${f.id} ${f.name}`);
    if (r.jiraKey) put(r, jiraKey, 'jiraKey', r.jiraKey);
    put(r, registerId, 'registerId', r.id);
  }
  const count = (f: WriteField) => cells.filter((c) => c.field === f).length;
  return {
    sheet: view.name, headerRow, cells, skipped, columns: { solution, feature, jiraKey, registerId }, rows: seen, missingRows,
    counts: { solution: count('solution'), feature: count('feature'), jiraKey: count('jiraKey'), registerId: count('registerId'), headers: count('header'), skipped: skipped.length },
    keepSheets: [view.name, mapping.capabilitySheet, mapping.flowSheet].filter((x): x is string => !!x),
  };
}

// ---------------------------------------------------------------------------------------------------------------------
// What exceljs carries over, as tested in writeback.test.ts (the panel and the changes sheet say the same)
// ---------------------------------------------------------------------------------------------------------------------

/** Tested to come through a write-back unchanged (writeback.test.ts, "what survives the write-back"). */
export const SURVIVES = [
  'cell values and text, including rich text runs with part of the text struck through',
  'struck-through cells and fonts, fills, borders and number formats',
  'merged cells, column widths, row heights, hidden rows and hidden columns',
  'formulas with their last results, and shared formulas',
  'data validation (drop-down lists), also on a whole column',
  'conditional formatting, frozen panes, filters, named ranges and print areas',
  'links in cells, pictures, Excel tables and hidden sheets',
  'notes on cells that hold a value',
];
/** Tested and lost: exceljs does not read them. */
export const LOST = [
  'a note on an empty cell is dropped',
];
/** Not tested, so not claimed to survive. */
export const NOT_VERIFIED = [
  'charts, pivot tables, slicers, shapes and text boxes',
  'threaded comments (the newer kind of comment) and macros',
  'links to other workbooks and custom XML parts',
  'anything only a workbook saved by Excel itself holds: only workbooks made by Document Forge\'s own test data were tried',
];

/** Parts of a workbook that the list above names, found by their place in the file (read from the zip, nothing unpacked twice). */
const PART_KINDS: { re: RegExp; what: string; lost: boolean }[] = [
  { re: /^xl\/comments\d*\.xml$/i, what: 'notes on cells (a note on an empty cell is dropped)', lost: true },
  { re: /^xl\/threadedComments\//i, what: 'threaded comments (not verified to survive)', lost: false },
  { re: /^xl\/charts\//i, what: 'charts (not verified to survive)', lost: false },
  { re: /^xl\/pivot(Tables|Cache)\//i, what: 'pivot tables (not verified to survive)', lost: false },
  { re: /^xl\/slicers?\//i, what: 'slicers (not verified to survive)', lost: false },
  { re: /^xl\/vbaProject\.bin$/i, what: 'macros (not verified to survive)', lost: false },
  { re: /^xl\/externalLinks\//i, what: 'links to other workbooks (not verified to survive)', lost: false },
  { re: /^customXml\//i, what: 'custom XML parts (not verified to survive)', lost: false },
];

/** What the kept workbook holds that the write-back may not carry over, in words. Reads the zip's file list only. */
export async function riskyParts(bytes: Uint8Array): Promise<string[]> {
  let names: string[];
  try { names = Object.keys((await JSZip.loadAsync(bytes)).files); } catch { return []; }
  const out: string[] = [];
  for (const k of PART_KINDS) if (names.some((n) => k.re.test(n)) && !out.includes(k.what)) out.push(k.what);
  return out;
}

// ---------------------------------------------------------------------------------------------------------------------
// Writing the file
// ---------------------------------------------------------------------------------------------------------------------

/** True when a sheet's first cell carries Forge's marker (the sheet is Forge's own changes sheet). */
export function isChangesSheet(firstCell: string | undefined): boolean {
  return !!firstCell && firstCell.startsWith(CHANGES_MARKER);
}
/** The same test on a sheet the register reader already read. */
export function isChangesSheetRaw(s: RawWorkbook['sheets'][number]): boolean {
  return isChangesSheet(s.rows.find((r) => r.rowNo === 1)?.cells.get(1)?.text);
}

/**
 * The name of the changes sheet to add, given the names of the sheets that stay (after Forge's own older changes sheets
 * are taken out): "Forge changes", else "Forge changes (2)", "(3)" ... Excel compares sheet names without case.
 */
export function changesSheetName(staying: string[]): string {
  const taken = new Set(staying.map((n) => n.toLowerCase()));
  if (!taken.has(CHANGES_SHEET.toLowerCase())) return CHANGES_SHEET;
  for (let i = 2; ; i++) { const n = `${CHANGES_SHEET} (${i})`; if (!taken.has(n.toLowerCase())) return n; }
}

/** The name the changes sheet gets in a download of this kept workbook (the panel says it). */
export function changesSheetNameOfRaw(wb: RawWorkbook, plan: Pick<WritebackPlan, 'keepSheets'>): string {
  const keep = new Set(plan.keepSheets.map((n) => n.toLowerCase()));
  return changesSheetName(wb.sheets.filter((s) => keep.has(s.name.toLowerCase()) || !isChangesSheetRaw(s)).map((s) => s.name));
}

const CHANGED_FILL: ExcelJS.Fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: CHANGED_FILL_ARGB } };

/** Applies the plan to a loaded workbook: the cells, the fill on each, and the changes sheet (replacing an older one). */
export function applyWriteback(wb: ExcelJS.Workbook, plan: WritebackPlan, opts: { projectKey: string; madeAt: Date; risky: string[] }): void {
  const ws = wb.getWorksheet(plan.sheet);
  if (!ws) throw new WritebackError(`The kept copy of the register has no sheet called "${plan.sheet}".`);
  for (const c of plan.cells) {
    const cell = ws.getCell(c.row, c.col);
    // exceljs hands one style object to every loaded cell with the same look: give this cell its own, or the fill
    // would colour cells Forge never wrote. The font (bold, strike, colour) is kept as it was.
    cell.style = { ...cell.style, fill: CHANGED_FILL };
    cell.value = c.after;
  }
  if (plan.columns.jiraKey.added && !ws.getColumn(plan.columns.jiraKey.col).width) ws.getColumn(plan.columns.jiraKey.col).width = 14;
  if (plan.columns.registerId.added && !ws.getColumn(plan.columns.registerId.col).width) ws.getColumn(plan.columns.registerId.col).width = 12;
  if (plan.columns.feature?.added && !ws.getColumn(plan.columns.feature.col).width) ws.getColumn(plan.columns.feature.col).width = 36;

  const keep = new Set(plan.keepSheets.map((n) => n.toLowerCase()));
  for (const old of wb.worksheets.filter((w) => !keep.has(w.name.toLowerCase()) && isChangesSheet(readCell(w.getCell(1, 1))?.text))) wb.removeWorksheet(old.id);
  const ch = wb.addWorksheet(changesSheetName(wb.worksheets.map((w) => w.name)));
  const note = (text: string) => { const r = ch.addRow([safeCell(text)]); r.getCell(1).font = { italic: true }; };
  ch.addRow([safeCell(`${CHANGES_MARKER} (project ${opts.projectKey}, ${opts.madeAt.toISOString().slice(0, 10)}).`)]).getCell(1).font = { bold: true };
  note(`Only the cells listed below were written; each one is filled ${FILL_WORDS} on its sheet. The Final Requirement cell and every other cell are as they were in the copy Document Forge keeps.`);
  note(`Not verified to survive this copy: ${NOT_VERIFIED.join('; ')}. Tested and lost: ${LOST.join('; ')}.`);
  if (opts.risky.length) note(`Your workbook holds: ${opts.risky.join('; ')}.`);
  if (plan.skipped.length) note(`${plan.skipped.length} cell${plan.skipped.length === 1 ? ' was' : 's were'} not written because writing would change what the cell is (listed at the end with the reason).`);
  ch.addRow([]);
  const head = ch.addRow(['Sheet', 'Row', 'Column', 'Field', 'Register ID', 'Before', 'After', 'What']);
  head.font = { bold: true };
  const headRowNo = head.number;
  for (const c of plan.cells) {
    ch.addRow([safeCell(plan.sheet), c.row, safeCell(c.letter), safeCell(WRITE_FIELD_LABEL[c.field]), safeCell(c.registerId), safeCell(c.before), c.after,
      c.kind === 'added' ? 'Written in a column Document Forge added' : 'Written over the cell']);
  }
  for (const s of plan.skipped) {
    const cell = ws.getCell(s.row, plan.columns[s.field === 'solution' ? 'solution' : s.field === 'feature' ? 'feature' : s.field === 'jiraKey' ? 'jiraKey' : 'registerId']!.col);
    ch.addRow([safeCell(plan.sheet), s.row, safeCell(s.letter), safeCell(WRITE_FIELD_LABEL[s.field]), safeCell(s.registerId), safeCell(readCell(cell)?.text ?? ''), '', safeCell(`Not written: ${s.reason}`)]);
  }
  ch.views = [{ state: 'frozen', ySplit: headRowNo }];
  ch.autoFilter = { from: { row: headRowNo, column: 1 }, to: { row: headRowNo, column: 8 } };
  [12, 7, 8, 14, 12, 40, 40, 34].forEach((w, i) => { ch.getColumn(i + 1).width = w; });
}

/** The write-back file: the kept workbook's bytes loaded, the plan applied, written again. */
export async function writebackBytes(kept: Uint8Array, plan: WritebackPlan, opts: { projectKey: string; madeAt: Date; risky: string[] }): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(Buffer.from(kept.buffer, kept.byteOffset, kept.byteLength) as never);
  applyWriteback(wb, plan, opts);
  return Buffer.from(await wb.xlsx.writeBuffer());
}
