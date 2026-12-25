// Reading the current-system Jira mapping document of Register > Baseline (design 13.4). Bytes in, plain data out; no
// database, no model. An Excel workbook goes through readWorkbook (workbook.ts) after every part of its zip has been
// unpacked once here with a hard limit (the sizes a zip declares can lie); a CSV file through this file's own reader,
// which reads as parseCsvRows (intake/parse.ts) does but stops at the column and row limits before it builds anything.
// Rows are kept ragged (each as wide as its own last cell), never padded to the widest row.
// Cells are untrusted: they are kept as text and never evaluated.
import { inflateRawSync } from 'node:zlib';
import { readWorkbook, WorkbookError, type RawSheet } from './workbook.ts';
import {
  BASELINE_COLUMNS, HEADER_WORDS, MAX_BASELINE_BYTES, MAX_BASELINE_COLUMNS, MAX_BASELINE_ITEMS, MAX_BASELINE_MB, MAX_BASELINE_SHEETS,
  MAX_BASELINE_SHEET_ROWS, itemTextOf, shownText, type BaselineColumn, type BaselineSheetPreview,
} from '../../../shared/reqregister-baseline.ts';
import type { BaselineMapping } from '../../../shared/reqregister.ts';

export class BaselineError extends Error {}

/** A sheet as plain text rows (1-based row numbers, 0-based cells). */
export interface BaselineSheet { name: string; hidden: boolean; rows: { rowNo: number; cells: string[] }[]; columns: number }

export type BaselineKind = 'xlsx' | 'csv';

/** The kind of a file by its name, or undefined when it is neither. */
export function kindOf(fileName: string): BaselineKind | undefined {
  if (/\.xlsx$/i.test(fileName)) return 'xlsx';
  if (/\.csv$/i.test(fileName)) return 'csv';
  return undefined;
}

const n = (x: number) => x.toLocaleString('en-GB');
const TOO_WIDE = (sheet: string, cols: number) =>
  `The sheet "${shownText(sheet).slice(0, 100)}" has text in column ${n(cols)}; Document Forge reads sheets of up to ${n(MAX_BASELINE_COLUMNS)} columns. Remove the columns you do not need (or save only the mapping sheet) and upload it again. Nothing was kept.`;
const TOO_LONG = (sheet: string) =>
  `The sheet "${shownText(sheet).slice(0, 100)}" has more than ${n(MAX_BASELINE_SHEET_ROWS)} rows with text; Document Forge reads at most ${n(MAX_BASELINE_ITEMS)} items. Split it and load the part that matters. Nothing was kept.`;
/** What all parts of an uploaded workbook may unpack to, together (checked here, whatever the zip declares). */
export const MAX_BASELINE_UNPACKED = 200 * 1024 * 1024;

function fromRaw(s: RawSheet): BaselineSheet {
  if (s.columns > MAX_BASELINE_COLUMNS) throw new BaselineError(TOO_WIDE(s.name, s.columns));
  if (s.rows.length > MAX_BASELINE_SHEET_ROWS) throw new BaselineError(TOO_LONG(s.name));
  return {
    name: s.name, hidden: s.hidden, columns: s.columns,
    rows: s.rows.map((r) => {
      let last = 0;
      for (const c of r.cells.keys()) if (c > last) last = c;
      const cells: string[] = [];
      for (let c = 1; c <= last; c++) cells.push(r.cells.get(c)?.text ?? '');
      return { rowNo: r.rowNo, cells };
    }),
  };
}

/**
 * Unpacks every part of a zip once with a hard limit on the total output and throws BaselineError when it would go over
 * (or the zip cannot be walked). Nothing is kept: this only proves the workbook reader will not unpack more than that.
 */
export function checkUnpacked(bytes: Uint8Array, limit = MAX_BASELINE_UNPACKED): void {
  const b = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const notXlsx = 'This file is not an Excel workbook (.xlsx). Save the document as .xlsx or .csv and upload it again.';
  const tooBig = `This workbook would unpack to more than ${limit / 1024 / 1024} MB, so it is not read. Remove embedded pictures or save only the mapping sheet and try again.`;
  if (b.length < 22 || b.readUInt32LE(0) !== 0x04034b50) throw new BaselineError(notXlsx);
  let eocd = -1;
  for (let i = b.length - 22; i >= Math.max(0, b.length - 22 - 65535); i--) if (b.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  if (eocd < 0) throw new BaselineError(notXlsx);
  const count = b.readUInt16LE(eocd + 10);
  let p = b.readUInt32LE(eocd + 16);
  if (count === 0xffff || p === 0xffffffff) throw new BaselineError(tooBig);
  let left = limit;
  for (let i = 0; i < count; i++) {
    if (p + 46 > b.length || b.readUInt32LE(p) !== 0x02014b50) throw new BaselineError(notXlsx);
    const method = b.readUInt16LE(p + 10);
    const csize = b.readUInt32LE(p + 20);
    const at = b.readUInt32LE(p + 42);
    if (csize === 0xffffffff || at === 0xffffffff) throw new BaselineError(tooBig);
    if (at + 30 > b.length || b.readUInt32LE(at) !== 0x04034b50) throw new BaselineError(notXlsx);
    const start = at + 30 + b.readUInt16LE(at + 26) + b.readUInt16LE(at + 28);
    const raw = b.subarray(start, Math.min(b.length, start + csize));
    if (method === 0) left -= raw.length;
    else if (method === 8) {
      try { left -= inflateRawSync(raw, { maxOutputLength: Math.max(1, left) }).length; } catch (e) {
        if ((e as { code?: string }).code === 'ERR_BUFFER_TOO_LARGE' || e instanceof RangeError) throw new BaselineError(tooBig);
        throw new BaselineError('This file could not be read as an Excel workbook (.xlsx): part of it is damaged. Open it in Excel, save it as .xlsx and upload it again.');
      }
    }
    if (left < 0) throw new BaselineError(tooBig);
    p += 46 + b.readUInt16LE(p + 28) + b.readUInt16LE(p + 30) + b.readUInt16LE(p + 32);
  }
}

/**
 * A CSV file as rows, read exactly as parseCsvRows reads it (the same delimiter choice, quotes, line ends and byte order
 * mark), but refused as soon as a row has more than MAX_BASELINE_COLUMNS cells or more than MAX_BASELINE_SHEET_ROWS rows
 * hold text, so a hostile file never builds a huge row. Row numbers count every line, blank ones too; blank rows are left
 * out.
 */
export function readCsv(text: string): BaselineSheet {
  const s = text.replace(/^\uFEFF/, '');
  const nl = s.search(/\r?\n/);
  const firstLine = nl < 0 ? s : s.slice(0, nl);
  const delim = (firstLine.match(/;/g)?.length ?? 0) > (firstLine.match(/,/g)?.length ?? 0) ? ';' : firstLine.includes('\t') && !firstLine.includes(',') ? '\t' : ',';
  const rows: { rowNo: number; cells: string[] }[] = [];
  let columns = 0;
  let rowNo = 0;
  let row: string[] = [];
  let cell = '';
  let q = false;
  const pushCell = () => {
    row.push(cell); cell = '';
    if (row.length > MAX_BASELINE_COLUMNS) throw new BaselineError(TOO_WIDE('CSV', row.length));
  };
  const pushRow = () => {
    rowNo++;
    if (row.some((c) => c !== '')) {
      rows.push({ rowNo, cells: row });
      if (row.length > columns) columns = row.length;
      if (rows.length > MAX_BASELINE_SHEET_ROWS) throw new BaselineError(TOO_LONG('CSV'));
    }
    row = [];
  };
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (q) {
      if (ch === '"') { if (s[i + 1] === '"') { cell += '"'; i++; } else q = false; }
      else cell += ch;
    } else if (ch === '"' && cell === '') q = true;
    else if (ch === delim) pushCell();
    else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && s[i + 1] === '\n') i++;
      pushCell(); pushRow();
    } else cell += ch;
  }
  if (cell !== '' || row.length) { pushCell(); pushRow(); }
  return { name: 'CSV', hidden: false, columns, rows };
}

/** Every sheet of the document. Throws BaselineError with a plain message when it cannot be read. */
export async function readBaseline(bytes: Uint8Array, kind: BaselineKind): Promise<BaselineSheet[]> {
  if (bytes.length > MAX_BASELINE_BYTES) throw new BaselineError(`The file is larger than the ${MAX_BASELINE_MB} MB limit. Nothing was kept.`);
  if (!bytes.length) throw new BaselineError('The file is empty. Nothing was kept.');
  if (kind === 'xlsx') {
    checkUnpacked(bytes);
    let raw: RawSheet[];
    try {
      raw = (await readWorkbook(bytes)).sheets;
    } catch (e) {
      if (e instanceof WorkbookError) throw new BaselineError(e.message.replace('the register', 'the document'));
      throw e;
    }
    if (raw.length > MAX_BASELINE_SHEETS) throw new BaselineError(`The workbook has ${n(raw.length)} sheets; Document Forge reads workbooks of up to ${MAX_BASELINE_SHEETS} sheets. Save only the mapping sheet and upload it again. Nothing was kept.`);
    return raw.map(fromRaw);
  }
  const head = bytes.subarray(0, Math.min(bytes.length, 8192));
  if (head.includes(0)) throw new BaselineError('This file is not a CSV text file. Save the current-system document as .csv (UTF-8) or .xlsx and upload it again.');
  return [readCsv(new TextDecoder('utf-8', { fatal: false }).decode(bytes))];
}

const PREVIEW_ROWS = 30;
const PREVIEW_COLUMNS = 30;
const PREVIEW_CELL = 200;

/** The first rows of each sheet for the mapping step: text only, each cell cut short. */
export function previewSheets(sheets: BaselineSheet[]): BaselineSheetPreview[] {
  return sheets.map((s) => ({
    name: s.name,
    columns: Math.min(s.columns, PREVIEW_COLUMNS),
    dataRows: s.rows.length,
    rows: s.rows.slice(0, PREVIEW_ROWS).map((r) => ({
      rowNo: r.rowNo,
      cells: r.cells.slice(0, PREVIEW_COLUMNS).map((c0) => { const c = shownText(c0); return c.length > PREVIEW_CELL ? `${c.slice(0, PREVIEW_CELL)}...` : c; }),
    })),
  }));
}

/** Forge's guess of the header row and columns, from the header words (HEADER_WORDS). The row of the first visible
 *  sheet among the first 20 rows that names the most kinds of column (at least two, one of them a summary or a
 *  description) wins; else the first sheet, row 1, with no column chosen. A person confirms or changes it. */
export function guessMapping(sheets: BaselineSheet[]): BaselineMapping {
  let best: { sheet: string; headerRow: number; columns: BaselineMapping['columns']; headerTexts: NonNullable<BaselineMapping['headerTexts']>; score: number } | undefined;
  for (const s of sheets.filter((x) => !x.hidden)) {
    for (const r of s.rows.slice(0, 20)) {
      const columns: BaselineMapping['columns'] = {};
      const headerTexts: NonNullable<BaselineMapping['headerTexts']> = {};
      const used = new Set<number>();
      for (const kind of ['key', 'description', 'summary', 'group'] as BaselineColumn[]) {
        const i = r.cells.findIndex((c, j) => !used.has(j) && c.trim().length <= 60 && HEADER_WORDS[kind].test(c.trim()));
        if (i >= 0) { used.add(i); columns[kind] = i + 1; headerTexts[kind] = r.cells[i].trim(); }
      }
      const score = used.size;
      if (score >= 2 && (columns.summary || columns.description) && (!best || score > best.score)) best = { sheet: s.name, headerRow: r.rowNo, columns, headerTexts, score };
    }
    if (best) break;
  }
  if (best) return { sheet: best.sheet, headerRow: best.headerRow, columns: best.columns, headerTexts: best.headerTexts };
  const first = sheets.find((x) => !x.hidden) ?? sheets[0];
  return { sheet: first?.name ?? '', headerRow: first?.rows[0]?.rowNo ?? 1, columns: {}, headerTexts: {} };
}

/** Why a mapping cannot be used with these sheets, or undefined. */
export function mappingProblem(sheets: BaselineSheet[], m: BaselineMapping): string | undefined {
  const s = sheets.find((x) => x.name === m.sheet);
  if (!s) return 'There is no sheet of that name in the document.';
  if (!m.columns.summary && !m.columns.description) return 'Choose the Summary column, the Description column or both: the compare needs a text.';
  const cols = BASELINE_COLUMNS.map((k) => m.columns[k]).filter((c): c is number => c !== undefined);
  if (new Set(cols).size !== cols.length) return 'Each column can be used for one thing only.';
  if (cols.some((c) => c < 1 || c > Math.max(1, s.columns))) return 'A chosen column is past the last column of the sheet.';
  return undefined;
}

export interface ParsedItem { key: string; text: string; group: string; sheet: string; rowNo: number }

/** One item per row below the header row that has a key or a text. Text as typed (Description, else Summary: it is what
 *  the compare reads, so bidirectional controls are removed only where it is shown); key and group trimmed, with
 *  bidirectional and control characters removed (they are shown and sent back as typed, so they are stored clean). */
export function itemsOf(sheets: BaselineSheet[], m: BaselineMapping): { items: ParsedItem[]; cut: number } {
  const s = sheets.find((x) => x.name === m.sheet);
  if (!s) throw new BaselineError('There is no sheet of that name in the document.');
  const at = (cells: string[], c: number | undefined) => (c ? cells[c - 1] ?? '' : '');
  const items: ParsedItem[] = [];
  let cut = 0;
  for (const r of s.rows) {
    if (r.rowNo <= m.headerRow) continue;
    const summary = at(r.cells, m.columns.summary);
    const description = at(r.cells, m.columns.description);
    const full = (m.columns.description && description.trim() ? description : summary);
    const text = itemTextOf(summary, description, m);
    if (text.length < full.length && full.trim()) cut++;
    const key = shownText(at(r.cells, m.columns.key)).trim();
    if (!key && !text.trim()) continue;
    items.push({ key, text, group: shownText(at(r.cells, m.columns.group)).trim(), sheet: s.name, rowNo: r.rowNo });
    if (items.length > MAX_BASELINE_ITEMS) throw new BaselineError(`The document has more than ${MAX_BASELINE_ITEMS.toLocaleString('en-GB')} items below the header row. Split it and load the part that matters, or ask for the limit to be raised.`);
  }
  return { items, cut };
}
