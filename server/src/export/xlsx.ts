// Excel export for tabular documents: one sheet per table plus an About sheet with a sheet index. Numbers stay numbers
// (with the column's unit as a number format), header rows are frozen, styled and filtered.
import ExcelJS from 'exceljs';
import type { DocModel } from '../../../shared/types.ts';
import { INTERNAL_LINE, versionOf, dateOf, prepareTable, type ExportOptions, type TableBlock } from './common.ts';
import { exportPackXlsx } from './pack-xlsx.ts';

const AMBER = 'FFFDDCA5'; // light amber behind assumed rows
const HEADER = 'FFE5E7EB';
const FILLER = new Set(['a', 'an', 'the', 'of', 'to', 'for', 'and', 'in', 'on', 'by', 'with', 'from']);

/** Sheet names: at most 31 characters, meaningful when shortened (filler words go first), unique in the workbook. */
export function sheetName(raw: string, used: Set<string>): string {
  let base = (raw || 'Table').replace(/[\[\]:*?\/\\]/g, ' ').replace(/\s+/g, ' ').trim().replace(/^'+|'+$/g, '') || 'Table';
  if (base.toLowerCase() === 'about' || base.toLowerCase() === 'history') base = `${base} table`;
  base = shorten(base, 31);
  let name = base;
  let n = 2;
  while (used.has(name.toLowerCase())) {
    const suffix = ` (${n++})`;
    name = `${shorten(base, 31 - suffix.length)}${suffix}`;
  }
  used.add(name.toLowerCase());
  return name;
}

function shorten(s: string, max: number): string {
  if (s.length <= max) return s;
  const words = s.split(' ');
  const kept = words.filter((w, i) => i === 0 || !FILLER.has(w.toLowerCase()));
  let t = kept.join(' ');
  if (t.length <= max) return t;
  // keep the first words and the last one, which often tells similar tables apart ("... roster layout" / "... roster rules")
  const last = kept[kept.length - 1];
  if (kept.length > 2 && last.length <= max / 3) {
    let head = '';
    for (const w of kept.slice(0, -1)) {
      const next = head ? `${head} ${w}` : w;
      if (next.length + 1 + last.length > max) break;
      head = next;
    }
    if (head) return `${head} ${last}`;
  }
  t = t.slice(0, max);
  const cut = t.lastIndexOf(' ');
  return (cut > max / 2 ? t.slice(0, cut) : t).trim();
}

/** Columns whose plain-number cells are written as numbers, so a spreadsheet can sum them. Other cells stay text (a WBS code such as "1.10" must not become 1.1). */
export const NUMERIC_COLUMNS = /^(?:story points|points|effort \(days\)|days)$/i;
export function numericCell(column: string, v: string): string | number {
  return NUMERIC_COLUMNS.test(column.trim()) && /^-?\d+(?:\.\d+)?$/.test(v.trim()) ? Number(v) : v;
}

const UNIT_ALIASES: Record<string, string> = {
  day: 'days', days: 'days', d: 'days', hour: 'hours', hours: 'hours', hrs: 'hours', hr: 'hours', h: 'hours',
  week: 'weeks', weeks: 'weeks', wk: 'weeks', point: 'points', points: 'points', pts: 'points', pt: 'points',
  minute: 'minutes', minutes: 'minutes', mins: 'minutes', min: 'minutes', '%': '%', mb: 'MB', gb: 'GB', kb: 'KB',
};

interface NumCol { unit: string; decimals: boolean }

/** A cell value as a number, with its unit ('' for none), or undefined when it is text (ids and codes stay text). */
export function asNumber(v: unknown): { n: number; unit: string; decimals: boolean } | undefined {
  if (typeof v === 'number' && Number.isFinite(v)) return { n: v, unit: '', decimals: !Number.isInteger(v) };
  const s = String(v ?? '').trim();
  const m = /^(-?(?:0|[1-9]\d{0,2}(?:,\d{3})+|[1-9]\d*)(?:\.(\d+))?)\s*(%|[A-Za-z]+)?$/.exec(s);
  if (!m) return undefined;
  if (m[2] && m[2].endsWith('0')) return undefined;          // "1.10" is a section number, not 1.1
  const unit = m[3] ? UNIT_ALIASES[m[3].toLowerCase()] : '';
  if (unit === undefined) return undefined;
  return { n: Number(m[1].replace(/,/g, '')), unit, decimals: !!m[2] };
}

/** Columns whose every filled cell is a number in the same unit, whatever the column is called (ids such as "007" and section numbers such as "1.10" stay text). */
function numericColumns(b: TableBlock): Map<number, NumCol> {
  const out = new Map<number, NumCol>();
  b.columns.forEach((_name, i) => {
    const hint = b.units?.[i] ? (UNIT_ALIASES[String(b.units[i]).toLowerCase()] ?? String(b.units[i])) : undefined;
    const vals = b.rows.map((r) => r.cells[i] as unknown).filter((v) => String(v ?? '').trim() !== '');
    if (!vals.length) return;
    const parsed = vals.map(asNumber);
    if (parsed.some((p) => !p)) return;
    const units = new Set(parsed.map((p) => p!.unit).filter(Boolean));
    if (units.size > 1) return;
    if (hint && units.size && !units.has(hint)) return;
    const unit = hint ?? [...units][0] ?? '';
    out.set(i, { unit, decimals: parsed.some((p) => p!.decimals) });
  });
  return out;
}

function numFmt(c: NumCol): string {
  const base = c.decimals ? '#,##0.0#' : '#,##0';
  if (!c.unit) return base;
  if (c.unit === '%') return c.decimals ? '0.0#%' : '0%';
  return `${base} "${c.unit.replace(/"/g, '')}"`;
}

export async function exportXlsx(model: DocModel, opts: ExportOptions): Promise<Buffer> {
  // a share pack has its own workbook: a "Read me" sheet and sheets with answer cells to fill in
  if (model.pack) return exportPackXlsx({ ...model, pack: model.pack }, opts);
  const wb = new ExcelJS.Workbook();
  wb.creator = 'Document Forge';
  wb.title = model.title;
  wb.created = new Date(opts.date ?? model.generatedAt ?? Date.now());
  const about = wb.addWorksheet('About');
  const used = new Set<string>(['about']);

  // collect tables with the nearest preceding heading trail
  const trail: string[] = [];
  const tables: { heading: string; block: TableBlock }[] = [];
  for (const b of model.blocks) {
    if (b.t === 'h') { trail.length = b.level - 1; trail[b.level - 1] = b.text; }
    if (b.t === 'table') tables.push({ heading: trail.filter(Boolean).slice(-1)[0] ?? model.title, block: b });
  }

  const index: { name: string; heading: string; rows: number }[] = [];
  for (const { heading, block } of tables) {
    const name = sheetName(block.sheet || heading, used);
    const ws = wb.addWorksheet(name, { views: [{ state: 'frozen', ySplit: 1 }] });
    const prep = prepareTable(block);
    // columns only the sheet shows go after the table's own columns, before Sources
    const extra = block.xlsxExtra?.columns.length ? block.xlsxExtra : undefined;
    const cols = [...block.columns, ...(extra?.columns ?? []), ...(prep.sourcesCol >= 0 ? [prep.columns[prep.sourcesCol]] : [])];
    // matched by the row's first cell (its id), so rows reordered or removed by an edit still get their own cells
    const extraCells = (k: number) => (extra ? extra.columns.map((_, j) => extra.byId[String(block.rows[k]?.cells[0] ?? '')]?.[j] ?? '') : []);
    const shown = prep.rows.map((r, k) => [...r.cells.slice(0, block.columns.length), ...extraCells(k), ...(prep.sourcesCol >= 0 ? [r.cells[prep.sourcesCol]] : [])]);
    const numeric = numericColumns(block);
    ws.addRow(cols);
    block.rows.forEach((r, k) => {
      const cells: (string | number)[] = block.columns.map((_, i) => {
        const v = r.cells[i] as unknown;
        const nc = numeric.get(i);
        const p = nc ? asNumber(v) : undefined;
        if (nc && p) return nc.unit === '%' ? p.n / 100 : p.n;
        // any other cell whose whole text is a plain number is a number too, whatever its column is called
        const bare = asNumber(v);
        if (bare && !bare.unit) return bare.n;
        return v === undefined || v === null ? '' : String(v);
      });
      cells.push(...extraCells(k));
      if (prep.sourcesCol >= 0) cells.push(prep.rows[k].cells[prep.sourcesCol]);
      const row = ws.addRow(cells);
      if (r.assumption) row.eachCell({ includeEmpty: true }, (c) => { c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: AMBER } }; });
      if (r.assumption) row.getCell(1).note = 'Needs confirmation: an assumption, or a position accepted only as a working assumption.';
    });
    const header = ws.getRow(1);
    header.font = { bold: true };
    header.eachCell((c) => {
      c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: HEADER } };
      c.border = { bottom: { style: 'thin', color: { argb: 'FF9CA3AF' } } };
    });
    ws.autoFilter = { from: { row: 1, column: 1 }, to: { row: Math.max(1, block.rows.length + 1), column: cols.length } };
    cols.forEach((c, i) => {
      const col = ws.getColumn(i + 1);
      const nc = numeric.get(i);
      const texts = shown.map((r) => r[i] ?? '');
      const longest = Math.max(...c.split(/\s+/).map((w) => w.length), Math.min(c.length, 24), ...texts.map((t) => t.length));
      col.width = nc ? Math.max(8, Math.min(16, longest + 2)) : Math.min(60, Math.max(8, longest + 2));
      col.alignment = nc ? { vertical: 'top', horizontal: 'right' } : { wrapText: true, vertical: 'top' };
      if (nc) col.numFmt = numFmt(nc);
      header.getCell(i + 1).alignment = { wrapText: true, vertical: 'top', horizontal: nc ? 'right' : 'left' };
    });
    index.push({ name, heading, rows: block.rows.length });
  }

  about.getColumn(1).width = 34;
  about.getColumn(2).width = 60;
  about.getColumn(3).width = 12;
  about.addRow([model.title]).font = { bold: true, size: 16 };
  about.addRow(['Project', `${opts.projectName} (${opts.projectKey})`]);
  about.addRow(['Version', versionOf(model, opts)]);
  about.addRow(['Date', dateOf(model, opts)]);
  about.addRow([INTERNAL_LINE]).font = { italic: true };
  about.addRow(['Amber rows need confirmation before build: they rest on an assumption that no source sentence supports, or on a position accepted only as a working assumption.']);
  about.addRow([]);
  const hdr = about.addRow(['Sheet', 'What it holds', 'Rows']);
  hdr.font = { bold: true };
  hdr.eachCell((c) => { c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: HEADER } }; });
  if (!index.length) about.addRow(['None', 'This document has no tables to export.', 0]);
  for (const s of index) {
    const row = about.addRow([s.name, s.heading, s.rows]);
    row.getCell(1).value = { text: s.name, hyperlink: `#'${s.name.replace(/'/g, "''")}'!A1` };
    row.getCell(1).font = { color: { argb: 'FF1D4ED8' }, underline: true };
  }
  const out = await wb.xlsx.writeBuffer();
  return Buffer.from(out as ArrayBuffer);
}
