// A returned Excel file: every sheet is read, a row belongs to an item when one of its cells holds just the item's
// reference, and its other cells are read like a Word row (answer cells, a choice picked from a list or typed, and
// printed context cells left out). Rows can be sorted, filtered or moved between sheets.
import ExcelJS from 'exceljs';
import { MAX_FILE_BYTES, ReplyParseError, type PackLayout, type ParseResult } from './common.ts';
import { matchDocx, type DocxContent, type DocxRow } from './docx.ts';
import { tidy } from './common.ts';

function cellText(v: ExcelJS.CellValue): { text: string; struck?: boolean } {
  if (v === null || v === undefined) return { text: '' };
  if (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean') return { text: typeof v === 'boolean' ? (v ? '☒' : '☐') : String(v) };
  if (v instanceof Date) return { text: v.toISOString().slice(0, 10) };
  const o = v as unknown as Record<string, unknown>;
  if (Array.isArray(o.richText)) return { text: (o.richText as { text: string }[]).map((r) => r.text).join('') };
  if ('result' in o) return cellText(o.result as ExcelJS.CellValue);
  if (typeof o.text === 'string') return { text: o.text };
  if ('error' in o) return { text: '' };
  return { text: '' };
}

export async function readXlsx(buf: Buffer): Promise<DocxContent> {
  if (buf.length > MAX_FILE_BYTES) throw new ReplyParseError('The file is larger than 10 MB. Send back only the filled-in pack.');
  const wb = new ExcelJS.Workbook();
  try { await wb.xlsx.load(buf as unknown as ArrayBuffer); } catch { throw new ReplyParseError('This file could not be opened as an Excel workbook (.xlsx). Save it as .xlsx and try again, or paste the reply text instead.'); }
  const tables: DocxRow[][] = [];
  let cells = 0;
  wb.eachSheet((ws) => {
    const rows: DocxRow[] = [];
    ws.eachRow({ includeEmpty: false }, (row) => {
      const out: DocxRow = { cells: [] };
      const n = Math.min(row.cellCount, 60);
      for (let i = 1; i <= n; i++) {
        if (++cells > 200_000) throw new ReplyParseError('The workbook has too many cells to read.');
        const c = row.getCell(i);
        const { text } = cellText(c.value);
        const struck = !!c.font?.strike;
        out.cells.push({ segs: [{ text, struck }], text: tidy(struck ? '' : text) });
      }
      rows.push(out);
    });
    tables.push(rows);
  });
  return { tables, paragraphs: [] };
}

export async function parseXlsx(buf: Buffer, lay: PackLayout): Promise<ParseResult> {
  return matchDocx(await readXlsx(buf), lay, { sheets: true });
}
