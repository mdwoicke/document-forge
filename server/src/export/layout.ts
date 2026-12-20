// Table layout shared by the PDF and Word exporters: column widths that never break inside a word or an id, a
// smaller font before giving up, landscape pages for wide tables and turned headers for matrix tables.
import PDFDocument from 'pdfkit';
import type { PreparedTable } from './common.ts';

let metrics: InstanceType<typeof PDFDocument> | undefined;

/**
 * Text width in points from Helvetica's metrics, scaled: Calibri, Word's font here, is narrower than Helvetica's
 * width on average.
 */
export function helveticaMeasure(scale = 1): Measure {
  metrics ??= new PDFDocument({ autoFirstPage: false });
  const doc = metrics;
  const cache = new Map<string, number>();
  return (text, size, bold) => {
    const key = `${bold ? 'b' : 'r'}${size}\0${text}`;
    let w = cache.get(key);
    if (w === undefined) {
      doc.font(bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(size);
      w = doc.widthOfString(text.replace(/[^\x20-\x7E -ÿ]/g, 'm')) * scale;
      cache.set(key, w);
    }
    return w;
  };
}

/** Width of text at a font size, in the same unit as the widths given to the layout. */
export type Measure = (text: string, size: number, bold: boolean) => number;

export interface ColumnFit {
  widths: number[];
  size: number;
  /** Columns whose header is turned to read upwards (matrix tables such as a RACI). */
  rotate: boolean[];
  /** Height of a turned header row's text box (the length of the longest turned header line). */
  rotatedHeight: number;
  landscape: boolean;
  /** Every word fits its column. */
  ok: boolean;
}

export interface FitOptions {
  portrait: number;
  landscape: number;
  /** Font sizes to try, largest first. */
  sizes: number[];
  /** Cell padding on each side. */
  pad: number;
  measure: Measure;
  /** Line height as a multiple of the font size. */
  leading?: number;
}

export function tokens(text: string): string[] {
  return (text ?? '').split(/\s+/).filter(Boolean);
}

/** A table whose cells are short marks (R, A, C, I, Y, a tick) under long column names. */
export function isMatrix(t: PreparedTable): boolean {
  if (t.columns.length < 6 || !t.rows.length) return false;
  let marks = 0;
  t.columns.forEach((c, i) => {
    if (c.length > 4 && t.rows.every((r) => (r.cells[i] ?? '').trim().length <= 3)) marks++;
  });
  return marks >= Math.max(4, t.columns.length / 2);
}

const ROTATED_MAX = 96; // longest a turned header may be before it wraps onto a second line

/** The lines of a turned header. */
export function rotatedLines(text: string, size: number, measure: Measure): string[] {
  return wrap(text, ROTATED_MAX, (w) => measure(w, size, true), measure(' ', size, true));
}

/** Greedy word wrap; a word wider than the line is cut into pieces (the last resort). */
export function wrap(text: string, width: number, measureWord: (w: string) => number, space: number): string[] {
  const out: string[] = [];
  for (const para of String(text ?? '').split(/\r?\n/)) {
    const words = tokens(para);
    if (!words.length) { out.push(''); continue; }
    let line = '';
    let lineW = 0;
    for (let word of words) {
      let w = measureWord(word);
      if (w > width) {
        if (line) { out.push(line); line = ''; lineW = 0; }
        while (w > width && word.length > 1) {
          let n = word.length - 1;
          while (n > 1 && measureWord(word.slice(0, n)) > width) n--;
          out.push(word.slice(0, n));
          word = word.slice(n);
          w = measureWord(word);
        }
        line = word; lineW = w;
        continue;
      }
      if (!line) { line = word; lineW = w; continue; }
      if (lineW + space + w <= width) { line += ` ${word}`; lineW += space + w; } else { out.push(line); line = word; lineW = w; }
    }
    out.push(line);
  }
  return out;
}

function tryFit(t: PreparedTable, avail: number, size: number, o: FitOptions, rotateOn: boolean): ColumnFit {
  const n = t.columns.length;
  const lh = size * (o.leading ?? 1.2);
  const cap = avail * 0.45; // a single "word" longer than this (a URL) may still break
  const minW: number[] = [];
  const natW: number[] = [];
  const area: number[] = [];
  const rotate: boolean[] = [];
  let rotatedHeight = 0;
  for (let i = 0; i < n; i++) {
    const cells = t.rows.map((r) => r.cells[i] ?? '');
    const isMark = rotateOn && t.columns[i].length > 4 && cells.every((c) => c.trim().length <= 3);
    rotate.push(isMark);
    let mw = 0;
    let nw = 0;
    let a = 0;
    for (const c of cells) {
      for (const tk of tokens(c)) mw = Math.max(mw, o.measure(tk, size, false));
      const full = o.measure(c.replace(/\s+/g, ' '), size, false);
      nw = Math.max(nw, full);
      a += full;
    }
    if (isMark) {
      const lines = rotatedLines(t.columns[i], size, o.measure);
      for (const l of lines) rotatedHeight = Math.max(rotatedHeight, o.measure(l, size, true));
      mw = Math.max(mw, lines.length * lh);
      nw = Math.max(nw, mw);
    } else {
      for (const tk of tokens(t.columns[i])) mw = Math.max(mw, o.measure(tk, size, true));
      nw = Math.max(nw, o.measure(t.columns[i], size, true));
      a += o.measure(t.columns[i], size, true);
    }
    minW.push(Math.min(mw, cap) + o.pad * 2 + 0.5);
    natW.push(Math.max(nw + o.pad * 2 + 0.5, Math.min(mw, cap) + o.pad * 2 + 0.5));
    area.push(Math.sqrt(Math.max(a, 1)));
  }
  const ok = minW.reduce((x, y) => x + y, 0) <= avail;
  if (!ok) {
    const s = avail / minW.reduce((x, y) => x + y, 0);
    return { widths: minW.map((w) => w * s), size, rotate, rotatedHeight, landscape: false, ok: false };
  }
  // Water-filling: share the width by content (square root of the text in a column keeps the total height low),
  // never below a column's longest word, never above what it needs on one line.
  const widths = new Array<number>(n).fill(0);
  const fixed = new Array<boolean>(n).fill(false);
  for (let pass = 0; pass < n + 1; pass++) {
    const used = widths.reduce((x, y, i) => x + (fixed[i] ? y : 0), 0);
    const free = [...Array(n).keys()].filter((i) => !fixed[i]);
    if (!free.length) break;
    const total = free.reduce((x, i) => x + area[i], 0);
    let changed = false;
    for (const i of free) widths[i] = ((avail - used) * area[i]) / total;
    for (const i of free) {
      if (widths[i] < minW[i]) { widths[i] = minW[i]; fixed[i] = true; changed = true; }
    }
    if (changed) continue;
    for (const i of free) {
      if (widths[i] > natW[i]) { widths[i] = natW[i]; fixed[i] = true; changed = true; }
    }
    if (!changed) break;
  }
  // Every column already fits on one line: hand out what is left in proportion.
  const sum = widths.reduce((x, y) => x + y, 0);
  if (sum < avail - 0.5) {
    const grow = [...Array(n).keys()].filter((i) => !rotate[i]);
    const base = grow.reduce((x, i) => x + widths[i], 0) || 1;
    for (const i of grow) widths[i] += ((avail - sum) * widths[i]) / base;
  }
  return { widths, size, rotate, rotatedHeight, landscape: false, ok: true };
}

/**
 * Column widths for a table. Portrait first at the normal size, then one or two sizes smaller, then landscape; a wide
 * table (hint or more than eight columns) goes landscape directly. Matrix tables get turned headers.
 */
export function fitTable(t: PreparedTable, o: FitOptions): ColumnFit {
  const matrix = isMatrix(t);
  const tries: { avail: number; landscape: boolean; size: number }[] = [];
  if (!t.wide) for (const size of o.sizes.slice(0, 3)) tries.push({ avail: o.portrait, landscape: false, size });
  for (const size of o.sizes) tries.push({ avail: o.landscape, landscape: true, size });
  for (const tr of tries) {
    const f = tryFit(t, tr.avail, tr.size, o, matrix);
    if (f.ok) return { ...f, landscape: tr.landscape };
  }
  const last = tries[tries.length - 1];
  return { ...tryFit(t, last.avail, last.size, o, matrix), landscape: last.landscape };
}

/**
 * Which blocks go on landscape pages: those that need one (`own`), with the headings and up to a few short lines of
 * lead-in text before them, so a heading is never left on a portrait page above its landscape table.
 */
export function landscapeBlocks(blocks: { t: string; text?: string }[], own: (i: number) => boolean): boolean[] {
  return blocks.map((_, i) => {
    if (own(i)) return true;
    for (let k = i, n = 0; k < blocks.length && n < 8; k++, n++) { // headings and short lead-ins go with what they lead to
      const b = blocks[k];
      const lead = b.t === 'h' || ((b.t === 'p' || b.t === 'callout') && (b.text ?? '').length <= 300);
      if (!lead) return own(k);
    }
    return false;
  });
}

/** How many cells of a laid-out table would have a word cut across lines (for the export checks). */
export function brokenWords(t: PreparedTable, fit: ColumnFit, o: Pick<FitOptions, 'pad' | 'measure'>): number {
  let n = 0;
  for (const r of t.rows) {
    r.cells.forEach((c, i) => {
      if (fit.rotate[i]) return;
      const inner = fit.widths[i] - o.pad * 2;
      if (tokens(c).some((tk) => o.measure(tk, fit.size, false) > inner + 0.01)) n++;
    });
  }
  t.columns.forEach((c, i) => {
    if (fit.rotate[i]) return;
    if (tokens(c).some((tk) => o.measure(tk, fit.size, true) > fit.widths[i] - o.pad * 2 + 0.01)) n++;
  });
  return n;
}
