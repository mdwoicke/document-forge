// Word export: title page, a table of contents with page numbers and links, heading styles, real bulleted and
// numbered lists, tables with fixed column widths (no word cut across lines), repeating header rows, rows kept whole,
// landscape sections for wide tables and diagrams, "Page X of Y" footers, amber assumptions and question boxes.
import {
  Document, Packer, Paragraph, TextRun, HeadingLevel, Table, TableRow, TableCell, WidthType, ShadingType, BorderStyle,
  Header, Footer, PageNumber, AlignmentType, TableOfContents, PageBreak, PageOrientation, TableLayoutType, TextDirection,
  HeightRule, LevelFormat, ImageRun, SectionType,
  type ParagraphChild, type FileChild, type ISectionOptions,
} from 'docx';
import { estimatePageNumbersWith } from 'docx/layout';
import type { DocBlock, DocModel } from '../../../shared/types.ts';
import {
  INTERNAL_LINE, TONE_LABEL, STEP_COLUMNS, stepRows, flowForMermaid, versionOf, dateOf, pageSizeOf, PAGE_POINTS,
  sourcesNote, listSourcesNote, prepareTable, headingsAbove, isCompact, calloutRag, RAG_COLOURS, prepareRows, type ExportOptions, type PreparedTable,
} from './common.ts';
import { fitTable, wrap, helveticaMeasure, landscapeBlocks, rotatedLines, type ColumnFit } from './layout.ts';
import {
  renderDiagrams, beyondDrawing, TOO_LARGE_NOTE, diagramPlacements, leadInStart, inLeadIn, diagramTitle, diagramCaption, smallDiagramNote,
  type Diagram, type Placement, type PagePoints,
} from './diagram.ts';
import { isReplyTable, replyLandscape } from './pack.ts';
import { packOpening, replyTableDocx, packRunning } from './pack-docx.ts';

const FONT = 'Calibri';
const MONO = 'Consolas';
const AMBER = 'D97706';
const GREY = '6B7280';
const HEADER_FILL = 'E5E7EB';
/** Light amber behind assumptions and assumed rows (Word's highlight colours have no amber, so shading is used). */
const AMBER_FILL = 'FDDCA5';
const amberShade = { type: ShadingType.CLEAR, fill: AMBER_FILL, color: 'auto' } as const;
const MARGIN_TW = 1440;            // one inch, the default margins
const CELL_PAD_PT = 5.4;           // Word's default left and right cell margins (108 twips)
const TABLE_SIZES = [9, 8, 7.5, 7]; // points
const LEADING = 1.22;
const BULLETS = 'df-bullet';
const NUMBERS = 'df-number';

// Calibri is narrower than Helvetica on average but not for every letter ("Medium" is about as wide), so Word tables
// measure with Helvetica's full widths and keep a point of slack on each side of a cell.
const measure = helveticaMeasure(1);
const FIT_PAD_PT = CELL_PAD_PT + 1;

interface Ctx {
  opts: ExportOptions;
  /** Content width and height in points, portrait. */
  pw: number;
  ph: number;
  tables: Map<number, { t: PreparedTable; fit: ColumnFit }>;
  steps: Map<number, { t: PreparedTable; fit: ColumnFit }>;
  diagrams: Map<string, Diagram | null>;
  /** Where each drawn diagram goes (by block index): the rule shared with the PDF. */
  place: Map<number, Placement>;
  page: PagePoints;
  figures: number;
  listCount: number;
  /** A share pack's opening (shared/share.ts): its own first page, reply tables and running header. */
  pack?: DocModel['pack'];
}

function sourcesRun(note: string): TextRun[] {
  return note ? [new TextRun({ text: `  ${note}`, size: 16, color: GREY })] : [];
}

function textRuns(text: string, assumption?: boolean, extra: { bold?: boolean; font?: string; size?: number } = {}): TextRun[] {
  const lines = (text ?? '').split(/\r?\n/);
  return lines.map((line, i) => new TextRun({ text: line, break: i > 0 ? 1 : undefined, shading: assumption ? amberShade : undefined, ...extra }));
}

const thin = { style: BorderStyle.SINGLE, size: 4, color: 'CBD5E1' };

function fitFor(ctx: Ctx, t: PreparedTable): { t: PreparedTable; fit: ColumnFit } {
  return { t, fit: fitTable(t, { portrait: ctx.pw, landscape: ctx.ph, sizes: TABLE_SIZES, pad: FIT_PAD_PT, measure, leading: LEADING }) };
}

function tableOf(ctx: Ctx, L: { t: PreparedTable; fit: ColumnFit }): Table {
  const { t, fit } = L;
  const half = Math.round(fit.size * 2);
  const tw = fit.widths.map((w) => Math.max(200, Math.floor(w * 20)));
  const lh = fit.size * LEADING;
  const bodyH = (fit.landscape ? ctx.pw : ctx.ph) - 40;
  const space = measure(' ', fit.size, false);
  const lineCount = (cells: string[]) => Math.max(1, ...cells.map((c, i) => wrap(c ?? '', fit.widths[i] - CELL_PAD_PT * 2, (w) => measure(w, fit.size, false), space).length));
  const rotated = fit.rotate.some(Boolean);
  const header = new TableRow({
    tableHeader: true,
    cantSplit: true,
    ...(rotated ? { height: { value: Math.ceil((fit.rotatedHeight + 8) * 20), rule: HeightRule.ATLEAST } } : {}),
    children: t.columns.map((c, i) => new TableCell({
      width: { size: tw[i], type: WidthType.DXA },
      shading: { type: ShadingType.CLEAR, fill: HEADER_FILL, color: 'auto' },
      ...(fit.rotate[i] ? { textDirection: TextDirection.BOTTOM_TO_TOP_LEFT_TO_RIGHT } : {}),
      children: fit.rotate[i]
        ? [new Paragraph({ keepNext: true, keepLines: true, children: rotatedLines(c, fit.size, measure).map((l, k) => new TextRun({ text: l, bold: true, size: half, break: k ? 1 : undefined })) })]
        : [new Paragraph({ keepNext: true, children: [new TextRun({ text: c, bold: true, size: half })] })],
    })),
  });
  const body = t.rows.map((r, n) => {
    // the heading, the header row and the first two rows stay together; a row is kept whole unless taller than a page
    // (and the last row does not stand alone on a page)
    const keep = (n < 1 && t.rows.length > 1) || (t.rows.length > 3 && n === t.rows.length - 2);
    const tall = lineCount(r.cells) * lh + 8 > bodyH * 0.5;
    return new TableRow({
      cantSplit: !tall,
      children: t.columns.map((_, i) => new TableCell({
        width: { size: tw[i], type: WidthType.DXA },
        shading: r.assumption ? { type: ShadingType.CLEAR, fill: AMBER_FILL, color: 'auto' } : undefined,
        children: [new Paragraph({ keepNext: keep, children: textRuns(r.cells[i] ?? '', false, { size: half }) })],
      })),
    });
  });
  return new Table({
    width: { size: tw.reduce((a, b) => a + b, 0), type: WidthType.DXA },
    columnWidths: tw,
    layout: TableLayoutType.FIXED,
    borders: { top: thin, bottom: thin, left: thin, right: thin, insideHorizontal: thin, insideVertical: thin },
    rows: [header, ...body],
  });
}

function boxed(children: ParagraphChild[], color: string, fill: string): Paragraph {
  const b = { style: BorderStyle.SINGLE, size: 12, color, space: 6 };
  return new Paragraph({
    children,
    border: { top: b, bottom: b, left: b, right: b },
    shading: { type: ShadingType.CLEAR, fill, color: 'auto' },
    spacing: { before: 120, after: 120 },
  });
}

/** A short paragraph directly before a table, list or diagram stays on its page. */
function introduces(blocks: DocBlock[], i: number): boolean {
  const b = blocks[i];
  const next = blocks[i + 1];
  return !!b && b.t === 'p' && b.text.length <= 400 && !!next && (next.t === 'table' || next.t === 'list' || next.t === 'mermaid');
}

/**
 * A diagram whole on one page, at the size the shared placement rule gives it (the same as in the PDF), kept with its
 * caption; a diagram below the legibility floor gets a note under the caption.
 */
function picture(ctx: Ctx, d: Diagram, P: Placement, title: string, breakBefore: boolean): Paragraph[] {
  const k = P.scale / 0.75; // ImageRun sizes are in CSS pixels
  ctx.figures += 1;
  const caption = diagramCaption(ctx.figures, title);
  const out = [
    new Paragraph({
      alignment: AlignmentType.CENTER,
      keepNext: true,
      pageBreakBefore: breakBefore || undefined,
      spacing: { before: 120, after: 60 },
      children: [new ImageRun({ type: 'png', data: d.png, transformation: { width: Math.round(d.width * k), height: Math.round(d.height * k) }, altText: { name: caption, title: caption, description: caption } })],
    }),
    new Paragraph({
      alignment: AlignmentType.CENTER,
      keepNext: P.small,
      spacing: { after: P.small ? 0 : 160 },
      children: [new TextRun({ text: caption, italics: true, size: 18, color: '475569' })],
    }),
  ];
  if (P.small) out.push(new Paragraph({ alignment: AlignmentType.CENTER, spacing: { after: 160 }, children: [new TextRun({ text: smallDiagramNote(title), italics: true, size: 18, color: '475569' })] }));
  return out;
}

/** What stands in for a diagram that is not drawn. */
function diagramNote(code: string): string {
  if (beyondDrawing(code)) return `${TOO_LARGE_NOTE} The tables in this document list the same items and their links.`;
  return 'The diagram could not be drawn for this export. Its source is listed in the appendix "Diagram sources".';
}

function blockToDocx(ctx: Ctx, blocks: DocBlock[], i: number, breakBefore = false): FileChild[] {
  const b = blocks[i];
  switch (b.t) {
    case 'h': {
      const heading = b.level === 1 ? HeadingLevel.HEADING_1 : b.level === 2 ? HeadingLevel.HEADING_2 : HeadingLevel.HEADING_3;
      return [new Paragraph({ heading, keepNext: true, pageBreakBefore: breakBefore || undefined, children: [new TextRun(b.text)] })];
    }
    case 'p':
      return [new Paragraph({
        keepNext: introduces(blocks, i) || inLeadIn(blocks, i),
        // (a pack's paragraphs are short notes to the reader: none is split across pages)
        ...(ctx.pack && b.text.length < 1200 ? { keepLines: true } : {}),
        pageBreakBefore: breakBefore || undefined,
        children: [...(b.assumption ? [new TextRun({ text: 'Assumption: ', bold: true, shading: amberShade })] : []), ...textRuns(b.text, b.assumption), ...sourcesRun(sourcesNote(b.refs, [b.text, ...headingsAbove(blocks, i)]))],
        spacing: { after: 120 },
      })];
    case 'list': {
      const instance = ++ctx.listCount;
      const out: FileChild[] = b.items.map((it, n) => new Paragraph({
        numbering: { reference: b.ordered ? NUMBERS : BULLETS, level: 0, instance },
        keepNext: b.items.length <= 8 ? n < b.items.length - 1 : n === 0, // a short list stays on one page
        children: [
          ...(it.assumption ? [new TextRun({ text: 'Assumption: ', bold: true, shading: amberShade })] : []),
          ...textRuns(it.text, it.assumption),
        ],
        spacing: { after: 60 },
      }));
      const note = listSourcesNote(b, headingsAbove(blocks, i));
      if (note) out.push(new Paragraph({ indent: { left: 360 }, spacing: { after: 120 }, children: [new TextRun({ text: note, size: 16, color: GREY })] }));
      else out.push(new Paragraph({ spacing: { after: 60 }, children: [] }));
      return out;
    }
    case 'table':
      if (isReplyTable(b)) return replyTableDocx(b, replyLandscape(b) ? ctx.ph : ctx.pw, ctx.pack?.kind);
      return [tableOf(ctx, ctx.tables.get(i)!), new Paragraph({ children: [] })];
    case 'mermaid': {
      const out: FileChild[] = [];
      const d = ctx.diagrams.get(b.code);
      const flow = flowForMermaid(blocks, i, ctx.opts);
      const P = ctx.place.get(i);
      if (d && P) out.push(...picture(ctx, d, P, diagramTitle(b.code, headingsAbove(blocks, i).at(-1)), breakBefore));
      else if (!flow) out.push(boxed([new TextRun({ text: 'Note: ', bold: true }), new TextRun(diagramNote(b.code))], '94A3B8', 'F8FAFC'));
      if (flow) {
        out.push(new Paragraph({ children: [new TextRun({ text: `Steps of ${flow.id} ${flow.title}`, bold: true })], keepNext: true }));
        out.push(tableOf(ctx, ctx.steps.get(i)!), new Paragraph({ children: [] }));
      }
      return out;
    }
    case 'callout': {
      const rag = calloutRag(b);
      const label = rag ? 'Status' : TONE_LABEL[b.tone] ?? 'Note';
      const color = rag ? RAG_COLOURS[rag].border : b.tone === 'question' ? AMBER : b.tone === 'risk' ? 'DC2626' : b.tone === 'assumption' ? AMBER : '94A3B8';
      const fill = rag ? RAG_COLOURS[rag].fill : b.tone === 'question' ? 'FFFBEB' : b.tone === 'assumption' ? AMBER_FILL : b.tone === 'risk' ? 'FEF2F2' : 'F8FAFC';
      return [boxed([
        new TextRun({ text: `${label}: `, bold: true, shading: b.tone === 'assumption' && !rag ? amberShade : undefined }),
        ...textRuns(b.text, false), ...sourcesRun(sourcesNote(b.refs, [b.text, ...headingsAbove(blocks, i)])),
      ], color, fill)];
    }
  }
  return [];
}

function listLevel(format: (typeof LevelFormat)[keyof typeof LevelFormat], text: string) {
  return { level: 0, format, text, alignment: AlignmentType.LEFT, style: { paragraph: { indent: { left: 720, hanging: 360 } } } };
}

function buildDocument(model: DocModel, opts: ExportOptions, ctx: Ctx, withEstimator: boolean): Document {
  ctx.listCount = 0;
  ctx.figures = 0;
  const version = versionOf(model, opts);
  const pt = PAGE_POINTS[pageSizeOf(opts)];
  const pageW = Math.round(pt.width * 20);
  const pageH = Math.round(pt.height * 20);
  const pack = model.pack;
  const compact = !pack && isCompact(model);
  const titleBlock: FileChild[] = [
    new Paragraph({ children: [new TextRun({ text: model.title, bold: true, size: 40, color: '1F3A5F' })], spacing: { after: 60 } }),
    new Paragraph({ children: [new TextRun({ text: `${opts.projectName} (${opts.projectKey})`, size: 22 })], spacing: { after: 40 } }),
    new Paragraph({
      children: [new TextRun({ text: `Version ${version}  |  ${dateOf(model, opts)}  |  ${INTERNAL_LINE}`, size: 17, color: GREY })],
      border: { bottom: { style: BorderStyle.SINGLE, size: 6, color: 'CBD5E1', space: 4 } },
      spacing: { after: 240 },
    }),
  ];
  // a share pack opens with a letter-style page and has no contents page
  // a pack whose reply tables want landscape pages has all its pages after the opening in landscape (a new section
  // then starts the next page, so the opening's own page break is left out)
  const packWide = !!pack && model.blocks.some((b) => isReplyTable(b) && replyLandscape(b));
  const title: FileChild[] = pack ? packOpening(pack, ctx.pw).slice(0, packWide && model.blocks.length ? -1 : undefined) : compact ? titleBlock : [
    new Paragraph({ children: [], spacing: { before: 2400 } }),
    new Paragraph({ alignment: AlignmentType.CENTER, children: [new TextRun({ text: model.title, bold: true, size: 56 })], spacing: { after: 400 } }),
    new Paragraph({ alignment: AlignmentType.CENTER, children: [new TextRun({ text: `${opts.projectName} (${opts.projectKey})`, size: 32 })], spacing: { after: 200 } }),
    new Paragraph({ alignment: AlignmentType.CENTER, children: [new TextRun({ text: `Version ${version}`, size: 24 })] }),
    new Paragraph({ alignment: AlignmentType.CENTER, children: [new TextRun({ text: dateOf(model, opts), size: 24 })], spacing: { after: 1200 } }),
    new Paragraph({ alignment: AlignmentType.CENTER, children: [new TextRun({ text: INTERNAL_LINE, italics: true, color: GREY })] }),
    new Paragraph({ children: [new PageBreak()] }),
    new Paragraph({ children: [new TextRun({ text: 'Contents', bold: true, size: 32, color: '1F2937' })], spacing: { after: 200 } }),
    new TableOfContents('Contents', { hyperlink: true, headingStyleRange: '1-3' }),
    new Paragraph({ children: [new PageBreak()] }),
  ];

  // body, split into portrait and landscape runs
  const blocks = model.blocks;
  const plan = pack ? blocks.map(() => packWide) : landscapeBlocks(blocks as { t: string; text?: string }[], (k) => {
    const b = blocks[k];
    if (!b) return false;
    if (b.t === 'table') return !!ctx.tables.get(k)?.fit.landscape;
    if (b.t === 'mermaid') return !!ctx.place.get(k)?.landscape;
    return false;
  });
  // a diagram that is small in print starts a page of its own, its heading and lead-in with it
  const ownPage = new Set([...ctx.place].filter(([, P]) => P.small).map(([i]) => leadInStart(blocks, i)));
  const runs: { landscape: boolean; children: FileChild[] }[] = [{ landscape: false, children: [...title] }];
  blocks.forEach((_, i) => {
    let run = runs[runs.length - 1];
    if (run.landscape !== plan[i]) {
      // the first body block may share the contents' section only when it is portrait
      run = { landscape: plan[i], children: [] };
      runs.push(run);
    }
    // (a new section and the first body block already start a page)
    run.children.push(...blockToDocx(ctx, blocks, i, ownPage.has(i) && i > 0 && run.children.length > 0));
  });
  if (!blocks.length) runs[0].children.push(new Paragraph({ children: [new TextRun('This document has no content yet.')] }));
  const missing = blocks.filter((b, i) => b.t === 'mermaid' && !ctx.diagrams.get(b.code) && !beyondDrawing(b.code) && !flowForMermaid(blocks, i, opts));
  if (missing.length) {
    let run = runs[runs.length - 1];
    if (run.landscape) { run = { landscape: false, children: [] }; runs.push(run); }
    run.children.push(new Paragraph({ heading: HeadingLevel.HEADING_1, pageBreakBefore: true, children: [new TextRun('Diagram sources')] }));
    for (const b of missing) {
      run.children.push(
        new Paragraph({ children: [new TextRun({ text: 'Diagram source (Mermaid)', bold: true, size: 18, color: GREY })], keepNext: true }),
        boxed(textRuns((b as { code: string }).code, false, { font: MONO, size: 14 }), 'CBD5E1', 'F3F4F6'),
      );
    }
  }

  const running = pack ? packRunning(pack, ctx.pw) : undefined;
  const wideRunning = pack ? packRunning(pack, ctx.ph) : undefined;
  const header = running ? running.header : new Header({ children: [new Paragraph({ alignment: AlignmentType.RIGHT, children: [new TextRun({ text: model.title, size: 16, color: GREY })] })] });
  const footer = running ? running.footer : new Footer({
    children: [new Paragraph({
      alignment: AlignmentType.CENTER,
      children: [new TextRun({ children: ['Page ', PageNumber.CURRENT, ' of ', PageNumber.TOTAL_PAGES], size: 16, color: GREY })],
    })],
  });
  const sections: ISectionOptions[] = runs.filter((r, k) => k === 0 || r.children.length).map((r, k) => ({
    properties: {
      ...(k === 0 ? { titlePage: !compact } : { type: SectionType.NEXT_PAGE }),
      page: {
        size: { width: pageW, height: pageH, orientation: r.landscape ? PageOrientation.LANDSCAPE : PageOrientation.PORTRAIT },
        margin: { top: MARGIN_TW, bottom: MARGIN_TW, left: MARGIN_TW, right: MARGIN_TW },
      },
    },
    headers: wideRunning && r.landscape ? { default: wideRunning.header } : k === 0 && !compact ? { default: header, first: running?.first ?? new Header({ children: [new Paragraph({ children: [] })] }) } : { default: header },
    footers: wideRunning && r.landscape ? { default: wideRunning.footer } : k === 0 && running ? { default: footer, first: footer } : k === 0 && !compact
      ? { default: footer, first: new Footer({ children: [new Paragraph({ alignment: AlignmentType.CENTER, children: [new TextRun({ text: INTERNAL_LINE, size: 16, color: GREY })] })] }) }
      : { default: footer },
    children: r.children,
  }));

  return new Document({
    creator: 'Document Forge',
    title: pack?.title ?? model.title,
    // a pack's reference is also its subject and keyword, so a reply can be matched to the pack it answers
    ...(pack ? { subject: pack.ref, keywords: pack.ref, description: `${pack.projectName}: ${pack.title} (${pack.ref})` } : { description: INTERNAL_LINE }),
    // (a pack needs no field update on open: its only fields are the page numbers, and Word would ask first)
    ...(pack ? {} : { features: { updateFields: true } }),
    ...(withEstimator ? { pageNumbers: estimatePageNumbersWith({ guess: true }) } : {}),
    numbering: {
      config: [
        { reference: BULLETS, levels: [listLevel(LevelFormat.BULLET, '•')] },
        { reference: NUMBERS, levels: [listLevel(LevelFormat.DECIMAL, '%1.')] },
      ],
    },
    styles: {
      default: {
        document: { run: { font: FONT, size: 21 } },
        heading1: { run: { font: FONT, size: 32, bold: true, color: '1F3A5F' }, paragraph: { spacing: { before: 360, after: 160 }, keepNext: true } },
        heading2: { run: { font: FONT, size: 26, bold: true, color: '1F3A5F' }, paragraph: { spacing: { before: 240, after: 120 }, keepNext: true } },
        heading3: { run: { font: FONT, size: 22, bold: true, color: '334155' }, paragraph: { spacing: { before: 200, after: 100 }, keepNext: true } },
      },
    },
    sections,
  });
}

/**
 * The contents page carries real page numbers, estimated at export time. On very large documents the estimator takes
 * many seconds; exports are cached by content, so that cost is paid once.
 * FORGE_DOCX_ESTIMATE_LIMIT (paragraphs and table rows) lets a test skip the estimate above a size; the document
 * then gets a plain contents field that Word fills with page numbers on open.
 */
function estimateLimit(): number {
  const v = Number(process.env.FORGE_DOCX_ESTIMATE_LIMIT);
  return Number.isFinite(v) && v > 0 ? v : Infinity;
}

function sizeOf(model: DocModel): number {
  return model.blocks.reduce((a, b) => a + (b.t === 'table' ? b.rows.length + 1 : b.t === 'list' ? b.items.length : 1), 0);
}

/** Lays out a Word document. `drawn` passes diagrams already drawn (a worker thread gets them from the main thread). */
export async function exportDocx(model: DocModel, opts: ExportOptions, drawn?: Map<string, Diagram | null>): Promise<Buffer> {
  const pt = PAGE_POINTS[pageSizeOf(opts)];
  const ctx: Ctx = { opts, pw: pt.width - (MARGIN_TW * 2) / 20, ph: pt.height - (MARGIN_TW * 2) / 20, tables: new Map(), steps: new Map(), diagrams: new Map(), place: new Map(), page: pt, figures: 0, listCount: 0 };
  ctx.pack = model.pack;
  model.blocks.forEach((b, i) => {
    // a reply table has its own layout, always on portrait pages
    if (b.t === 'table' && !isReplyTable(b)) ctx.tables.set(i, fitFor(ctx, prepareTable(b, headingsAbove(model.blocks, i))));
    if (b.t === 'mermaid') {
      const flow = flowForMermaid(model.blocks, i, opts);
      if (flow) ctx.steps.set(i, fitFor(ctx, prepareRows(STEP_COLUMNS, stepRows(flow))));
    }
  });
  ctx.diagrams = drawn ?? await renderDiagrams(model.blocks.filter((b) => b.t === 'mermaid').map((b) => (b as { code: string }).code));
  ctx.place = diagramPlacements(model.blocks, ctx.diagrams, pt);
  // a compact document has no contents page, so there are no page numbers to estimate
  if (model.pack || isCompact(model) || sizeOf(model) > estimateLimit()) return await Packer.toBuffer(buildDocument(model, opts, ctx, false));
  try {
    return await Packer.toBuffer(buildDocument(model, opts, ctx, true));
  } catch {
    // The page estimator could not lay the document out: fall back to a plain contents field Word fills on open.
    return await Packer.toBuffer(buildDocument(model, opts, ctx, false));
  }
}
