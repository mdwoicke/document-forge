// PDF export (pdfkit, standard fonts). Pages are buffered: the contents pages are reserved up front and filled in at
// the end with the real page number of every heading, each entry linked to its heading; the headings are also the
// PDF's bookmarks. Tables are laid out by layout.ts (no word is cut across lines); wide tables get landscape pages.
import PDFDocument from 'pdfkit';
import type { DocBlock, DocModel } from '../../../shared/types.ts';
import {
  INTERNAL_LINE, TONE_LABEL, STEP_COLUMNS, stepRows, flowForMermaid, versionOf, dateOf, pageSizeOf, PAGE_POINTS,
  sourcesNote, listSourcesNote, prepareTable, headingsAbove, isCompact, calloutRag, RAG_COLOURS, prepareRows, type ExportOptions, type PreparedTable,
} from './common.ts';
import { fitTable, wrap, rotatedLines, landscapeBlocks, type ColumnFit, type Measure } from './layout.ts';
import {
  renderDiagrams, beyondDrawing, printScale, TOO_LARGE_NOTE, diagramArea, placeDiagram, leadInHeight, leadInStart, diagramTitle, diagramCaption,
  smallDiagramNote, diagramPlacements, inLeadIn, SQUEEZE_LIMIT, MIN_SCALE, type Diagram, type Placement, type PagePoints,
} from './diagram.ts';
import { isReplyTable, replyLandscape } from './pack.ts';
import { drawOpening, drawReplyTable, replyLeadHeight, drawRunning, type PdfPack } from './pack-pdf.ts';
import type { PackHeader } from '../../../shared/share.ts';

type Doc = InstanceType<typeof PDFDocument>;

const MARGIN = { top: 64, bottom: 64, left: 56, right: 56 };
const TOC_LINE = 18;
const AMBER_FILL = '#FDDCA5'; // light amber behind assumptions and assumed rows
const AMBER = '#D97706';
const GREY = '#6B7280';
const PAD = 3;
const LEADING = 1.2;
const TABLE_SIZES = [8, 7.5, 7, 6.5];

interface HeadingMark { text: string; level: number; page: number; dest: string }

interface TableLayout { t: PreparedTable; fit: ColumnFit }

interface State {
  doc: Doc;
  size: [number, number];
  opts: ExportOptions;
  marks: HeadingMark[];
  outline: { addItem(title: string): unknown }[];
  tables: Map<number, TableLayout>;
  steps: Map<number, TableLayout>;
  diagrams: Map<string, Diagram | null>;
  /** Where each drawn diagram goes (by block index): the rule shared with Word. */
  place: Map<number, Placement>;
  page: PagePoints;
  figures: number;
  /** The block being written, and the first block written on the current page. */
  cur: number;
  pageFirst: number;
  measure: Measure;
  started: boolean;
  /** A share pack's opening (shared/share.ts): its own first page, reply tables and running header. */
  pack?: PackHeader;
}

/** The pack drawing's view of the PDF being written. */
function kit(s: State): PdfPack {
  return { doc: s.doc, margin: MARGIN, safe, measure: s.measure, newPage: () => newPage(s) };
}

function pageIndex(doc: Doc): number {
  const r = doc.bufferedPageRange();
  return r.start + r.count - 1;
}

function contentWidth(doc: Doc): number {
  return doc.page.width - MARGIN.left - MARGIN.right;
}

function bottom(doc: Doc): number {
  return doc.page.height - MARGIN.bottom;
}

function bodyHeight(doc: Doc): number {
  return doc.page.height - MARGIN.top - MARGIN.bottom;
}

function isLandscape(doc: Doc): boolean {
  return doc.page.width > doc.page.height;
}

function newPage(s: State, landscape = isLandscape(s.doc)): void {
  s.doc.addPage({ size: s.size, layout: landscape ? 'landscape' : 'portrait', margins: MARGIN });
  s.pageFirst = s.cur;
}

function ensure(s: State, h: number): void {
  if (s.doc.y + h > bottom(s.doc)) newPage(s);
}

/** WinAnsi-safe text for the standard fonts. */
function safe(s: string): string {
  return (s ?? '')
    .replace(/[‘’]/g, "'").replace(/[“”]/g, '"').replace(/[–—]/g, '-')
    .replace(/…/g, '...').replace(/→/g, '->').replace(/[^\u2022\x09\x0A\x0D\x20-\x7E -ÿ]/g, '?');
}

function measurer(doc: Doc): Measure {
  const cache = new Map<string, number>();
  return (text, size, bold) => {
    const key = `${bold ? 'b' : 'r'}${size}\0${text}`;
    let w = cache.get(key);
    if (w === undefined) {
      doc.font(bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(size);
      w = doc.widthOfString(safe(text));
      cache.set(key, w);
    }
    return w;
  };
}

function fitFor(s: State, t: PreparedTable): TableLayout {
  const w = s.size[0] - MARGIN.left - MARGIN.right;
  const lw = s.size[1] - MARGIN.left - MARGIN.right;
  return { t, fit: fitTable(t, { portrait: w, landscape: lw, sizes: TABLE_SIZES, pad: PAD, measure: s.measure, leading: LEADING }) };
}

// ---- text blocks -----------------------------------------------------------------------------------------------

function sourcesLine(s: State, src: string, x: number, width: number): void {
  if (!src) return;
  s.doc.font('Helvetica').fontSize(7.5).fillColor(GREY).text(safe(src), x, s.doc.y + 1, { width }).fillColor('black');
}

function paragraphHeight(s: State, text: string, width: number): number {
  s.doc.font('Helvetica').fontSize(10);
  return s.doc.heightOfString(safe(text), { width });
}

function paragraph(s: State, text: string, o: { assumption?: boolean; src?: string; indent?: number; bullet?: string; hang?: number } = {}): void {
  const doc = s.doc;
  const indent = o.indent ?? 0;
  const hang = o.bullet ? o.hang ?? 14 : 0;
  const x = MARGIN.left + indent;
  const width = contentWidth(doc) - indent - hang;
  const label = o.assumption ? 'Assumption: ' : '';
  const h = paragraphHeight(s, label + text, width);
  const srcH = o.src ? doc.fontSize(7.5).heightOfString(safe(o.src), { width }) + 2 : 0;
  ensure(s, Math.min(h + srcH + 6, bodyHeight(doc)));
  const top = doc.y;
  if (o.bullet) doc.font('Helvetica').fontSize(10).fillColor('black').text(safe(o.bullet), x, top, { width: hang, lineBreak: false });
  if (o.assumption) {
    doc.save().rect(x + hang - 3, top - 2, width + 6, h + 4).fill(AMBER_FILL).restore();
    doc.fillColor('black').font('Helvetica-Bold').fontSize(10).text(label, x + hang, top, { width, continued: true });
    doc.font('Helvetica').text(safe(text));
  } else {
    doc.font('Helvetica').fontSize(10).fillColor('black').text(safe(text), x + hang, top, { width });
  }
  if (o.src) sourcesLine(s, o.src, x + hang, width);
  doc.x = MARGIN.left;
  doc.moveDown(o.bullet ? 0.25 : 0.5);
}

function boxed(s: State, text: string, opts: { border: string; fill: string; font?: string; size?: number; label?: string }): void {
  const doc = s.doc;
  const width = contentWidth(doc);
  const font = opts.font ?? 'Helvetica';
  const size = opts.size ?? 10;
  const body = safe(text);
  const label = opts.label ? safe(opts.label) : '';
  doc.font(font).fontSize(size);
  const h = doc.heightOfString(body, { width: width - 16 }) + (label ? 14 : 0) + 12;
  ensure(s, Math.min(h, bodyHeight(doc)));
  const top = doc.y;
  const drawH = Math.min(h, bottom(doc) - top);
  doc.save().lineWidth(1.5).rect(MARGIN.left, top, width, drawH).fillAndStroke(opts.fill, opts.border).restore();
  doc.fillColor('black');
  let y = top + 6;
  if (label) { doc.font('Helvetica-Bold').fontSize(10).text(label, MARGIN.left + 8, y, { width: width - 16 }); y = doc.y + 2; }
  doc.font(font).fontSize(size).text(body, MARGIN.left + 8, y, { width: width - 16 });
  doc.y = Math.max(doc.y, top + drawH) + 8;
  doc.x = MARGIN.left;
}

// ---- tables ----------------------------------------------------------------------------------------------------

interface RowLines { lines: string[][]; height: number }

function rowLines(s: State, L: TableLayout, cells: string[], bold: boolean): RowLines {
  const { fit } = L;
  const lh = fit.size * LEADING;
  const space = s.measure(' ', fit.size, bold);
  const lines = L.t.columns.map((_, i) => {
    if (bold && fit.rotate[i]) return [];
    return wrap(safe(cells[i] ?? ''), fit.widths[i] - PAD * 2, (w) => s.measure(w, fit.size, bold), space);
  });
  let height = Math.max(1, ...lines.map((l) => l.length)) * lh + PAD * 2;
  if (bold && fit.rotate.some(Boolean)) height = Math.max(height, fit.rotatedHeight + PAD * 2 + 2);
  return { lines, height };
}

function drawRow(s: State, L: TableLayout, row: RowLines, cells: string[], from: number, count: number, o: { bold?: boolean; fill?: string }): number {
  const doc = s.doc;
  const { fit } = L;
  const lh = fit.size * LEADING;
  const top = doc.y;
  const h = (row.lines.length ? Math.min(count, Math.max(...row.lines.map((l) => l.length - from), 1)) : 1) * lh + PAD * 2;
  const height = o.bold ? row.height : Math.max(h, fit.size + PAD * 2);
  let x = MARGIN.left;
  L.t.columns.forEach((col, i) => {
    const w = fit.widths[i];
    doc.save().lineWidth(0.5);
    if (o.fill) doc.rect(x, top, w, height).fillAndStroke(o.fill, '#CBD5E1');
    else doc.rect(x, top, w, height).stroke('#CBD5E1');
    doc.restore();
    doc.fillColor('black').font(o.bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(fit.size);
    if (o.bold && fit.rotate[i]) {
      const text = safe(col);
      const lines = rotatedLines(text, fit.size, s.measure);
      lines.forEach((line, k) => {
        const ox = x + PAD + k * lh;
        const oy = top + height - PAD;
        doc.save().rotate(-90, { origin: [ox, oy] });
        doc.text(line, ox, oy, { lineBreak: false });
        doc.restore();
      });
    } else {
      const lines = row.lines[i].slice(from, from + count);
      lines.forEach((line, k) => doc.text(line, x + PAD, top + PAD + k * lh, { lineBreak: false }));
    }
    x += w;
  });
  doc.y = top + height;
  doc.x = MARGIN.left;
  return height;
}

function table(s: State, L: TableLayout): void {
  const doc = s.doc;
  const lh = L.fit.size * LEADING;
  const header = rowLines(s, L, L.t.columns, true);
  const rows = L.t.rows.map((r) => ({ r, lines: rowLines(s, L, r.cells, false) }));
  const drawHeader = () => drawRow(s, L, header, L.t.columns, 0, Infinity, { bold: true, fill: '#E5E7EB' });
  // do not start a table in the last few lines of a page: the header and two rows (or the whole short table) first
  const lead = header.height + rows.slice(0, 2).reduce((a, x) => a + x.lines.height, 0);
  ensure(s, Math.min(lead, bodyHeight(doc) * 0.6));
  drawHeader();
  for (const { r, lines } of rows) {
    const fill = r.assumption ? AMBER_FILL : undefined;
    const total = Math.max(...lines.lines.map((l) => l.length), 1);
    if (doc.y + lines.height <= bottom(doc)) { drawRow(s, L, lines, r.cells, 0, total, { fill }); continue; }
    // the row does not fit: move it whole to the next page unless it is taller than a page
    if (lines.height <= bodyHeight(doc) - header.height) { newPage(s); drawHeader(); drawRow(s, L, lines, r.cells, 0, total, { fill }); continue; }
    let from = 0;
    while (from < total) {
      let room = Math.floor((bottom(doc) - doc.y - PAD * 2) / lh);
      if (room < 2) { newPage(s); drawHeader(); room = Math.floor((bottom(doc) - doc.y - PAD * 2) / lh); }
      drawRow(s, L, lines, r.cells, from, room, { fill });
      from += room;
    }
  }
  doc.moveDown(0.8);
}

// ---- planning: what each block needs, which pages are landscape --------------------------------------------------

/** Height of a short list (up to 8 items, a third of a page) that is kept on one page with its sources note, else 0. */
function shortListHeight(s: State, b: Extract<DocBlock, { t: 'list' }>): number {
  const doc = s.doc;
  const total = b.items.reduce((a, it) => a + paragraphHeight(s, (it.assumption ? 'Assumption: ' : '') + it.text, contentWidth(doc) - 20) + 4, 0)
    + (listSourcesNote(b) ? 14 : 0) + 4;
  return b.items.length <= 8 && total < bodyHeight(doc) * 0.35 ? total : 0;
}

/**
 * What a heading or lead-in must stay with: itself and the start of the next block, or only itself when both
 * together would not fit on a fresh page (a page is never started for a heading that could not hold anything more).
 */
function withFollowing(s: State, own: number, next: number): number {
  return own + next <= bodyHeight(s.doc) ? own + next : own;
}

/** Height a heading takes, with the space below it (and above it for a main heading not at the top of a page). */
function headingHeight(s: State, b: Extract<DocBlock, { t: 'h' }>): number {
  const size = headingSize(b.level);
  return s.doc.font('Helvetica-Bold').fontSize(size).heightOfString(safe(b.text), { width: contentWidth(s.doc) }) + size * 0.4 + (b.level === 1 ? 8 : 0);
}

/** Height of the start of a block that its heading must stay with. */
function leadHeight(s: State, blocks: DocBlock[], i: number): number {
  const doc = s.doc;
  const b = blocks[i];
  if (!b) return 0;
  const w = contentWidth(doc);
  switch (b.t) {
    case 'h': return withFollowing(s, headingHeight(s, b), leadHeight(s, blocks, i + 1));
    case 'p': {
      // paragraph() keeps a whole paragraph and its sources line together, so all of it goes with the heading;
      // a short lead-in ("27 points planned ...") also takes the start of the table or list it introduces
      const src = sourcesNote(b.refs, [b.text, ...headingsAbove(blocks, i)]);
      const own = paragraphHeight(s, (b.assumption ? 'Assumption: ' : '') + b.text, w) + (src ? doc.font('Helvetica').fontSize(7.5).heightOfString(safe(src), { width: w }) + 2 : 0) + 6;
      return introduces(blocks, i) || inLeadIn(blocks, i) ? withFollowing(s, own, leadHeight(s, blocks, i + 1)) : own;
    }
    case 'list': return shortListHeight(s, b) || (b.items.length ? Math.min(paragraphHeight(s, b.items[0].text, w - 14), 3 * 12.5) + 4 : 0);
    case 'callout': {
      const src = sourcesNote(b.refs, [b.text, ...headingsAbove(blocks, i)]);
      return paragraphHeight(s, `${TONE_LABEL[b.tone] ?? 'Note'}: ${b.text}${src ? `\n${src}` : ''}`, w - 20) + 26;
    }
    case 'table': {
      if (isReplyTable(b)) return replyLeadHeight(kit(s), b, s.pack?.kind);
      const L = s.tables.get(i);
      if (!L) return 40;
      const header = rowLines(s, L, L.t.columns, true).height;
      return header + L.t.rows.slice(0, 2).reduce((a, r) => a + rowLines(s, L, r.cells, false).height, 0);
    }
    case 'mermaid': {
      const d = s.diagrams.get(b.code);
      const P = s.place.get(i);
      if (!d || !P) return 40;
      // the least room it may be drawn in: diagram() shrinks it into the space left on a page by at most a fifth,
      // else starts a new page (a small diagram always gets a page of its own)
      return d.height * (P.small ? P.scale : squeezeFloor(P)) + captionHeight(P) + 8;
    }
  }
  return 0;
}

/** A short paragraph directly before a table, list or diagram. */
function introduces(blocks: DocBlock[], i: number): boolean {
  const b = blocks[i];
  const next = blocks[i + 1];
  return !!b && b.t === 'p' && b.text.length <= 400 && !!next && (next.t === 'table' || next.t === 'list' || next.t === 'mermaid');
}

function headingSize(level: number): number {
  return level === 1 ? 17 : level === 2 ? 13.5 : 11.5;
}

/** Does the block go on a landscape page: a wide table or diagram, and the headings and short lead-in text before it. */
function landscapePlan(s: State, blocks: DocBlock[]): boolean[] {
  // a pack whose reply tables want landscape pages has all its pages after the opening in landscape
  if (s.pack) return blocks.map(() => blocks.some((b) => isReplyTable(b) && replyLandscape(b)));
  return landscapeBlocks(blocks as { t: string; text?: string }[], (k) => {
    const b = blocks[k];
    if (!b) return false;
    if (b.t === 'table') return !!s.tables.get(k)?.fit.landscape;
    if (b.t === 'mermaid') return !!s.place.get(k)?.landscape;
    return false;
  });
}

// ---- diagrams ----------------------------------------------------------------------------------------------------

const CAPTION_SIZE = 8.5;

/** The least scale a diagram may be shrunk to to stay on the current page: a fifth off, never below the floor. */
function squeezeFloor(P: Placement): number {
  return Math.min(P.scale, Math.max(P.scale * SQUEEZE_LIMIT, MIN_SCALE));
}

/** Room for the caption under a diagram (and the "small in print" note). */
function captionHeight(P: Placement): number {
  return CAPTION_SIZE * 1.3 + 4 + (P.small ? CAPTION_SIZE * 2.6 + 2 : 0);
}

/**
 * Draws a diagram whole on one page, at the size the shared placement rule gives it. It is shrunk into the space left
 * on the current page by at most a fifth; otherwise (and always for a diagram that is small in print) it starts a new
 * page, unless the page holds nothing but its own heading and lead-in. A caption with its figure number goes under it.
 */
function diagram(s: State, d: Diagram, blocks: DocBlock[], i: number, code: string): void {
  const doc = s.doc;
  const P = s.place.get(i)!;
  const area = diagramArea(s.page, isLandscape(doc));
  const room = () => bottom(doc) - doc.y - captionHeight(P) - 8;
  let k = Math.min(P.scale, printScale(d, area.w, Math.max(1, room())));
  const onlyLead = s.pageFirst >= leadInStart(blocks, i) || doc.y <= MARGIN.top + 1;
  if (!onlyLead && (P.small || k < squeezeFloor(P))) {
    newPage(s);
    k = Math.min(P.scale, printScale(d, area.w, Math.max(1, room())));
  }
  const w = d.width * k; const h = d.height * k;
  doc.image(d.png, MARGIN.left + (contentWidth(doc) - w) / 2, doc.y, { width: w, height: h });
  doc.y += h + 4;
  const title = diagramTitle(code, headingsAbove(blocks, i).at(-1));
  s.figures += 1;
  doc.font('Helvetica-Oblique').fontSize(CAPTION_SIZE).fillColor('#475569')
    .text(safe(diagramCaption(s.figures, title)), MARGIN.left, doc.y, { width: contentWidth(doc), align: 'center' });
  if (P.small) doc.text(safe(smallDiagramNote(title)), MARGIN.left, doc.y + 1, { width: contentWidth(doc), align: 'center' });
  doc.fillColor('black').font('Helvetica');
  doc.y += 8;
  doc.x = MARGIN.left;
}

/** What stands in for a diagram that is not drawn. */
function diagramNote(code: string): string {
  if (beyondDrawing(code)) return `${TOO_LARGE_NOTE} The tables in this document list the same items and their links.`;
  return 'The diagram could not be drawn for this export. Its source is listed in the appendix "Diagram sources".';
}

// ---- blocks ------------------------------------------------------------------------------------------------------

function writeBlock(s: State, blocks: DocBlock[], i: number): void {
  const doc = s.doc;
  const b = blocks[i];
  switch (b.t) {
    case 'h': {
      const size = headingSize(b.level);
      // keep the heading with the start of what follows it (a table's header and two rows, a paragraph's first lines)
      // (whatever that needs, up to a whole page: a diagram that moves to the next page takes its heading with it)
      // the space above a main heading is part of what must fit
      if (b.level === 1 && s.marks.length && doc.y > MARGIN.top + 1) doc.moveDown(0.6);
      ensure(s, Math.min(headingHeight(s, b) + leadHeight(s, blocks, i + 1), bodyHeight(doc)));
      const dest = `h${s.marks.length + 1}`;
      doc.addNamedDestination(dest);
      s.marks.push({ text: b.text, level: b.level, page: pageIndex(doc), dest });
      const parent = b.level === 1 ? doc.outline : s.outline[b.level - 2] ?? s.outline[0] ?? doc.outline;
      s.outline[b.level - 1] = (parent as { addItem(t: string): { addItem(t: string): unknown } }).addItem(safe(b.text)) as State['outline'][number];
      s.outline.length = b.level;
      doc.font('Helvetica-Bold').fontSize(size).fillColor(b.level === 3 ? '#334155' : '#1F3A5F').text(safe(b.text), MARGIN.left, doc.y, { width: contentWidth(doc) });
      doc.fillColor('black').moveDown(0.4);
      return;
    }
    case 'p':
      if (introduces(blocks, i) || inLeadIn(blocks, i)) ensure(s, Math.min(leadHeight(s, blocks, i), bodyHeight(doc)));
      paragraph(s, b.text, { assumption: b.assumption, src: sourcesNote(b.refs, [b.text, ...headingsAbove(blocks, i)]) });
      return;
    case 'list': {
      // a short list stays on one page
      const together = shortListHeight(s, b);
      if (together) ensure(s, together);
      // the hang fits the widest number ("128." needs more room than "9.")
      const hang = b.ordered ? Math.max(14, doc.font('Helvetica').fontSize(10).widthOfString(`${b.items.length}.`) + 6) : 14;
      b.items.forEach((it, n) => paragraph(s, it.text, { assumption: it.assumption, indent: 6, bullet: b.ordered ? `${n + 1}.` : '•', hang }));
      const src = listSourcesNote(b, headingsAbove(blocks, i));
      if (src) { sourcesLine(s, src, MARGIN.left + 20, contentWidth(doc) - 20); doc.moveDown(0.4); }
      doc.moveDown(0.25);
      return;
    }
    case 'table':
      if (isReplyTable(b)) { drawReplyTable(kit(s), b, s.pack?.kind); return; }
      table(s, s.tables.get(i)!);
      // say what the amber rows mean, once, under the table
      if (b.rows.some((r) => r.assumption)) {
        ensure(s, 14);
        doc.font('Helvetica-Oblique').fontSize(8).fillColor('#475569').text(safe(`Amber rows: ${b.amber ?? 'assumptions; no source sentence supports them yet'}.`), MARGIN.left, doc.y - 6, { width: contentWidth(doc) });
        doc.fillColor('black').font('Helvetica').moveDown(0.6);
      }
      return;
    case 'mermaid': {
      const d = s.diagrams.get(b.code);
      const flow = flowForMermaid(blocks, i, s.opts);
      if (d) diagram(s, d, blocks, i, b.code);
      else if (!flow) boxed(s, diagramNote(b.code), { border: '#94A3B8', fill: '#F8FAFC', label: 'Note:' });
      if (flow) {
        ensure(s, 60);
        doc.font('Helvetica-Bold').fontSize(10).text(safe(`Steps of ${flow.id} ${flow.title}`), MARGIN.left, doc.y).moveDown(0.3);
        table(s, s.steps.get(i)!);
      }
      return;
    }
    case 'callout': {
      const label = TONE_LABEL[b.tone] ?? 'Note';
      const src = sourcesNote(b.refs, [b.text, ...headingsAbove(blocks, i)]);
      const text = src ? `${b.text}\n${src}` : b.text;
      const rag = calloutRag(b);
      if (rag) boxed(s, text, { border: `#${RAG_COLOURS[rag].border}`, fill: `#${RAG_COLOURS[rag].fill}`, label: 'Status:' });
      else if (b.tone === 'question') boxed(s, text, { border: AMBER, fill: '#FFFBEB', label: `${label}:` });
      else if (b.tone === 'assumption') boxed(s, text, { border: AMBER, fill: AMBER_FILL, label: `${label}:` });
      else if (b.tone === 'risk') boxed(s, text, { border: '#DC2626', fill: '#FEF2F2', label: `${label}:` });
      else boxed(s, text, { border: '#94A3B8', fill: '#F8FAFC', label: `${label}:` });
      return;
    }
  }
}

function tocCapacity(size: [number, number]): { first: number; rest: number } {
  const body = size[1] - MARGIN.top - MARGIN.bottom;
  return { first: Math.floor((body - 44) / TOC_LINE), rest: Math.floor(body / TOC_LINE) };
}

function tocPagesFor(n: number, cap: { first: number; rest: number }): number {
  if (n <= cap.first) return 1;
  return 1 + Math.ceil((n - cap.first) / cap.rest);
}

/** Lays out a PDF. `drawn` passes diagrams already drawn (as for Word; tests use it to compare the two). */
export async function exportPdf(model: DocModel, opts: ExportOptions, drawn?: Map<string, Diagram | null>): Promise<Buffer> {
  const pt = PAGE_POINTS[pageSizeOf(opts)];
  const size: [number, number] = [pt.width, pt.height];
  const doc = new PDFDocument({
    size, margins: MARGIN, bufferPages: true,
    info: model.pack
      ? { Title: model.pack.title, Author: 'Document Forge', Subject: `${model.pack.projectName}: ${model.pack.ref}`, Keywords: model.pack.ref }
      : { Title: model.title, Author: 'Document Forge', Subject: `${opts.projectName} (${opts.projectKey})`, Keywords: INTERNAL_LINE },
  });
  const chunks: Buffer[] = [];
  doc.on('data', (c: Buffer) => chunks.push(c));
  const done = new Promise<Buffer>((resolve, reject) => {
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);
  });
  const blocks = model.blocks;
  const s: State = {
    doc, size, opts, marks: [], outline: [], tables: new Map(), steps: new Map(), diagrams: new Map(), place: new Map(), page: pt,
    figures: 0, cur: 0, pageFirst: 0, measure: measurer(doc), started: false, pack: model.pack,
  };
  blocks.forEach((b, i) => {
    // a reply table has its own layout, always on portrait pages
    if (b.t === 'table' && !isReplyTable(b)) s.tables.set(i, fitFor(s, prepareTable(b, headingsAbove(blocks, i))));
    if (b.t === 'mermaid') {
      const flow = flowForMermaid(blocks, i, opts);
      if (flow) s.steps.set(i, fitFor(s, prepareRows(STEP_COLUMNS, stepRows(flow))));
    }
  });
  s.diagrams = drawn ?? await renderDiagrams(blocks.filter((b) => b.t === 'mermaid').map((b) => (b as { code: string }).code));
  s.place = diagramPlacements(blocks, s.diagrams, pt);
  // a diagram that is small in print starts a page of its own, its heading and lead-in with it
  const ownPage = new Set([...s.place].filter(([, P]) => P.small).map(([i]) => leadInStart(blocks, i)));

  const w = contentWidth(doc);
  const pack = model.pack;
  const compact = !pack && isCompact(model);
  // a share pack: a letter-style opening page, no cover and no contents; the items start on the next page
  if (pack) drawOpening(kit(s), pack);
  if (compact) {
    // a short document: a title block on page one, no cover and no contents page
    doc.font('Helvetica-Bold').fontSize(20).fillColor('#1F3A5F').text(safe(model.title), MARGIN.left, MARGIN.top, { width: w });
    doc.font('Helvetica').fontSize(11).fillColor('black').text(safe(`${opts.projectName} (${opts.projectKey})`), { width: w });
    doc.fontSize(9).fillColor(GREY).text(`Version ${versionOf(model, opts)}  |  ${dateOf(model, opts)}  |  ${INTERNAL_LINE}`, { width: w });
    doc.moveDown(0.4);
    doc.save().lineWidth(0.75).moveTo(MARGIN.left, doc.y).lineTo(MARGIN.left + w, doc.y).stroke('#CBD5E1').restore();
    doc.fillColor('black').moveDown(0.8);
    s.started = true;
  }
  // title page
  if (!compact && !pack) doc.font('Helvetica-Bold').fontSize(28).text(safe(model.title), MARGIN.left, 220, { width: w, align: 'center' });
  if (!compact && !pack) {
    doc.moveDown(1);
    doc.font('Helvetica').fontSize(16).text(safe(`${opts.projectName} (${opts.projectKey})`), { width: w, align: 'center' });
    doc.moveDown(0.6);
    doc.fontSize(12).text(`Version ${versionOf(model, opts)}`, { width: w, align: 'center' });
    doc.text(dateOf(model, opts), { width: w, align: 'center' });
    doc.font('Helvetica-Oblique').fontSize(10).fillColor(GREY).text(INTERNAL_LINE, MARGIN.left, size[1] - 200, { width: w, align: 'center' }).fillColor('black');
  }

  // reserve contents pages
  const cap = tocCapacity(size);
  const headingCount = blocks.filter((b) => b.t === 'h').length;
  const tocPages = compact || pack ? 0 : tocPagesFor(headingCount, cap);
  const tocStart = 1;
  for (let i = 0; i < tocPages; i++) newPage(s, false);

  // body
  if (!blocks.length) { if (!compact) newPage(s, false); paragraph(s, 'This document has no content yet.'); }
  const plan = landscapePlan(s, blocks);
  blocks.forEach((_, i) => {
    const want = plan[i];
    s.cur = i;
    if (!s.started) { newPage(s, want); s.started = true; } else if (isLandscape(doc) !== want) newPage(s, want);
    else if (ownPage.has(i) && doc.y > MARGIN.top + 1) newPage(s, want);
    writeBlock(s, blocks, i);
  });
  const missing = blocks.filter((b, i) => b.t === 'mermaid' && !s.diagrams.get(b.code) && !beyondDrawing(b.code) && !flowForMermaid(blocks, i, opts));
  if (missing.length) {
    newPage(s, false);
    writeBlock(s, [{ id: 'appendix', t: 'h', level: 1, text: 'Diagram sources' }], 0);
    for (const b of missing) boxed(s, (b as { code: string }).code, { border: '#CBD5E1', fill: '#F3F4F6', font: 'Courier', size: 7.5, label: 'Diagram source (Mermaid)' });
  }

  // contents
  let entry = 0;
  for (let p = 0; p < tocPages; p++) {
    doc.switchToPage(tocStart + p);
    let y = MARGIN.top;
    if (p === 0) {
      doc.font('Helvetica-Bold').fontSize(20).fillColor('#1F3A5F').text('Contents', MARGIN.left, y, { width: w });
      doc.fillColor('black');
      y = doc.y + 12;
      if (!s.marks.length) doc.font('Helvetica').fontSize(10).text('This document has no sections.', MARGIN.left, y, { width: w });
    }
    const perPage = p === 0 ? cap.first : cap.rest;
    for (let k = 0; k < perPage && entry < s.marks.length; k++, entry++) {
      const m = s.marks[entry];
      const indent = (m.level - 1) * 16;
      const num = String(m.page + 1);
      const font = m.level === 1 ? 'Helvetica-Bold' : 'Helvetica';
      doc.font(font).fontSize(10.5);
      const maxTitle = w - indent - 40;
      let title = safe(m.text);
      while (doc.widthOfString(title) > maxTitle && title.length > 4) title = `${title.slice(0, -4)}...`;
      const titleW = doc.widthOfString(title);
      const numW = doc.widthOfString(num);
      const x = MARGIN.left + indent;
      doc.text(title, x, y, { lineBreak: false, goTo: m.dest });
      doc.font('Helvetica').fontSize(10.5);
      const dotsW = w - indent - titleW - numW - 12;
      const dot = doc.widthOfString(' .');
      if (dotsW > dot) doc.fillColor(GREY).text(' .'.repeat(Math.floor(dotsW / dot)), x + titleW + 4, y, { lineBreak: false }).fillColor('black');
      doc.font(font).text(num, MARGIN.left + w - numW, y, { lineBreak: false, goTo: m.dest });
      doc.goTo(x, y - 2, w - indent, TOC_LINE, m.dest);
      y += TOC_LINE;
    }
  }

  // headers and footers (not on the title page; a compact document's first page has its title block instead of a header)
  const range = doc.bufferedPageRange();
  if (pack) {
    for (let i = range.start; i < range.start + range.count; i++) {
      doc.switchToPage(i);
      drawRunning(kit(s), pack, i - range.start, range.count);
    }
    doc.end();
    return done;
  }
  for (let i = range.start + (compact ? 0 : 1); i < range.start + range.count; i++) {
    doc.switchToPage(i);
    const pw = contentWidth(doc);
    const saved = doc.page.margins;
    doc.page.margins = { top: 0, bottom: 0, left: 0, right: 0 };
    doc.font('Helvetica').fontSize(8).fillColor(GREY);
    if (!(compact && i === range.start)) doc.text(safe(model.title), MARGIN.left, 30, { width: pw, align: 'right', lineBreak: false });
    doc.text(`Page ${i + 1} of ${range.count}`, MARGIN.left, doc.page.height - 40, { width: pw, align: 'center', lineBreak: false });
    doc.fillColor('black');
    doc.page.margins = saved;
  }
  doc.end();
  return done;
}
