// Share packs in the PDF export: the letter-style opening page, reply tables drawn as one card per item (reference,
// the ask, tall ruled answer boxes, tick boxes) and the running header and footer. Called from pdf.ts only for a
// model with `.pack` and for tables with `.reply`.
import type PDFDocument from 'pdfkit';
import type { PackHeader } from '../../../shared/share.ts';
import { wrap, type Measure } from './layout.ts';
import {
  PACK, replyRoles, tagColumn, rowTag, flagText, refPieces, replyWidths, answerMinHeight, longDate, plainDate, preparedFor, quoteLine, runningTitle,
  runningReplyBy, type ReplyTable, type ColumnRole,
} from './pack.ts';

type Doc = InstanceType<typeof PDFDocument>;

/** What the pack drawing needs from pdf.ts. */
export interface PdfPack {
  doc: Doc;
  margin: { top: number; bottom: number; left: number; right: number };
  safe: (s: string) => string;
  measure: Measure;
  /** Starts a new portrait page. */
  newPage: () => void;
}

const c = (hex: string) => `#${hex}`;
const PAD_X = 6;
const PAD_Y = 9;
const TEXT_SIZE = 9.5;
const NOTE_SIZE = 8.5;
const LEAD = 1.28;
const TAG_H = 16;
const CHOICE_STEP = 17;
/** Room under the tick boxes for the drop-down a recipient uses when filling the PDF on screen. */
const PICK_H = 15;

// Fillable PDF: every answer box is a real multi-line text field and every choice a drop-down, so the recipient can
// type into the PDF in Adobe Reader, a browser or Preview and send it back. The field name carries what the reply
// import needs to place the value: kind, item reference, the reference column and the field's own column.
type FormDoc = Doc & { _acroform?: unknown; initForm(): void; _packFields?: Set<string>;
  formText(name: string, x: number, y: number, w: number, h: number, o?: Record<string, unknown>): void;
  formCombo(name: string, x: number, y: number, w: number, h: number, o?: Record<string, unknown>): void };
export const PACK_FIELD = /^forge\.(a|c)\.(\d+)\.(\d+)\.(\d+)\.(.+)$/;
function fieldName(doc: FormDoc, kind: 'a' | 'c', ref: string, refCol: number, col: number): string {
  if (!doc._acroform) { doc.font('Helvetica'); doc.initForm(); }
  const used = (doc._packFields ??= new Set<string>());
  let part = 0; let name = '';
  do { name = `forge.${kind}.${refCol}.${col}.${part++}.${ref}`; } while (used.has(name));
  used.add(name);
  return name;
}

function width(k: PdfPack): number {
  return k.doc.page.width - k.margin.left - k.margin.right;
}

function bottom(k: PdfPack): number {
  return k.doc.page.height - k.margin.bottom;
}

function label(k: PdfPack, text: string, x: number, y: number, w: number, color: string = PACK.soft): number {
  k.doc.font('Helvetica-Bold').fontSize(7.5).fillColor(c(color)).text(k.safe(text.toUpperCase()), x, y, { width: w, characterSpacing: 1.1 });
  return k.doc.y;
}

function hairline(k: PdfPack, x1: number, x2: number, y: number, color: string = PACK.hair, w = 0.75): void {
  k.doc.save().lineWidth(w).moveTo(x1, y).lineTo(x2, y).stroke(c(color)).restore();
}

// ---- opening page ------------------------------------------------------------------------------------------------

/** The first page of a pack: who it is for, what is needed and by when, the figures and how to reply. */
export function drawOpening(k: PdfPack, h: PackHeader): void {
  const { doc, safe } = k;
  const x = k.margin.left;
  const W = width(k);
  let y = k.margin.top - 4;

  label(k, h.projectName, x, y, W);
  y = doc.y + 12;
  doc.font('Helvetica-Bold').fontSize(25).fillColor(c(PACK.navy)).text(safe(h.title), x, y, { width: W * 0.9, lineGap: 1 });
  y = doc.y + 8;
  doc.font('Helvetica').fontSize(13.5).fillColor(c(PACK.text)).text(safe(preparedFor(h)), x, y, { width: W });
  y = doc.y + 18;
  hairline(k, x, x + W, y + 1.25, PACK.hair, 0.75);
  doc.save().rect(x, y, 44, 2.5).fill(c(PACK.navy)).restore();
  y += 26;

  // who and when on the left, the reply-by date in a panel on the right
  const panelW = Math.min(212, W * 0.42);
  const metaW = W - panelW - 28;
  const meta = [['From', h.from], ['Date', plainDate(h.date)], ['Reference', h.ref]].filter((m): m is [string, string] => !!m[1]);
  let my = y;
  for (const [l, v] of meta) {
    label(k, l, x, my, metaW);
    doc.font('Helvetica').fontSize(11).fillColor(c(PACK.text)).text(safe(v), x, doc.y + 3, { width: metaW });
    my = doc.y + 12;
  }
  const px = x + W - panelW;
  const panelH = Math.max(my - y - 12, 92);
  doc.save().rect(px, y, panelW, panelH).fill(c(PACK.panel)).restore();
  doc.save().rect(px, y, 4, panelH).fill(c(PACK.navy)).restore();
  const ix = px + 20;
  const iw = panelW - 32;
  if (h.replyBy) {
    label(k, 'Reply by', ix, y + 16, iw, PACK.navy);
    const day = longDate(h.replyBy);
    const comma = day.indexOf(', ');
    const weekday = comma > 0 ? day.slice(0, comma) : '';
    const date = comma > 0 ? day.slice(comma + 2) : day;
    if (weekday) doc.font('Helvetica').fontSize(11).fillColor(c(PACK.muted)).text(safe(weekday), ix, doc.y + 7, { width: iw });
    doc.font('Helvetica-Bold').fontSize(19).fillColor(c(PACK.navy)).text(safe(date), ix, doc.y + (weekday ? 1 : 7), { width: iw });
  } else {
    label(k, 'Reference', ix, y + 16, iw, PACK.navy);
    doc.font('Helvetica-Bold').fontSize(19).fillColor(c(PACK.navy)).text(safe(h.ref), ix, doc.y + 7, { width: iw });
  }
  y += Math.max(panelH, my - y) + 26;

  // what we need
  label(k, 'What we need from you', x, y, W);
  doc.font('Helvetica').fontSize(13).fillColor(c(PACK.ink)).text(safe(h.ask), x, doc.y + 6, { width: W * 0.92, lineGap: 3.5 });
  y = doc.y + 16;
  if (h.note) {
    doc.font('Helvetica-Oblique').fontSize(10.5);
    const nh = doc.heightOfString(safe(h.note), { width: W * 0.86 - 16, lineGap: 2 });
    doc.save().rect(x, y, 2, nh).fill(c(PACK.rule)).restore();
    doc.fillColor(c(PACK.muted)).text(safe(h.note), x + 14, y, { width: W * 0.86 - 16, lineGap: 2 });
    y = doc.y + 18;
  } else y += 4;

  // the figures as one row of small numbers
  const figures = (h.figures ?? []).slice(0, 5);
  if (figures.length) {
    const fw = Math.min(W / figures.length, 150);
    const fh = 58;
    hairline(k, x, x + W, y, PACK.rule);
    figures.forEach((f, n) => {
      const fx = x + n * fw;
      if (n > 0) doc.save().lineWidth(0.75).moveTo(fx, y + 12).lineTo(fx, y + fh - 12).stroke(c(PACK.hair)).restore();
      const tx = fx + (n > 0 ? 16 : 0);
      doc.font('Helvetica-Bold').fontSize(22).fillColor(c(PACK.navy)).text(safe(f.value), tx, y + 10, { width: fw - 20, lineBreak: false });
      label(k, f.label, tx, y + 38, fw - 20);
    });
    hairline(k, x, x + W, y + fh, PACK.rule);
    y += fh + 24;
  }

  // how to reply: numbered steps
  if (h.howToReply.length) {
    label(k, 'How to reply', x, y, W);
    y = doc.y + 10;
    h.howToReply.forEach((step, n) => {
      doc.save().lineWidth(1).circle(x + 9, y + 6.5, 9).stroke(c(PACK.navy)).restore();
      doc.font('Helvetica-Bold').fontSize(9).fillColor(c(PACK.navy)).text(String(n + 1), x, y + 2.5, { width: 18, align: 'center', lineBreak: false });
      doc.font('Helvetica').fontSize(10.5).fillColor(c(PACK.text)).text(safe(step), x + 30, y + 0.5, { width: W - 30, lineGap: 1.5 });
      y = Math.max(doc.y, y + 18) + 9;
    });
  }

  // the reference to quote, at the foot of the page
  const footY = bottom(k) - 14;
  doc.font('Helvetica').fontSize(8.5).fillColor(c(PACK.soft)).text(safe(quoteLine(h)), x, Math.max(footY, y + 8), { width: W, lineBreak: false });
  doc.fillColor('black');
}

// ---- reply tables ------------------------------------------------------------------------------------------------

interface Prepared {
  roles: ColumnRole[];
  widths: number[];
  tagCol: number;
  minH: number;
  headerLines: string[][];
  headerH: number;
  rows: { lines: string[][]; tag: string; height: number; cells: string[] }[];
}

function styleOf(role: ColumnRole, i: number, tagCol: number): { font: string; size: number; color: string } {
  if (role === 'ref') return { font: 'Helvetica-Bold', size: 10, color: PACK.navy };
  if (i === tagCol) return { font: 'Helvetica', size: TEXT_SIZE, color: PACK.ink };
  return { font: 'Helvetica', size: NOTE_SIZE, color: PACK.muted };
}

function prepare(k: PdfPack, b: ReplyTable, kind: PackHeader['kind'] | undefined): Prepared {
  const roles = replyRoles(b);
  const widths = replyWidths(b, width(k), k.measure, TEXT_SIZE, PAD_X);
  const tagCol = tagColumn(roles);
  const minH = answerMinHeight(b, kind);
  const headerLines = b.columns.map((col, i) => wrap(k.safe(col.toUpperCase()), widths[i] - PAD_X * 2, (w) => k.measure(w, 7, true) + w.length * 0.6, k.measure(' ', 7, true)));
  const headerH = Math.max(...headerLines.map((l) => l.length)) * 9 + 10;
  const rows = b.rows.map((r) => {
    const tag = rowTag(r);
    const lines = b.columns.map((_, i) => {
      if (roles[i] === 'answer' || roles[i] === 'choice' || roles[i] === 'flag') return [];
      const st = styleOf(roles[i], i, tagCol);
      if (roles[i] === 'ref') {
        // a ref breaks only after a slash, never inside an id
        const out: string[] = [];
        for (const piece of refPieces(k.safe(String(r.cells[i] ?? '')))) {
          const last = out[out.length - 1];
          if (last !== undefined && k.measure(last + piece, st.size, true) <= widths[i] - PAD_X * 2) out[out.length - 1] = last + piece; else out.push(piece);
        }
        return out.length ? out : [''];
      }
      return wrap(k.safe(String(r.cells[i] ?? '')), widths[i] - PAD_X * 2, (w) => k.measure(w, st.size, st.font.endsWith('Bold')), k.measure(' ', st.size, st.font.endsWith('Bold')));
    });
    let content = 0;
    roles.forEach((role, i) => {
      const st = styleOf(role, i, tagCol);
      if (role === 'choice') content = Math.max(content, (b.reply.choices?.length ?? 0) * CHOICE_STEP + PICK_H);
      else if (role === 'flag') content = Math.max(content, TAG_H);
      else if (role !== 'answer') content = Math.max(content, lines[i].length * st.size * LEAD + (i === tagCol && tag ? TAG_H : 0));
    });
    return { lines, tag, height: Math.max(content + PAD_Y * 2, minH + 10), cells: r.cells.map((x) => String(x ?? '')) };
  });
  return { roles, widths, tagCol, minH, headerLines, headerH, rows };
}

/** Height a heading before a reply table must keep with it: the header row and the first item. */
export function replyLeadHeight(k: PdfPack, b: ReplyTable, kind: PackHeader['kind'] | undefined): number {
  const P = prepare(k, b, kind);
  return P.headerH + (P.rows[0]?.height ?? 0) + 4;
}

function drawHeader(k: PdfPack, P: Prepared): void {
  const { doc } = k;
  const y = doc.y;
  let x = k.margin.left;
  P.headerLines.forEach((lines, i) => {
    const writable = P.roles[i] === 'answer' || P.roles[i] === 'choice';
    doc.font('Helvetica-Bold').fontSize(7).fillColor(c(writable ? PACK.navy : PACK.soft));
    lines.forEach((l, n) => doc.text(l, x + PAD_X, y + 2 + n * 9, { lineBreak: false, characterSpacing: 0.6 }));
    x += P.widths[i];
  });
  hairline(k, k.margin.left, k.margin.left + width(k), y + P.headerH - 2, PACK.navy, 1.1);
  doc.y = y + P.headerH;
}

/** A small navy tag with white capitals ("BLOCKING"). */
function chip(k: PdfPack, text: string, x: number, y: number): void {
  const { doc } = k;
  doc.font('Helvetica-Bold').fontSize(6.5);
  const tw = doc.widthOfString(text) + text.length * 0.9 + 10;
  doc.save().rect(x, y - 1, tw, 11.5).fill(c(PACK.navy)).restore();
  doc.fillColor('#FFFFFF').text(text, x + 5, y + 1.6, { lineBreak: false, characterSpacing: 0.9 });
}

/** Draws lines `from`..`from + count` of an item (a whole item unless it is taller than a page). */
function drawItem(k: PdfPack, P: Prepared, b: ReplyTable, row: Prepared['rows'][number], from: number, count: number, height: number, first: boolean): void {
  const { doc } = k;
  const top = doc.y;
  const x0 = k.margin.left;
  if (!first) hairline(k, x0, x0 + width(k), top, PACK.rule, 0.6);
  let x = x0;
  P.roles.forEach((role, i) => {
    const w = P.widths[i];
    if (role === 'answer') {
      // a tall, lightly ruled box to write in
      const bx = x + 4; const by = top + 6; const bw = w - 8; const bh = height - 12;
      doc.save().lineWidth(0.6).rect(bx, by, bw, bh).fillAndStroke(c(PACK.boxFill), c(PACK.boxLine)).restore();
      // no writing lines: the box is a form field, and typed text would run across them
      const ref = row.cells[b.reply.refColumn] ?? '';
      if (ref && bh > 14) {
        const fd = doc as FormDoc;
        const name = fieldName(fd, 'a', ref, b.reply.refColumn, i);
        doc.font('Helvetica');
        fd.formText(name, bx + 3, by + 3, bw - 6, bh - 6, { multiline: true, fontSize: 9, align: 'left' });
      }
    } else if (role === 'choice') {
      if (from === 0) {
        (b.reply.choices ?? []).forEach((choice, n) => {
          const bx = x + PAD_X + 2; const by = top + PAD_Y + 1 + n * CHOICE_STEP;
          doc.save().lineWidth(0.9).rect(bx, by, 9.5, 9.5).fillAndStroke('#FFFFFF', c(PACK.ink)).restore();
          doc.font('Helvetica').fontSize(TEXT_SIZE).fillColor(c(PACK.ink)).text(k.safe(choice), bx + 16, by + 0.5, { lineBreak: false });
        });
        const ref = row.cells[b.reply.refColumn] ?? '';
        const choices = b.reply.choices ?? [];
        if (ref && choices.length) {
          const fd = doc as FormDoc;
          const name = fieldName(fd, 'c', ref, b.reply.refColumn, i);
          doc.font('Helvetica');
          fd.formCombo(name, x + PAD_X, top + PAD_Y + 2 + choices.length * CHOICE_STEP, Math.max(40, w - PAD_X * 2), PICK_H - 2, { select: [' ', ...choices.map((ch) => k.safe(ch))], value: ' ', defaultValue: ' ', fontSize: 8, borderColor: c(PACK.boxLine), backgroundColor: c(PACK.boxFill) });
        }
      }
    } else if (role === 'flag') {
      const tag = flagText(b.columns[i], row.cells[i]);
      if (tag && from === 0) chip(k, k.safe(tag), x + PAD_X, top + PAD_Y);
    } else {
      const st = styleOf(role, i, P.tagCol);
      let ty = top + PAD_Y;
      if (i === P.tagCol && row.tag && from === 0) {
        chip(k, k.safe(row.tag), x + PAD_X, ty);
        ty += TAG_H;
      }
      doc.font(st.font).fontSize(st.size).fillColor(c(st.color));
      row.lines[i].slice(from, from + count).forEach((l, n) => doc.text(l, x + PAD_X, ty + n * st.size * LEAD, { lineBreak: false }));
    }
    x += w;
  });
  doc.y = top + height;
  doc.x = x0;
}

/** A reply table: a header row repeated on every page, then one card per item, never split unless taller than a page. */
export function drawReplyTable(k: PdfPack, b: ReplyTable, kind: PackHeader['kind'] | undefined): void {
  const { doc } = k;
  const P = prepare(k, b, kind);
  const body = bottom(k) - k.margin.top;
  if (doc.y + P.headerH + (P.rows[0]?.height ?? 0) > bottom(k)) k.newPage();
  drawHeader(k, P);
  let first = true;
  for (const row of P.rows) {
    if (doc.y + row.height > bottom(k)) {
      if (row.height <= body - P.headerH) { k.newPage(); drawHeader(k, P); first = true; } else if (bottom(k) - doc.y < 120) { k.newPage(); drawHeader(k, P); first = true; }
    }
    if (doc.y + row.height <= bottom(k)) { drawItem(k, P, b, row, 0, Infinity, row.height, first); first = false; continue; }
    // taller than a page: the text runs on over the next page, the answer box with it
    const lh = TEXT_SIZE * LEAD;
    const total = Math.max(...row.lines.map((l) => l.length), 1);
    let from = 0;
    while (from < total) {
      const room = bottom(k) - doc.y;
      const count = Math.max(1, Math.floor((room - PAD_Y * 2 - (from === 0 && row.tag ? TAG_H : 0)) / lh));
      const last = from + count >= total;
      const h = last ? Math.max((total - from) * lh + PAD_Y * 2, P.minH + 10) : room;
      drawItem(k, P, b, row, from, count, Math.min(h, room), first);
      first = false;
      from += count;
      if (from < total) { k.newPage(); drawHeader(k, P); first = true; }
    }
  }
  doc.fillColor('black');
  doc.moveDown(1.2);
}

// ---- running header and footer ------------------------------------------------------------------------------------

function fitted(k: PdfPack, text: string, w: number): string {
  let t = k.safe(text);
  while (k.doc.widthOfString(t) > w && t.length > 8) t = `${t.slice(0, -4).trimEnd()}...`;
  return t;
}

/** Reference and title with the reply-by date at the top of every page but the first; prepared-for and page n of m below. */
export function drawRunning(k: PdfPack, h: PackHeader, page: number, count: number): void {
  const { doc } = k;
  const x = k.margin.left;
  const W = width(k);
  const saved = doc.page.margins;
  doc.page.margins = { top: 0, bottom: 0, left: 0, right: 0 };
  if (page > 0) {
    const reply = runningReplyBy(h);
    doc.font('Helvetica-Bold').fontSize(7.5);
    const rw = reply ? doc.widthOfString(reply) + 2 : 0;
    doc.font('Helvetica').fontSize(7.5).fillColor(c(PACK.soft)).text(fitted(k, runningTitle(h), W - rw - 24), x, 32, { lineBreak: false });
    if (reply) doc.font('Helvetica-Bold').fontSize(7.5).fillColor(c(PACK.navy)).text(k.safe(reply), x + W - rw, 32, { width: rw, align: 'right', lineBreak: false });
    hairline(k, x, x + W, 44, PACK.hair, 0.6);
  }
  const fy = doc.page.height - 38;
  doc.font('Helvetica').fontSize(7.5).fillColor(c(PACK.soft)).text(k.safe(preparedFor(h)), x, fy, { lineBreak: false });
  const pn = `Page ${page + 1} of ${count}`;
  doc.text(pn, x + W - doc.widthOfString(pn) - 1, fy, { lineBreak: false });
  doc.fillColor('black');
  doc.page.margins = saved;
}
