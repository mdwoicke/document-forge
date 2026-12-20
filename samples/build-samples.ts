// Builds the Delivery Forge sample project "Harborview Eligibility File Intake" from the Markdown
// sources in samples/eligibility-intake/src, then re-opens every generated file and verifies it.
//
//   node samples/build-samples.ts                 build everything, then verify (exit 1 on any failure)
//   node samples/build-samples.ts --verify-only   verify what is on disk without rebuilding
//   node samples/build-samples.ts --results-only  regenerate only results/ (for results/test-model.json when present, else the default test ids)
//
// generateResults() is exported so another script can regenerate the recorded test results
// against the real test case ids of a recorded pipeline run.
//
// All organisations, systems, people and data in the sample are fictional.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  AlignmentType, BorderStyle, Document, Footer, Header, HeadingLevel, LevelFormat, Packer, PageBreak,
  PageNumber, Paragraph, ShadingType, Table, TableCell, TableRow, TextRun, WidthType,
} from 'docx';
import ExcelJS from 'exceljs';
import mammoth from 'mammoth';
import { XMLParser, XMLValidator } from 'fast-xml-parser';
import { diffArrays } from 'diff';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SAMPLE = path.join(HERE, 'eligibility-intake');
const SRC = path.join(SAMPLE, 'src');
const FILES = path.join(SAMPLE, 'files');
const RESULTS = path.join(SAMPLE, 'results');

const FILE_NAMES = {
  brdV1: 'BRD-Eligibility-File-Intake-v1.docx',
  brdV2: 'BRD-Eligibility-File-Intake-v2.docx',
  reqSheet: 'Requirements-Capability-Map.xlsx',
  techSpec: 'TechSpec-Eligibility-Intake-PlanCore6-PriorGen.docx',
  layoutNext: 'Eligibility-File-Layout-NextGen.xlsx',
  layoutLegacy: 'Eligibility-File-Layout-Legacy.xlsx',
  flow: 'Current-State-Flow.drawio',
  notes: 'Kickoff-Meeting-Notes.md',
  guide: 'Companion-Guide-Excerpt.md',
};

// Fixed document timestamps (zip entry times inside docx/xlsx still vary between builds).
const FIXED_CREATED = new Date('2026-11-09T14:00:00Z');

const readSrc = (name: string): string => fs.readFileSync(path.join(SRC, name), 'utf8').replace(/\r\n/g, '\n');

// =====================================================================================
// Markdown parsing (the small subset the sources use)
// =====================================================================================

type Block =
  | { t: 'title' | 'subtitle' | 'meta'; text: string }
  | { t: 'pagebreak' }
  | { t: 'h'; level: number; text: string }
  | { t: 'p'; text: string }
  | { t: 'list'; ordered: boolean; items: string[] }
  | { t: 'table'; widths?: number[]; header: string[]; rows: string[][] };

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
    const line = lines[i];
    const trimmed = line.trim();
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

/** Plain text of inline Markdown (bold markers and code ticks removed). */
const plain = (s: string): string => s.replace(/\*\*([^*]+)\*\*/g, '$1').replace(/`([^`]+)`/g, '$1');

// =====================================================================================
// Markdown to docx
// =====================================================================================

const TEXT_WIDTH_DXA = 9360; // 6.5 inches between 1-inch margins

function inlineRuns(text: string, base: { size?: number; bold?: boolean } = {}): TextRun[] {
  const parts = text.split(/(\*\*[^*]+\*\*|`[^`]+`)/g).filter((p) => p !== '');
  return parts.map((p) => {
    if (p.startsWith('**') && p.endsWith('**')) return new TextRun({ text: p.slice(2, -2), bold: true, size: base.size });
    if (p.startsWith('`') && p.endsWith('`')) return new TextRun({ text: p.slice(1, -1), font: 'Consolas', size: base.size ? base.size - 2 : 19, bold: base.bold });
    return new TextRun({ text: p, size: base.size, bold: base.bold });
  });
}

function buildTable(block: Extract<Block, { t: 'table' }>): Table {
  const n = block.header.length;
  const pct = block.widths && block.widths.length === n ? block.widths : Array.from({ length: n }, () => 100 / n);
  const total = pct.reduce((a, b) => a + b, 0);
  const widths = pct.map((p) => Math.round((p / total) * TEXT_WIDTH_DXA));
  const border = { style: BorderStyle.SINGLE, size: 4, color: '8EA9DB' };
  const borders = { top: border, bottom: border, left: border, right: border };
  const cell = (text: string, col: number, header: boolean) => new TableCell({
    width: { size: widths[col], type: WidthType.DXA },
    borders,
    shading: header ? { fill: 'D9E2F3', type: ShadingType.CLEAR, color: 'auto' } : undefined,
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

async function markdownToDocx(md: string, meta: { title: string; subject: string; headerText: string }): Promise<Buffer> {
  const blocks = parseMarkdown(md);
  const children: (Paragraph | Table)[] = [];
  let listInstance = 0;
  let firstMeta = true;
  for (const b of blocks) {
    switch (b.t) {
      case 'title':
        children.push(new Paragraph({ heading: HeadingLevel.TITLE, alignment: AlignmentType.CENTER, spacing: { before: 2600, after: 240 }, children: [new TextRun(b.text)] }));
        break;
      case 'subtitle':
        children.push(new Paragraph({ alignment: AlignmentType.CENTER, spacing: { after: 720 }, children: [new TextRun({ text: b.text, size: 34, color: '2E5597' })] }));
        break;
      case 'meta':
        children.push(new Paragraph({ alignment: AlignmentType.CENTER, spacing: { before: firstMeta ? 240 : 0, after: 80 }, children: [new TextRun({ text: b.text, size: 24 })] }));
        firstMeta = false;
        break;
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
    creator: 'Business Analyst, Enrollment Systems',
    lastModifiedBy: 'Business Analyst, Enrollment Systems',
    title: meta.title,
    subject: meta.subject,
    description: 'Synthetic sample document for Delivery Forge. All organisations, systems and people are fictional.',
    styles: {
      default: {
        document: { run: { font: 'Calibri', size: 21 }, paragraph: { spacing: { after: 120, line: 264 } } },
        title: { run: { font: 'Calibri Light', size: 56, color: '1F3864' } },
        heading1: { run: { font: 'Calibri Light', size: 32, bold: true, color: '1F3864' }, paragraph: { spacing: { before: 360, after: 120 }, keepNext: true } },
        heading2: { run: { font: 'Calibri', size: 26, bold: true, color: '2E5597' }, paragraph: { spacing: { before: 240, after: 100 }, keepNext: true } },
        heading3: { run: { font: 'Calibri', size: 22, bold: true, color: '2E5597' }, paragraph: { spacing: { before: 200, after: 80 }, keepNext: true } },
      },
    },
    numbering: {
      config: [
        { reference: 'bullets', levels: [{ level: 0, format: LevelFormat.BULLET, text: '\u2022', alignment: AlignmentType.LEFT, style: { paragraph: { indent: { left: 720, hanging: 360 } } } }] },
        { reference: 'ordered', levels: [{ level: 0, format: LevelFormat.DECIMAL, text: '%1.', alignment: AlignmentType.LEFT, style: { paragraph: { indent: { left: 720, hanging: 360 } } } }] },
      ],
    },
    sections: [{
      properties: { page: { margin: { top: 1440, bottom: 1440, left: 1440, right: 1440 } } },
      headers: { default: new Header({ children: [new Paragraph({ alignment: AlignmentType.RIGHT, children: [new TextRun({ text: meta.headerText, size: 16, color: '7F7F7F' })] })] }) },
      footers: { default: new Footer({ children: [new Paragraph({ alignment: AlignmentType.CENTER, children: [new TextRun({ size: 16, color: '7F7F7F', children: ['Harborview Health Plan internal. Page ', PageNumber.CURRENT, ' of ', PageNumber.TOTAL_PAGES] })] })] }) },
      children,
    }],
  });
  return Packer.toBuffer(doc);
}

// =====================================================================================
// BRD v2: a controlled patch list applied to the v1 source
// =====================================================================================

type Patch =
  | { kind: 'document-control'; op: 'replace-line'; where: string; match: string; line: string; summary: string }
  | { kind: 'document-control'; op: 'insert-after-line'; where: string; matchPrefix: string; line: string; summary: string }
  | { kind: 'changed'; reqId: string; section: string; from: string; to: string; summary: string }
  | { kind: 'added'; reqId: string; section: string; afterReqId: string; text: string; priority: string; summary: string }
  | { kind: 'removed'; reqId: string; section: string; summary: string };

export const V2_PATCHES: Patch[] = [
  { kind: 'document-control', op: 'replace-line', where: 'Title page', match: '!meta Version 1.0', line: '!meta Version 2.0', summary: 'Version number on the title page.' },
  { kind: 'document-control', op: 'replace-line', where: 'Title page', match: '!meta 9 November 2026', line: '!meta 7 December 2026', summary: 'Issue date on the title page.' },
  {
    kind: 'document-control', op: 'insert-after-line', where: '1.1 Revision History', matchPrefix: '| 1.0 | 9 November 2026 |',
    line: '| 2.0 | 7 December 2026 | Business Analyst, Enrollment Systems | Changes agreed after the delivery kickoff: processing time, reject threshold, records per file, pickup days and override approval reworded; three requirements added; two requirements removed. |',
    summary: 'New revision history row for version 2.0.',
  },
  { kind: 'changed', reqId: 'BR-002', section: '1.1 Secure Transfer and Pickup', from: ' on business days.', to: ', Monday to Saturday.', summary: 'Pickup now also runs on Saturdays (business days only before).' },
  { kind: 'changed', reqId: 'BR-006', section: '1.2 File Identification and Registration', from: '250,000', to: '400,000', summary: 'Maximum detail records per file raised from 250,000 to 400,000.' },
  { kind: 'changed', reqId: 'BR-027', section: '4.1 Maintenance Application', from: 'within one business day of receipt.', to: 'within 4 hours of receipt on a business day before 14:00.', summary: 'Processing time changed from one business day to 4 hours, for files received before 14:00 on a business day only.' },
  { kind: 'changed', reqId: 'BR-034', section: '5.1 File Rejection', from: 'by an override.', to: 'by an override approved by the Enrollment Operations Manager.', summary: 'Override of a rejected file now needs Enrollment Operations Manager approval.' },
  { kind: 'changed', reqId: 'BR-035', section: '5.1 File Rejection', from: 'when 10% or more of its', to: 'when more than 5% of its', summary: 'Whole-file reject threshold aligned to more than 5% (was 10% or more), matching BR-011.' },
  { kind: 'added', reqId: 'BR-046', section: '1.2 File Identification and Registration', afterReqId: 'BR-006', priority: 'Must', text: 'The system shall reject a file whose header file control number matches that of a file already received for the same employer group in the previous 12 months.', summary: 'New duplicate-file check by file control number.' },
  { kind: 'added', reqId: 'BR-047', section: '2.3 Business Rule Validation', afterReqId: 'BR-018', priority: 'Must', text: 'The system shall end coverage for a dependent child at the end of the month in which the child reaches age 26, unless the record carries a disabled dependent indicator of Y.', summary: 'New dependent age-out rule.' },
  { kind: 'added', reqId: 'BR-048', section: '5.1 File Rejection', afterReqId: 'BR-035', priority: 'Should', text: "When a file is rejected, the system shall send an e-mail to the employer group's file contact within one hour, giving the file name and the reason for rejection.", summary: 'New notification to the employer group contact on rejection.' },
  { kind: 'removed', reqId: 'BR-031', section: '4.3 Retroactive and Future-Dated Changes', summary: 'Approval hold for retroactive additions older than 60 days removed.' },
  { kind: 'removed', reqId: 'BR-043', section: '6.2 Reporting and Reconciliation', summary: 'Near-duplicate of BR-042 removed.' },
];

// Same measure as the app's change detection (token Jaccard without stop words), so CHANGES can state
// that each rewording stays at or above the 0.6 pairing threshold.
const STOP_WORDS = new Set(['the', 'a', 'an', 'of', 'to', 'and', 'or', 'in', 'on', 'for', 'be', 'is', 'are', 'by', 'with', 'at', 'as', 'that', 'this', 'it']);
function tokenSimilarity(a: string, b: string): number {
  const tok = (t: string) => new Set(t.toLowerCase().replace(/[^a-z0-9]+/g, ' ').split(' ').filter((x) => x && !STOP_WORDS.has(x)));
  const ta = tok(a); const tb = tok(b);
  let inter = 0; for (const t of ta) if (tb.has(t)) inter++;
  return inter / (ta.size + tb.size - inter);
}

const REQ_ROW = /^\|\s*((?:BR|NFR|DR|IR)-\d{3})\s*\|/;

function findReqLine(lines: string[], reqId: string): number {
  const idx = lines.flatMap((l, i) => (REQ_ROW.exec(l)?.[1] === reqId ? [i] : []));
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
      if (lines.some((l) => REQ_ROW.exec(l)?.[1] === p.reqId)) throw new Error(`${p.reqId} already exists.`);
      const i = findReqLine(lines, p.afterReqId);
      lines.splice(i + 1, 0, `| ${p.reqId} | ${p.text} | ${p.priority} |`);
    } else if (p.kind === 'removed') {
      const i = findReqLine(lines, p.reqId);
      lines.splice(i, 1);
    }
  }
  return lines.join('\n');
}

interface ReqRow { id: string; text: string; priority: string; category?: string; h2: string; h3: string }

/** Every requirement row of a BRD source, with the headings it sits under. */
function requirementRows(md: string): ReqRow[] {
  const out: ReqRow[] = [];
  let h1 = ''; let h2 = ''; let h3 = '';
  let header: string[] = [];
  for (const line of md.split('\n')) {
    const h = /^(#{1,3})\s+(.*)$/.exec(line.trim());
    if (h) {
      if (h[1].length === 1) { h1 = h[2]; h2 = ''; h3 = ''; }
      if (h[1].length === 2) { h2 = h[2]; h3 = ''; }
      if (h[1].length === 3) h3 = h[2];
      continue;
    }
    if (line.startsWith('| Req ID')) { header = splitRow(line); continue; }
    const m = REQ_ROW.exec(line);
    if (m) {
      const cells = splitRow(line);
      const get = (name: string) => cells[header.indexOf(name)];
      out.push({ id: m[1], text: get('Requirement'), priority: get('Priority'), category: header.includes('Category') ? get('Category') : undefined, h2: h2 || h1, h3 });
    }
  }
  return out;
}

function reqText(md: string, reqId: string): string {
  const r = requirementRows(md).find((x) => x.id === reqId);
  if (!r) throw new Error(`${reqId} not found`);
  return r.text;
}

function changesMarkdown(v1: string, v2: string): string {
  const changed = V2_PATCHES.filter((p) => p.kind === 'changed') as Extract<Patch, { kind: 'changed' }>[];
  const added = V2_PATCHES.filter((p) => p.kind === 'added') as Extract<Patch, { kind: 'added' }>[];
  const removed = V2_PATCHES.filter((p) => p.kind === 'removed') as Extract<Patch, { kind: 'removed' }>[];
  const dc = V2_PATCHES.filter((p) => p.kind === 'document-control') as Extract<Patch, { kind: 'document-control' }>[];
  const v1Rows = requirementRows(v1);
  const v2Rows = requirementRows(v2);
  const out: string[] = [];
  out.push('# Changes from BRD version 1.0 to version 2.0');
  out.push('');
  out.push('Generated by `samples/build-samples.ts` from the same patch list that produces `BRD-Eligibility-File-Intake-v2.docx` from the version 1.0 source, so this list and the document cannot drift. The build re-opens both documents with mammoth, diffs their text and fails if the difference is not exactly what is listed here.');
  out.push('');
  out.push(`**Summary:** ${changed.length} requirements reworded, ${added.length} requirements added, ${removed.length} requirements removed, ${dc.length} document-control edits. Every other paragraph, heading, table cell and requirement is identical in text. Requirement count: ${v1Rows.length} in version 1.0, ${v2Rows.length} in version 2.0. No requirement was renumbered.`);
  out.push('');
  out.push('## Reworded requirements (meaning changes)');
  out.push('');
  out.push('| Req ID | Section | Version 1.0 | Version 2.0 | What changed | Token similarity |');
  out.push('|---|---|---|---|---|---|');
  for (const p of changed) out.push(`| ${p.reqId} | ${p.section} | ${reqText(v1, p.reqId)} | ${reqText(v2, p.reqId)} | ${p.summary} | ${tokenSimilarity(reqText(v1, p.reqId), reqText(v2, p.reqId)).toFixed(2)} |`);
  out.push('');
  out.push('## Added requirements');
  out.push('');
  out.push('| Req ID | Section | Placed after | Priority | Text | Why |');
  out.push('|---|---|---|---|---|---|');
  for (const p of added) out.push(`| ${p.reqId} | ${p.section} | ${p.afterReqId} | ${p.priority} | ${p.text} | ${p.summary} |`);
  out.push('');
  out.push('## Removed requirements');
  out.push('');
  out.push('| Req ID | Section | Priority | Version 1.0 text | Why |');
  out.push('|---|---|---|---|---|');
  for (const p of removed) {
    const r = v1Rows.find((x) => x.id === p.reqId)!;
    out.push(`| ${p.reqId} | ${p.section} | ${r.priority} | ${r.text} | ${p.summary} |`);
  }
  out.push('');
  out.push('## Document-control edits (not requirement changes)');
  out.push('');
  out.push('| Where | Version 1.0 | Version 2.0 | Note |');
  out.push('|---|---|---|---|');
  for (const p of dc) {
    if (p.op === 'replace-line') out.push(`| ${p.where} | ${p.match.replace('!meta ', '')} | ${p.line.replace('!meta ', '')} | ${p.summary} |`);
    else out.push(`| ${p.where} | (no row) | ${splitRow(p.line).join(' / ')} | ${p.summary} |`);
  }
  out.push('');
  out.push('## Notes for judging change detection');
  out.push('');
  out.push('- Each reworded requirement keeps most of its wording. The last column is token Jaccard similarity without stop words, the measure the app uses; every pair is at or above the 0.6 pairing threshold, so a sentence-level diff should report each as "changed", not as a removal plus an addition. BR-027 and BR-034 sit exactly at 0.60.');
  out.push('- The approvals table, glossary, assumptions, constraints, dependencies and every other requirement are unchanged in text. The approvals were not re-dated for version 2.0.');
  out.push('- Knock-on effects that a ripple should surface even though their text did not change: NFR-001 (throughput sized at 100,000 records) against the new 400,000-record maximum in BR-006; BR-011 and BR-035 now state the same 5% rule twice; the open retention conflict between NFR-005 (10 years) and DR-003 (7 years) is not resolved by version 2.0.');
  out.push('- BR-027 in version 2.0 says nothing about files received at or after 14:00, or on a day that is not a business day. That gap is new in version 2.0.');
  out.push('');
  return out.join('\n');
}

// =====================================================================================
// Spreadsheets
// =====================================================================================

function tablesUnder(md: string, heading: string): Extract<Block, { t: 'table' }> {
  const blocks = parseMarkdown(md);
  const at = blocks.findIndex((b) => b.t === 'h' && b.text === heading);
  if (at < 0) throw new Error(`Heading "${heading}" not found`);
  const t = blocks.slice(at + 1).find((b) => b.t === 'table');
  if (!t || t.t !== 'table') throw new Error(`No table under "${heading}"`);
  return t;
}

function styleHeaderRow(ws: ExcelJS.Worksheet, widths: number[]): void {
  const row = ws.getRow(1);
  row.font = { bold: true, color: { argb: 'FFFFFFFF' } };
  row.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF2E5597' } };
  row.alignment = { vertical: 'middle', wrapText: true };
  widths.forEach((w, i) => { ws.getColumn(i + 1).width = w; });
  ws.views = [{ state: 'frozen', ySplit: 1 }];
  ws.eachRow((r, n) => { if (n > 1) r.alignment = { vertical: 'top', wrapText: true }; });
  ws.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: widths.length } };
}

function newWorkbook(): ExcelJS.Workbook {
  const wb = new ExcelJS.Workbook();
  wb.creator = 'Enrollment Systems, Harborview Health Plan';
  wb.lastModifiedBy = 'Enrollment Systems, Harborview Health Plan';
  wb.created = FIXED_CREATED;
  wb.modified = FIXED_CREATED;
  return wb;
}

interface CapRow { no: string; name: string; description: string }

function capabilityMap(brdMd: string): CapRow[] {
  const t = tablesUnder(brdMd, '6. Capability Map');
  return t.rows.map((r) => ({ no: r[0], name: r[1], description: r[2] }));
}

interface SheetRow { capNo: string; capName: string; sub: string; id: string; text: string; priority: string; source: string; owner: string; inBrd: boolean }

function requirementSheetRows(brdMd: string): SheetRow[] {
  const caps = capabilityMap(brdMd);
  const capByNo = new Map(caps.map((c) => [c.no, c]));
  const side = readSrc('requirements-sheet.md');
  const subFor = new Map(tablesUnder(side, 'Capability for requirements outside section 7').rows.map((r) => [r[0], r[1]]));
  const ownerFor = new Map(tablesUnder(side, 'Owner role by sub-capability').rows.map((r) => [r[0], r[1]]));
  const extras = tablesUnder(side, 'Rows in the workbook that are not in the BRD').rows;
  const rows: SheetRow[] = [];
  const make = (sub: string, id: string, text: string, priority: string, source: string, inBrd: boolean): SheetRow => {
    const top = `${sub.split('.')[0]}.0`;
    const subCap = capByNo.get(sub);
    const topCap = capByNo.get(top);
    if (!subCap || !topCap) throw new Error(`Unknown capability ${sub} for ${id}`);
    const owner = ownerFor.get(sub);
    if (!owner) throw new Error(`No owner role for ${sub}`);
    return { capNo: top, capName: topCap.name, sub: `${sub} ${subCap.name}`, id, text, priority, source, owner, inBrd };
  };
  for (const r of requirementRows(brdMd)) {
    let sub: string | undefined;
    let source: string;
    const sec = /^(\d+(?:\.\d+)?)\.?\s/.exec(r.h2)?.[1] ?? '';
    if (r.id.startsWith('BR-')) { sub = /^(\d\.\d)\s/.exec(r.h3)?.[1]; source = `BRD v1.0 section ${sec}`; } else { sub = subFor.get(r.id); source = `BRD v1.0 section ${sec}`; }
    if (!sub) throw new Error(`No sub-capability for ${r.id}`);
    rows.push(make(sub, r.id, plain(r.text), r.priority, source, true));
  }
  for (const e of extras) rows.push(make(e[0], e[1], e[2], e[3], e[4], false));
  const num = (s: string) => s.split(' ')[0].split('.').map(Number);
  const order = new Map(rows.map((r, i) => [r.id, i]));
  rows.sort((a, b) => { const x = num(a.sub); const y = num(b.sub); return x[0] - y[0] || x[1] - y[1] || order.get(a.id)! - order.get(b.id)!; });
  return rows;
}

async function buildRequirementsWorkbook(brdMd: string, out: string): Promise<void> {
  const wb = newWorkbook();
  wb.title = 'Requirements and Capability Map, Inbound Eligibility File Intake';
  const ws = wb.addWorksheet('Requirements');
  ws.addRow(['Capability No', 'Capability', 'Sub-capability', 'Req ID', 'Requirement', 'Priority', 'Source (BRD section)', 'Owner role']);
  for (const r of requirementSheetRows(brdMd)) ws.addRow([r.capNo, r.capName, r.sub, r.id, r.text, r.priority, r.source, r.owner]);
  styleHeaderRow(ws, [14, 26, 38, 10, 90, 10, 34, 40]);
  const cm = wb.addWorksheet('Capability Map');
  cm.addRow(['Capability No', 'Capability', 'Level', 'Parent', 'Description']);
  for (const c of capabilityMap(brdMd)) {
    const level = c.no.endsWith('.0') ? 1 : 2;
    cm.addRow([c.no, c.name, level, level === 1 ? '' : `${c.no.split('.')[0]}.0`, c.description]);
  }
  styleHeaderRow(cm, [14, 38, 8, 10, 70]);
  cm.eachRow((r, n) => { if (n > 1 && String(r.getCell(1).value).endsWith('.0')) r.font = { bold: true }; });
  await wb.xlsx.writeFile(out);
}

interface LayoutField { no: number; name: string; start: number; end: number; length: number; type: string; required: string; format: string; allowed: string; description: string }

function layoutFields(md: string, heading: string): LayoutField[] {
  const t = tablesUnder(md, heading);
  const col = (n: string) => t.header.indexOf(n);
  let pos = 1;
  return t.rows.map((r, i) => {
    const length = Number(r[col('Length')]);
    if (!Number.isInteger(length) || length <= 0) throw new Error(`Bad length in ${heading} row ${i + 1}`);
    const f: LayoutField = { no: i + 1, name: r[col('Field Name')], start: pos, end: pos + length - 1, length, type: r[col('Type')], required: r[col('Required')], format: r[col('Format')], allowed: r[col('Allowed Values')], description: r[col('Description')] };
    pos += length;
    return f;
  });
}

const LAYOUT_SHEETS: [string, string][] = [['Header (HDR)', 'Header (HDR)'], ['Detail (DTL)', 'Detail (DTL)'], ['Trailer (TRL)', 'Trailer (TRL)']];

async function buildNextGenLayout(out: string): Promise<void> {
  const md = readSrc('layout-nextgen.md');
  const wb = newWorkbook();
  wb.title = 'Eligibility File Layout, Next Generation, 300-byte fixed width, version 0200';
  for (const [sheet, heading] of LAYOUT_SHEETS) {
    const fields = layoutFields(md, heading);
    const total = fields.reduce((a, f) => a + f.length, 0);
    if (total !== 300) throw new Error(`${heading} totals ${total} bytes, not 300.`);
    const ws = wb.addWorksheet(sheet);
    ws.addRow(['Field No', 'Field Name', 'Start', 'End', 'Length', 'Type (AN/N/DT)', 'Required (Y/N)', 'Format', 'Allowed Values', 'Description']);
    for (const f of fields) ws.addRow([f.no, f.name, f.start, f.end, f.length, f.type, f.required, f.format, f.allowed, f.description]);
    styleHeaderRow(ws, [9, 30, 8, 8, 8, 10, 10, 28, 48, 60]);
  }
  await wb.xlsx.writeFile(out);
}

async function buildLegacyLayout(out: string): Promise<void> {
  const md = readSrc('layout-legacy.md');
  const wb = newWorkbook();
  wb.title = 'Eligibility File Layout, Legacy, pipe-delimited';
  const fields = tablesUnder(md, 'Fields');
  const ws = wb.addWorksheet('Fields');
  ws.addRow(fields.header);
  for (const r of fields.rows) ws.addRow(r.map((v, i) => (i === 0 || i === 2 ? Number(v) : v)));
  styleHeaderRow(ws, [9, 14, 11, 8, 10, 24, 44, 50]);
  const notes = tablesUnder(md, 'Notes');
  const ns = wb.addWorksheet('Notes');
  ns.addRow(notes.header);
  for (const r of notes.rows) ns.addRow(r);
  styleHeaderRow(ns, [22, 100]);
  await wb.xlsx.writeFile(out);
}

// =====================================================================================
// draw.io current-state flow
// =====================================================================================

const xmlEscape = (s: string): string => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

function buildDrawio(): string {
  const md = readSrc('current-state-flow.md');
  const lanes = tablesUnder(md, 'Lanes').rows.map((r) => r[0]);
  const steps = tablesUnder(md, 'Steps').rows.map((r) => ({ id: r[0], lane: r[1], col: Number(r[2]), kind: r[3], label: r[4], next: r[5] }));
  const laneH = 170; const colW = 160; const startX = 50; const boxW = 130; const boxH = 74;
  const maxCol = Math.max(...steps.map((s) => s.col));
  const laneW = 40 + maxCol * colW + 40;
  const cells: string[] = ['<mxCell id="0" />', '<mxCell id="1" parent="0" />'];
  cells.push(`<mxCell id="title" value="Current-state eligibility file intake (PlanCore 6, pipe-delimited, nightly batch)" style="text;html=1;fontSize=16;fontStyle=1;align=left;verticalAlign=middle;" vertex="1" parent="1"><mxGeometry x="0" y="0" width="${laneW}" height="30" as="geometry" /></mxCell>`);
  lanes.forEach((lane, i) => {
    const fill = ['#DAE8FC', '#FFF2CC', '#D5E8D4', '#F5F5F5'][i % 4];
    cells.push(`<mxCell id="lane-${i + 1}" value="${xmlEscape(lane)}" style="swimlane;horizontal=0;startSize=34;fillColor=${fill};html=1;fontStyle=1;" vertex="1" parent="1"><mxGeometry x="0" y="${40 + i * laneH}" width="${laneW}" height="${laneH}" as="geometry" /></mxCell>`);
  });
  const laneIndex = (name: string) => { const i = lanes.indexOf(name); if (i < 0) throw new Error(`Unknown lane ${name}`); return i; };
  for (const s of steps) {
    const li = laneIndex(s.lane);
    const x = startX + (s.col - 1) * colW;
    const isDecision = s.kind === 'decision';
    const style = s.kind === 'start' || s.kind === 'end'
      ? 'rounded=1;arcSize=50;whiteSpace=wrap;html=1;fillColor=#FFFFFF;strokeColor=#2E5597;strokeWidth=2;'
      : isDecision ? 'rhombus;whiteSpace=wrap;html=1;fillColor=#FFFFFF;strokeColor=#BF9000;' : 'rounded=1;whiteSpace=wrap;html=1;fillColor=#FFFFFF;';
    const w = isDecision ? 110 : boxW; const h = isDecision ? 90 : boxH;
    const y = (laneH - h) / 2;
    cells.push(`<mxCell id="${s.id}" value="${xmlEscape(s.label)}" style="${style}" vertex="1" parent="lane-${li + 1}"><mxGeometry x="${x}" y="${y}" width="${w}" height="${h}" as="geometry" /></mxCell>`);
  }
  let e = 0;
  for (const s of steps) {
    if (!s.next) continue;
    for (const part of s.next.split(';').map((p) => p.trim()).filter(Boolean)) {
      const [to, label] = part.split(':').map((x) => x.trim());
      if (!steps.some((t) => t.id === to)) throw new Error(`Flow step ${s.id} points to unknown ${to}`);
      const loop = label === 'Resubmit' || label === 'No';
      const style = `edgeStyle=orthogonalEdgeStyle;rounded=0;html=1;endArrow=block;${loop ? 'strokeColor=#C00000;dashed=1;' : ''}`;
      cells.push(`<mxCell id="e${++e}" value="${xmlEscape(label ?? '')}" style="${style}" edge="1" parent="1" source="${s.id}" target="${to}"><mxGeometry relative="1" as="geometry" /></mxCell>`);
    }
  }
  const height = 40 + lanes.length * laneH + 40;
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<mxfile host="Delivery Forge sample builder" modified="2026-11-09T14:00:00.000Z" agent="build-samples.ts" version="24.7.17" type="device">',
    '  <diagram id="current-state-eligibility-intake" name="Current State">',
    `    <mxGraphModel dx="1600" dy="900" grid="1" gridSize="10" guides="1" tooltips="1" connect="1" arrows="1" fold="1" page="1" pageScale="1" pageWidth="${laneW + 40}" pageHeight="${height}" math="0" shadow="0">`,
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
// Recorded test results
// =====================================================================================

export interface ResultsManifestEntry { file: string; date: string; ranAt: string; format: 'junit' | 'playwright-json' | 'cucumber-json'; label: string }
export interface GenerateResultsOptions { titles?: Record<string, string>; seed?: number }
export interface GenerateResultsStory { neverRun: string[]; flaky: string[]; loadCluster: string[]; loadClusterFallback: boolean; perRun: { run: number; executed: number; passed: number; failed: number; skipped: number }[] }

type Status = 'passed' | 'failed' | 'skipped';

const RUN_DATES = ['2026-11-23', '2026-11-24', '2026-11-26', '2026-11-27', '2026-11-30', '2026-12-01', '2026-12-03', '2026-12-04', '2026-12-07', '2026-12-08', '2026-12-10', '2026-12-11'];
const EXEC_TARGET = [0.22, 0.33, 0.45, 0.55, 0.63, 0.71, 0.78, 0.85, 0.9, 0.94, 0.97, 1.0];
const CLUSTER_FIXED_RUN = 9;
const OUTAGE_RUN = 5; // PlanCore 6 test region unavailable: load-to-core tests are skipped as blocked

const CAPABILITY_NAMES: Record<string, string> = {
  '1': 'File Receipt', '2': 'Validation', '3': 'Transformation', '4': 'Load to Core',
  '5': 'Error and Reject Handling', '6': 'Acknowledgements and Reporting', '7': 'Operations and Security',
};
const FAILURE_MESSAGES: Record<string, string> = {
  '1': 'Expected file HHP_ELIG_0000041872_20261123_014.dat to be registered within 15 minutes of arrival; no intake record was found.',
  '2': 'Expected record 37 to be rejected with reason REQUIRED_FIELD_MISSING (Member First Name), but the record was accepted.',
  '3': 'Expected PlanCore 6 relationship code 03 for clearinghouse code CH; the translation table returned a blank value.',
  '4': 'PlanCore 6 load returned status LD-17 (benefit package not found for plan HV2100, group 0000041872); 0 of 12 records were applied.',
  '5': 'Expected a suspense work item for record 12 with reason DOB_INVALID; the suspense queue was empty.',
  '6': 'Expected acknowledgement detail count 250, found 248 (accepted 240, rejected 8, suspended 0).',
  '7': 'Expected an alert to the on-call analyst within 5 minutes of the missed file window; no alert was raised.',
};
const FLAKY_MESSAGE = 'Timed out after 30000 ms waiting for the file to leave the inbound folder.';
const BLOCKED_MESSAGE = 'Blocked: the PlanCore 6 test region was unavailable for the whole run (environment ticket raised by the QA Lead).';

function formatOfRun(run: number): ResultsManifestEntry['format'] {
  return run === 7 ? 'cucumber-json' : run % 2 === 1 ? 'junit' : 'playwright-json';
}

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Top-level capability number from '4.1', '4.0', 'CAP-4.1' or '4': '4'. '0' when there is none. */
const topOf = (cap: string | undefined): string => /(\d+)/.exec(cap ?? '')?.[1] ?? '0';
const slug = (s: string): string => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');

/**
 * Writes 12 recorded test runs (JUnit XML, Playwright JSON and one Cucumber JSON) plus manifest.json
 * into outDir, driven by a seeded model so the story is the same on every build:
 * few tests executed early with many failures, most executed and passing by the end, three flaky tests,
 * a load-to-core cluster (capability 4.x) failing until run 9, five tests never run, and one run in which
 * the load-to-core tests are blocked by an unavailable test region.
 */
export function generateResults(testIds: string[], capabilitiesByTest: Record<string, string>, outDir: string, options: GenerateResultsOptions = {}): GenerateResultsStory {
  if (testIds.length < 20) throw new Error('generateResults needs at least 20 test ids.');
  const rng = mulberry32(options.seed ?? 20261123);
  const shuffle = <T>(xs: T[]): T[] => { const a = [...xs]; for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(rng() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; };
  const title = (id: string) => options.titles?.[id] ?? `Capability ${capabilitiesByTest[id] ?? 'unassigned'} check`;

  // Cohorts, chosen from the arguments.
  const loadCandidates = testIds.filter((id) => topOf(capabilitiesByTest[id]) === '4');
  const loadClusterFallback = loadCandidates.length < 4;
  if (loadClusterFallback) console.warn(`generateResults: only ${loadCandidates.length} tests map to capability 4.x, so the load-to-core cluster is 8 tests chosen at random.`);
  const loadCluster = (loadClusterFallback ? shuffle(testIds).slice(0, 8) : loadCandidates).slice(0, 8);
  const rest = shuffle(testIds.filter((id) => !loadCluster.includes(id)));
  const neverRun = rest.slice(0, 5);
  const flaky = rest.slice(5, 8);
  const normal = rest.slice(8);

  // When each test first runs. Cluster and flaky tests are in the first wave; the rest arrive in waves.
  const runnable = [...loadCluster, ...flaky, ...normal];
  const entry = new Map<string, number>();
  runnable.forEach((id, i) => {
    const frac = (i + 1) / runnable.length;
    let r = EXEC_TARGET.findIndex((t) => frac <= t + 1e-9) + 1;
    if (loadCluster.includes(id) || flaky.includes(id)) r = Math.min(r, 2);
    entry.set(id, r);
  });

  // Defects: a normal test may fail from its first run until its defect is fixed.
  const fixRun = new Map<string, number>();
  for (const id of normal) {
    const e = entry.get(id)!;
    const pFail = Math.max(0.12, 0.62 - 0.05 * (e - 1));
    fixRun.set(id, rng() < pFail ? e + 1 + Math.floor(rng() * 3) : e);
  }
  // Flaky tests: an alternating-ish pattern with at least five flips.
  const flakyPattern = new Map<string, boolean[]>();
  for (const id of flaky) {
    // Playwright runs report a failure followed by a passing retry as "flaky". The pattern must show at
    // least three pass/fail flips whether a reader counts that as a failure or as a pass.
    const flipsOf = (xs: boolean[]) => xs.slice(1).filter((v, i) => v !== xs[i]).length;
    let found: boolean[] | undefined;
    for (let attempt = 0; attempt < 5000 && !found; attempt++) {
      const pattern = Array.from({ length: RUN_DATES.length }, () => rng() < 0.5);
      const from = entry.get(id)! - 1;
      const asFail = pattern.slice(from);
      const asPass = pattern.map((f, r) => f && formatOfRun(r + 1) !== 'playwright-json').slice(from);
      if (flipsOf(asFail) >= 4 && flipsOf(asPass) >= 3) found = pattern;
    }
    if (!found) throw new Error(`generateResults: could not build a flaky pattern for ${id}.`);
    flakyPattern.set(id, found);
  }

  const statusAt = (id: string, run: number): Status | null => {
    if (neverRun.includes(id)) return null;
    const e = entry.get(id)!;
    if (run < e) return null;
    if (loadCluster.includes(id)) {
      if (run === OUTAGE_RUN) return 'skipped';
      return run < CLUSTER_FIXED_RUN ? 'failed' : 'passed';
    }
    if (flaky.includes(id)) return flakyPattern.get(id)![run - 1] ? 'failed' : 'passed';
    return run < fixRun.get(id)! ? 'failed' : 'passed';
  };
  const baseDuration = new Map(testIds.map((id) => [id, loadCluster.includes(id) ? 8000 + Math.floor(rng() * 12000) : 300 + Math.floor(rng() * 5700)]));
  const messageFor = (id: string) => (flaky.includes(id) ? FLAKY_MESSAGE : FAILURE_MESSAGES[topOf(capabilitiesByTest[id])] ?? 'Assertion failed: the actual outcome did not match the expected result.');

  fs.mkdirSync(outDir, { recursive: true });
  for (const f of fs.readdirSync(outDir)) if (/^\d{4}-\d{2}-\d{2}-run-\d{2}-/.test(f) || f === 'manifest.json') fs.rmSync(path.join(outDir, f));

  const manifest: ResultsManifestEntry[] = [];
  const perRun: GenerateResultsStory['perRun'] = [];
  for (let run = 1; run <= RUN_DATES.length; run++) {
    const date = RUN_DATES[run - 1];
    const ranAt = `${date}T21:00:00.000Z`;
    const format = formatOfRun(run);
    const nn = String(run).padStart(2, '0');
    const ext = format === 'junit' ? 'junit.xml' : format === 'playwright-json' ? 'playwright.json' : 'cucumber.json';
    const file = `${date}-run-${nn}-${ext}`;
    const build = `0.${Math.ceil(run / 4) + 2}.${((run - 1) % 4) + 1}`;
    const label = `Run ${nn}, build ${build}, system test${run === OUTAGE_RUN ? ' (PlanCore 6 test region down)' : ''}`;
    let clock = Date.parse(ranAt);
    const executed = testIds.flatMap((id) => {
      const status = statusAt(id, run);
      if (!status) return [];
      const jitter = 0.8 + rng() * 0.4;
      const durationMs = status === 'skipped' ? 0 : Math.round(baseDuration.get(id)! * jitter);
      const startTime = new Date(clock).toISOString();
      clock += durationMs + 50;
      return [{ id, name: `${id} ${title(id)}`, cap: capabilitiesByTest[id] ?? '', status, durationMs, startTime, message: status === 'failed' ? messageFor(id) : status === 'skipped' ? BLOCKED_MESSAGE : undefined, flaky: flaky.includes(id) }];
    });
    const content = format === 'junit' ? junitXml(executed, ranAt, label)
      : format === 'playwright-json' ? playwrightJson(executed, ranAt, rng)
        : cucumberJson(executed);
    fs.writeFileSync(path.join(outDir, file), content);
    manifest.push({ file, date, ranAt, format, label });
    perRun.push({ run, executed: executed.length, passed: executed.filter((x) => x.status === 'passed').length, failed: executed.filter((x) => x.status === 'failed').length, skipped: executed.filter((x) => x.status === 'skipped').length });
  }
  fs.writeFileSync(path.join(outDir, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n');
  return { neverRun, flaky, loadCluster, loadClusterFallback, perRun };
}

interface Executed { id: string; name: string; cap: string; status: Status; durationMs: number; startTime: string; message?: string; flaky: boolean }

function groupByCapability(items: Executed[]): [string, Executed[]][] {
  const m = new Map<string, Executed[]>();
  for (const x of items) { const k = topOf(x.cap); if (!m.has(k)) m.set(k, []); m.get(k)!.push(x); }
  return [...m.entries()].sort((a, b) => Number(a[0]) - Number(b[0]));
}
const suiteName = (top: string) => `${top}.0 ${CAPABILITY_NAMES[top] ?? 'Other'}`;

function junitXml(items: Executed[], ranAt: string, label: string): string {
  const secs = (ms: number) => (ms / 1000).toFixed(3);
  const count = (xs: Executed[], s: Status) => xs.filter((x) => x.status === s).length;
  const total = items.reduce((a, x) => a + x.durationMs, 0);
  const lines = ['<?xml version="1.0" encoding="UTF-8"?>',
    `<testsuites name="${xmlEscape(`Harborview eligibility intake system tests: ${label}`)}" tests="${items.length}" failures="${count(items, 'failed')}" errors="0" skipped="${count(items, 'skipped')}" time="${secs(total)}" timestamp="${ranAt.replace('.000Z', '')}">`];
  for (const [top, xs] of groupByCapability(items)) {
    lines.push(`  <testsuite name="${xmlEscape(suiteName(top))}" tests="${xs.length}" failures="${count(xs, 'failed')}" errors="0" skipped="${count(xs, 'skipped')}" time="${secs(xs.reduce((a, x) => a + x.durationMs, 0))}" timestamp="${ranAt.replace('.000Z', '')}" hostname="qa-runner-02">`);
    for (const x of xs) {
      const cls = `eligibility.${slug(CAPABILITY_NAMES[top] ?? 'other')}`;
      const open = `    <testcase name="${xmlEscape(x.name)}" classname="${cls}" time="${secs(x.durationMs)}"`;
      if (x.status === 'passed') lines.push(`${open} />`);
      else if (x.status === 'skipped') lines.push(`${open}>`, `      <skipped message="${xmlEscape(x.message!)}" />`, '    </testcase>');
      else lines.push(`${open}>`, `      <failure message="${xmlEscape(x.message!)}" type="AssertionError">${xmlEscape(`AssertionError: ${x.message}\n    at tests/${slug(suiteName(top))}.spec.ts`)}</failure>`, '    </testcase>');
    }
    lines.push('  </testsuite>');
  }
  lines.push('</testsuites>', '');
  return lines.join('\n');
}

function playwrightJson(items: Executed[], ranAt: string, rng: () => number): string {
  const rootDir = 'C:/qa/harborview-eligibility-tests/tests';
  const stats = { startTime: ranAt, duration: 0, expected: 0, unexpected: 0, flaky: 0, skipped: 0 };
  const hex = () => Array.from({ length: 20 }, () => Math.floor(rng() * 16).toString(16)).join('');
  const suites = groupByCapability(items).map(([top, xs]) => {
    const file = `cap-${top}-${slug(CAPABILITY_NAMES[top] ?? 'other')}.spec.ts`;
    const specs = xs.map((x, i) => {
      const line = 12 + i * 14;
      const location = { file: `${rootDir}/${file}`, line: line + 6, column: 7 };
      const result = (status: 'passed' | 'failed' | 'skipped', retry: number, duration: number, startTime: string) => ({
        workerIndex: retry + (i % 4), parallelIndex: i % 4, status, duration,
        error: status === 'failed' ? { message: `Error: ${x.message}`, stack: `Error: ${x.message}\n    at ${rootDir}/${file}:${line + 6}:7`, location } : undefined,
        errors: status === 'failed' ? [{ message: `Error: ${x.message}\n\n    at ${rootDir}/${file}:${line + 6}:7`, location }] : [],
        stdout: [], stderr: [], retry, startTime, attachments: [],
        annotations: status === 'skipped' ? [{ type: 'skip', description: x.message }] : [],
        ...(status === 'failed' ? { errorLocation: location } : {}),
      });
      let results; let status: 'expected' | 'unexpected' | 'flaky' | 'skipped';
      if (x.status === 'skipped') { results = [result('skipped', 0, 0, x.startTime)]; status = 'skipped'; stats.skipped++; }
      else if (x.status === 'passed') { results = [result('passed', 0, x.durationMs, x.startTime)]; status = 'expected'; stats.expected++; }
      else if (x.flaky) {
        // The retry passes: Playwright reports the test as flaky.
        results = [result('failed', 0, x.durationMs, x.startTime), result('passed', 1, Math.round(x.durationMs * 0.9), new Date(Date.parse(x.startTime) + x.durationMs + 200).toISOString())];
        status = 'flaky'; stats.flaky++;
      } else {
        results = [result('failed', 0, x.durationMs, x.startTime), result('failed', 1, x.durationMs, new Date(Date.parse(x.startTime) + x.durationMs + 200).toISOString())];
        status = 'unexpected'; stats.unexpected++;
      }
      stats.duration += results.reduce((a, r) => a + r.duration, 0);
      return {
        title: x.name, ok: status === 'expected' || status === 'flaky' || status === 'skipped', tags: [`@${x.id}`],
        tests: [{ timeout: 60000, annotations: results[0].annotations, expectedStatus: x.status === 'skipped' ? 'skipped' : 'passed', projectId: 'intake', projectName: 'intake', results, status }],
        id: `${hex()}-${hex()}`.slice(0, 41), file, line, column: 5,
      };
    });
    return { title: file, file, column: 0, line: 0, specs: [], suites: [{ title: suiteName(top), file, line: 8, column: 6, specs }] };
  });
  const report = {
    config: {
      configFile: 'C:/qa/harborview-eligibility-tests/playwright.config.ts', rootDir, forbidOnly: false, fullyParallel: false,
      globalSetup: null, globalTeardown: null, globalTimeout: 0, grep: {}, grepInvert: null, maxFailures: 0,
      metadata: { actualWorkers: 4 }, preserveOutput: 'always',
      reporter: [['json', { outputFile: 'results/report.json' }], ['list', null]],
      reportSlowTests: { max: 5, threshold: 300000 }, quiet: false,
      projects: [{ outputDir: 'C:/qa/harborview-eligibility-tests/test-results', repeatEach: 1, retries: 1, metadata: { actualWorkers: 4 }, id: 'intake', name: 'intake', testDir: rootDir, testIgnore: [], testMatch: ['**/*.@(spec|test).?(c|m)[jt]s?(x)'], timeout: 60000 }],
      shard: null, updateSnapshots: 'missing', updateSourceMethod: 'patch', version: '1.66.0', workers: 4, webServer: null,
    },
    suites, errors: [], stats,
  };
  return JSON.stringify(report, null, 2) + '\n';
}

function cucumberJson(items: Executed[]): string {
  const features = groupByCapability(items).map(([top, xs]) => {
    const fid = slug(CAPABILITY_NAMES[top] ?? 'other');
    return {
      uri: `features/cap-${top}-${fid}.feature`, id: fid, keyword: 'Feature', name: suiteName(top), description: '', line: 1,
      tags: [{ name: `@capability-${top}`, line: 1 }],
      elements: xs.map((x, i) => {
        const line = 5 + i * 6;
        const ns = (ms: number) => Math.round(ms * 1e6);
        const stepStatus = (pos: number) => (x.status === 'skipped' ? 'skipped' : x.status === 'failed' && pos === 2 ? 'failed' : 'passed');
        const parts = [Math.round(x.durationMs * 0.2), Math.round(x.durationMs * 0.5), Math.round(x.durationMs * 0.3)];
        const step = (keyword: string, name: string, pos: number) => ({
          keyword, name, line: line + 1 + pos, match: { location: `steps/intake.steps.ts:${20 + pos * 15}` },
          result: { status: stepStatus(pos), duration: x.status === 'skipped' ? 0 : ns(parts[pos]), ...(stepStatus(pos) === 'failed' ? { error_message: `AssertionError: ${x.message}` } : {}) },
        });
        return {
          id: `${fid};${slug(x.name)}`, keyword: 'Scenario', name: x.name, description: '', line, type: 'scenario',
          tags: [{ name: `@${x.id}`, line: line - 1 }],
          steps: [step('Given ', 'a prepared eligibility file for test group 0000041872', 0), step('When ', 'the intake processes the file', 1), step('Then ', 'the expected outcome is recorded', 2)],
        };
      }),
    };
  });
  return JSON.stringify(features, null, 2) + '\n';
}

// Default test ids for the CLI: TC-0001..TC-0120, six per sub-capability.
const DEFAULT_TITLES: Record<string, string[]> = {
  '1.1': ['Pick up file from group inbound folder', 'Ignore .part files during transfer', 'Poll every 15 minutes in the receipt window', 'No pickup outside the receipt window', 'SFTP login with an unknown key refused', 'Original file kept until load completes'],
  '1.2': ['Valid file name accepted', 'Invalid file name moved to unrecognised folder', 'File registered with intake identifier', 'File larger than 200 MB rejected unopened', 'File with 250,000 detail records accepted', 'File with 250,001 detail records rejected'],
  '1.3': ['New employer group set up', 'Group without plan codes cannot be activated', 'File type full or change-only stored', 'Group file contact required', 'Group configuration change audited', 'Duplicate group number refused'],
  '2.1': ['Header and trailer present', 'Missing trailer rejects file', 'Trailer count mismatch rejects file', 'Record of 299 bytes rejected', 'Record of 301 bytes rejected', 'Reject threshold of 5 percent applied'],
  '2.2': ['Required field missing rejected', 'Invalid date of birth rejected', 'Effective date 90 days ahead accepted', 'Effective date 91 days ahead rejected', 'Plan code not valid for group rejected', 'Relationship code inconsistent with suffix rejected'],
  '2.3': ['Duplicate member in file detected', 'Termination before effective date rejected', 'Dependent eligibility rule applied', 'Subscriber added in same file accepted', 'Spouse and partner on one family flagged', 'Disabled dependent retained'],
  '3.1': ['Gender code translated', 'Relationship code translated', 'Coverage level code translated', 'Maintenance type code translated', 'Translation table updated without release', 'Unknown code routed to suspense'],
  '3.2': ['Match on subscriber id and suffix', 'Match on name and date of birth', 'Multiple matches routed for review', 'No match creates new member', 'Name with apostrophe matched', 'Suffix change does not duplicate member'],
  '3.3': ['Benefit package derived from plan and group', 'Missing benefit package flagged', 'Address standardised', 'Unstandardisable address kept as received', 'Names converted to upper case', 'Unsupported characters removed'],
  '4.1': ['Addition loaded to PlanCore 6', 'Change applied to PlanCore 6', 'Termination applied to PlanCore 6', 'Subscriber termination ends dependents', 'Processing time within target', 'Blank fields do not overwrite on change'],
  '4.2': ['Files loaded in sequence order', 'Out-of-sequence file held', 'No load before file validation passes', 'Restart after failure creates no duplicates', 'Load of 100,000 records within 60 minutes', 'Partial commit rolled back on failure'],
  '4.3': ['Retroactive termination applied', 'Retroactive addition over 60 days held', 'Future-dated change loaded with future date', 'Retroactive limit from group agreement applied', 'Retroactive termination ends claims eligibility', 'Future-dated termination applied on date'],
  '5.1': ['Rejected file quarantined', 'Clearinghouse notified of rejection', 'Work item created with reason', 'Override releases rejected file', 'Override without approval refused', '10 percent failure threshold applied'],
  '5.2': ['Failed record written to suspense', 'Remaining records continue to load', 'Error message shown to analyst', 'Suspense item shows field in error', 'Suspense queue filtered by group', 'Suspense count matches acknowledgement'],
  '5.3': ['Corrected record resubmitted', 'Resubmitted record loaded', 'Correction audited with before and after', 'Suspense older than 30 days closed', 'Closed suspense reported to group', 'Correction refused for closed item'],
  '6.1': ['Acknowledgement produced for accepted file', 'Acknowledgement produced for rejected file', 'Acknowledgement counts correct', 'Acknowledgement delivered to clearinghouse folder', 'Acknowledgement for test file', 'Acknowledgement file name unique'],
  '6.2': ['Daily reconciliation report produced', 'Reconciliation shows received and loaded per group', 'Report published by 07:00', 'Report reflects suspense', 'Report for group with no file', 'Reconciliation totals match PlanCore 6'],
  '7.1': ['Alert for missing expected file', 'Alert routed to on-call analyst', 'Dashboard shows recent files', 'Availability measured in receipt window', 'No alert on a non-business day', 'Alert cleared when file arrives'],
  '7.2': ['Encryption in transit enforced', 'Encryption at rest enforced', 'Role-based access to intake screens', 'Non-operations user cannot override', 'Access review report produced', 'Session timeout enforced'],
  '7.3': ['Manual action audited', 'Audit record cannot be edited', 'Inbound file retained', 'Acknowledgement file retained', 'Retention purge after period', 'Audit report for compliance'],
};

export function defaultTestModel(): { testIds: string[]; capabilitiesByTest: Record<string, string>; titles: Record<string, string> } {
  const testIds: string[] = []; const capabilitiesByTest: Record<string, string> = {}; const titles: Record<string, string> = {};
  let n = 0;
  for (const [cap, list] of Object.entries(DEFAULT_TITLES)) for (const t of list) {
    const id = `TC-${String(++n).padStart(4, '0')}`;
    testIds.push(id); capabilitiesByTest[id] = cap; titles[id] = t;
  }
  return { testIds, capabilitiesByTest, titles };
}

// =====================================================================================
// Sample manifest and README helpers
// =====================================================================================

function sampleManifest() {
  return {
    name: 'Harborview Eligibility File Intake',
    key: 'HEFI',
    description: 'Synthetic sample project: Harborview Health Plan (fictional) is modernising the intake of employer group eligibility files sent through the Tidewater Data Exchange clearinghouse (fictional), moving from a nightly pipe-delimited batch into PlanCore 6 (fictional) to validation and acknowledgement in Meridian Enrollment Hub (fictional) with a 300-byte fixed-width layout. Includes a BRD with a second version, a requirements workbook, the prior-generation technical specification, old and new file layouts, a current-state flow, kickoff notes, a clearinghouse companion guide excerpt and three weeks of recorded test results.',
    synthetic: true,
    files: [
      { file: `files/${FILE_NAMES.brdV1}`, docType: 'brd', format: 'docx', primary: true, version: 1, title: 'Business Requirements Document, Inbound Eligibility File Intake Modernisation, version 1.0' },
      { file: `files/${FILE_NAMES.reqSheet}`, docType: 'requirements-sheet', format: 'xlsx', title: 'Requirements and capability map workbook' },
      { file: `files/${FILE_NAMES.techSpec}`, docType: 'spec-template', format: 'docx', title: 'Prior-generation technical specification, eligibility intake for PlanCore 6' },
      { file: `files/${FILE_NAMES.layoutNext}`, docType: 'file-layout', format: 'xlsx', title: 'Next-generation 300-byte fixed-width file layout' },
      { file: `files/${FILE_NAMES.layoutLegacy}`, docType: 'file-layout', format: 'xlsx', title: 'Legacy pipe-delimited file layout' },
      { file: `files/${FILE_NAMES.flow}`, docType: 'current-state-flow', format: 'drawio', title: 'Current-state intake process flow' },
      { file: `files/${FILE_NAMES.notes}`, docType: 'meeting-notes', format: 'md', title: 'Delivery kickoff meeting notes, 16 November 2026' },
      { file: `files/${FILE_NAMES.guide}`, docType: 'companion-guide', format: 'md', title: 'Clearinghouse companion guide excerpt: file submission rules' },
    ],
    laterVersions: [
      { file: `files/${FILE_NAMES.brdV2}`, docType: 'brd', format: 'docx', versionOf: `files/${FILE_NAMES.brdV1}`, version: 2, title: 'Business Requirements Document, version 2.0', changes: 'CHANGES-v1-to-v2.md' },
    ],
    results: { dir: 'results', manifest: 'results/manifest.json', testIdPattern: 'TC-\\d{4}', note: 'Generated against default ids TC-0001 to TC-0120; regenerate with generateResults() from samples/build-samples.ts once the real test case ids are known.' },
  };
}

// =====================================================================================
// Verification
// =====================================================================================

const failures: string[] = [];
const check = (ok: boolean, msg: string) => { if (!ok) failures.push(msg); };
const report: string[] = [];

async function docxParagraphs(file: string): Promise<string[]> {
  const r = await mammoth.extractRawText({ path: file });
  return r.value.split(/\n+/).map((s) => s.trim()).filter(Boolean);
}

function reqMapFromParagraphs(paras: string[]): Map<string, { text: string; priority: string }> {
  const m = new Map<string, { text: string; priority: string }>();
  for (let i = 0; i < paras.length; i++) {
    const id = /^((?:BR|NFR|DR|IR)-\d{3})$/.exec(paras[i])?.[1];
    if (!id) continue;
    const off = id.startsWith('NFR') ? 2 : 1;
    m.set(id, { text: paras[i + off], priority: paras[i + off + 1] });
  }
  return m;
}

function multisetMinus(a: string[], b: string[]): string[] {
  const rest = [...b]; const out: string[] = [];
  for (const x of a) { const j = rest.indexOf(x); if (j >= 0) rest.splice(j, 1); else out.push(x); }
  return out;
}

async function verifyBrdVersions(v1Md: string, v2Md: string): Promise<void> {
  const p1 = await docxParagraphs(path.join(FILES, FILE_NAMES.brdV1));
  const p2 = await docxParagraphs(path.join(FILES, FILE_NAMES.brdV2));
  const m1 = reqMapFromParagraphs(p1); const m2 = reqMapFromParagraphs(p2);
  check(m1.size === requirementRows(v1Md).length, `BRD v1 docx has ${m1.size} requirement ids, source has ${requirementRows(v1Md).length}`);
  check(p1.includes('The plan shall process eligibility updates within one business day of receipt.'), 'BRD v1 must contain the exact one-business-day sentence');

  // Requirement-level comparison.
  const changed = new Map(V2_PATCHES.filter((p) => p.kind === 'changed').map((p) => [(p as any).reqId as string, p as Extract<Patch, { kind: 'changed' }>]));
  const added = new Map(V2_PATCHES.filter((p) => p.kind === 'added').map((p) => [(p as any).reqId as string, p as Extract<Patch, { kind: 'added' }>]));
  const removed = new Set(V2_PATCHES.filter((p) => p.kind === 'removed').map((p) => (p as any).reqId as string));
  for (const [id, r1] of m1) {
    const r2 = m2.get(id);
    if (removed.has(id)) { check(!r2, `${id} should be removed in v2`); continue; }
    if (!r2) { failures.push(`${id} missing from v2 but not listed as removed`); continue; }
    if (changed.has(id)) {
      const p = changed.get(id)!;
      check(r2.text === r1.text.replace(plain(p.from), plain(p.to)) && r2.text !== r1.text, `${id} v2 text is not the listed rewording`);
      check(r1.priority === r2.priority, `${id} priority changed unexpectedly`);
      check(tokenSimilarity(r1.text, r2.text) >= 0.6, `${id} rewording falls below the 0.6 similarity threshold`);
    } else check(r1.text === r2.text && r1.priority === r2.priority, `${id} differs between v1 and v2 but is not listed in CHANGES`);
  }
  for (const [id, r2] of m2) {
    if (m1.has(id)) continue;
    const p = added.get(id);
    check(!!p && plain(p.text) === r2.text && p.priority === r2.priority, `${id} appears in v2 but is not listed as added (or text differs)`);
  }
  for (const id of added.keys()) check(m2.has(id), `${id} listed as added but missing from v2`);

  // Whole-document paragraph diff: nothing else may differ.
  const actualRemoved: string[] = []; const actualAdded: string[] = [];
  for (const part of diffArrays(p1, p2)) { if (part.removed) actualRemoved.push(...part.value); else if (part.added) actualAdded.push(...part.value); }
  const expRemoved: string[] = []; const expAdded: string[] = [];
  for (const p of V2_PATCHES) {
    if (p.kind === 'document-control' && p.op === 'replace-line') { expRemoved.push(p.match.replace('!meta ', '')); expAdded.push(p.line.replace('!meta ', '')); }
    if (p.kind === 'document-control' && p.op === 'insert-after-line') expAdded.push(...splitRow(p.line).map(plain));
    if (p.kind === 'changed') { const t = m1.get(p.reqId)!.text; expRemoved.push(t); expAdded.push(t.replace(plain(p.from), plain(p.to))); }
    if (p.kind === 'added') expAdded.push(p.reqId, plain(p.text), p.priority);
    if (p.kind === 'removed') { const r = m1.get(p.reqId)!; expRemoved.push(p.reqId, r.text, r.priority); }
  }
  const norm = (rem: string[], add: string[]) => { const r = multisetMinus(rem, add); const a = multisetMinus(add, rem); return { r: r.sort(), a: a.sort() }; };
  const act = norm(actualRemoved, actualAdded); const exp = norm(expRemoved, expAdded);
  check(JSON.stringify(act) === JSON.stringify(exp), `v1/v2 paragraph diff does not match CHANGES.\n  actual removed: ${JSON.stringify(act.r)}\n  expected removed: ${JSON.stringify(exp.r)}\n  actual added: ${JSON.stringify(act.a)}\n  expected added: ${JSON.stringify(exp.a)}`);
  report.push(`BRD v1 -> v2 diff: ${actualRemoved.length} paragraphs removed, ${actualAdded.length} added; matches the patch list: ${JSON.stringify(act) === JSON.stringify(exp)}`);
  report.push(`Requirements: v1 ${m1.size}, v2 ${m2.size}`);
}

async function verifyDocx(file: string, minWords: number): Promise<void> {
  const html = (await mammoth.convertToHtml({ path: path.join(FILES, file) })).value;
  const paras = await docxParagraphs(path.join(FILES, file));
  const words = paras.join(' ').split(/\s+/).filter(Boolean).length;
  const h = (tag: string) => (html.match(new RegExp(`<${tag}[ >]`, 'g')) ?? []).length;
  check(words >= minWords, `${file}: only ${words} words`);
  check(h('h1') > 0 && h('h2') > 0, `${file}: headings not recognised as heading styles`);
  check(h('table') > 0, `${file}: no tables`);
  report.push(`${file}: ${words} words, ${h('h1')} h1, ${h('h2')} h2, ${h('h3')} h3, ${h('table')} tables, ${h('li')} list items, ${paras.length} paragraphs`);
}

async function verifyWorkbooks(brdMd: string): Promise<void> {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.readFile(path.join(FILES, FILE_NAMES.reqSheet));
  const ws = wb.getWorksheet('Requirements');
  const cm = wb.getWorksheet('Capability Map');
  check(!!ws && !!cm, 'Requirements workbook sheets missing');
  if (ws && cm) {
    const header = (ws.getRow(1).values as unknown[]).slice(1);
    check(JSON.stringify(header) === JSON.stringify(['Capability No', 'Capability', 'Sub-capability', 'Req ID', 'Requirement', 'Priority', 'Source (BRD section)', 'Owner role']), 'Requirements sheet header is wrong');
    const ids: string[] = []; const caps = new Set<string>();
    ws.eachRow((r, n) => { if (n > 1) { ids.push(String(r.getCell(4).value)); caps.add(String(r.getCell(1).value)); check(['Must', 'Should', 'Could'].includes(String(r.getCell(6).value)), `Bad priority on ${r.getCell(4).value}`); } });
    const brdIds = requirementRows(brdMd).map((r) => r.id);
    const extra = ids.filter((id) => !brdIds.includes(id));
    check(brdIds.every((id) => ids.includes(id)), 'Requirements sheet is missing BRD ids');
    check(extra.length === 4, `Requirements sheet should have 4 rows the BRD lacks, has ${extra.length}`);
    check(JSON.stringify([...caps].sort()) === JSON.stringify(['1.0', '2.0', '3.0', '4.0', '5.0', '6.0', '7.0']), 'Capability numbers are not 1.0 to 7.0');
    report.push(`${FILE_NAMES.reqSheet}: ${ids.length} requirement rows (${brdIds.length} from BRD v1 plus ${extra.join(', ')}); ${cm.rowCount - 1} capability map rows`);
  }
  const lw = new ExcelJS.Workbook();
  await lw.xlsx.readFile(path.join(FILES, FILE_NAMES.layoutNext));
  for (const [sheet] of LAYOUT_SHEETS) {
    const s = lw.getWorksheet(sheet);
    if (!s) { failures.push(`Layout sheet ${sheet} missing`); continue; }
    let expectStart = 1; let total = 0; let rows = 0;
    s.eachRow((r, n) => {
      if (n === 1) return;
      rows++;
      const start = Number(r.getCell(3).value); const end = Number(r.getCell(4).value); const len = Number(r.getCell(5).value);
      check(start === expectStart, `${sheet} field ${r.getCell(1).value} starts at ${start}, expected ${expectStart}`);
      check(end - start + 1 === len, `${sheet} field ${r.getCell(1).value} end/length mismatch`);
      check(['AN', 'N', 'DT'].includes(String(r.getCell(6).value)), `${sheet} field ${r.getCell(1).value} bad type`);
      expectStart = end + 1; total += len;
    });
    check(total === 300 && expectStart === 301, `${sheet} totals ${total}, not 300`);
    report.push(`${FILE_NAMES.layoutNext} / ${sheet}: ${rows} fields, contiguous 1-${expectStart - 1}, total ${total} bytes`);
  }
  const lg = new ExcelJS.Workbook();
  await lg.xlsx.readFile(path.join(FILES, FILE_NAMES.layoutLegacy));
  const lf = lg.getWorksheet('Fields');
  check(!!lf && lf.rowCount - 1 === 22, 'Legacy layout should have 22 fields');
  report.push(`${FILE_NAMES.layoutLegacy}: ${lf ? lf.rowCount - 1 : 0} fields, sheets ${lg.worksheets.map((w) => w.name).join(', ')}`);
}

function verifyDrawio(): void {
  const xml = fs.readFileSync(path.join(FILES, FILE_NAMES.flow), 'utf8');
  check(XMLValidator.validate(xml) === true, 'draw.io file is not well-formed XML');
  const doc = new XMLParser({ ignoreAttributes: false, attributeNamePrefix: '' }).parse(xml);
  const cells: any[] = doc.mxfile.diagram.mxGraphModel.root.mxCell;
  const lanes = cells.filter((c) => String(c.style ?? '').startsWith('swimlane'));
  const vertices = cells.filter((c) => c.vertex === '1' && !String(c.style ?? '').startsWith('swimlane') && c.id !== 'title');
  const edges = cells.filter((c) => c.edge === '1');
  const ids = new Set(cells.map((c) => c.id));
  check(lanes.length === 4, `draw.io: ${lanes.length} swimlanes`);
  check(vertices.length >= 12, `draw.io: only ${vertices.length} steps`);
  check(edges.every((e) => ids.has(e.source) && ids.has(e.target)), 'draw.io: dangling connector');
  check(edges.some((e) => e.value === 'Resubmit'), 'draw.io: missing the manual reject loop');
  report.push(`${FILE_NAMES.flow}: ${lanes.length} swimlanes (${lanes.map((l) => l.value).join(', ')}), ${vertices.length} steps, ${edges.length} connectors`);
}

function verifyResults(): void {
  const manifest: ResultsManifestEntry[] = JSON.parse(fs.readFileSync(path.join(RESULTS, 'manifest.json'), 'utf8'));
  check(manifest.length === 12, `results manifest has ${manifest.length} runs`);
  check(manifest.filter((m) => m.format === 'cucumber-json').length === 1, 'exactly one Cucumber run expected');
  const parser = new XMLParser({ ignoreAttributes: false, attributeNamePrefix: '', isArray: (n) => n === 'testsuite' || n === 'testcase' });
  const seen = new Map<string, string[]>(); // TC id -> status per run ('' when absent)
  const per: string[] = [];
  manifest.forEach((m, runIdx) => {
    check(m.file.startsWith(m.date), `${m.file} does not start with its date`);
    const raw = fs.readFileSync(path.join(RESULTS, m.file), 'utf8');
    const statuses: [string, string][] = [];
    if (m.format === 'junit') {
      check(XMLValidator.validate(raw) === true, `${m.file} is not well-formed XML`);
      const doc = parser.parse(raw);
      for (const s of doc.testsuites.testsuite) for (const tc of s.testcase) statuses.push([tc.name, tc.failure ? 'failed' : tc.skipped !== undefined ? 'skipped' : 'passed']);
    } else if (m.format === 'playwright-json') {
      const doc = JSON.parse(raw);
      check(!!doc.config && Array.isArray(doc.suites) && !!doc.stats && Array.isArray(doc.errors), `${m.file} lacks config/suites/stats/errors`);
      const walk = (suite: any) => { for (const sp of suite.specs ?? []) for (const t of sp.tests) { const last = t.results[t.results.length - 1]; check(typeof last.duration === 'number' && typeof last.startTime === 'string' && typeof last.status === 'string', `${m.file}: result shape`); statuses.push([sp.title, t.status === 'expected' ? 'passed' : t.status === 'flaky' ? 'flaky' : t.status === 'skipped' ? 'skipped' : 'failed']); } for (const c of suite.suites ?? []) walk(c); };
      doc.suites.forEach(walk);
      const st = doc.stats;
      check(st.expected + st.unexpected + st.flaky + st.skipped === statuses.length, `${m.file}: stats do not add up`);
    } else {
      const doc = JSON.parse(raw);
      for (const f of doc) for (const el of f.elements) statuses.push([el.name, el.steps.some((s: any) => s.result.status === 'failed') ? 'failed' : el.steps.every((s: any) => s.result.status === 'skipped') ? 'skipped' : 'passed']);
    }
    for (const [name, st] of statuses) {
      const id = /^(TC-\d{4}) \S/.exec(name)?.[1];
      check(!!id, `${m.file}: test title without leading TC id: ${name}`);
      if (!id) continue;
      if (!seen.has(id)) seen.set(id, Array(12).fill(''));
      seen.get(id)![runIdx] = st;
    }
    const c = (s: string) => statuses.filter((x) => x[1] === s).length;
    per.push(`run ${runIdx + 1} ${m.format}: executed ${statuses.length}, passed ${c('passed')}, failed ${c('failed')}, flaky ${c('flaky')}, skipped ${c('skipped')}`);
  });
  const { testIds } = resultsTestModel();
  const never = testIds.filter((id) => !seen.has(id));
  check(never.length === 5, `expected 5 never-run tests, found ${never.length}`);
  // A flip is a change between passed and not passed (failed, or Playwright's flaky = failed then passed on retry).
  // A flip is a change between passed and not passed. Playwright's "flaky" (failed, then passed on retry)
  // is checked under both readings: as a failure and as a pass.
  const flipsWith = (flakyIsPass: boolean) => (xs: string[]) => { const e = xs.filter((x) => x === 'passed' || x === 'failed' || x === 'flaky').map((x) => x === 'passed' || (flakyIsPass && x === 'flaky')); return e.slice(1).filter((v, i) => v !== e[i]).length; };
  const flaky = [...seen.entries()].filter(([, xs]) => flipsWith(false)(xs) >= 3).map(([id]) => id);
  const flakyAlt = [...seen.entries()].filter(([, xs]) => flipsWith(true)(xs) >= 3).map(([id]) => id);
  check(flaky.length === 3, `expected 3 tests that flip pass/fail repeatedly (flaky read as fail), found ${flaky.length}`);
  check(JSON.stringify(flakyAlt) === JSON.stringify(flaky), `flaky tests differ when Playwright "flaky" is read as a pass: ${flakyAlt.join(', ')}`);
  // The load-to-core cluster (first 8 tests of capability 4.x in the default model) fails until run 9.
  const { capabilitiesByTest } = resultsTestModel();
  const cluster = testIds.filter((id) => topOf(capabilitiesByTest[id]) === '4').slice(0, 8);
  for (const id of cluster) {
    const xs = seen.get(id) ?? [];
    xs.forEach((st, i) => { if (st === 'passed' || st === 'failed') check(st === (i + 1 < 9 ? 'failed' : 'passed'), `load-to-core ${id} is ${st} in run ${i + 1}`); });
  }
  report.push(...per);
  report.push(`never run: ${never.join(', ')}; flaky (3+ flips): ${flaky.join(', ')}`);
}

async function verifyAll(): Promise<void> {
  const v1 = readSrc('brd-v1.md');
  const v2 = applyPatches(v1, V2_PATCHES);
  for (const f of Object.values(FILE_NAMES)) check(fs.existsSync(path.join(FILES, f)), `missing files/${f}`);
  await verifyDocx(FILE_NAMES.brdV1, 3800);
  await verifyDocx(FILE_NAMES.brdV2, 3800);
  await verifyDocx(FILE_NAMES.techSpec, 2000);
  await verifyBrdVersions(v1, v2);
  await verifyWorkbooks(v1);
  verifyDrawio();
  verifyResults();
  const sample = JSON.parse(fs.readFileSync(path.join(SAMPLE, 'sample.json'), 'utf8'));
  for (const f of [...sample.files, ...sample.laterVersions]) check(fs.existsSync(path.join(SAMPLE, f.file)), `sample.json lists missing ${f.file}`);
  check(sample.files.filter((f: any) => f.primary).length === 1, 'sample.json must have exactly one primary file');
  check(fs.readFileSync(path.join(SAMPLE, 'CHANGES-v1-to-v2.md'), 'utf8') === changesMarkdown(v1, v2), 'CHANGES-v1-to-v2.md is out of date');
  console.log(report.map((r) => `  ${r}`).join('\n'));
  if (failures.length) {
    console.error(`\nVerification FAILED (${failures.length}):\n${failures.map((f) => `  - ${f}`).join('\n')}`);
    process.exitCode = 1;
  } else console.log('\nVerification passed.');
}

// =====================================================================================
// Build
// =====================================================================================

async function buildAll(): Promise<void> {
  fs.mkdirSync(FILES, { recursive: true });
  const v1 = readSrc('brd-v1.md');
  const v2 = applyPatches(v1, V2_PATCHES);
  const brdMeta = { title: 'Business Requirements Document: Inbound Eligibility File Intake Modernisation', subject: 'Harborview Health Plan eligibility intake', headerText: 'Harborview Health Plan | BRD: Inbound Eligibility File Intake Modernisation' };
  fs.writeFileSync(path.join(FILES, FILE_NAMES.brdV1), await markdownToDocx(v1, brdMeta));
  fs.writeFileSync(path.join(FILES, FILE_NAMES.brdV2), await markdownToDocx(v2, brdMeta));
  fs.writeFileSync(path.join(SAMPLE, 'CHANGES-v1-to-v2.md'), changesMarkdown(v1, v2));
  fs.writeFileSync(path.join(FILES, FILE_NAMES.techSpec), await markdownToDocx(readSrc('techspec-prior.md'), { title: 'Technical Specification: Eligibility Intake for PlanCore 6', subject: 'Prior-generation eligibility intake', headerText: 'Harborview Health Plan | CS-TS-ELG-014 Eligibility Intake for PlanCore 6' }));
  await buildRequirementsWorkbook(v1, path.join(FILES, FILE_NAMES.reqSheet));
  await buildNextGenLayout(path.join(FILES, FILE_NAMES.layoutNext));
  await buildLegacyLayout(path.join(FILES, FILE_NAMES.layoutLegacy));
  fs.writeFileSync(path.join(FILES, FILE_NAMES.flow), buildDrawio());
  fs.copyFileSync(path.join(SRC, 'Kickoff-Meeting-Notes.md'), path.join(FILES, FILE_NAMES.notes));
  fs.copyFileSync(path.join(SRC, 'Companion-Guide-Excerpt.md'), path.join(FILES, FILE_NAMES.guide));
  buildResultsDefault();
  fs.writeFileSync(path.join(SAMPLE, 'sample.json'), JSON.stringify(sampleManifest(), null, 2) + '\n');
  console.log(`Built sample into ${path.relative(process.cwd(), SAMPLE) || SAMPLE}`);
}

/**
 * The test model the results are generated for: the recorded pipeline run's real test cases when
 * results/test-model.json exists (written when the sample was recorded live), else the default 120 ids.
 */
export function resultsTestModel(): { testIds: string[]; capabilitiesByTest: Record<string, string>; titles: Record<string, string> } {
  const file = path.join(RESULTS, 'test-model.json');
  if (fs.existsSync(file)) return JSON.parse(fs.readFileSync(file, 'utf8'));
  return defaultTestModel();
}

function buildResultsDefault(): void {
  const m = resultsTestModel();
  const story = generateResults(m.testIds, m.capabilitiesByTest, RESULTS, { titles: m.titles });
  console.log(`Results: load-to-core cluster ${story.loadCluster.join(', ')}; flaky ${story.flaky.join(', ')}; never run ${story.neverRun.join(', ')}`);
}

const isCli = !!process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isCli) {
  const args = new Set(process.argv.slice(2));
  if (args.has('--results-only')) buildResultsDefault();
  else {
    if (!args.has('--verify-only')) await buildAll();
    await verifyAll();
  }
}
