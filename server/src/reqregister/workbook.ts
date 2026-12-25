// The raw cell reader of the register lane (design 3.1). Bytes in, plain data out; no database, no scrubbing, no
// sentence splitting. It never goes through intake/parse.ts, because that path blanks formulas and scrubs text and a
// register row must stay word for word.
//
// A cell's text: a string as stored; rich text is its runs joined; a number or boolean as Excel's plain text; a date as
// YYYY-MM-DD (from the stored value in UTC, never from exceljs' local-time text); a hyperlink gives its text (the address
// is kept for the flow link); a formula gives its cached result as text with the flag `formula`; an error gives '' with
// the flag `error`; a merged cell is read from its master only (every other cell of the merge sees '' with `merged`).
// Strike: `struck` when the cell font is struck or every non-blank rich-text run is; `partly-struck` when some are.
// A number with a fractional part is marked `fraction` (a capability number typed as a number can lose a trailing zero).
// The text here is NOT trimmed: trimCell (shared/reqregister.ts) is applied by the importer.
import ExcelJS from 'exceljs';
import type { CellFlag } from '../../../shared/reqregister.ts';

export interface RawCell {
  /** Text exactly as read, before trimming. */
  text: string;
  flags: CellFlag[];
  /** A hyperlink's address. */
  link?: string;
  strike: 'none' | 'all' | 'part';
  /** The cell holds a number with a fractional part (or a formula whose result is one). Excel keeps 1.10 as 1.1, so a
   *  capability number typed this way may have lost a trailing zero. */
  fraction?: boolean;
}

export interface RawRow {
  rowNo: number;
  hidden: boolean;
  /** Sparse, keyed by 1-based column number. */
  cells: Map<number, RawCell>;
}

export interface RawSheet {
  name: string;
  hidden: boolean;
  rows: RawRow[];
  /** Highest column with content. */
  columns: number;
}

export interface RawWorkbook { sheets: RawSheet[] }

export class WorkbookError extends Error {}

/** Uncompressed size a workbook may unpack to. Keeps a small zip that unpacks to gigabytes from exhausting memory. */
export const MAX_UNPACKED_BYTES = 400 * 1024 * 1024;

/**
 * The total uncompressed size of a zip, read from its central directory without unpacking anything.
 * Returns undefined when the bytes are not a zip. ZIP64 entries count as too large.
 */
export function unpackedSize(buf: Uint8Array): number | undefined {
  const b = Buffer.from(buf.buffer, buf.byteOffset, buf.byteLength);
  if (b.length < 22 || b.readUInt32LE(0) !== 0x04034b50) return undefined;
  const from = Math.max(0, b.length - 22 - 65535);
  let eocd = -1;
  for (let i = b.length - 22; i >= from; i--) if (b.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  if (eocd < 0) return undefined;
  const count = b.readUInt16LE(eocd + 10);
  let p = b.readUInt32LE(eocd + 16);
  if (count === 0xffff || p === 0xffffffff) return Number.POSITIVE_INFINITY;
  let total = 0;
  for (let i = 0; i < count; i++) {
    if (p + 46 > b.length || b.readUInt32LE(p) !== 0x02014b50) return undefined;
    const size = b.readUInt32LE(p + 24);
    if (size === 0xffffffff) return Number.POSITIVE_INFINITY;
    total += size;
    p += 46 + b.readUInt16LE(p + 28) + b.readUInt16LE(p + 30) + b.readUInt16LE(p + 32);
  }
  return total;
}

/** Excel's plain text of a number (General format shows at most 15 significant digits). */
function numberText(n: number): string {
  if (!Number.isFinite(n)) return String(n);
  return Number.isInteger(n) ? String(n) : String(Number(n.toPrecision(15)));
}

function dateText(d: Date): string {
  return Number.isNaN(d.getTime()) ? '' : d.toISOString().slice(0, 10);
}

type Run = { text?: unknown; font?: { strike?: boolean } };

/** Text and strike of a plain value (string, number, date, rich text, hyperlink, formula result ...). */
function valueText(v: unknown, cellStrike: boolean, flags: Set<CellFlag>, out: { link?: string }): { text: string; strike: RawCell['strike'] } {
  if (v === null || v === undefined) return { text: '', strike: 'none' };
  if (typeof v === 'string') return { text: v, strike: cellStrike && v.trim() ? 'all' : 'none' };
  if (typeof v === 'number') return { text: numberText(v), strike: cellStrike ? 'all' : 'none' };
  if (typeof v === 'boolean') return { text: v ? 'TRUE' : 'FALSE', strike: cellStrike ? 'all' : 'none' };
  if (v instanceof Date) return { text: dateText(v), strike: cellStrike ? 'all' : 'none' };
  if (typeof v === 'object') {
    const o = v as Record<string, unknown>;
    if (Array.isArray(o.richText)) {
      const runs = o.richText as Run[];
      let struck = 0; let plain = 0;
      const text = runs.map((r) => {
        const t = typeof r.text === 'string' ? r.text : '';
        if (t.trim()) { if (r.font?.strike ?? cellStrike) struck++; else plain++; }
        return t;
      }).join('');
      return { text, strike: struck && !plain ? 'all' : struck ? 'part' : 'none' };
    }
    if ('error' in o) { flags.add('error'); return { text: '', strike: 'none' }; }
    if ('formula' in o || 'sharedFormula' in o) {
      flags.add('formula');
      return valueText(o.result, cellStrike, flags, out);
    }
    if ('hyperlink' in o) {
      flags.add('hyperlink');
      if (typeof o.hyperlink === 'string') out.link = o.hyperlink;
      return valueText(o.text, cellStrike, flags, out);
    }
    if ('text' in o) return valueText(o.text, cellStrike, flags, out);
  }
  return { text: String(v), strike: 'none' };
}

/** One cell, or undefined when it holds nothing worth keeping. */
export function readCell(cell: ExcelJS.Cell): RawCell | undefined {
  const flags = new Set<CellFlag>();
  if (cell.isMerged && cell.master && cell.master.address !== cell.address) {
    return { text: '', flags: ['merged'], strike: 'none' };
  }
  const out: { link?: string } = {};
  const { text, strike } = valueText(cell.value, !!cell.font?.strike, flags, out);
  if (cell.isMerged) flags.add('merged');
  if (strike === 'all') flags.add('struck');
  if (strike === 'part') flags.add('partly-struck');
  if (!text && !flags.size) return undefined;
  const v = cell.value as unknown;
  const num = v && typeof v === 'object' && ('formula' in v || 'sharedFormula' in v) ? (v as { result?: unknown }).result : v;
  const fraction = typeof num === 'number' && Number.isFinite(num) && !Number.isInteger(num);
  return { text, flags: [...flags], strike, ...(out.link ? { link: out.link } : {}), ...(fraction ? { fraction: true } : {}) };
}

/**
 * Reads every sheet of an .xlsx workbook. Throws WorkbookError with a plain message when the bytes are not a workbook
 * or would unpack to more than MAX_UNPACKED_BYTES.
 */
export async function readWorkbook(bytes: Uint8Array): Promise<RawWorkbook> {
  const size = unpackedSize(bytes);
  if (size === undefined) throw new WorkbookError('This file is not an Excel workbook (.xlsx). Save the register as .xlsx and upload it again.');
  if (size > MAX_UNPACKED_BYTES) throw new WorkbookError('This workbook would unpack to more than 400 MB, so it is not read. Remove embedded pictures or split it and try again.');
  const wb = new ExcelJS.Workbook();
  try {
    await wb.xlsx.load(Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength) as never);
  } catch {
    throw new WorkbookError('This file could not be read as an Excel workbook (.xlsx). Open it in Excel, save it as .xlsx and upload it again.');
  }
  const sheets: RawSheet[] = [];
  wb.eachSheet((ws) => {
    const rows: RawRow[] = [];
    let columns = 0;
    ws.eachRow({ includeEmpty: false }, (row, rowNo) => {
      const cells = new Map<number, RawCell>();
      row.eachCell({ includeEmpty: false }, (cell, col) => {
        const c = readCell(cell);
        if (c) { cells.set(col, c); if (col > columns) columns = col; }
      });
      if (cells.size) rows.push({ rowNo, hidden: !!row.hidden, cells });
    });
    sheets.push({ name: ws.name, hidden: ws.state === 'hidden' || ws.state === 'veryHidden', rows, columns });
  });
  if (!sheets.length) throw new WorkbookError('This file could not be read as an Excel workbook (.xlsx): it has no sheets. Open it in Excel, save it as .xlsx and upload it again.');
  return { sheets };
}

/** The text of a cell of a row, '' when absent. */
export function cellText(row: RawRow | undefined, col: number | null | undefined): string {
  return col && row ? row.cells.get(col)?.text ?? '' : '';
}
