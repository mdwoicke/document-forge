// Recording Jira keys (design 13.3): read an uploaded file (the write-back workbook with keys typed in, or a Jira export
// as CSV or Excel), join each line to a register row or a feature by rules, and plan what would be recorded. Nothing is
// guessed: a line that joins to nothing, to several, gives one key to two rows, two keys to one row, a key that is
// already another row's, or a key that would replace a different one (that one needs a tick) is listed with its reason.
// Pure: bytes and the register in, a plan out. The file is read in memory and never kept; it never reaches a model.
//
// Which file it is (by content, not by the file name):
//   - an Excel workbook that has the register sheet with a "Register ID" heading in its header row is the WRITE-BACK
//     workbook: each line is joined by its Register ID and checked against the sheet, the row number and the text of
//     its Final Requirement cell (sha256 after the documented trimming); the key is in its "Jira key" column;
//   - any other Excel workbook, or a CSV file, is a JIRA EXPORT: the key column is found by its heading ("Issue key",
//     else "Key"), and each line is joined, in this order (the first that applies decides):
//       1. a "Register ID" column (also "Custom field (Register ID)", as Jira names custom fields in its exports);
//       2. the "Register ID: R-0007" line Document Forge's Jira file writes in a story's Description (the hyphen may be
//          escaped as Jira wiki markup writes it), or the "Feature ID: F-2.1.1-01" line of a feature anchor issue;
//       3. a Summary exactly equal to the Summary the Jira file gives a story (or a feature anchor), when exactly one
//          row (or feature) has it.
//     A line joined by 1 or 2 must also agree with this register, because every register numbers its rows from R-0001
//     and a shared Jira site holds other teams' issues (agreeWith below). Each of these checks counts when it can be
//     made, and every check that can be made must pass; at least one must be possible, else the line is refused:
//       - Summary: when the file has a Summary column and the cell is not blank, it must equal the Summary the Jira file
//         gives that story (storySummary of the row's text) or feature anchor ("Feature <id>: <name>"), white space
//         collapsed, a leading apostrophe before a formula-like start dropped;
//       - Labels: in shared Jira mode only, when the file has a Labels column (Jira repeats it, one label each; a cell
//         may also hold several split by spaces or commas), the labels of the line must hold the project's team label;
//         a line with no label then fails;
//       - Description: when the file has a Description column and the cell is not blank, its requirement block must
//         give back the row's text exactly (requirementFromDescription; line ends CRLF read as LF), or for a feature
//         anchor its "h3. Feature" block must give back the feature's name.
//     Sub-tasks, epics, parent epics and the initiative of the Jira file are counted apart, never joined: by the Issue
//     Type column (Sub-task, Epic, Initiative, Parent Epic) or by the first line of their Description.
// The layout of a real Jira export differs by site (column names, custom field names, date and list formats); it is
// ASSUMED from Jira's usual CSV export until the team's own export is tried. The panel says so.
import { createHash } from 'node:crypto';
import { normaliseHeader, trimCell, type RegisterFeature, type RegisterMapping } from '../../../shared/reqregister.ts';
import { readWorkbook, unpackedSize, WorkbookError, type RawWorkbook } from './workbook.ts';
import { requirementFromDescription, storySummary, unescapeWiki } from './verbatim.ts';

/** A Jira issue key: project key, a hyphen and a number (design 13.3). */
export const KEY_RE = /^[A-Z][A-Z0-9_]{1,19}-[1-9][0-9]{0,8}$/;
/** The largest file read (Excel or CSV). */
export const MAX_KEY_FILE_BYTES = 20 * 1024 * 1024;
/** Lines read at most from one file. */
export const MAX_KEY_LINES = 60_000;
/** How many listed items of each kind the preview sends (the counts are always whole). */
export const LIST_CAP = 500;

export type KeySource = 'writeback' | 'jira-csv' | 'jira-xlsx';
export const SOURCE_LABEL: Record<KeySource, string> = {
  writeback: 'the write-back workbook', 'jira-csv': 'a Jira export (CSV)', 'jira-xlsx': 'a Jira export (Excel)',
};

export type JoinBy = 'register-id' | 'description' | 'summary';
export const JOIN_LABEL: Record<JoinBy, string> = {
  'register-id': 'Register ID column', description: 'Register ID or Feature ID line in the Description', summary: 'exact Summary',
};

export type RefusalCode =
  | 'key-pattern' | 'key-formula' | 'no-match' | 'several-matches' | 'unknown-id' | 'row-gone' | 'row-excluded' | 'moved'
  | 'text-changed' | 'two-keys-one-target' | 'key-two-targets' | 'key-held-elsewhere'
  | 'not-this-register' | 'summary-differs' | 'label-missing' | 'description-differs';

/** Every reason a line is refused, in plain words (shown on screen as they are). */
export const REFUSAL_TEXT: Record<RefusalCode, string> = {
  'key-pattern': 'The key is not a Jira key (a project key in capitals, a hyphen and a number, such as VCDP-107).',
  'key-formula': 'The key cell holds a formula. Type the key itself; a formula is never read.',
  'no-match': 'No row or feature of the register matches this line by Register ID, Description or Summary.',
  'several-matches': 'More than one row or feature has this exact Summary, so Document Forge does not choose one.',
  'unknown-id': 'The Register ID or Feature ID is not one of this register.',
  'row-gone': 'This row is no longer in the register (a newer copy of the register left it out).',
  'row-excluded': 'This row is left out of Jira, so it has no story to take a key.',
  moved: 'The row is not where the register has it: the sheet or the row number differs. Download the write-back again.',
  'text-changed': 'The Final Requirement on this line is not the register\'s text for this row. Download the write-back again.',
  'two-keys-one-target': 'Two lines give this row or feature different keys. Fix the file so it gives one key.',
  'key-two-targets': 'This key is given to more than one row or feature in the file.',
  'key-held-elsewhere': 'This key is already recorded on another row or feature of the register.',
  'not-this-register': 'The Register ID matches but nothing else shows this issue belongs to this register: the file has no Summary, no Description and (in shared Jira mode) no Labels on this line to check it by. Export the issues with the Summary column and try again.',
  'summary-differs': 'The ID matches, but the Summary is not the one the Jira file gives this row or feature, so the issue is not taken as this register\'s: it may be another register\'s issue with the same row number, the Summary may have been edited in Jira, or the register text may have changed after the Jira file was made.',
  'label-missing': 'The ID matches, but the issue does not carry this project\'s team label, so it may be another team\'s issue on the shared Jira site.',
  'description-differs': 'The ID matches, but the requirement in the Description is not this row\'s text (or the feature\'s name), or the Description does not start with the block the Jira file writes. The issue is not taken as this register\'s.',
};

/** What the detail of a "summary-differs" refusal says, depending on what the Description shows. */
export const SUMMARY_DETAIL = {
  editedInJira: 'The Description still holds this text word for word, so the Summary was edited in Jira. Put the Summary back in Jira, or record this key by hand.',
  textChanged: 'The Description does not hold this text either: the register text changed after the Jira file was made, or the issue is another register\'s.',
  cannotTell: 'The file has no Description on this line, so whether the Summary was edited in Jira or the issue is another register\'s cannot be told.',
} as const;

export interface Cell { text: string; formula: boolean }
export interface Line { rowNo: number; cells: Map<number, Cell> }
export interface Table { sheet: string; lines: Line[] }

export interface KeyFile { kind: 'xlsx' | 'csv'; tables: Table[]; raw?: RawWorkbook }

export class KeyFileError extends Error {}

/** A target of a key: a register row or a feature. */
export interface Target { kind: 'row' | 'feature'; id: string }
export const targetRef = (t: Target): string => `${t.kind}:${t.id}`;

export interface PlanItem extends Target { key: string; from: string; line: number; joinedBy: JoinBy | 'writeback' }
export interface Refusal { line: number; key: string; target: Target | null; code: RefusalCode; reason: string; detail?: string }

export interface KeyPlan {
  source: KeySource;
  sheet: string;
  keyColumn: string;
  /** Which join columns the file has (headings as typed). */
  joins: { registerId: string | null; description: string | null; summary: string | null; issueType: string | null };
  lines: number;
  /** Lines with no key typed (nothing is done with them; a blank never removes a key). */
  blank: number;
  /** Sub-tasks, epics, parent epics and the initiative: counted apart, never joined. */
  otherIssues: number;
  /** Lines that repeat another line exactly (same key for the same row). */
  repeated: number;
  writes: PlanItem[];
  replaces: PlanItem[];
  unchanged: number;
  refused: Refusal[];
  counts: { writes: number; replaces: number; refused: number; rows: number; features: number };
  planHash: string;
}

/** What the plan needs of the register: every row (gone ones too, to say so) and the features. */
export interface RegisterView {
  mapping: RegisterMapping;
  /** The project's team label when shared Jira mode is on, else null (no label check). */
  teamLabel?: string | null;
  rows: { id: string; sheet: string; rowNo: number; requirement: string; textHash: string; jiraKey: string; excluded: boolean; gone: boolean }[];
  features: Pick<RegisterFeature, 'id' | 'name' | 'jiraKey'>[];
  rev: number;
}

// ---------------------------------------------------------------------------------------------------------------------
// Reading the file
// ---------------------------------------------------------------------------------------------------------------------

/** A CSV file's lines (RFC 4180 quoting; the delimiter is a comma, a semicolon or a tab, chosen from the first line). */
export function parseCsv(text: string): string[][] {
  const s = text.replace(/^\uFEFF/, '');
  const first = s.split(/\r?\n/, 1)[0] ?? '';
  const count = (ch: string) => first.split(ch).length - 1;
  const delim = count(';') > count(',') && count(';') >= count('\t') ? ';' : count('\t') > count(',') ? '\t' : ',';
  const rows: string[][] = [];
  let row: string[] = []; let cell = ''; let q = false;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (q) {
      if (ch === '"') { if (s[i + 1] === '"') { cell += '"'; i++; } else q = false; } else cell += ch;
    } else if (ch === '"' && cell === '') q = true;
    else if (ch === delim) { row.push(cell); cell = ''; }
    else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && s[i + 1] === '\n') i++;
      row.push(cell); rows.push(row); row = []; cell = '';
      if (rows.length > MAX_KEY_LINES + 20) throw new KeyFileError(`This file has more than ${MAX_KEY_LINES.toLocaleString('en-GB')} lines, which is more than one register needs. Export only this project's issues and try again.`);
    } else cell += ch;
  }
  if (cell !== '' || row.length) { row.push(cell); rows.push(row); }
  return rows;
}

/** True when the bytes read as text (no NUL in the first 8 KB and valid UTF-8 there). */
function looksLikeText(b: Uint8Array): boolean {
  const head = b.subarray(0, 8192);
  if (head.includes(0)) return false;
  try { new TextDecoder('utf-8', { fatal: true }).decode(head.length === b.length ? head : head.subarray(0, Math.max(0, head.length - 4))); return true; } catch { return false; }
}

/** An Excel workbook already read (the register import reads the write-back's keys from it on a replacement). */
export function keyFileOfWorkbook(raw: RawWorkbook): KeyFile {
  const tables: Table[] = raw.sheets.map((s) => ({
    sheet: s.name,
    lines: s.rows.map((r) => ({ rowNo: r.rowNo, cells: new Map([...r.cells].map(([c, v]) => [c, { text: v.text, formula: v.flags.includes('formula') }])) })),
  }));
  return { kind: 'xlsx', tables, raw };
}

/** Reads an uploaded key file by its content: an Excel workbook (.xlsx) or a CSV text file. Throws KeyFileError. */
export async function readKeyFile(bytes: Uint8Array): Promise<KeyFile> {
  if (!bytes.length) throw new KeyFileError('The file is empty. Choose the write-back workbook or a Jira export.');
  if (bytes.length > MAX_KEY_FILE_BYTES) throw new KeyFileError('The file is larger than 20 MB. Export only this project\'s issues and try again.');
  if (unpackedSize(bytes) !== undefined) {
    let raw: RawWorkbook;
    try { raw = await readWorkbook(bytes); } catch (e) {
      throw new KeyFileError(e instanceof WorkbookError ? e.message : 'This file could not be read as an Excel workbook (.xlsx).');
    }
    const file = keyFileOfWorkbook(raw);
    if (file.tables.reduce((n, t) => n + t.lines.length, 0) > MAX_KEY_LINES + 20) throw new KeyFileError(`This workbook has more than ${MAX_KEY_LINES.toLocaleString('en-GB')} lines, which is more than one register needs.`);
    return file;
  }
  if (bytes[0] === 0xd0 && bytes[1] === 0xcf) throw new KeyFileError('This is an older Excel file (.xls). Open it in Excel and save it as .xlsx, or export CSV from Jira, and try again.');
  if (!looksLikeText(bytes)) throw new KeyFileError('This file is neither an Excel workbook (.xlsx) nor a CSV file. Choose the write-back workbook or a Jira export as CSV or Excel.');
  const text = new TextDecoder('utf-8').decode(bytes);
  if (/^\s*<(!doctype\s+html|html|table)/i.test(text)) throw new KeyFileError('This file is a web page, which is what some Jira sites give for "Export Excel". Open it in Excel and save it as .xlsx, or export CSV instead.');
  const rows = parseCsv(text);
  return {
    kind: 'csv',
    tables: [{ sheet: '', lines: rows.map((r, i) => ({ rowNo: i + 1, cells: new Map(r.map((t, c) => [c + 1, { text: t, formula: false }] as [number, Cell]).filter(([, v]) => v.text !== '')) })) }],
  };
}

// ---------------------------------------------------------------------------------------------------------------------
// Planning
// ---------------------------------------------------------------------------------------------------------------------

const H_KEY_STRONG = ['issue key', 'jira key', 'forge jira key'];
const H_KEY_WEAK = ['key'];
/** Headings of the Register ID column; "Forge Register ID" is what the write-back adds when "Register ID" is the team's. */
export const REGISTER_ID_HEADINGS = ['register id', 'custom field register id', 'forge register id'];
const H_REGISTER_ID = REGISTER_ID_HEADINGS;
/** The write-back's own headings (writeback.ts adds them when the plain heading is the team's): they win when present. */
const H_FORGE_REGISTER_ID = ['forge register id'];
const H_FORGE_KEY = ['forge jira key'];
const H_LABELS = ['labels', 'label'];
const H_SUMMARY = ['summary'];
const H_DESCRIPTION = ['description'];
const H_TYPE = ['issue type', 'issuetype'];
const OTHER_TYPES = new Set(['sub task', 'subtask', 'epic', 'initiative', 'parent epic']);
const OTHER_DESC = /^h3\. (Sub-task|Capability|Initiative)\s*$/m;
const ROW_ID_RE = /^R-\d{4,}$/;
const DESC_ROW_RE = /^\* Register ID: (R\\?-\d{4,})\s*$/m;
const DESC_FEATURE_RE = /^\* Feature ID: (F\\?-[0-9.]+\\?-\d{2,})\s*$/m;
const FORMULA_START = /^[=+\-@]/;

const cellText = (l: Line, c: number | undefined): string => (c ? l.cells.get(c)?.text ?? '' : '');
const sha = (s: string): string => createHash('sha256').update(s).digest('hex');

function findHeader(t: Table, strong: string[], weak: string[] = []): { rowNo: number; col: number } | undefined {
  for (const names of [strong, weak]) {
    if (!names.length) continue;
    for (const l of t.lines) {
      if (l.rowNo > 15) break;
      for (const [c, v] of [...l.cells].sort((a, b) => a[0] - b[0])) if (names.includes(normaliseHeader(v.text))) return { rowNo: l.rowNo, col: c };
    }
  }
  return undefined;
}

function colOf(t: Table, headerRow: number, names: string[]): number | undefined {
  return colsOf(t, headerRow, names)[0];
}

/** Every column of the header row with one of these headings, left to right. */
function colsOf(t: Table, headerRow: number, names: string[]): number[] {
  const l = t.lines.find((x) => x.rowNo === headerRow);
  if (!l) return [];
  return [...l.cells].sort((a, b) => a[0] - b[0]).filter(([, v]) => names.includes(normaliseHeader(v.text))).map(([c]) => c);
}

/** The Register ID column of a header row: a "Forge Register ID" column wins over a plain "Register ID" one. */
export function registerIdColumnOf(cells: Map<number, { text: string }>): number | undefined {
  const sorted = [...cells].sort((a, b) => a[0] - b[0]);
  const find = (names: string[]) => sorted.find(([, v]) => names.includes(normaliseHeader(v.text)))?.[0];
  return find(H_FORGE_REGISTER_ID) ?? find(H_REGISTER_ID);
}

const lf = (s: string) => s.replace(/\r\n?/g, '\n');
/** A Summary as the file has it: white space collapsed, the apostrophe the Jira file puts before a formula-like start dropped. */
function plainSummary(s: string): string {
  const v = s.replace(/\s+/g, ' ').trim();
  return v.startsWith("'") && FORMULA_START.test(v.slice(1)) ? v.slice(1) : v;
}
/** The text of a feature anchor's "h3. Feature" block, read back as requirementFromDescription reads a story's. */
function featureNameFromDescription(desc: string): string | undefined {
  const head = 'h3. Feature\n';
  return desc.startsWith(head) ? requirementFromDescription(`h3. Requirement\n${desc.slice(head.length)}`) : undefined;
}

/** Columns a Jira export line is checked by, after it is joined by an ID. */
interface AgreeCols { summary?: number; description?: number; labels: number[]; teamLabel: string | null }

/**
 * Whether a line joined by a Register ID column or a Description ID line agrees with this register (the rule is in the
 * header comment). Answers undefined when it agrees, else the refusal code and its detail.
 */
function agreeWith(l: Line, cols: AgreeCols, expected: { summary: string; text: string; kind: 'row' | 'feature' }): { code: RefusalCode; detail?: string } | undefined {
  let checks = 0;
  const desc = lf(cellText(l, cols.description));
  let descOk: boolean | undefined;
  if (desc.trim()) {
    checks++;
    const back = expected.kind === 'row' ? requirementFromDescription(desc) : featureNameFromDescription(desc);
    descOk = back !== undefined && back === lf(expected.text);
  }
  const sum = cellText(l, cols.summary);
  if (sum.trim()) {
    checks++;
    if (plainSummary(sum) !== expected.summary) {
      return { code: 'summary-differs', detail: descOk === true ? SUMMARY_DETAIL.editedInJira : descOk === false ? SUMMARY_DETAIL.textChanged : SUMMARY_DETAIL.cannotTell };
    }
  }
  if (cols.teamLabel && cols.labels.length) {
    checks++;
    const labels = cols.labels.flatMap((c) => cellText(l, c).split(/[\s,;]+/)).filter(Boolean);
    if (!labels.includes(cols.teamLabel)) return { code: 'label-missing', detail: `The team label is ${cols.teamLabel}.` };
  }
  if (descOk === false) return { code: 'description-differs' };
  if (!checks) return { code: 'not-this-register' };
  return undefined;
}

interface Candidate { line: number; key: string; target: Target; joinedBy: PlanItem['joinedBy'] }

/** The write-back workbook's register sheet, when the file is one. */
function writebackTable(file: KeyFile, mapping: RegisterMapping): { t: Table; idCol: number; keyCol: number | undefined } | undefined {
  if (file.kind !== 'xlsx') return undefined;
  const t = file.tables.find((x) => x.sheet === mapping.registerSheet);
  if (!t) return undefined;
  const head = t.lines.find((x) => x.rowNo === mapping.headerRow);
  const idCol = head ? registerIdColumnOf(head.cells) : undefined;
  if (!idCol) return undefined;
  return { t, idCol, keyCol: colOf(t, mapping.headerRow, H_FORGE_KEY) ?? colOf(t, mapping.headerRow, H_KEY_STRONG) ?? mapping.columns.jiraKey };
}

/**
 * The plan for an uploaded file against the register. Pure. `fileSha` (the sha256 of the bytes) and the register's
 * revision go into planHash, so a confirm with another file or after another change is refused.
 */
export function planKeys(file: KeyFile, reg: RegisterView, fileSha: string): KeyPlan {
  const rowById = new Map(reg.rows.map((r) => [r.id, r]));
  const featureById = new Map(reg.features.map((f) => [f.id, f]));
  const refused: Refusal[] = [];
  const candidates: Candidate[] = [];
  let lines = 0; let blank = 0; let otherIssues = 0;
  const refuse = (line: number, key: string, target: Target | null, code: RefusalCode, detail?: string) => {
    refused.push({ line, key, target, code, reason: REFUSAL_TEXT[code], ...(detail ? { detail } : {}) });
  };
  /** The key of a line, or undefined when there is none or it is refused. */
  const keyOf = (l: Line, keyCol: number): string | undefined | null => {
    const c = l.cells.get(keyCol);
    const k = trimCell(c?.text ?? '').text;
    if (!k && !c?.formula) { blank++; return null; }
    if (c?.formula) { refuse(l.rowNo, k, null, 'key-formula'); return undefined; }
    if (!KEY_RE.test(k)) { refuse(l.rowNo, k.slice(0, 40), null, 'key-pattern'); return undefined; }
    return k;
  };

  let source: KeySource;
  let sheet = '';
  let keyColumn = '';
  const joins: KeyPlan['joins'] = { registerId: null, description: null, summary: null, issueType: null };
  const wbk = writebackTable(file, reg.mapping);
  if (wbk) {
    source = 'writeback';
    sheet = wbk.t.sheet;
    joins.registerId = 'Register ID';
    if (!wbk.keyCol) throw new KeyFileError(`The register sheet "${sheet}" of this workbook has a Register ID column but no "Jira key" column. Type the keys in a column headed Jira key and upload it again.`);
    keyColumn = wbk.t.lines.find((l) => l.rowNo === reg.mapping.headerRow)?.cells.get(wbk.keyCol)?.text.trim() || 'Jira key';
    const reqCol = reg.mapping.columns.requirement;
    for (const l of wbk.t.lines) {
      if (l.rowNo <= reg.mapping.headerRow) continue;
      const id = trimCell(cellText(l, wbk.idCol)).text;
      if (!id) continue;
      lines++;
      const key = keyOf(l, wbk.keyCol);
      if (!key) continue;
      const r = ROW_ID_RE.test(id) ? rowById.get(id) : undefined;
      if (!r) { refuse(l.rowNo, key, null, 'unknown-id', id.slice(0, 40)); continue; }
      const t: Target = { kind: 'row', id: r.id };
      if (r.gone) { refuse(l.rowNo, key, t, 'row-gone'); continue; }
      if (r.sheet !== sheet || r.rowNo !== l.rowNo) { refuse(l.rowNo, key, t, 'moved', `The register has ${r.id} on row ${r.rowNo}.`); continue; }
      if (!reqCol || sha(trimCell(cellText(l, reqCol)).text) !== r.textHash) { refuse(l.rowNo, key, t, 'text-changed'); continue; }
      if (r.excluded) { refuse(l.rowNo, key, t, 'row-excluded'); continue; }
      candidates.push({ line: l.rowNo, key, target: t, joinedBy: 'writeback' });
    }
  } else {
    source = file.kind === 'csv' ? 'jira-csv' : 'jira-xlsx';
    let table: Table | undefined; let head: { rowNo: number; col: number } | undefined;
    for (const t of file.tables) { const h = findHeader(t, H_KEY_STRONG, H_KEY_WEAK); if (h) { table = t; head = h; break; } }
    if (!table || !head) throw new KeyFileError('No column headed "Issue key" or "Key" was found in the first 15 lines. Export the issues from Jira with the Issue key column, or use the write-back workbook with a Jira key column.');
    sheet = table.sheet;
    const headLine = table.lines.find((l) => l.rowNo === head.rowNo)!;
    keyColumn = headLine.cells.get(head.col)!.text.trim();
    const idCol = colOf(table, head.rowNo, H_REGISTER_ID);
    const sumCol = colOf(table, head.rowNo, H_SUMMARY);
    const descCol = colOf(table, head.rowNo, H_DESCRIPTION);
    const typeCol = colOf(table, head.rowNo, H_TYPE);
    const agree: AgreeCols = { summary: sumCol, description: descCol, labels: colsOf(table, head.rowNo, H_LABELS), teamLabel: reg.teamLabel || null };
    const label = (c: number | undefined) => (c ? headLine.cells.get(c)!.text.trim() : null);
    joins.registerId = label(idCol); joins.summary = label(sumCol); joins.description = label(descCol); joins.issueType = label(typeCol);

    // exact Summaries of the Jira file: story summaries of rows in it, and feature anchor summaries
    const bySummary = new Map<string, Target[]>();
    const addSummary = (s: string, t: Target) => { const l = bySummary.get(s) ?? []; l.push(t); bySummary.set(s, l); };
    for (const r of reg.rows) if (!r.gone && !r.excluded && r.requirement.trim()) addSummary(storySummary(r.requirement), { kind: 'row', id: r.id });
    for (const f of reg.features) addSummary(storySummary(`Feature ${f.id}: ${f.name}`), { kind: 'feature', id: f.id });

    for (const l of table.lines) {
      if (l.rowNo <= head.rowNo) continue;
      if (![...l.cells.values()].some((c) => c.text.trim())) continue;
      lines++;
      const type = normaliseHeader(cellText(l, typeCol));
      const desc = cellText(l, descCol);
      if ((type && OTHER_TYPES.has(type)) || OTHER_DESC.test(desc.split('\n', 1)[0] ?? '')) { otherIssues++; continue; }
      const key = keyOf(l, head.col);
      if (!key) continue;
      let target: Target | undefined; let joinedBy: JoinBy | undefined;
      const idText = trimCell(cellText(l, idCol)).text;
      if (idText) {
        joinedBy = 'register-id';
        if (!ROW_ID_RE.test(idText) || !rowById.has(idText)) { refuse(l.rowNo, key, null, 'unknown-id', idText.slice(0, 40)); continue; }
        target = { kind: 'row', id: idText };
      } else {
        const mr = DESC_ROW_RE.exec(desc); const mf = DESC_FEATURE_RE.exec(desc);
        if (mr || mf) {
          joinedBy = 'description';
          const id = unescapeWiki(mr ? mr[1] : mf![1]);
          if (mr ? !rowById.has(id) : !featureById.has(id)) { refuse(l.rowNo, key, null, 'unknown-id', id.slice(0, 40)); continue; }
          target = { kind: mr ? 'row' : 'feature', id };
        } else {
          joinedBy = 'summary';
          // Jira keeps the apostrophe the file put before a Summary that starts like a formula
          const plain = plainSummary(cellText(l, sumCol));
          const hits = plain ? (bySummary.get(plain) ?? []) : [];
          if (hits.length > 1) { refuse(l.rowNo, key, null, 'several-matches', hits.slice(0, 5).map((h) => h.id).join(', ')); continue; }
          if (!hits.length) { refuse(l.rowNo, key, null, 'no-match'); continue; }
          target = hits[0];
        }
      }
      if (target.kind === 'row') {
        const r = rowById.get(target.id)!;
        if (r.gone) { refuse(l.rowNo, key, target, 'row-gone'); continue; }
        if (r.excluded) { refuse(l.rowNo, key, target, 'row-excluded'); continue; }
      }
      if (joinedBy !== 'summary') {
        const r = target.kind === 'row' ? rowById.get(target.id)! : undefined;
        const f = target.kind === 'feature' ? featureById.get(target.id)! : undefined;
        const bad = agreeWith(l, agree, r
          ? { kind: 'row', summary: storySummary(r.requirement), text: r.requirement }
          : { kind: 'feature', summary: storySummary(`Feature ${f!.id}: ${f!.name}`), text: f!.name });
        if (bad) { refuse(l.rowNo, key, target, bad.code, bad.detail); continue; }
      }
      candidates.push({ line: l.rowNo, key, target, joinedBy });
    }
  }

  // ---- across lines: one key per target, one target per key; exact repeats are counted, not refused
  let repeated = 0;
  const seen = new Set<string>();
  const uniq: Candidate[] = [];
  for (const c of candidates) {
    const k = `${targetRef(c.target)}=${c.key}`;
    if (seen.has(k)) { repeated++; continue; }
    seen.add(k); uniq.push(c);
  }
  const keysByTarget = new Map<string, Set<string>>();
  const targetsByKey = new Map<string, Set<string>>();
  for (const c of uniq) {
    const t = targetRef(c.target);
    keysByTarget.set(t, (keysByTarget.get(t) ?? new Set()).add(c.key));
    targetsByKey.set(c.key, (targetsByKey.get(c.key) ?? new Set()).add(t));
  }
  // keys the register already holds, by holder
  const holders = new Map<string, string[]>();
  const hold = (key: string, t: string) => { if (key) holders.set(key, [...(holders.get(key) ?? []), t]); };
  for (const r of reg.rows) if (!r.gone) hold(r.jiraKey, targetRef({ kind: 'row', id: r.id }));
  for (const f of reg.features) hold(f.jiraKey, targetRef({ kind: 'feature', id: f.id }));

  const writes: PlanItem[] = []; const replaces: PlanItem[] = [];
  let unchanged = 0;
  for (const c of uniq) {
    const t = targetRef(c.target);
    if ((keysByTarget.get(t)?.size ?? 0) > 1) { refuse(c.line, c.key, c.target, 'two-keys-one-target'); continue; }
    if ((targetsByKey.get(c.key)?.size ?? 0) > 1) { refuse(c.line, c.key, c.target, 'key-two-targets'); continue; }
    const others = (holders.get(c.key) ?? []).filter((h) => h !== t);
    if (others.length) { refuse(c.line, c.key, c.target, 'key-held-elsewhere', `Recorded on ${others.map((o) => o.split(':')[1]).slice(0, 3).join(', ')}.`); continue; }
    const from = c.target.kind === 'row' ? rowById.get(c.target.id)!.jiraKey : featureById.get(c.target.id)!.jiraKey;
    if (from === c.key) { unchanged++; continue; }
    const item: PlanItem = { ...c.target, key: c.key, from, line: c.line, joinedBy: c.joinedBy };
    (from ? replaces : writes).push(item);
  }
  refused.sort((a, b) => a.line - b.line);
  const order = (a: PlanItem, b: PlanItem) => (a.kind === b.kind ? (a.id < b.id ? -1 : a.id > b.id ? 1 : 0) : a.kind === 'row' ? -1 : 1);
  writes.sort(order); replaces.sort(order);
  const planHash = sha(JSON.stringify({
    file: fileSha, rev: reg.rev, source,
    writes: writes.map((w) => [w.kind, w.id, w.key]), replaces: replaces.map((w) => [w.kind, w.id, w.key, w.from]),
  }));
  const all = [...writes, ...replaces];
  return {
    source, sheet, keyColumn, joins, lines, blank, otherIssues, repeated, writes, replaces, unchanged, refused,
    counts: { writes: writes.length, replaces: replaces.length, refused: refused.length, rows: all.filter((x) => x.kind === 'row').length, features: all.filter((x) => x.kind === 'feature').length },
    planHash,
  };
}

/** The sha256 of an uploaded file's bytes (for planHash and the audit, never the file itself). */
export function fileSha256(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex');
}

/** The plan as the preview sends it: whole counts, lists cut at LIST_CAP each. */
export function planForScreen(p: KeyPlan): KeyPlan & { cut: { writes: boolean; replaces: boolean; refused: boolean } } {
  return {
    ...p, writes: p.writes.slice(0, LIST_CAP), replaces: p.replaces.slice(0, LIST_CAP), refused: p.refused.slice(0, LIST_CAP),
    cut: { writes: p.writes.length > LIST_CAP, replaces: p.replaces.length > LIST_CAP, refused: p.refused.length > LIST_CAP },
  };
}
