// Intake parsers: turn an uploaded file into a flat list of blocks (headings, paragraphs, list items,
// tables, diagram shapes). Segmentation into sentences happens in segment.ts.
import mammoth from 'mammoth';
import ExcelJS from 'exceljs';
import JSZip from 'jszip';
import { XMLParser } from 'fast-xml-parser';
import { inflateRaw } from 'pako';
import { extractText } from 'unpdf';
import type { SourceFormat } from '../../../shared/types.ts';
import { parseSrt, parseVtt } from './transcript.ts';

export type ParsedBlock =
  | { type: 'heading'; level: number; number?: string; text: string; reqId?: string }
  | { type: 'paragraph'; text: string; reqId?: string; /** Transcripts: the speaker label as read (a name; intake replaces it) and the start time. */ speaker?: string; at?: string }
  | { type: 'list-item'; text: string; ordered?: boolean; depth?: number; reqId?: string }
  | { type: 'table'; headers: string[]; rows: string[][]; sheet?: string }
  | { type: 'shape'; id?: string; text: string; connectsTo?: string[]; /** Id of the container shape (a swimlane) this shape sits in. */ parent?: string };

export interface ParsedDoc {
  format: SourceFormat;
  blocks: ParsedBlock[];
  warnings: string[];
  /** Spreadsheet sheet names or diagram page names, in file order. */
  sheets?: string[];
  /** A meeting transcript: paragraphs are speaker turns (intake/transcript.ts). */
  transcript?: boolean;
}

export class UnsupportedFormatError extends Error {
  code = 'unsupported-format' as const;
}

export const SUPPORTED_EXTENSIONS: Record<string, SourceFormat> = {
  '.docx': 'docx', '.pdf': 'pdf', '.xlsx': 'xlsx', '.csv': 'csv', '.md': 'md', '.markdown': 'md',
  '.txt': 'txt', '.drawio': 'drawio', '.vsdx': 'vsdx', '.vtt': 'vtt', '.srt': 'srt',
};

export const NO_PDF_TEXT_WARNING = 'No text was found in this PDF. It may be a scan; OCR is not included.';

/** The source format for a file name, or undefined when the extension is not supported. */
export function formatFor(fileName: string): SourceFormat | undefined {
  const m = /\.[^.\\/]+$/.exec(fileName.toLowerCase());
  if (!m) return undefined;
  if (m[0] === '.xml' && /\.drawio\.xml$/i.test(fileName)) return 'drawio';
  return SUPPORTED_EXTENSIONS[m[0]];
}

export function unsupportedMessage(fileName: string): string {
  return `The file "${fileName}" has a type Document Forge cannot read. Upload a Word (.docx), PDF, Excel (.xlsx), CSV, Markdown, plain text, draw.io or Visio (.vsdx) file, or a meeting transcript (.vtt or .srt).`;
}

export async function parseFile(buf: Buffer, fileName: string): Promise<ParsedDoc> {
  const format = formatFor(fileName);
  if (!format) throw new UnsupportedFormatError(unsupportedMessage(fileName));
  switch (format) {
    case 'docx': return parseDocx(buf);
    case 'pdf': return parsePdf(buf);
    case 'xlsx': return parseXlsx(buf);
    case 'csv': return parseCsv(buf.toString('utf8'));
    case 'md': return parseMarkdown(buf.toString('utf8'));
    case 'txt': return parseTxt(buf.toString('utf8'));
    case 'drawio': return parseDrawio(buf.toString('utf8'));
    case 'vsdx': return parseVsdx(buf);
    case 'vtt': return parseVtt(buf.toString('utf8'));
    case 'srt': return parseSrt(buf.toString('utf8'));
  }
}

// ---------------------------------------------------------------- shared text helpers

const REQ_ID = /\b([A-Z]{2,5}-\d{2,5}(?:\.\d+)?)\b/;

export function findReqId(text: string): string | undefined {
  return REQ_ID.exec(text)?.[1];
}

export function clean(s: string): string {
  return s.replace(/ /g, ' ').replace(/\s+/g, ' ').trim();
}

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', ndash: '–', mdash: '—', rsquo: '’', lsquo: '‘', rdquo: '”', ldquo: '“', hellip: '…', bull: '•' };
export function decodeEntities(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (all, e: string) => {
    if (e[0] === '#') {
      const code = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return Number.isFinite(code) ? String.fromCodePoint(code) : all;
    }
    return ENTITIES[e.toLowerCase()] ?? all;
  });
}

/** Strip HTML tags (as found in draw.io labels), turning line breaks and block ends into spaces. */
export function stripHtml(s: string): string {
  return clean(decodeEntities(s.replace(/<br\s*\/?>/gi, ' ').replace(/<\/(div|p|li)>/gi, ' ').replace(/<[^>]*>/g, '')));
}

const SMALL_WORDS = new Set(['a', 'an', 'and', 'or', 'of', 'the', 'to', 'for', 'in', 'on', 'by', 'with', 'at', 'from', 'vs', 'via', 'per', 'as', 'into']);
const NUMBERED = /^(?:(?:section|sec\.?|§)\s*)?(\d{1,2}(?:\.\d{1,3}){0,5})(\.?)\s+(\S.*)$/i;

/** Split "2.1 Eligibility" into number and title. */
export function splitNumber(text: string): { number?: string; title: string } {
  const m = NUMBERED.exec(text.trim());
  if (!m) return { title: text.trim() };
  return { number: m[1], title: m[3].trim() };
}

function isTitleish(title: string): boolean {
  const words = title.split(/\s+/).filter((w) => /[A-Za-z]/.test(w));
  if (words.length === 0) return false;
  if (!/^[A-Z0-9"“(]/.test(title)) return false;
  const significant = words.filter((w) => !SMALL_WORDS.has(w.toLowerCase()));
  if (significant.length === 0) return false;
  const caps = significant.filter((w) => /^["“(]?[A-Z0-9]/.test(w)).length;
  return caps / significant.length >= 0.6;
}

function isAllCaps(line: string): boolean {
  const letters = line.replace(/[^A-Za-z]/g, '');
  return letters.length >= 3 && letters === letters.toUpperCase();
}

/**
 * Decide whether a short standalone line of plain text (PDF, txt, docx paragraph) is a heading.
 * Numbered lines ("2.1 Eligibility", "3. FILE RECEIPT") become headings at their numbering depth;
 * short ALL-CAPS lines are level 1; short Title Case lines are level 2.
 */
export function inferHeading(line: string, opts: { allowTitleCase?: boolean } = {}): { level: number; number?: string; text: string } | undefined {
  const text = clean(line);
  if (!text || text.length > 90) return undefined;
  if (/[.:;,!?]$/.test(text)) return undefined;
  if (/\b(shall|must|will|should)\b/i.test(text)) return undefined;
  const words = text.split(/\s+/);
  if (words.length > 12) return undefined;
  const n = NUMBERED.exec(text);
  if (n) {
    const title = n[3].trim();
    const single = !n[1].includes('.');
    if (!isTitleish(title) && !isAllCaps(title)) return undefined;
    if (single && Number(n[1]) > 50) return undefined;
    return { level: n[1].split('.').length, number: n[1], text };
  }
  if (words.length > 8) return undefined;
  if (/:\s|,/.test(text)) return undefined; // "Attendees: A, B" is a labelled line, not a heading
  if (isAllCaps(text) && /[A-Z]{2}/.test(text) && !/^[A-Z]{2,5}-\d+/.test(text)) return { level: 1, text };
  if (opts.allowTitleCase && words.length >= 1 && words.length <= 8 && isTitleish(text) && /[a-z]/.test(text)) return { level: 2, text };
  return undefined;
}

function headingBlock(level: number, text: string): ParsedBlock {
  const t = clean(text);
  const { number } = splitNumber(t);
  const lvl = number && level <= 0 ? number.split('.').length : level;
  return { type: 'heading', level: Math.max(1, lvl), number, text: t, reqId: findReqId(t) };
}

// ---------------------------------------------------------------- docx (mammoth -> HTML -> blocks)

interface HNode { tag: string; children: (HNode | string)[] }
const VOID = new Set(['br', 'img', 'hr', 'meta', 'link', 'input', 'col']);

export function parseHtml(html: string): HNode {
  const root: HNode = { tag: '#root', children: [] };
  const stack: HNode[] = [root];
  const re = /<(\/?)([a-zA-Z][a-zA-Z0-9]*)\b[^>]*?(\/?)>|<!--[\s\S]*?-->|([^<]+)|</g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(html))) {
    if (m[4] !== undefined) { stack[stack.length - 1].children.push(decodeEntities(m[4])); continue; }
    if (!m[2]) continue; // comment or a stray '<'
    const tag = m[2].toLowerCase();
    if (m[1]) {
      const at = stack.map((n) => n.tag).lastIndexOf(tag);
      if (at > 0) stack.length = at;
      continue;
    }
    const node: HNode = { tag, children: [] };
    stack[stack.length - 1].children.push(node);
    if (!VOID.has(tag) && !m[3]) stack.push(node);
  }
  return root;
}

function textOf(n: HNode | string, skip?: Set<string>): string {
  if (typeof n === 'string') return n;
  if (n.tag === 'br') return ' ';
  if (skip?.has(n.tag)) return '';
  const inner = n.children.map((c) => textOf(c, skip)).join('');
  return n.tag === 'p' || n.tag === 'li' || n.tag === 'div' ? ` ${inner} ` : inner;
}

function walkHtml(node: HNode, out: ParsedBlock[], depth = 0): void {
  for (const c of node.children) {
    if (typeof c === 'string') {
      const t = clean(c);
      if (t) out.push({ type: 'paragraph', text: t, reqId: findReqId(t) });
      continue;
    }
    const h = /^h([1-6])$/.exec(c.tag);
    if (h) {
      const t = clean(textOf(c));
      if (t) out.push(headingBlock(Number(h[1]), t));
    } else if (c.tag === 'p') {
      const t = clean(textOf(c));
      if (!t) continue;
      const inferred = inferHeading(t);
      if (inferred?.number) out.push({ type: 'heading', level: inferred.level, number: inferred.number, text: inferred.text, reqId: findReqId(t) });
      else out.push({ type: 'paragraph', text: t, reqId: findReqId(t) });
    } else if (c.tag === 'ul' || c.tag === 'ol') {
      for (const li of c.children) {
        if (typeof li === 'string' || li.tag !== 'li') continue;
        const t = clean(textOf(li, new Set(['ul', 'ol'])));
        if (t) out.push({ type: 'list-item', text: t, ordered: c.tag === 'ol', depth, reqId: findReqId(t) });
        for (const sub of li.children) {
          if (typeof sub !== 'string' && (sub.tag === 'ul' || sub.tag === 'ol')) walkHtml({ tag: '#frag', children: [sub] }, out, depth + 1);
        }
      }
    } else if (c.tag === 'table') {
      const rows: string[][] = [];
      const collectRows = (n: HNode) => {
        for (const r of n.children) {
          if (typeof r === 'string') continue;
          if (r.tag === 'tr') {
            rows.push(r.children.filter((x): x is HNode => typeof x !== 'string' && (x.tag === 'td' || x.tag === 'th')).map((cell) => clean(textOf(cell))));
          } else if (r.tag === 'thead' || r.tag === 'tbody' || r.tag === 'tfoot') collectRows(r);
        }
      };
      collectRows(c);
      pushTable(out, rows);
    } else {
      walkHtml(c, out, depth);
    }
  }
}

function pushTable(out: ParsedBlock[], rows: string[][], sheet?: string): void {
  const nonEmpty = rows.filter((r) => r.some((x) => x.trim()));
  if (nonEmpty.length === 0) return;
  const width = Math.max(...nonEmpty.map((r) => r.length));
  const pad = (r: string[]) => Array.from({ length: width }, (_, i) => clean(r[i] ?? ''));
  const [head, ...rest] = nonEmpty.map(pad);
  // trim columns that are empty everywhere at the right edge
  let w = width;
  while (w > 1 && !head[w - 1] && rest.every((r) => !r[w - 1])) w--;
  out.push({ type: 'table', headers: head.slice(0, w), rows: rest.map((r) => r.slice(0, w)), sheet });
}

async function parseDocx(buf: Buffer): Promise<ParsedDoc> {
  const warnings: string[] = [];
  let html: string;
  try {
    const r = await mammoth.convertToHtml({ buffer: buf }, { styleMap: ["p[style-name='Title'] => h1:fresh"] });
    html = r.value;
  } catch (e) {
    throw new Error(`This Word file could not be opened. It may be damaged, password protected or saved in the older .doc format. (${(e as Error).message})`);
  }
  const blocks: ParsedBlock[] = [];
  walkHtml(parseHtml(html), blocks);
  if (blocks.length === 0) warnings.push('No text was found in this Word document.');
  return { format: 'docx', blocks, warnings };
}

// ---------------------------------------------------------------- plain text lines (pdf, txt)

const BULLET = /^(?:[-*•◦▪‣·–]|\(?(?:\d{1,3}|[a-z]|[ivx]{1,4})[.)])\s+(.+)$/i;

export function linesToBlocks(text: string, mode: 'txt' | 'pdf'): ParsedBlock[] {
  const lines = text.replace(/\r\n?/g, '\n').split('\n');
  const out: ParsedBlock[] = [];
  let para: string[] = [];
  const flush = () => {
    if (para.length === 0) return;
    let joined = '';
    for (const l of para) {
      if (/[A-Za-z]-$/.test(joined) && /^[a-z]/.test(l)) joined = joined.slice(0, -1) + l;
      else joined = joined ? `${joined} ${l}` : l;
    }
    const t = clean(joined);
    if (t) out.push({ type: 'paragraph', text: t, reqId: findReqId(t) });
    para = [];
  };
  let lastListItem: Extract<ParsedBlock, { type: 'list-item' }> | undefined;
  for (const raw of lines) {
    const line = raw.trim();
    if (!line) { flush(); lastListItem = undefined; continue; }
    if (mode === 'pdf' && /^(page\s+)?\d+(\s+of\s+\d+)?$/i.test(line)) continue;
    const prevEndsSentence = para.length === 0 || /[.:;!?)]$/.test(para[para.length - 1]);
    const h = prevEndsSentence ? inferHeading(line, { allowTitleCase: true }) : undefined;
    if (h) {
      flush(); lastListItem = undefined;
      out.push({ type: 'heading', level: h.level, number: h.number, text: h.text, reqId: findReqId(h.text) });
      continue;
    }
    const b = BULLET.exec(line);
    if (b) {
      flush();
      lastListItem = { type: 'list-item', text: clean(b[1]), ordered: !/^[-*•◦▪‣·–]/.test(line), depth: 0, reqId: findReqId(b[1]) };
      out.push(lastListItem);
      continue;
    }
    if (lastListItem && mode === 'pdf') {
      // a wrapped continuation of the previous bullet
      lastListItem.text = clean(`${lastListItem.text} ${line}`);
      lastListItem.reqId ??= findReqId(line);
      continue;
    }
    para.push(line);
  }
  flush();
  return out;
}

async function parsePdf(buf: Buffer): Promise<ParsedDoc> {
  const warnings: string[] = [];
  let pages: string[];
  try {
    const r = await extractText(new Uint8Array(buf), { mergePages: false });
    pages = r.text;
  } catch (e) {
    throw new Error(`This PDF could not be opened. It may be damaged or password protected. (${(e as Error).message})`);
  }
  const all = pages.join('\n\n');
  if (!all.replace(/\s/g, '')) {
    warnings.push(NO_PDF_TEXT_WARNING);
    return { format: 'pdf', blocks: [], warnings };
  }
  return { format: 'pdf', blocks: linesToBlocks(all, 'pdf'), warnings };
}

function parseTxt(text: string): ParsedDoc {
  const blocks = linesToBlocks(text.replace(/^﻿/, ''), 'txt');
  return { format: 'txt', blocks, warnings: blocks.length ? [] : ['The text file is empty.'] };
}

// ---------------------------------------------------------------- markdown

function stripInlineMd(s: string): string {
  return clean(s
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/`([^`]*)`/g, '$1')
    .replace(/(\*\*|__)(.+?)\1/g, '$2')
    .replace(/(^|[^\w*])[*_](\S(?:.*?\S)?)[*_](?=[^\w*]|$)/g, '$1$2')
    .replace(/<[^>]+>/g, ''));
}

function splitPipeRow(line: string): string[] {
  let l = line.trim();
  if (l.startsWith('|')) l = l.slice(1);
  if (l.endsWith('|') && !l.endsWith('\\|')) l = l.slice(0, -1);
  return l.split(/(?<!\\)\|/).map((c) => stripInlineMd(c.replace(/\\\|/g, '|')));
}

export function parseMarkdown(text: string): ParsedDoc {
  const lines = text.replace(/^﻿/, '').replace(/\r\n?/g, '\n').split('\n');
  const out: ParsedBlock[] = [];
  let para: string[] = [];
  const flush = () => {
    const t = stripInlineMd(para.join(' '));
    if (t) out.push({ type: 'paragraph', text: t, reqId: findReqId(t) });
    para = [];
  };
  let inFence = false;
  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i];
    const line = raw.trim();
    if (/^(```|~~~)/.test(line)) { flush(); inFence = !inFence; continue; }
    if (inFence) { if (line) out.push({ type: 'paragraph', text: line }); continue; }
    if (!line) { flush(); continue; }
    const h = /^(#{1,6})\s+(.*?)\s*#*$/.exec(line);
    if (h) { flush(); out.push(headingBlock(h[1].length, stripInlineMd(h[2]))); continue; }
    // setext headings
    if (para.length === 1 && /^(=+|-+)$/.test(line) && !/^-+$/.test(para[0])) {
      const title = para[0]; para = [];
      out.push(headingBlock(line.startsWith('=') ? 1 : 2, stripInlineMd(title)));
      continue;
    }
    if (line.includes('|') && i + 1 < lines.length && /^\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/.test(lines[i + 1].trim())) {
      flush();
      const headers = splitPipeRow(line);
      const rows: string[][] = [];
      i += 2;
      while (i < lines.length && lines[i].trim().includes('|')) { rows.push(splitPipeRow(lines[i])); i++; }
      i--;
      pushTable(out, [headers, ...rows]);
      continue;
    }
    const li = /^(\s*)(?:[-*+]|\d{1,3}[.)])\s+(.+)$/.exec(raw);
    if (li && !/^(-{3,}|\*{3,})$/.test(line)) {
      flush();
      const t = stripInlineMd(li[2].replace(/^\[[ xX]\]\s+/, ''));
      out.push({ type: 'list-item', text: t, ordered: /^\s*\d/.test(raw), depth: Math.floor(li[1].replace(/\t/g, '    ').length / 2), reqId: findReqId(t) });
      continue;
    }
    if (/^(-{3,}|\*{3,}|_{3,})$/.test(line)) { flush(); continue; }
    para.push(line.replace(/^>\s?/, ''));
  }
  flush();
  return { format: 'md', blocks: out, warnings: out.length ? [] : ['The Markdown file is empty.'] };
}

// ---------------------------------------------------------------- csv

export function parseCsvRows(text: string): string[][] {
  const s = text.replace(/^﻿/, '');
  const firstLine = s.split(/\r?\n/, 1)[0] ?? '';
  const delim = (firstLine.match(/;/g)?.length ?? 0) > (firstLine.match(/,/g)?.length ?? 0) ? ';' : firstLine.includes('\t') && !firstLine.includes(',') ? '\t' : ',';
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let q = false;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (q) {
      if (ch === '"') { if (s[i + 1] === '"') { cell += '"'; i++; } else q = false; }
      else cell += ch;
    } else if (ch === '"' && cell === '') q = true;
    else if (ch === delim) { row.push(cell); cell = ''; }
    else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && s[i + 1] === '\n') i++;
      row.push(cell); rows.push(row); row = []; cell = '';
    } else cell += ch;
  }
  if (cell !== '' || row.length) { row.push(cell); rows.push(row); }
  return rows;
}

function parseCsv(text: string): ParsedDoc {
  const out: ParsedBlock[] = [];
  pushTable(out, parseCsvRows(text));
  return { format: 'csv', blocks: out, warnings: out.length ? [] : ['The CSV file has no rows.'] };
}

// ---------------------------------------------------------------- xlsx

function cellText(v: unknown): string {
  if (v === null || v === undefined) return '';
  if (typeof v === 'string') return v;
  if (typeof v === 'number' || typeof v === 'boolean') return String(v);
  if (v instanceof Date) return v.toISOString().slice(0, 10);
  if (typeof v === 'object') {
    const o = v as Record<string, unknown>;
    if (Array.isArray(o.richText)) return (o.richText as { text: string }[]).map((r) => r.text).join('');
    if ('result' in o) return cellText(o.result);
    if ('formula' in o || 'sharedFormula' in o) return '';
    if (typeof o.text === 'string') return o.text;
    if (typeof o.error === 'string') return o.error;
  }
  return String(v);
}

async function parseXlsx(buf: Buffer): Promise<ParsedDoc> {
  const wb = new ExcelJS.Workbook();
  try {
    await wb.xlsx.load(buf as unknown as ArrayBuffer);
  } catch (e) {
    throw new Error(`This Excel file could not be opened. It may be damaged, password protected or saved in the older .xls format. (${(e as Error).message})`);
  }
  const blocks: ParsedBlock[] = [];
  const warnings: string[] = [];
  const sheets: string[] = [];
  wb.eachSheet((ws) => {
    sheets.push(ws.name);
    const rows: string[][] = [];
    const width = ws.columnCount;
    ws.eachRow({ includeEmpty: false }, (row) => {
      const vals: string[] = [];
      for (let c = 1; c <= Math.max(width, row.cellCount); c++) vals.push(clean(cellText(row.getCell(c).value)));
      rows.push(vals);
    });
    const before = blocks.length;
    blocks.push({ type: 'heading', level: 1, text: ws.name });
    pushTable(blocks, rows, ws.name);
    if (blocks.length === before + 1) {
      blocks.pop();
      warnings.push(`Sheet "${ws.name}" is empty and was skipped.`);
    }
  });
  if (sheets.length > 1) warnings.push(`This workbook has ${sheets.length} sheets: ${sheets.join(', ')}. Every sheet was read.`);
  return { format: 'xlsx', blocks, warnings, sheets };
}

// ---------------------------------------------------------------- XML helpers (preserveOrder trees)

type XNode = Record<string, unknown>;
const xml = new XMLParser({ preserveOrder: true, ignoreAttributes: false, attributeNamePrefix: '', parseAttributeValue: false, parseTagValue: false, trimValues: false, processEntities: true, htmlEntities: true });

function xTag(n: XNode): string | undefined {
  return Object.keys(n).find((k) => k !== ':@');
}
function xKids(n: XNode): XNode[] {
  const t = xTag(n);
  const v = t ? n[t] : undefined;
  return Array.isArray(v) ? (v as XNode[]) : [];
}
function xAttr(n: XNode, name: string): string | undefined {
  const a = n[':@'] as Record<string, unknown> | undefined;
  const v = a?.[name];
  return v === undefined ? undefined : String(v);
}
function xText(n: XNode): string {
  const t = xTag(n);
  if (t === '#text') return String(n['#text']);
  return xKids(n).map(xText).join('');
}
function xFind(nodes: XNode[], tag: string, deep = true): XNode[] {
  const out: XNode[] = [];
  for (const n of nodes) {
    if (xTag(n) === tag) out.push(n);
    if (deep) out.push(...xFind(xKids(n), tag, true));
  }
  return out;
}

// ---------------------------------------------------------------- draw.io

export function decodeDrawioDiagram(text: string): string {
  const raw = Buffer.from(text.trim(), 'base64');
  const inflated = Buffer.from(inflateRaw(new Uint8Array(raw))).toString('latin1');
  return decodeURIComponent(inflated);
}

interface Cell { id: string; label: string; vertex: boolean; edge: boolean; source?: string; target?: string; parent?: string; style: string }

function drawioCells(modelNodes: XNode[]): Cell[] {
  const cells: Cell[] = [];
  const roots = xFind(modelNodes, 'root');
  for (const root of roots) {
    for (const n of xKids(root)) {
      const tag = xTag(n);
      if (tag === 'mxCell') {
        cells.push({ id: xAttr(n, 'id') ?? '', label: xAttr(n, 'value') ?? '', vertex: xAttr(n, 'vertex') === '1', edge: xAttr(n, 'edge') === '1', source: xAttr(n, 'source'), target: xAttr(n, 'target'), parent: xAttr(n, 'parent'), style: xAttr(n, 'style') ?? '' });
      } else if (tag === 'object' || tag === 'UserObject') {
        const inner = xKids(n).find((k) => xTag(k) === 'mxCell');
        if (!inner) continue;
        cells.push({ id: xAttr(n, 'id') ?? xAttr(inner, 'id') ?? '', label: xAttr(n, 'label') ?? xAttr(inner, 'value') ?? '', vertex: xAttr(inner, 'vertex') === '1', edge: xAttr(inner, 'edge') === '1', source: xAttr(inner, 'source'), target: xAttr(inner, 'target'), parent: xAttr(inner, 'parent'), style: xAttr(inner, 'style') ?? '' });
      }
    }
  }
  return cells;
}

function shapesFromCells(cells: Cell[]): ParsedBlock[] {
  const byId = new Map(cells.map((c) => [c.id, c]));
  const label = (id?: string) => (id ? stripHtml(byId.get(id)?.label ?? '') : '');
  const edgeIds = new Set(cells.filter((c) => c.edge).map((c) => c.id));
  // edge labels are separate child vertices of the edge
  const edgeLabel = new Map<string, string>();
  for (const c of cells) {
    if (c.vertex && c.parent && edgeIds.has(c.parent)) edgeLabel.set(c.parent, stripHtml(c.label));
  }
  const next = new Map<string, string[]>();
  for (const e of cells.filter((c) => c.edge)) {
    if (!e.source || !e.target) continue;
    const to = label(e.target);
    if (!to) continue;
    const l = stripHtml(e.label) || edgeLabel.get(e.id) || '';
    const list = next.get(e.source) ?? [];
    list.push(l ? `${to} (${l})` : to);
    next.set(e.source, list);
  }
  const out: ParsedBlock[] = [];
  for (const c of cells) {
    if (!c.vertex || (c.parent && edgeIds.has(c.parent)) || /edgeLabel/.test(c.style)) continue;
    const text = stripHtml(c.label);
    if (!text) continue;
    const connectsTo = next.get(c.id);
    const container = c.parent ? byId.get(c.parent) : undefined;
    out.push({ type: 'shape', id: c.id, text, connectsTo: connectsTo?.length ? connectsTo : undefined, parent: container?.vertex ? container.id : undefined });
  }
  return out;
}

export function parseDrawio(text: string): ParsedDoc {
  const warnings: string[] = [];
  let tree: XNode[];
  try {
    tree = xml.parse(text) as XNode[];
  } catch (e) {
    throw new Error(`This draw.io file is not valid XML. (${(e as Error).message})`);
  }
  const blocks: ParsedBlock[] = [];
  const sheets: string[] = [];
  const diagrams = xFind(tree, 'diagram');
  if (diagrams.length === 0) {
    const models = xFind(tree, 'mxGraphModel');
    if (models.length === 0) throw new Error('This draw.io file has no diagram in it.');
    blocks.push(...shapesFromCells(drawioCells(models)));
  }
  diagrams.forEach((d, i) => {
    const name = xAttr(d, 'name') ?? `Page ${i + 1}`;
    sheets.push(name);
    let model = xKids(d).filter((k) => xTag(k) === 'mxGraphModel');
    if (model.length === 0) {
      const body = xText(d).trim();
      if (!body) { warnings.push(`Page "${name}" is empty.`); return; }
      try {
        model = xml.parse(decodeDrawioDiagram(body)) as XNode[];
      } catch (e) {
        warnings.push(`Page "${name}" could not be decompressed and was skipped. (${(e as Error).message})`);
        return;
      }
    }
    const shapes = shapesFromCells(drawioCells(model));
    if (diagrams.length > 1) blocks.push({ type: 'heading', level: 1, text: name });
    blocks.push(...shapes);
  });
  if (!blocks.some((b) => b.type === 'shape')) warnings.push('No labelled shapes were found in this diagram.');
  return { format: 'drawio', blocks, warnings, sheets };
}

// ---------------------------------------------------------------- vsdx

interface VShape { id: string; text: string }

function vsdxShapes(nodes: XNode[], out: VShape[]): void {
  for (const n of nodes) {
    if (xTag(n) === 'Shape') {
      const textNode = xKids(n).find((k) => xTag(k) === 'Text');
      out.push({ id: xAttr(n, 'ID') ?? '', text: textNode ? clean(xText(textNode)) : '' });
      const nested = xKids(n).filter((k) => xTag(k) === 'Shapes');
      for (const s of nested) vsdxShapes(xKids(s), out);
    } else {
      vsdxShapes(xKids(n), out);
    }
  }
}

async function parseVsdx(buf: Buffer): Promise<ParsedDoc> {
  let zip: JSZip;
  try {
    zip = await JSZip.loadAsync(buf);
  } catch (e) {
    throw new Error(`This Visio file could not be opened. It may be damaged or saved in the older .vsd format. (${(e as Error).message})`);
  }
  const warnings: string[] = [];
  const pageFiles = Object.keys(zip.files)
    .filter((f) => /^visio\/pages\/page\d+\.xml$/i.test(f))
    .sort((a, b) => Number(/(\d+)\.xml$/i.exec(a)![1]) - Number(/(\d+)\.xml$/i.exec(b)![1]));
  if (pageFiles.length === 0) throw new Error('This Visio file has no pages in it.');
  const names: string[] = [];
  const pagesXml = zip.file('visio/pages/pages.xml');
  if (pagesXml) {
    const t = xml.parse(await pagesXml.async('string')) as XNode[];
    for (const p of xFind(t, 'Page')) names.push(xAttr(p, 'NameU') ?? xAttr(p, 'Name') ?? '');
  }
  const blocks: ParsedBlock[] = [];
  for (let i = 0; i < pageFiles.length; i++) {
    const tree = xml.parse(await zip.file(pageFiles[i])!.async('string')) as XNode[];
    const shapes: VShape[] = [];
    const contents = tree.find((n) => xTag(n) === 'PageContents');
    for (const s of contents ? xKids(contents).filter((k) => xTag(k) === 'Shapes') : []) vsdxShapes(xKids(s), shapes);
    const byId = new Map(shapes.map((s) => [s.id, s]));
    // Connect rows: FromSheet is the connector, ToSheet the shape glued at its begin or end.
    const ends = new Map<string, { begin?: string; end?: string }>();
    for (const c of xFind(tree, 'Connect')) {
      const from = xAttr(c, 'FromSheet');
      const to = xAttr(c, 'ToSheet');
      const cell = xAttr(c, 'FromCell') ?? '';
      if (!from || !to) continue;
      const e = ends.get(from) ?? {};
      if (/^Begin/i.test(cell)) e.begin = to; else if (/^End/i.test(cell)) e.end = to;
      ends.set(from, e);
    }
    const next = new Map<string, string[]>();
    for (const [connector, e] of ends) {
      if (!e.begin || !e.end) continue;
      const to = byId.get(e.end)?.text;
      if (!to) continue;
      const l = byId.get(connector)?.text;
      const list = next.get(e.begin) ?? [];
      list.push(l ? `${to} (${l})` : to);
      next.set(e.begin, list);
    }
    const name = names[i] || `Page ${i + 1}`;
    if (pageFiles.length > 1) blocks.push({ type: 'heading', level: 1, text: name });
    for (const s of shapes) {
      if (ends.has(s.id) || !s.text) continue;
      const connectsTo = next.get(s.id);
      blocks.push({ type: 'shape', id: s.id, text: s.text, connectsTo: connectsTo?.length ? connectsTo : undefined });
    }
  }
  if (!blocks.some((b) => b.type === 'shape')) warnings.push('No shapes with text were found in this Visio file. Shapes whose text comes only from a master are not read.');
  return { format: 'vsdx', blocks, warnings, sheets: names.length ? names : undefined };
}
