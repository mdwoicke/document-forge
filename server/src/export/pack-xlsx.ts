// Share packs in the Excel export: a "Read me" sheet from the pack's opening, then one sheet per table. On a reply
// table's sheet the answer cells (and the tick-box column, as a drop-down list) are the only unlocked cells: wide,
// wrapped and lightly tinted; everything else is locked and greyed. The sheets are protected without a password, so
// anyone can lift the protection from the Review tab if they need to.
//
// For the reply import: the ref of the pack is in cell B5 of "Read me" (and the workbook's subject and keywords).
// Each reply sheet has the model's columns in the model's order in row 1 (column i of the table is spreadsheet column
// i + 1), then one row per item from row 2, the ref alone in its own cell. A "Tag" column may follow the model's columns.
import ExcelJS from 'exceljs';
import type { DocModel } from '../../../shared/types.ts';
import type { PackHeader } from '../../../shared/share.ts';
import type { ExportOptions, TableBlock } from './common.ts';
import { sheetName } from './xlsx.ts';
import { PACK, isReplyTable, replyRoles, rowTag, longDate, plainDate, preparedFor, type ColumnRole } from './pack.ts';

const argb = (hex: string) => `FF${hex}`;
const NAVY = argb(PACK.navy);
const LOCKED_FILL = 'FFF3F4F6';
const LOCKED_TEXT = 'FF374151';
const ANSWER_FILL = 'FFEEF3FA';
const ANSWER_LINE = argb(PACK.boxLine);
/** The row of "Read me" whose column B holds the pack's reference. */
export const README_REF_ROW = 5;

function readMe(wb: ExcelJS.Workbook, h: PackHeader, sheets: { name: string; heading: string; rows: number; reply: boolean }[]): void {
  const ws = wb.getWorksheet('Read me')!;
  ws.getColumn(1).width = 22;
  ws.getColumn(2).width = 96;
  const labelFont = { bold: true, size: 9, color: { argb: argb(PACK.soft) } };
  const row = (a: string, b: string | ExcelJS.CellValue = '', bFont?: Partial<ExcelJS.Font>) => {
    const r = ws.addRow([a, b]);
    r.getCell(1).font = labelFont;
    r.getCell(1).alignment = { vertical: 'top' };
    r.getCell(2).alignment = { wrapText: true, vertical: 'top' };
    if (bFont) r.getCell(2).font = bFont;
    return r;
  };
  const r1 = ws.addRow([h.projectName.toUpperCase()]);
  r1.getCell(1).font = { bold: true, size: 9, color: { argb: argb(PACK.soft) } };
  const r2 = ws.addRow([h.title]);
  r2.getCell(1).font = { bold: true, size: 18, color: { argb: NAVY } };
  r2.height = 28;
  const r3 = ws.addRow([preparedFor(h)]);
  r3.getCell(1).font = { size: 12, color: { argb: argb(PACK.text) } };
  ws.addRow([]);
  // row 5: the reference (a fixed place the reply import can read)
  row('Reference', h.ref, { bold: true, size: 11 });
  row('Reply by', h.replyBy ? longDate(h.replyBy) : 'No date set', { bold: true, size: 12, color: { argb: NAVY } });
  if (h.from) row('From', h.from);
  row('Date', plainDate(h.date));
  ws.addRow([]);
  row('What we need', h.ask, { size: 12 }).height = Math.max(20, Math.ceil(h.ask.length / 90) * 17);
  if (h.note) row('', h.note, { italic: true, color: { argb: argb(PACK.muted) } }).height = Math.max(16, Math.ceil(h.note.length / 95) * 15);
  if (h.figures?.length) row('In this pack', h.figures.map((f) => `${f.value} ${f.label.toLowerCase()}`).join('   ·   '), { bold: true });
  ws.addRow([]);
  const steps = [...h.howToReply, 'In this workbook, fill in only the shaded cells; the other cells are locked. Please keep the Ref column exactly as it is.'];
  steps.forEach((s, n) => { row(n === 0 ? 'How to reply' : '', `${n + 1}.  ${s}`).height = Math.max(16, Math.ceil((s.length + 4) / 115) * 15); });
  ws.addRow([]);
  const hdr = ws.addRow(['Sheet', 'What it holds']);
  hdr.eachCell((c) => { c.font = { bold: true, color: { argb: 'FFFFFFFF' } }; c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: NAVY } }; });
  for (const s of sheets) {
    const r = ws.addRow([s.name, `${s.heading} (${s.rows} ${s.rows === 1 ? 'row' : 'rows'})${s.reply ? ': please fill in the shaded cells' : ''}`]);
    r.getCell(1).value = { text: s.name, hyperlink: `#'${s.name.replace(/'/g, "''")}'!A1` };
    r.getCell(1).font = { color: { argb: 'FF1D4ED8' }, underline: true };
  }
  ws.views = [{ showGridLines: false }];
  ws.pageSetup = { orientation: 'portrait', fitToPage: true, fitToWidth: 1, fitToHeight: 0, margins: { left: 0.6, right: 0.6, top: 0.7, bottom: 0.7, header: 0.3, footer: 0.3 } };
}

function columnWidth(b: TableBlock, i: number, role: ColumnRole): number {
  const texts = [b.columns[i], ...b.rows.map((r) => String(r.cells[i] ?? ''))];
  const longest = Math.max(...texts.map((t) => t.length));
  if (role === 'ref') return Math.max(10, Math.min(24, longest + 3));
  if (role === 'choice') return 18;
  if (role === 'answer') return 60;
  if (role === 'flag') return Math.max(10, b.columns[i].length + 3);
  const avg = b.rows.reduce((a, r) => a + String(r.cells[i] ?? '').length, 0) / Math.max(1, b.rows.length);
  return Math.max(14, Math.min(55, Math.round(avg / 4) + 12, longest + 2));
}

async function tableSheet(wb: ExcelJS.Workbook, name: string, b: TableBlock): Promise<void> {
  const reply = isReplyTable(b);
  const roles: ColumnRole[] = reply ? replyRoles(b) : b.columns.map(() => 'text');
  const tags = b.rows.some((r) => rowTag(r));
  const ws = wb.addWorksheet(name, { views: [{ state: 'frozen', ySplit: 1, xSplit: reply ? b.reply.refColumn + 1 : 0, showGridLines: !reply }] });
  const columns = [...b.columns, ...(tags ? ['Tag'] : [])];
  const header = ws.addRow(columns);
  header.height = 32;
  header.eachCell((c, n) => {
    const writable = roles[n - 1] === 'answer' || roles[n - 1] === 'choice';
    c.font = { bold: true, color: { argb: 'FFFFFFFF' } };
    c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: writable ? NAVY : 'FF4B5563' } };
    c.alignment = { wrapText: true, vertical: 'middle' };
  });
  const widths = columns.map((_, i) => (i < b.columns.length ? columnWidth(b, i, roles[i]) : 12));
  widths.forEach((w, i) => { ws.getColumn(i + 1).width = w; });
  const choices = reply && b.reply.choices?.length ? b.reply.choices : undefined;
  b.rows.forEach((r) => {
    // every cell stays text: a ref such as "REQ-011/REQ-106" or "007" must come back exactly as sent
    const values = [...b.columns.map((_, i) => (roles[i] === 'answer' || roles[i] === 'choice' ? '' : String(r.cells[i] ?? ''))), ...(tags ? [rowTag(r)] : [])];
    const row = ws.addRow(values);
    let lines = 1;
    values.forEach((v, i) => { lines = Math.max(lines, Math.ceil((String(v).length * 1.1) / Math.max(8, widths[i] - 2)) + (String(v).match(/\n/g)?.length ?? 0)); });
    row.height = Math.min(409, Math.max(reply ? 64 : 15, lines * 15 + 6));
    row.eachCell({ includeEmpty: true }, (c, n) => {
      const role = roles[n - 1] ?? 'text';
      c.alignment = { wrapText: true, vertical: 'top' };
      if (reply && (role === 'answer' || role === 'choice')) {
        c.protection = { locked: false };
        c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: ANSWER_FILL } };
        c.border = { top: { style: 'thin', color: { argb: ANSWER_LINE } }, bottom: { style: 'thin', color: { argb: ANSWER_LINE } }, left: { style: 'thin', color: { argb: ANSWER_LINE } }, right: { style: 'thin', color: { argb: ANSWER_LINE } } };
        if (role === 'choice' && choices) {
          c.dataValidation = { type: 'list', allowBlank: true, formulae: [`"${choices.join(',').replace(/"/g, '')}"`], showErrorMessage: true, errorTitle: 'Choose one', error: `Choose one of: ${choices.join(', ')}.`, showInputMessage: true, promptTitle: 'Your choice', prompt: `Choose ${choices.join(' or ')} from the list.` };
        }
      } else if (reply) {
        c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: LOCKED_FILL } };
        c.font = role === 'ref' ? { bold: true, color: { argb: NAVY } } : role === 'flag' && /^y/i.test(String(c.value ?? '')) ? { bold: true, color: { argb: NAVY } } : { color: { argb: LOCKED_TEXT } };
        c.border = { bottom: { style: 'thin', color: { argb: 'FFD1D5DB' } } };
      }
    });
  });
  ws.pageSetup = { orientation: 'landscape', fitToPage: true, fitToWidth: 1, fitToHeight: 0, printTitlesRow: '1:1', margins: { left: 0.4, right: 0.4, top: 0.6, bottom: 0.6, header: 0.3, footer: 0.3 } };
  if (reply) {
    // locked without a password: the answer cells are the only ones that take typing; rows and columns can still be resized
    await ws.protect('', { selectLockedCells: true, selectUnlockedCells: true, formatColumns: true, formatRows: true, formatCells: false, insertRows: false, deleteRows: false, sort: false, autoFilter: false });
  }
}

/** The workbook of a share pack. */
export async function exportPackXlsx(model: DocModel & { pack: PackHeader }, opts: ExportOptions): Promise<Buffer> {
  const h = model.pack;
  const wb = new ExcelJS.Workbook();
  wb.creator = 'Document Forge';
  wb.title = h.title;
  wb.subject = h.ref;
  wb.keywords = h.ref;
  wb.description = `${h.projectName}: ${h.title} (${h.ref})`;
  wb.created = new Date(opts.date ?? model.generatedAt ?? Date.now());
  wb.addWorksheet('Read me');
  const used = new Set<string>(['read me', 'about']);
  const trail: string[] = [];
  const sheets: { name: string; heading: string; rows: number; reply: boolean }[] = [];
  for (const b of model.blocks) {
    if (b.t === 'h') { trail.length = b.level - 1; trail[b.level - 1] = b.text; }
    if (b.t !== 'table') continue;
    const heading = trail.filter(Boolean).slice(-1)[0] ?? h.title;
    const name = sheetName(b.sheet || heading, used);
    await tableSheet(wb, name, b);
    sheets.push({ name, heading, rows: b.rows.length, reply: isReplyTable(b) });
  }
  readMe(wb, h, sheets);
  const out = await wb.xlsx.writeBuffer();
  return Buffer.from(out as ArrayBuffer);
}
