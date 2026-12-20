// Helpers shared by the exporters.
import type { DocBlock, DocModel, FlowData, GraphNode } from '../../../shared/types.ts';

export const INTERNAL_LINE = 'Internal delivery use only. Generated with Document Forge; review before use.';

export interface ExportOptions {
  projectName: string; projectKey: string; version?: number; date?: string /* ISO */; flows?: GraphNode<FlowData>[];
  /** 'Letter' (default) or 'A4'; FORGE_PAGE_SIZE sets the default. */
  pageSize?: string;
}

export function versionOf(model: DocModel, opts: ExportOptions): number {
  return opts.version ?? model.version;
}

export function dateOf(model: DocModel, opts: ExportOptions): string {
  return (opts.date ?? model.generatedAt ?? new Date().toISOString()).slice(0, 10);
}

export function refsSuffix(refs?: string[]): string {
  return refs && refs.length ? `Sources: [${refs.join(', ')}]` : '';
}

export const TONE_LABEL: Record<string, string> = { question: 'Question', assumption: 'Assumption', risk: 'Risk', info: 'Note' };

export const STEP_COLUMNS = ['Lane', 'Step', 'Change', 'Next'];

/** Rows for a readable step table of one flow. */
export function stepRows(flow: GraphNode<FlowData>): string[][] {
  const steps = flow.data?.steps ?? [];
  const byId = new Map(steps.map((s) => [s.id, s] as const));
  return steps.map((s) => [
    s.lane, s.label, s.change === 'unchanged' ? 'Unchanged' : s.change.toUpperCase(),
    (s.next ?? []).map((n) => `${byId.get(n.to)?.label ?? n.to}${n.label ? ` (${n.label})` : ''}`).join('; ') || 'None',
  ]);
}

/** The flow whose step table should be added after a mermaid block, if any (only when the next block is not a table). */
export function flowForMermaid(blocks: DocBlock[], i: number, opts: ExportOptions): GraphNode<FlowData> | undefined {
  const b = blocks[i];
  if (b.t !== 'mermaid' || !b.flowId) return undefined;
  if (blocks[i + 1]?.t === 'table') return undefined;
  return opts.flows?.find((f) => f.id === b.flowId);
}

/** Does a table have any row with refs (then exporters add a Sources column). */
export function tableHasRefs(b: Extract<DocBlock, { t: 'table' }>): boolean {
  return b.rows.some((r) => r.refs && r.refs.length);
}

// ---- page size -------------------------------------------------------------------------------------------------

export type PageSizeName = 'Letter' | 'A4';

/** The page size of Word and PDF exports: the option, else FORGE_PAGE_SIZE (letter or a4), else US Letter. */
export function pageSizeOf(opts: ExportOptions): PageSizeName {
  const raw = String(opts.pageSize ?? process.env.FORGE_PAGE_SIZE ?? '').trim().toLowerCase();
  return raw === 'a4' ? 'A4' : 'Letter';
}

/** Page size in points (portrait). */
export const PAGE_POINTS: Record<PageSizeName, { width: number; height: number }> = {
  Letter: { width: 612, height: 792 },
  A4: { width: 595.28, height: 841.89 },
};

// ---- source references -----------------------------------------------------------------------------------------

/** Internal section ids such as SEC-tech-spec-06 are not useful to a reader. */
const SECTION_ID = /^SEC-[A-Za-z0-9-]+-\d+$/;

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Is the id written in the text as a whole word? */
export function mentions(text: string, id: string): boolean {
  return new RegExp(`(^|[^A-Za-z0-9_-])${escapeRe(id)}($|[^A-Za-z0-9_-])`).test(text);
}

/** The id a row stands for: the leading id-shaped token of its first cell ("Q-14 (assumption)" gives "Q-14"). */
export function ownId(firstCell: string | undefined): string | undefined {
  const m = /^\s*([A-Za-z][A-Za-z0-9]*(?:[-_.][A-Za-z0-9]+)+)/.exec(firstCell ?? '');
  return m ? m[1] : undefined;
}

/** Refs worth showing: no section ids, no duplicates, none already written in the visible text. */
export function cleanRefs(refs: string[] | undefined, visible: string[] = []): string[] {
  const out: string[] = [];
  for (const r of refs ?? []) {
    const id = (r ?? '').trim();
    if (!id || SECTION_ID.test(id) || out.includes(id)) continue;
    if (visible.some((v) => v && mentions(v, id))) continue;
    out.push(id);
  }
  return out;
}

/** "CMP-01, CMP-02, CMP-03, CMP-07" becomes "CMP-01 to CMP-03, CMP-07"; long lists keep the first five and a count. */
export function compactRefs(refs: string[], max = 5): string {
  const parsed = refs.map((r) => {
    const m = /^(.*?)(\d+)$/.exec(r);
    return m ? { r, prefix: m[1], n: Number(m[2]), width: m[2].length } : { r, prefix: '', n: NaN, width: 0 };
  });
  const parts: string[] = [];
  for (let i = 0; i < parsed.length;) {
    let j = i;
    while (j + 1 < parsed.length && !Number.isNaN(parsed[i].n) && parsed[j + 1].prefix === parsed[i].prefix
      && parsed[j + 1].width === parsed[i].width && parsed[j + 1].n === parsed[j].n + 1) j++;
    if (j - i >= 2) parts.push(`${parsed[i].r} to ${parsed[j].r}`);
    else for (let k = i; k <= j; k++) parts.push(parsed[k].r);
    i = j + 1;
  }
  if (parts.length <= max + 1) return parts.join(', ');
  return `${parts.slice(0, max).join(', ')} and ${parts.length - max} more`;
}

/** The compact "Sources: [...]" note for a block, or '' when nothing is left to show. */
export function sourcesNote(refs: string[] | undefined, visible: string[] = []): string {
  const r = cleanRefs(refs, visible);
  return r.length ? `Sources: [${compactRefs(r)}]` : '';
}

/** One sources note for a whole list: the items' refs together, without ids the list already shows. */
export function listSourcesNote(b: Extract<DocBlock, { t: 'list' }>, context: string[] = []): string {
  return sourcesNote(b.items.flatMap((it) => it.refs ?? []), [...b.items.map((it) => it.text), ...context]);
}

// ---- tables ----------------------------------------------------------------------------------------------------

export type TableBlock = Extract<DocBlock, { t: 'table' }>;

export interface PreparedTable {
  columns: string[];
  rows: { cells: string[]; assumption?: boolean }[];
  /** The table asks for a landscape page, or has too many columns for a portrait one. */
  wide: boolean;
  /** Index of the Sources column, or -1. */
  sourcesCol: number;
}

/** More columns than this go on a landscape page. */
export const WIDE_COLUMNS = 8;

/** A cell as shown: the unit of a numeric column follows its number. */
export function shownCell(b: TableBlock, value: unknown, col: number): string {
  const s = value === undefined || value === null ? '' : String(value);
  const unit = b.units?.[col];
  if (!unit || !s.trim() || !/^-?\d+(\.\d+)?$/.test(s.trim())) return s;
  return unit === '%' ? `${s.trim()}%` : `${s.trim()} ${unit}`;
}

/**
 * The table as Word, PDF and Markdown show it: a Sources column only when some row cites something other than its
 * own id or ids already in the row, with section ids dropped and long lists shortened.
 */
export function prepareTable(b: TableBlock, context: string[] = []): PreparedTable {
  const notes = b.rows.map((r) => {
    const own = ownId(String(r.cells[0] ?? ''));
    const refs = (r.refs ?? []).filter((x) => x !== own);
    return refs.length ? sourcesNote(refs, [...context, ...b.columns.map((_, k) => String(r.cells[k] ?? ''))]).replace(/^Sources: \[|\]$/g, '') : '';
  });
  const withSources = notes.some(Boolean);
  const columns = withSources ? [...b.columns, 'Sources'] : [...b.columns];
  const rows = b.rows.map((r, i) => ({
    cells: [...b.columns.map((_, k) => shownCell(b, r.cells[k], k)), ...(withSources ? [notes[i]] : [])],
    assumption: r.assumption,
  }));
  return { columns, rows, wide: !!b.wide || columns.length > WIDE_COLUMNS, sourcesCol: withSources ? b.columns.length : -1 };
}

/** The headings a block sits under (an id in its section heading need not be repeated as a source in every row). */
export function headingsAbove(blocks: DocBlock[], i: number): string[] {
  const trail: string[] = [];
  for (let k = 0; k < i; k++) {
    const b = blocks[k];
    if (b.t === 'h') { trail.length = b.level - 1; trail[b.level - 1] = b.text; }
  }
  return trail.filter(Boolean);
}

/** A step table of a flow, prepared like any other table. */
export function prepareRows(columns: string[], rows: string[][]): PreparedTable {
  return { columns, rows: rows.map((cells) => ({ cells })), wide: columns.length > WIDE_COLUMNS, sourcesCol: -1 };
}

// ---- short documents -------------------------------------------------------------------------------------------

/** Documents meant to be read on a page or two (a weekly status report, a stakeholder update). */
export const COMPACT_TYPES = new Set<string>(['status-report', 'stakeholder-update']);

/**
 * Short documents get a title block at the top of page one instead of a cover page and a contents page: when the model
 * asks for it (`compact`) or the document type is a one-pager.
 */
export function isCompact(model: DocModel): boolean {
  if (typeof model.compact === 'boolean') return model.compact;
  return COMPACT_TYPES.has(model.type);
}

// ---- status colours --------------------------------------------------------------------------------------------

export type Rag = 'red' | 'amber' | 'green';
/** Border and fill of a box in each status colour (no leading #). */
export const RAG_COLOURS: Record<Rag, { border: string; fill: string }> = {
  red: { border: 'DC2626', fill: 'FEF2F2' },
  amber: { border: 'D97706', fill: 'FEF3C7' },
  green: { border: '16A34A', fill: 'F0FDF4' },
};

/** The status a callout carries: its `rag` hint, else a leading "Overall: Amber" (or "Overall status: Red ..."). */
export function calloutRag(b: { rag?: Rag; text: string }): Rag | undefined {
  if (b.rag) return b.rag;
  const m = /^\s*(?:overall(?: status)?|status|rag)\s*:\s*(red|amber|green)\b/i.exec(b.text);
  return m ? (m[1].toLowerCase() as Rag) : undefined;
}
