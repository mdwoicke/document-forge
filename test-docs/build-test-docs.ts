// Builds three synthetic project packs for Delivery Forge (Cedar Ridge Dental Administrators, Veterans
// Community Dental Program; every organisation, programme, system, person and number is invented) from the
// Markdown sources in test-docs/src, then re-opens every generated file with the app's own intake parser
// (server/src/intake/parse.ts parseFile, then segment.ts segment) and checks that it opens, that the
// synthetic-data notice is on it and that every requirement id defined in its source survives.
//
//   node --experimental-strip-types --experimental-sqlite --disable-warning=ExperimentalWarning test-docs/build-test-docs.ts               build and verify
//   node --experimental-strip-types --experimental-sqlite --disable-warning=ExperimentalWarning test-docs/build-test-docs.ts --verify-only verify what is on disk
//
// The approach follows samples/build-samples.ts (Markdown sources converted with docx and exceljs); its helpers are
// copied here rather than imported because they are not exported and running that script rewrites samples/.
// Output is byte-for-byte deterministic: docx and xlsx archives are re-zipped with fixed entry dates, and the PDF
// carries fixed creation dates.

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import {
  AlignmentType, BorderStyle, Document, Footer, Header, HeadingLevel, LevelFormat, Packer, PageBreak,
  PageNumber, Paragraph, ShadingType, Table, TableCell, TableRow, TextRun, WidthType,
} from 'docx';
import ExcelJS from 'exceljs';
import JSZip from 'jszip';
import PDFDocument from 'pdfkit';
import { parseFile } from '../server/src/intake/parse.ts';
import { segment } from '../server/src/intake/segment.ts';
import { detectDocType } from '../server/src/intake/detect.ts';
import type { SourceDocType } from '../shared/types.ts';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SRC = path.join(HERE, 'src');
const FIXED_DATE = new Date('2026-12-08T15:00:00Z');
const SYNTHETIC_LINE = 'Synthetic test document. Not real programme data.';
const ORG = 'Cedar Ridge Dental Administrators';

const P1 = '01-eligibility-enrollment-feed';
const P2 = '02-claims-encounter-outbound-feed';
const P3 = '03-provider-network-directory-feed';

const readSrc = (pack: string, name: string): string => fs.readFileSync(path.join(SRC, pack, name), 'utf8').replace(/\r\n/g, '\n');

// =====================================================================================
// Markdown subset (same directives as samples/build-samples.ts: !title, !subtitle, !meta, !pagebreak, widths)
// =====================================================================================

type Block =
  | { t: 'title' | 'subtitle' | 'meta'; text: string }
  | { t: 'pagebreak' }
  | { t: 'h'; level: number; text: string }
  | { t: 'p'; text: string }
  | { t: 'list'; ordered: boolean; items: string[] }
  | { t: 'table'; widths?: number[]; header: string[]; rows: string[][] };
type TableBlock = Extract<Block, { t: 'table' }>;

function splitRow(line: string): string[] {
  const inner = line.trim().replace(/^\|/, '').replace(/\|$/, '');
  return inner.split('|').map((c) => c.trim());
}

function parseMarkdown(md: string): Block[] {
  const lines = md.split('\n');
  const blocks: Block[] = [];
  let pendingWidths: number[] | undefined;
  let i = 0;
  while (i < lines.length) {
    const trimmed = lines[i].trim();
    if (trimmed === '') { i++; continue; }
    const directive = /^!(title|subtitle|meta)\s+(.*)$/.exec(trimmed);
    if (directive) { blocks.push({ t: directive[1] as 'title', text: directive[2] }); i++; continue; }
    if (trimmed === '!pagebreak') { blocks.push({ t: 'pagebreak' }); i++; continue; }
    const widths = /^<!--\s*widths:\s*([\d,\s]+)-->$/.exec(trimmed);
    if (widths) { pendingWidths = widths[1].split(',').map((w) => Number(w.trim())); i++; continue; }
    const heading = /^(#{1,4})\s+(.*)$/.exec(trimmed);
    if (heading) { blocks.push({ t: 'h', level: heading[1].length, text: heading[2] }); i++; continue; }
    if (trimmed.startsWith('|')) {
      const tableLines: string[] = [];
      while (i < lines.length && lines[i].trim().startsWith('|')) { tableLines.push(lines[i]); i++; }
      if (tableLines.length < 2 || !/^\|[\s:|-]+\|$/.test(tableLines[1].trim())) throw new Error(`Malformed table near: ${tableLines[0]}`);
      const header = splitRow(tableLines[0]);
      const rows = tableLines.slice(2).map(splitRow);
      for (const r of rows) if (r.length !== header.length) throw new Error(`Row has ${r.length} cells, header has ${header.length}: ${r.join(' | ')}`);
      blocks.push({ t: 'table', widths: pendingWidths, header, rows });
      pendingWidths = undefined;
      continue;
    }
    const bullet = /^[-*]\s+(.*)$/;
    const numbered = /^\d+\.\s+(.*)$/;
    if (bullet.test(trimmed) || numbered.test(trimmed)) {
      const ordered = numbered.test(trimmed);
      const re = ordered ? numbered : bullet;
      const items: string[] = [];
      while (i < lines.length && re.test(lines[i].trim())) { items.push(re.exec(lines[i].trim())![1]); i++; }
      blocks.push({ t: 'list', ordered, items });
      continue;
    }
    const para: string[] = [];
    while (i < lines.length) {
      const l = lines[i].trim();
      if (l === '' || l.startsWith('#') || l.startsWith('|') || l.startsWith('!') || l.startsWith('<!--') || bullet.test(l) || numbered.test(l)) break;
      para.push(l); i++;
    }
    blocks.push({ t: 'p', text: para.join(' ') });
  }
  return blocks;
}

const plain = (s: string): string => s.replace(/\*\*([^*]+)\*\*/g, '$1').replace(/`([^`]+)`/g, '$1');

// =====================================================================================
// Markdown to docx
// =====================================================================================

const TEXT_WIDTH_DXA = 9360;

function inlineRuns(text: string, base: { size?: number; bold?: boolean } = {}): TextRun[] {
  const parts = text.split(/(\*\*[^*]+\*\*|`[^`]+`)/g).filter((p) => p !== '');
  return parts.map((p) => {
    if (p.startsWith('**') && p.endsWith('**')) return new TextRun({ text: p.slice(2, -2), bold: true, size: base.size });
    if (p.startsWith('`') && p.endsWith('`')) return new TextRun({ text: p.slice(1, -1), font: 'Consolas', size: base.size ? base.size - 2 : 19, bold: base.bold });
    return new TextRun({ text: p, size: base.size, bold: base.bold });
  });
}

function buildTable(block: TableBlock): Table {
  const n = block.header.length;
  const pct = block.widths && block.widths.length === n ? block.widths : Array.from({ length: n }, () => 100 / n);
  const total = pct.reduce((a, b) => a + b, 0);
  const widths = pct.map((p) => Math.round((p / total) * TEXT_WIDTH_DXA));
  const border = { style: BorderStyle.SINGLE, size: 4, color: '9FB7A5' };
  const borders = { top: border, bottom: border, left: border, right: border };
  const cell = (text: string, col: number, header: boolean) => new TableCell({
    width: { size: widths[col], type: WidthType.DXA },
    borders,
    shading: header ? { fill: 'DDEBE0', type: ShadingType.CLEAR, color: 'auto' } : undefined,
    margins: { top: 50, bottom: 50, left: 90, right: 90 },
    children: [new Paragraph({ spacing: { after: 0, line: 240 }, children: inlineRuns(text, { size: 18, bold: header }) })],
  });
  return new Table({
    width: { size: TEXT_WIDTH_DXA, type: WidthType.DXA },
    columnWidths: widths,
    rows: [
      new TableRow({ tableHeader: true, cantSplit: true, children: block.header.map((h, c) => cell(h, c, true)) }),
      ...block.rows.map((r) => new TableRow({ cantSplit: true, children: r.map((v, c) => cell(v, c, false)) })),
    ],
  });
}

interface DocMeta { title: string; subject: string; headerText: string; author: string }

async function markdownToDocx(md: string, meta: DocMeta): Promise<Buffer> {
  const children: (Paragraph | Table)[] = [];
  let listInstance = 0;
  let firstMeta = true;
  for (const b of parseMarkdown(md)) {
    switch (b.t) {
      case 'title':
        children.push(new Paragraph({ heading: HeadingLevel.TITLE, alignment: AlignmentType.CENTER, spacing: { before: 2400, after: 240 }, children: [new TextRun(b.text)] }));
        break;
      case 'subtitle':
        children.push(new Paragraph({ alignment: AlignmentType.CENTER, spacing: { after: 720 }, children: [new TextRun({ text: b.text, size: 34, color: '2F5D46' })] }));
        break;
      case 'meta': {
        const notice = b.text === SYNTHETIC_LINE;
        children.push(new Paragraph({ alignment: AlignmentType.CENTER, spacing: { before: notice ? 600 : firstMeta ? 240 : 0, after: 80 }, children: [new TextRun({ text: b.text, size: notice ? 22 : 24, italics: notice, color: notice ? 'A33B20' : undefined })] }));
        firstMeta = false;
        break;
      }
      case 'pagebreak':
        children.push(new Paragraph({ children: [new PageBreak()] }));
        break;
      case 'h': {
        const level = [HeadingLevel.HEADING_1, HeadingLevel.HEADING_2, HeadingLevel.HEADING_3, HeadingLevel.HEADING_4][b.level - 1];
        children.push(new Paragraph({ heading: level, children: [new TextRun(b.text)] }));
        break;
      }
      case 'p':
        children.push(new Paragraph({ children: inlineRuns(b.text) }));
        break;
      case 'list': {
        const instance = b.ordered ? ++listInstance : 0;
        for (const item of b.items) {
          children.push(new Paragraph({
            numbering: b.ordered ? { reference: 'ordered', level: 0, instance } : { reference: 'bullets', level: 0 },
            spacing: { after: 60 },
            children: inlineRuns(item),
          }));
        }
        break;
      }
      case 'table':
        children.push(buildTable(b));
        children.push(new Paragraph({ spacing: { after: 60 }, children: [] }));
        break;
    }
  }
  const doc = new Document({
    creator: meta.author,
    lastModifiedBy: meta.author,
    title: meta.title,
    subject: meta.subject,
    description: 'Synthetic test document for Delivery Forge. All organisations, programmes, systems, people and data are fictional.',
    styles: {
      default: {
        document: { run: { font: 'Calibri', size: 21 }, paragraph: { spacing: { after: 120, line: 264 } } },
        title: { run: { font: 'Calibri Light', size: 56, color: '1E3B2C' } },
        heading1: { run: { font: 'Calibri Light', size: 32, bold: true, color: '1E3B2C' }, paragraph: { spacing: { before: 360, after: 120 }, keepNext: true } },
        heading2: { run: { font: 'Calibri', size: 26, bold: true, color: '2F5D46' }, paragraph: { spacing: { before: 240, after: 100 }, keepNext: true } },
        heading3: { run: { font: 'Calibri', size: 22, bold: true, color: '2F5D46' }, paragraph: { spacing: { before: 200, after: 80 }, keepNext: true } },
      },
    },
    numbering: {
      config: [
        { reference: 'bullets', levels: [{ level: 0, format: LevelFormat.BULLET, text: '•', alignment: AlignmentType.LEFT, style: { paragraph: { indent: { left: 720, hanging: 360 } } } }] },
        { reference: 'ordered', levels: [{ level: 0, format: LevelFormat.DECIMAL, text: '%1.', alignment: AlignmentType.LEFT, style: { paragraph: { indent: { left: 720, hanging: 360 } } } }] },
      ],
    },
    sections: [{
      properties: { page: { margin: { top: 1440, bottom: 1440, left: 1440, right: 1440 } } },
      headers: { default: new Header({ children: [new Paragraph({ alignment: AlignmentType.RIGHT, children: [new TextRun({ text: meta.headerText, size: 16, color: '7F7F7F' })] })] }) },
      footers: { default: new Footer({ children: [new Paragraph({ alignment: AlignmentType.CENTER, children: [new TextRun({ size: 16, color: '7F7F7F', children: [`${ORG}. Synthetic test data. Page `, PageNumber.CURRENT, ' of ', PageNumber.TOTAL_PAGES] })] })] }) },
      children,
    }],
  });
  return normalizeZip(await Packer.toBuffer(doc));
}

/** Re-zip an OOXML package with fixed entry dates and fixed core-properties dates so builds are byte-identical. */
async function normalizeZip(buf: Buffer | Uint8Array): Promise<Buffer> {
  const zin = await JSZip.loadAsync(buf);
  const zout = new JSZip();
  const iso = FIXED_DATE.toISOString().replace(/\.\d{3}Z$/, 'Z');
  for (const name of Object.keys(zin.files)) {
    const f = zin.files[name];
    if (f.dir) continue;
    let content: Uint8Array | string = await f.async('uint8array');
    if (name === 'docProps/core.xml') {
      content = Buffer.from(content).toString('utf8')
        .replace(/(<dcterms:created[^>]*>)[^<]*(<)/, `$1${iso}$2`)
        .replace(/(<dcterms:modified[^>]*>)[^<]*(<)/, `$1${iso}$2`);
    }
    zout.file(name, content, { date: FIXED_DATE, createFolders: false });
  }
  return zout.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE', compressionOptions: { level: 6 }, platform: 'DOS' });
}

// =====================================================================================
// Version 2 of the pack 1 BRD: a controlled patch list applied to the version 1 source
// =====================================================================================

type Patch =
  | { kind: 'document-control'; op: 'replace-line'; where: string; match: string; line: string; summary: string }
  | { kind: 'document-control'; op: 'insert-after-line'; where: string; matchPrefix: string; line: string; summary: string }
  | { kind: 'changed'; reqId: string; section: string; from: string; to: string; summary: string }
  | { kind: 'added'; reqId: string; section: string; afterReqId: string; text: string; priority: string; summary: string }
  | { kind: 'removed'; reqId: string; section: string; summary: string };

const V2_PATCHES: Patch[] = [
  { kind: 'document-control', op: 'replace-line', where: 'Title page', match: '!meta Version 1.0', line: '!meta Version 2.0', summary: 'Version number.' },
  { kind: 'document-control', op: 'replace-line', where: 'Title page', match: '!meta Issue date: 2 November 2026', line: '!meta Issue date: 7 December 2026', summary: 'Issue date.' },
  {
    kind: 'document-control', op: 'insert-after-line', where: '1.1 Revision History', matchPrefix: '| 1.0 | 2 November 2026 |',
    line: '| 2.0 | 7 December 2026 | Jordan Pike, Senior Business Analyst | Kickoff decisions applied: polling interval, reject threshold, crosswalk exception owner, retroactive window and parallel run changed; holiday, test file and duplicate file requirements added; dashboard and duplicate reconciliation interface requirement removed. |',
    summary: 'Revision history row for version 2.0.',
  },
  { kind: 'changed', reqId: 'BR-002', section: '7.1 File Receipt and Scheduling', from: 'every 30 minutes', to: 'every 15 minutes', summary: 'Polling interval shortened from 30 to 15 minutes (NVCA request recorded in the tracker).' },
  { kind: 'changed', reqId: 'BR-010', section: '7.2 File and Record Validation', from: 'more than 2% of its', to: 'more than 5% of its', summary: 'Whole-file reject threshold raised from more than 2% to more than 5% of member records.' },
  { kind: 'changed', reqId: 'BR-017', section: '7.3 Identity and Crosswalk', from: 'shall be reviewed and resolved before', to: 'shall be reviewed and resolved by NVCA Identity Management before', summary: 'Owner added (kickoff decision 2): NVCA Identity Management.' },
  { kind: 'changed', reqId: 'BR-022', section: '7.5 Retroactive Eligibility', from: 'up to 12 months before', to: 'up to 180 days before', summary: 'Retroactive window cut from 12 months to 180 days, removing the conflict with BR-025.' },
  { kind: 'changed', reqId: 'BR-039', section: '7.11 Parallel Run and Cutover', from: 'for 30 calendar days before', to: 'for 60 calendar days, covering two monthly full audit files, before', summary: 'Parallel run extended from 30 to 60 days (kickoff decision 3).' },
  { kind: 'added', reqId: 'BR-041', section: '7.1 File Receipt and Scheduling', afterReqId: 'BR-006', priority: 'Must', text: 'The system shall register and acknowledge a file that arrives on a federal holiday observed by NVCA, load it to DENTRAC with the next business day\'s files, and not raise the missing-file alert on a federal holiday.', summary: 'Holiday rule (kickoff decision 1; tracker candidate BR-041).' },
  { kind: 'added', reqId: 'BR-042', section: '7.2 File and Record Validation', afterReqId: 'BR-009', priority: 'Must', text: 'The system shall never load to production DENTRAC a file whose header environment indicator is T (test).', summary: 'Test file rule (tracker candidate BR-042; already in FRD FR-009).' },
  { kind: 'added', reqId: 'BR-043', section: '7.2 File and Record Validation', afterReqId: 'BR-008', priority: 'Must', text: 'The system shall reject a file whose content is identical to a file already accepted in the previous 30 days.', summary: 'Duplicate file detection by content (new; FRD FR-005 only checks date and sequence).' },
  { kind: 'removed', reqId: 'BR-038', section: '7.10 Reconciliation and Reporting', summary: 'Vague "user-friendly dashboard" requirement removed (FRD FR-044 now traces to nothing).' },
  { kind: 'removed', reqId: 'IR-003', section: '10. Interface Requirements', summary: 'Duplicate of BR-036 removed.' },
];

const STOP_WORDS = new Set(['the', 'a', 'an', 'of', 'to', 'and', 'or', 'in', 'on', 'for', 'be', 'is', 'are', 'by', 'with', 'at', 'as', 'that', 'this', 'it']);
function tokenSimilarity(a: string, b: string): number {
  const tok = (t: string) => new Set(t.toLowerCase().replace(/[^a-z0-9]+/g, ' ').split(' ').filter((x) => x && !STOP_WORDS.has(x)));
  const ta = tok(a); const tb = tok(b);
  let inter = 0; for (const t of ta) if (tb.has(t)) inter++;
  return inter / (ta.size + tb.size - inter);
}

const ID_ROW = /^\|\s*([A-Z]{2,4}-\d{3})\s*\|/;

function findReqLine(lines: string[], reqId: string): number {
  const idx = lines.flatMap((l, i) => (ID_ROW.exec(l)?.[1] === reqId ? [i] : []));
  if (idx.length !== 1) throw new Error(`Requirement ${reqId} found ${idx.length} times in the source.`);
  return idx[0];
}

function applyPatches(md: string, patches: Patch[]): string {
  const lines = md.split('\n');
  for (const p of patches) {
    if (p.kind === 'document-control' && p.op === 'replace-line') {
      const hits = lines.flatMap((l, i) => (l === p.match ? [i] : []));
      if (hits.length !== 1) throw new Error(`Patch line "${p.match}" matched ${hits.length} times.`);
      lines[hits[0]] = p.line;
    } else if (p.kind === 'document-control' && p.op === 'insert-after-line') {
      const hits = lines.flatMap((l, i) => (l.startsWith(p.matchPrefix) ? [i] : []));
      if (hits.length !== 1) throw new Error(`Patch prefix "${p.matchPrefix}" matched ${hits.length} times.`);
      lines.splice(hits[0] + 1, 0, p.line);
    } else if (p.kind === 'changed') {
      const i = findReqLine(lines, p.reqId);
      if (lines[i].split(p.from).length !== 2) throw new Error(`Patch for ${p.reqId}: "${p.from}" must occur exactly once in its row.`);
      lines[i] = lines[i].replace(p.from, p.to);
    } else if (p.kind === 'added') {
      if (lines.some((l) => ID_ROW.exec(l)?.[1] === p.reqId)) throw new Error(`${p.reqId} already exists.`);
      const i = findReqLine(lines, p.afterReqId);
      lines.splice(i + 1, 0, `| ${p.reqId} | ${p.text} | ${p.priority} |`);
    } else if (p.kind === 'removed') {
      lines.splice(findReqLine(lines, p.reqId), 1);
    }
  }
  return lines.join('\n');
}

/** Every id defined in the first column of a Markdown table row, with its text (second column). */
function definedIds(md: string): Map<string, string> {
  const out = new Map<string, string>();
  for (const line of md.split('\n')) {
    const m = ID_ROW.exec(line);
    if (m) {
      if (out.has(m[1])) throw new Error(`${m[1]} is defined twice.`);
      out.set(m[1], splitRow(line)[1]);
    }
  }
  return out;
}

function changesSection(v1: string, v2: string): string {
  const changed = V2_PATCHES.filter((p) => p.kind === 'changed') as Extract<Patch, { kind: 'changed' }>[];
  const added = V2_PATCHES.filter((p) => p.kind === 'added') as Extract<Patch, { kind: 'added' }>[];
  const removed = V2_PATCHES.filter((p) => p.kind === 'removed') as Extract<Patch, { kind: 'removed' }>[];
  const dc = V2_PATCHES.filter((p) => p.kind === 'document-control') as Extract<Patch, { kind: 'document-control' }>[];
  const r1 = definedIds(v1); const r2 = definedIds(v2);
  const out: string[] = [];
  out.push(`Generated by \`build-test-docs.ts\` from the same patch list that builds the version 2.0 document, and checked by re-parsing both documents. ${changed.length} requirements reworded, ${added.length} added, ${removed.length} removed, ${dc.length} document-control edits. Requirement count: ${r1.size} in version 1.0, ${r2.size} in version 2.0. Every other paragraph, heading and table cell is unchanged; no requirement was renumbered.`);
  out.push('');
  out.push('### Reworded (5)');
  out.push('');
  out.push('| Req ID | Section | Version 1.0 | Version 2.0 | What changed | Token similarity |');
  out.push('|---|---|---|---|---|---|');
  for (const p of changed) out.push(`| ${p.reqId} | ${p.section} | ${r1.get(p.reqId)} | ${r2.get(p.reqId)} | ${p.summary} | ${tokenSimilarity(r1.get(p.reqId)!, r2.get(p.reqId)!).toFixed(2)} |`);
  out.push('');
  out.push('### Added (3)');
  out.push('');
  out.push('| Req ID | Section | Placed after | Priority | Text | Why |');
  out.push('|---|---|---|---|---|---|');
  for (const p of added) out.push(`| ${p.reqId} | ${p.section} | ${p.afterReqId} | ${p.priority} | ${p.text} | ${p.summary} |`);
  out.push('');
  out.push('### Removed (2)');
  out.push('');
  out.push('| Req ID | Section | Version 1.0 text | Why |');
  out.push('|---|---|---|---|');
  for (const p of removed) out.push(`| ${p.reqId} | ${p.section} | ${r1.get(p.reqId)} | ${p.summary} |`);
  out.push('');
  out.push('### Document-control edits (not requirement changes)');
  out.push('');
  for (const p of dc) out.push(`- ${p.where}: ${p.op === 'replace-line' ? `"${p.match.replace('!meta ', '')}" became "${p.line.replace('!meta ', '')}"` : 'new row for version 2.0'}. ${p.summary}`);
  return out.join('\n');
}

// =====================================================================================
// Spreadsheets: each "# Sheet" heading in a source becomes a worksheet holding the table under it
// =====================================================================================

interface SheetSpec { name: string; table: TableBlock }

function sheetsOf(md: string): SheetSpec[] {
  const out: SheetSpec[] = [];
  let name = '';
  for (const b of parseMarkdown(md)) {
    if (b.t === 'h' && b.level === 1) name = b.text;
    else if (b.t === 'table') {
      if (!name) throw new Error('Table before the first sheet heading');
      out.push({ name, table: b });
      name = '';
    }
  }
  return out;
}

/** For fixed-width sheets: insert Start and End after Field, and check the record is contiguous and the right length. */
function withPositions(t: TableBlock, recordLength: number, label: string): TableBlock {
  const li = t.header.indexOf('Length');
  let pos = 1;
  const rows = t.rows.map((r) => {
    const len = Number(r[li]);
    if (!Number.isInteger(len) || len <= 0) throw new Error(`${label}: bad length in ${r.join(' | ')}`);
    const row = [r[0], String(pos), String(pos + len - 1), ...r.slice(1)];
    pos += len;
    return row;
  });
  if (pos - 1 !== recordLength) throw new Error(`${label}: fields add up to ${pos - 1} bytes, expected ${recordLength}`);
  return { t: 'table', header: [t.header[0], 'Start', 'End', ...t.header.slice(1)], rows };
}

function numericCell(header: string, v: string): string | number {
  return /^(Start|End|Length|Seq|Max Length)$/.test(header) && /^\d+$/.test(v) ? Number(v) : v;
}

async function markdownToXlsx(md: string, opts: { title: string; fixedWidth?: { sheets: string[]; recordLength: number } }): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  wb.creator = `${ORG} (synthetic test data)`;
  wb.lastModifiedBy = wb.creator;
  wb.created = FIXED_DATE;
  wb.modified = FIXED_DATE;
  wb.title = opts.title;
  for (const s of sheetsOf(md)) {
    const table = opts.fixedWidth?.sheets.includes(s.name) ? withPositions(s.table, opts.fixedWidth.recordLength, s.name) : s.table;
    const ws = wb.addWorksheet(s.name);
    ws.addRow(table.header);
    for (const r of table.rows) ws.addRow(r.map((v, i) => numericCell(table.header[i], plain(v))));
    const widths = table.header.map((h, c) => Math.min(70, Math.max(8, h.length + 2, ...table.rows.map((r) => plain(r[c]).length + 2))));
    const head = ws.getRow(1);
    head.font = { bold: true, color: { argb: 'FFFFFFFF' } };
    head.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF2F5D46' } };
    head.alignment = { vertical: 'middle', wrapText: true };
    widths.forEach((w, i) => { ws.getColumn(i + 1).width = w; });
    ws.views = [{ state: 'frozen', ySplit: 1 }];
    ws.eachRow((r, n) => { if (n > 1) r.alignment = { vertical: 'top', wrapText: true }; });
    if (s.name !== 'Cover' && s.name !== 'File Structure') ws.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: widths.length } };
  }
  return normalizeZip(Buffer.from(await wb.xlsx.writeBuffer()));
}

// =====================================================================================
// PDF (pdfkit, standard fonts). The app's exporter is not used because it stamps "Generated with Delivery Forge"
// on a fixed title page; a source BRD needs its own title page carrying the synthetic notice.
// =====================================================================================

function winAnsi(s: string): string {
  return s.replace(/[‘’]/g, "'").replace(/[“”]/g, '"').replace(/[–—]/g, '-');
}

async function markdownToPdf(md: string, meta: { title: string; subject: string; headerText: string; author: string }): Promise<Buffer> {
  const M = { top: 72, bottom: 72, left: 64, right: 64 };
  const doc = new PDFDocument({
    size: 'LETTER', margins: M, bufferPages: true,
    info: { Title: meta.title, Author: meta.author, Subject: meta.subject, Creator: 'Word processor export', Producer: 'PDF export', CreationDate: FIXED_DATE, ModDate: FIXED_DATE },
  });
  const chunks: Buffer[] = [];
  doc.on('data', (c: Buffer) => chunks.push(c));
  const done = new Promise<Buffer>((resolve, reject) => { doc.on('end', () => resolve(Buffer.concat(chunks))); doc.on('error', reject); });
  const width = doc.page.width - M.left - M.right;
  const para = (text: string, opts: { font?: string; size?: number; indent?: number; gap?: number; color?: string } = {}) => {
    doc.font(opts.font ?? 'Helvetica').fontSize(opts.size ?? 10).fillColor(opts.color ?? 'black');
    const w = width - (opts.indent ?? 0);
    const h = doc.heightOfString(winAnsi(text), { width: w });
    if (doc.y + h > doc.page.height - M.bottom) doc.addPage();
    doc.text(winAnsi(text), M.left + (opts.indent ?? 0), doc.y, { width: w });
    doc.moveDown(opts.gap ?? 0.6);
  };
  for (const b of parseMarkdown(md)) {
    switch (b.t) {
      case 'title':
        doc.font('Helvetica-Bold').fontSize(26).fillColor('#1E3B2C').text(winAnsi(b.text), M.left, 200, { width, align: 'center' });
        doc.moveDown(0.6);
        break;
      case 'subtitle':
        doc.font('Helvetica').fontSize(17).fillColor('#2F5D46').text(winAnsi(b.text), { width, align: 'center' });
        doc.moveDown(1.6);
        break;
      case 'meta':
        if (b.text === SYNTHETIC_LINE) doc.moveDown(2);
        doc.font(b.text === SYNTHETIC_LINE ? 'Helvetica-Oblique' : 'Helvetica').fontSize(12).fillColor(b.text === SYNTHETIC_LINE ? '#A33B20' : 'black').text(winAnsi(b.text), { width, align: 'center' });
        doc.moveDown(0.3);
        break;
      case 'pagebreak':
        doc.addPage();
        break;
      case 'h': {
        const size = b.level === 1 ? 15 : b.level === 2 ? 12.5 : 11;
        if (doc.y + 60 > doc.page.height - M.bottom) doc.addPage();
        doc.moveDown(b.level === 1 ? 0.8 : 0.4);
        para(b.text, { font: 'Helvetica-Bold', size, color: '#1E3B2C', gap: 0.4 });
        break;
      }
      case 'p':
        para(plain(b.text));
        break;
      case 'list':
        b.items.forEach((item, k) => para(`${b.ordered ? `${k + 1}.` : '-'} ${plain(item)}`, { indent: 14, gap: 0.3 }));
        doc.moveDown(0.3);
        break;
      case 'table': {
        const isReq = /^(Req ID|FR ID)$/.test(b.header[0]);
        for (const r of b.rows) {
          if (isReq) para(`${r[0]} (${r[2]}) ${plain(r[1])}`, { gap: 0.5 });
          else para(b.header.map((h, c) => (r[c] ? `${h}: ${plain(r[c])}` : '')).filter(Boolean).join('; '), { size: 9.5, gap: 0.4 });
        }
        doc.moveDown(0.3);
        break;
      }
    }
  }
  const range = doc.bufferedPageRange();
  for (let i = range.start + 1; i < range.start + range.count; i++) {
    doc.switchToPage(i);
    const saved = doc.page.margins;
    doc.page.margins = { top: 0, bottom: 0, left: 0, right: 0 };
    doc.font('Helvetica').fontSize(8).fillColor('#7F7F7F');
    doc.text(winAnsi(meta.headerText), M.left, 36, { width, align: 'right', lineBreak: false });
    doc.text(`${ORG}. Synthetic test data. Page ${i + 1} of ${range.count}`, M.left, doc.page.height - 44, { width, align: 'center', lineBreak: false });
    doc.page.margins = saved;
  }
  doc.end();
  return done;
}

// =====================================================================================
// draw.io current-state flow for pack 3
// =====================================================================================

const xmlEscape = (s: string): string => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

function providerFlowDrawio(): string {
  const lanes = ['Dental Practice', 'Cedar Ridge Network Management', 'ProvMaster', 'NVCA Directory Team'];
  const fills = ['#DAE8FC', '#D5E8D4', '#F5F5F5', '#FFF2CC'];
  type Step = { id: string; lane: number; col: number; label: string; shape?: 'start' | 'decision' | 'end'; next?: { to: string; label?: string; loop?: boolean }[] };
  const steps: Step[] = [
    { id: 'S1', lane: 0, col: 0, label: 'Practice reports a change (new dentist, move, closure, hours) by fax or portal form', shape: 'start', next: [{ to: 'S2' }] },
    { id: 'S2', lane: 1, col: 1, label: 'Provider Relations keys the change in ProvMaster', next: [{ to: 'S3' }] },
    { id: 'S3', lane: 1, col: 2, label: 'Credentialing approves new providers (committee meets twice a month)', next: [{ to: 'S4' }] },
    { id: 'S4', lane: 2, col: 3, label: 'Approved provider, location and specialty data held in ProvMaster', next: [{ to: 'S5' }] },
    { id: 'S5', lane: 2, col: 4, label: 'Roster query run on the first business day of the month', next: [{ to: 'S6' }] },
    { id: 'S6', lane: 1, col: 5, label: 'Analyst cleans roster in a spreadsheet and removes uncredentialed providers', next: [{ to: 'S7' }] },
    { id: 'S7', lane: 1, col: 6, label: 'Roster sent to NVCA by encrypted e-mail by the fifth business day', next: [{ to: 'S8' }] },
    { id: 'S8', lane: 3, col: 7, label: 'NVCA staff load the roster into PDS by hand', next: [{ to: 'S9' }] },
    { id: 'S9', lane: 3, col: 8, label: 'Rows loaded?', shape: 'decision', next: [{ to: 'S10', label: 'Yes' }, { to: 'S11', label: 'No' }] },
    { id: 'S10', lane: 3, col: 9, label: 'Dentist Finder shows the updated listing', shape: 'end' },
    { id: 'S11', lane: 3, col: 9, label: 'Rejected rows e-mailed back to Network Management', next: [{ to: 'S2', label: 'Correct and wait for next month', loop: true }] },
  ];
  const laneH = 170; const laneW = 1760; const colW = 165;
  const cells: string[] = ['<mxCell id="0" />', '<mxCell id="1" parent="0" />'];
  cells.push(`<mxCell id="title" value="Current-state VCDP provider directory update (monthly roster, synthetic)" style="text;html=1;fontSize=16;fontStyle=1;align=left;verticalAlign=middle;" vertex="1" parent="1"><mxGeometry x="0" y="0" width="${laneW}" height="30" as="geometry" /></mxCell>`);
  cells.push(`<mxCell id="notice" value="${xmlEscape(SYNTHETIC_LINE)}" style="text;html=1;fontSize=11;fontStyle=2;align=left;verticalAlign=middle;fontColor=#A33B20;" vertex="1" parent="1"><mxGeometry x="0" y="${40 + lanes.length * laneH + 10}" width="600" height="24" as="geometry" /></mxCell>`);
  lanes.forEach((lane, i) => {
    cells.push(`<mxCell id="lane-${i + 1}" value="${xmlEscape(lane)}" style="swimlane;horizontal=0;startSize=34;fillColor=${fills[i]};html=1;fontStyle=1;" vertex="1" parent="1"><mxGeometry x="0" y="${40 + i * laneH}" width="${laneW}" height="${laneH}" as="geometry" /></mxCell>`);
  });
  // S10 and S11 share the last column, one above the other
  const geometry = (s: Step): { y: number; w: number; h: number } => {
    if (s.id === 'S10') return { y: 10, w: 140, h: 66 };
    if (s.id === 'S11') return { y: 94, w: 140, h: 66 };
    return s.shape === 'decision' ? { y: 40, w: 110, h: 90 } : { y: 48, w: 140, h: 74 };
  };
  for (const s of steps) {
    const g = geometry(s);
    let style = 'rounded=1;whiteSpace=wrap;html=1;fillColor=#FFFFFF;';
    if (s.shape === 'decision') style = 'rhombus;whiteSpace=wrap;html=1;fillColor=#FFFFFF;strokeColor=#BF9000;';
    if (s.shape === 'start' || s.shape === 'end') style = 'rounded=1;arcSize=50;whiteSpace=wrap;html=1;fillColor=#FFFFFF;strokeColor=#2F5D46;strokeWidth=2;';
    cells.push(`<mxCell id="${s.id}" value="${xmlEscape(s.label)}" style="${style}" vertex="1" parent="lane-${s.lane + 1}"><mxGeometry x="${50 + s.col * colW}" y="${g.y}" width="${g.w}" height="${g.h}" as="geometry" /></mxCell>`);
  }
  let e = 0;
  for (const s of steps) {
    for (const n of s.next ?? []) {
      const style = n.loop ? 'edgeStyle=orthogonalEdgeStyle;rounded=0;html=1;endArrow=block;strokeColor=#C00000;dashed=1;' : 'edgeStyle=orthogonalEdgeStyle;rounded=0;html=1;endArrow=block;';
      cells.push(`<mxCell id="e${++e}" value="${xmlEscape(n.label ?? '')}" style="${style}" edge="1" parent="1" source="${s.id}" target="${n.to}"><mxGeometry relative="1" as="geometry" /></mxCell>`);
    }
  }
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    `<mxfile host="Electron" modified="${FIXED_DATE.toISOString()}" agent="build-test-docs.ts" version="24.7.17" type="device">`,
    '  <diagram id="vcdp-provider-directory-current-state" name="Current State">',
    `    <mxGraphModel dx="1600" dy="900" grid="1" gridSize="10" guides="1" tooltips="1" connect="1" arrows="1" fold="1" page="1" pageScale="1" pageWidth="${laneW + 40}" pageHeight="${40 + lanes.length * laneH + 60}" math="0" shadow="0">`,
    '      <root>',
    ...cells.map((c) => `        ${c}`),
    '      </root>',
    '    </mxGraphModel>',
    '  </diagram>',
    '</mxfile>',
    '',
  ].join('\n');
}

// =====================================================================================
// The packs
// =====================================================================================

interface OutFile {
  pack: string;
  name: string;
  docType: SourceDocType;
  /** Ids the parsed file must contain: every id defined in the first column of the source's tables. */
  expectedIds: string[];
  build: () => Promise<Buffer | string>;
}

const ID_ANY = /\b(?:BR|NFR|DR|IR|FR|PDR|PNF)-\d{3}\b/g;

function idsOf(md: string): string[] { return [...definedIds(md).keys()]; }

function files(): OutFile[] {
  const brd1 = readSrc(P1, 'brd-v1.md');
  const brd2 = applyPatches(brd1, V2_PATCHES);
  const p1Meta = (title: string, header: string) => ({ title, subject: 'VCDP Eligibility Feed Modernization (synthetic)', headerText: header, author: 'Jordan Pike, Senior Business Analyst' });
  const frd1 = readSrc(P1, 'frd-v1.md');
  const spec1 = readSrc(P1, 'techspec-vees.md');
  const legacy1 = readSrc(P1, 'layout-legacy.md');
  const next1 = readSrc(P1, 'layout-nextgen.md');
  const tracker1 = readSrc(P1, 'requirements-tracker.md');
  const brd2src = readSrc(P2, 'brd.md');
  const frd2 = readSrc(P2, 'frd.md');
  const p2Meta = (title: string, header: string) => ({ title, subject: 'VCDP Claims Encounter Outbound Feed (synthetic)', headerText: header, author: 'Amara Lindgren, Business Analyst' });
  const brd3 = readSrc(P3, 'brd.md');
  return [
    { pack: P1, name: 'BRD-eligibility-feed-modernization-v1.docx', docType: 'brd', expectedIds: idsOf(brd1), build: () => markdownToDocx(brd1, p1Meta('BRD, VCDP Eligibility Feed Modernization, version 1.0', 'VCDP Eligibility Feed Modernization | BRD v1.0')) },
    { pack: P1, name: 'BRD-eligibility-feed-modernization-v2.docx', docType: 'brd', expectedIds: idsOf(brd2), build: () => markdownToDocx(brd2, p1Meta('BRD, VCDP Eligibility Feed Modernization, version 2.0', 'VCDP Eligibility Feed Modernization | BRD v2.0')) },
    { pack: P1, name: 'FRD-eligibility-feed-v1.docx', docType: 'frd', expectedIds: idsOf(frd1), build: () => markdownToDocx(frd1, { ...p1Meta('FRD, VCDP Eligibility Feed, version 1.0', 'VCDP Eligibility Feed | FRD v1.0'), author: 'Keiko Danvers, Integration Architect' }) },
    { pack: P1, name: 'current-gen-tech-spec-VEES-extract.docx', docType: 'spec-template', expectedIds: idsOf(spec1), build: () => markdownToDocx(spec1, { title: 'Technical Specification, VEES Eligibility Extract to DENTRAC, version 3.2', subject: 'DENTRAC eligibility jobs (synthetic)', headerText: 'VEES Eligibility Extract to DENTRAC | Technical Specification v3.2', author: 'Nadia Feliciano, Systems Analyst' }) },
    { pack: P1, name: 'layout-legacy-VEES-fixed-width.xlsx', docType: 'file-layout', expectedIds: [], build: () => markdownToXlsx(legacy1, { title: 'VEES Fixed-Width Eligibility Extract Layout', fixedWidth: { sheets: ['Header', 'Detail', 'Trailer'], recordLength: 300 } }) },
    { pack: P1, name: 'layout-nextgen-enrollment-feed.xlsx', docType: 'file-layout', expectedIds: [], build: () => markdownToXlsx(next1, { title: 'VCDP Enrollment Feed Layout, next generation' }) },
    { pack: P1, name: 'requirements-tracker.xlsx', docType: 'requirements-sheet', expectedIds: idsOf(tracker1), build: () => markdownToXlsx(tracker1, { title: 'VCDP Eligibility Feed Modernization, Requirements Tracker' }) },
    { pack: P1, name: 'kickoff-notes.md', docType: 'meeting-notes', expectedIds: [], build: async () => readSrc(P1, 'kickoff-notes.md') },
    { pack: P2, name: 'BRD-claims-encounter-outbound-feed.docx', docType: 'brd', expectedIds: idsOf(brd2src), build: () => markdownToDocx(brd2src, p2Meta('BRD, VCDP Claims Encounter Outbound Feed, version 1.0', 'VCDP Claims Encounter Outbound Feed | BRD v1.0')) },
    { pack: P2, name: 'FRD-claims-encounter-outbound-feed.docx', docType: 'frd', expectedIds: idsOf(frd2), build: () => markdownToDocx(frd2, p2Meta('FRD, VCDP Claims Encounter Outbound Feed, version 0.9', 'VCDP Claims Encounter Outbound Feed | FRD v0.9 draft')) },
    { pack: P2, name: 'layout-legacy-weekly-paid-claims.xlsx', docType: 'file-layout', expectedIds: [], build: () => markdownToXlsx(readSrc(P2, 'layout-legacy.md'), { title: 'DENTRAC Weekly Paid Claims Extract Layout', fixedWidth: { sheets: ['Header', 'Detail'], recordLength: 250 } }) },
    { pack: P2, name: 'layout-nextgen-daily-encounter.xlsx', docType: 'file-layout', expectedIds: [], build: () => markdownToXlsx(readSrc(P2, 'layout-nextgen.md'), { title: 'VCDP Daily Encounter Feed Layout' }) },
    { pack: P2, name: 'current-gen-spec-weekly-claims-extract.md', docType: 'spec-template', expectedIds: [], build: async () => readSrc(P2, 'current-gen-spec.md') },
    { pack: P3, name: 'BRD-provider-directory-feed.pdf', docType: 'brd', expectedIds: idsOf(brd3), build: () => markdownToPdf(brd3, { title: 'BRD, VCDP Provider Directory Feed, version 1.0', subject: 'VCDP Provider Directory Feed (synthetic)', headerText: 'Cedar Ridge Network Management, VCDP Provider Directory Feed BRD, version 1.0', author: 'Tobias Wren, Business Analyst' }) },
    { pack: P3, name: 'FRD-provider-directory-feed.md', docType: 'frd', expectedIds: idsOf(readSrc(P3, 'frd.md')), build: async () => readSrc(P3, 'frd.md') },
    { pack: P3, name: 'layout-provider-directory-feed.xlsx', docType: 'file-layout', expectedIds: [], build: () => markdownToXlsx(readSrc(P3, 'layout.md'), { title: 'VCDP Provider Directory Feed Layout' }) },
    { pack: P3, name: 'flow-current-state.drawio', docType: 'current-state-flow', expectedIds: [], build: async () => providerFlowDrawio() },
  ];
}

// README and ANSWER-KEY per pack: copied from src, with {{V2_CHANGES}} filled in for pack 1.
function packDocs(): { pack: string; name: string; text: string }[] {
  const brd1 = readSrc(P1, 'brd-v1.md');
  const brd2 = applyPatches(brd1, V2_PATCHES);
  const out: { pack: string; name: string; text: string }[] = [];
  for (const pack of [P1, P2, P3]) {
    out.push({ pack, name: 'README.md', text: readSrc(pack, 'README.md') });
    let key = readSrc(pack, 'ANSWER-KEY.md');
    if (pack === P1) key = key.replace('{{V2_CHANGES}}', changesSection(brd1, brd2));
    if (key.includes('{{')) throw new Error(`Unfilled placeholder in ${pack}/ANSWER-KEY.md`);
    out.push({ pack, name: 'ANSWER-KEY.md', text: key });
  }
  return out;
}

// Checks that tie the answer keys to the sources, so the keys cannot drift from the documents.
function checkAnswerKeys(): void {
  const brd1 = readSrc(P1, 'brd-v1.md');
  const brd2 = applyPatches(brd1, V2_PATCHES);
  const counts: [string, string, number][] = [
    [P1, 'BRD v1.0', definedIds(brd1).size],
    [P1, 'BRD v2.0', definedIds(brd2).size],
    [P1, 'FRD', definedIds(readSrc(P1, 'frd-v1.md')).size],
    [P1, 'tracker', definedIds(readSrc(P1, 'requirements-tracker.md')).size],
    [P2, 'BRD', definedIds(readSrc(P2, 'brd.md')).size],
    [P2, 'FRD', definedIds(readSrc(P2, 'frd.md')).size],
    [P3, 'BRD', definedIds(readSrc(P3, 'brd.md')).size],
    [P3, 'FRD', definedIds(readSrc(P3, 'frd.md')).size],
  ];
  for (const [pack, label, n] of counts) {
    const key = readSrc(pack, 'ANSWER-KEY.md');
    if (!key.includes(`<!-- count ${label}: ${n} -->`)) throw new Error(`${pack}/ANSWER-KEY.md does not record "${label}" = ${n} (add <!-- count ${label}: ${n} --> next to the stated count)`);
  }
  for (const pack of [P1, P2, P3]) {
    const known = new Set<string>();
    for (const f of fs.readdirSync(path.join(SRC, pack)).filter((x) => x.endsWith('.md') && x !== 'ANSWER-KEY.md' && x !== 'README.md')) for (const id of definedIds(readSrc(pack, f)).keys()) known.add(id);
    if (pack === P1) for (const id of definedIds(brd2).keys()) known.add(id);
    const key = readSrc(pack, 'ANSWER-KEY.md');
    const dangling = new Set((/<!-- dangling: ([^>]*) -->/.exec(key)?.[1] ?? '').split(',').map((s) => s.trim()).filter(Boolean));
    for (const id of key.match(ID_ANY) ?? []) if (!known.has(id) && !dangling.has(id)) throw new Error(`${pack}/ANSWER-KEY.md mentions ${id}, which no source defines`);
  }
  // every FR trace resolves to a BRD id unless it is a listed dangling trace
  const traceCheck = (pack: string, frd: string, defined: Set<string>) => {
    const dangling = new Set((/<!-- dangling: ([^>]*) -->/.exec(readSrc(pack, 'ANSWER-KEY.md'))?.[1] ?? '').split(',').map((s) => s.trim()).filter(Boolean));
    for (const line of frd.split('\n')) {
      if (!ID_ROW.test(line)) continue;
      const cells = splitRow(line);
      for (const id of cells[cells.length - 1].match(ID_ANY) ?? []) if (!defined.has(id) && !dangling.has(id)) throw new Error(`${pack}: ${cells[0]} traces to ${id}, which the BRD does not define and the answer key does not list`);
    }
  };
  traceCheck(P1, readSrc(P1, 'frd-v1.md'), new Set(definedIds(brd1).keys()));
  traceCheck(P2, readSrc(P2, 'frd.md'), new Set(definedIds(readSrc(P2, 'brd.md')).keys()));
  traceCheck(P3, readSrc(P3, 'frd.md'), new Set(definedIds(readSrc(P3, 'brd.md')).keys()));
  // the answer key's list of business requirements that no functional requirement traces to must be exact
  for (const [pack, brdName, frdName] of [[P1, 'brd-v1.md', 'frd-v1.md'], [P2, 'brd.md', 'frd.md'], [P3, 'brd.md', 'frd.md']]) {
    const traced = new Set<string>();
    for (const line of readSrc(pack, frdName).split('\n')) if (ID_ROW.test(line)) { const c = splitRow(line); for (const id of c[c.length - 1].match(ID_ANY) ?? []) traced.add(id); }
    const untraced = [...definedIds(readSrc(pack, brdName)).keys()].filter((id) => !traced.has(id)).join(', ');
    const stated = /<!-- untraced: ([^>]*) -->/.exec(readSrc(pack, 'ANSWER-KEY.md'))?.[1].trim();
    if (stated !== untraced) throw new Error(`${pack}/ANSWER-KEY.md untraced list should be: ${untraced}`);
  }
  // rewordings must stay similar enough for sentence-level change detection to pair them
  const r1 = definedIds(brd1); const r2 = definedIds(brd2);
  for (const p of V2_PATCHES) if (p.kind === 'changed' && tokenSimilarity(r1.get(p.reqId)!, r2.get(p.reqId)!) < 0.6) throw new Error(`${p.reqId} rewording similarity below 0.6`);
}

// =====================================================================================
// Build and verify
// =====================================================================================

async function build(): Promise<void> {
  checkAnswerKeys();
  for (const f of files()) {
    const dir = path.join(HERE, f.pack);
    fs.mkdirSync(dir, { recursive: true });
    const content = await f.build();
    fs.writeFileSync(path.join(dir, f.name), content);
  }
  for (const d of packDocs()) fs.writeFileSync(path.join(HERE, d.pack, d.name), d.text);
}

interface VerifyRow { file: string; bytes: number; sha: string; docType: string; detected: string; blocks: number; sentences: number; tableRows: number; headings: number; expected: number; missing: string[]; extraRefs: string[]; notice: boolean; warnings: string[] }

async function verify(): Promise<boolean> {
  const rows: VerifyRow[] = [];
  let ok = true;
  const all = [...files().map((f) => ({ pack: f.pack, name: f.name, docType: f.docType as string, expectedIds: f.expectedIds })), ...packDocs().map((d) => ({ pack: d.pack, name: d.name, docType: 'other', expectedIds: [] as string[] }))];
  for (const f of all) {
    const full = path.join(HERE, f.pack, f.name);
    const buf = fs.readFileSync(full);
    const parsed = await parseFile(buf, f.name);
    const seg = segment(parsed, { docId: f.name, docVersionId: 'v1' });
    const text = seg.sentences.map((s) => s.text).join('\n');
    const found = new Set(text.match(ID_ANY) ?? []);
    const expected = new Set(f.expectedIds);
    // a defined id survives only if some sentence leads with it (its own row or paragraph), not merely mentions it
    const leading = new Set(seg.sentences.map((s) => s.text.match(new RegExp(ID_ANY.source))?.[0]).filter((x): x is string => !!x));
    const missing = f.expectedIds.filter((id) => !leading.has(id));
    const extraRefs = [...found].filter((id) => !expected.has(id)).sort();
    // the notice is two sentences, so the segmenter splits it; compare on space-joined text
    const notice = seg.sentences.map((s) => s.text).join(' ').includes(SYNTHETIC_LINE);
    const leak = /Harborview|PlanCore|Meridian Enrollment|Tidewater/.test(text);
    const detected = detectDocType(parsed, f.name);
    const row: VerifyRow = {
      file: `${f.pack}/${f.name}`, bytes: buf.length, sha: crypto.createHash('sha256').update(buf).digest('hex').slice(0, 12), docType: f.docType,
      detected: `${detected.docType} ${detected.confidence.toFixed(2)}`, blocks: parsed.blocks.length, sentences: seg.sentences.length,
      tableRows: seg.sentences.filter((s) => s.kind === 'table-row').length, headings: seg.outline.length, expected: expected.size, missing, extraRefs, notice,
      warnings: parsed.warnings.filter((w) => !/sheets:/.test(w)),
    };
    if (missing.length || !notice || leak || seg.sentences.length === 0) ok = false;
    if (leak) row.warnings.push('Text from the shipped sample leaked into this file.');
    rows.push(row);
  }
  console.log('file | bytes | sha256 | intended | detected | blocks | sentences | table rows | headings | ids found/expected | notice');
  for (const r of rows) {
    console.log(`${r.file} | ${r.bytes} | ${r.sha} | ${r.docType} | ${r.detected} | ${r.blocks} | ${r.sentences} | ${r.tableRows} | ${r.headings} | ${r.expected - r.missing.length}/${r.expected}${r.missing.length ? ` MISSING ${r.missing.join(',')}` : ''} | ${r.notice ? 'yes' : 'NO'}`);
    if (r.extraRefs.length && !/(README|ANSWER-KEY)\.md$/.test(r.file)) console.log(`    other ids referenced: ${r.extraRefs.join(', ')}`);
    if (r.warnings.length) console.log(`    warnings: ${r.warnings.join(' ')}`);
  }
  // BRD v1 against v2, as parsed: the only differing sentences must be the patched rows and the document-control lines
  const sentencesOf = async (name: string) => {
    const parsed = await parseFile(fs.readFileSync(path.join(HERE, P1, name)), name);
    return segment(parsed, { docId: name, docVersionId: 'v' }).sentences.map((s) => s.text);
  };
  const s1 = await sentencesOf('BRD-eligibility-feed-modernization-v1.docx');
  const s2 = await sentencesOf('BRD-eligibility-feed-modernization-v2.docx');
  const only1 = s1.filter((x) => !new Set(s2).has(x));
  const only2 = s2.filter((x) => !new Set(s1).has(x));
  const idsIn = (xs: string[]) => new Set(xs.flatMap((x) => x.match(ID_ANY) ?? []));
  const want1 = new Set(V2_PATCHES.flatMap((p) => (p.kind === 'changed' || p.kind === 'removed' ? [p.reqId] : [])));
  const want2 = new Set(V2_PATCHES.flatMap((p) => (p.kind === 'changed' || p.kind === 'added' ? [p.reqId] : [])));
  const dc = V2_PATCHES.filter((p) => p.kind === 'document-control');
  const sameSet = (a: Set<string>, b: Set<string>) => a.size === b.size && [...a].every((x) => b.has(x));
  const diffOk = sameSet(idsIn(only1), want1) && sameSet(idsIn(only2), want2)
    && only1.length === want1.size + dc.filter((p) => p.op === 'replace-line').length
    && only2.length === want2.size + dc.length;
  console.log(`\nBRD v1 to v2 parsed diff: ${only1.length} sentences only in v1, ${only2.length} only in v2; matches the patch list: ${diffOk ? 'yes' : 'NO'}`);
  if (!diffOk) ok = false;
  console.log(ok ? 'All files opened; every defined id survived; notice present on every document.' : '\nVERIFICATION FAILED');
  return ok;
}

const verifyOnly = process.argv.includes('--verify-only');
if (!verifyOnly) await build();
const ok = await verify();
process.exitCode = ok ? 0 : 1;
