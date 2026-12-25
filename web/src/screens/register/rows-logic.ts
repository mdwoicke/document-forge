// Pure helpers behind Register > Set up and Register > Rows (SetupTab.tsx, RowsTab.tsx, CapabilityTree.tsx): the filter
// state as a query string, the words for flags and Solution, the capability tree built from the flat list, the keys
// that move through the tree, selection maths and the column mapping sent to PUT /mapping.
// Tested in tests/web/register-rows-logic.test.ts. No React, no fetch.
import {
  FIELD_LABELS, REGISTER_FIELDS, ROW_FILTERS, SOLUTION_FILTERS, SOLUTION_LABEL, compareCapability, effectiveCapability, fieldOfHeader,
  requirementPartlyStruck, requirementStruck, solutionState, type CellFlag, type HeaderCell, type ImportPreview, type RegisterCapability, type RegisterCapabilityCount,
  type RegisterField, type RegisterMapping, type RegisterRow, type ReplacementPreview, type RowFilter, type SolutionFilter,
} from '../../../../shared/reqregister.ts';

export const plural = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString('en-GB')} ${n === 1 ? one : many}`;

/** Rows per page on the Rows tab. The server allows up to 500; 100 keeps the page light at 5,000 rows. */
export const PAGE_SIZE = 100;

// ---------------------------------------------------------------------------------------------------------------------
// Filters
// ---------------------------------------------------------------------------------------------------------------------

export interface RowQuery {
  capability: string | null;
  solution: SolutionFilter | null;
  filter: RowFilter | null;
  q: string;
  offset: number;
}

export const EMPTY_QUERY: RowQuery = { capability: null, solution: null, filter: null, q: '', offset: 0 };

/** The query string of GET /rows for a filter state, with the page size. Blank parts are left out. */
export function rowsQueryString(q: RowQuery, limit = PAGE_SIZE): string {
  const p = new URLSearchParams();
  p.set('offset', String(Math.max(0, Math.floor(q.offset))));
  p.set('limit', String(limit));
  if (q.capability) p.set('capability', q.capability);
  if (q.solution) p.set('solution', q.solution);
  if (q.filter) p.set('filter', q.filter);
  const text = q.q.trim();
  if (text) p.set('q', text);
  return p.toString();
}

/** A changed filter starts again at the first page; a changed page keeps the filters. */
export function withFilter(q: RowQuery, patch: Partial<Omit<RowQuery, 'offset'>>): RowQuery {
  return { ...q, ...patch, offset: 0 };
}

export function hasFilters(q: RowQuery): boolean {
  return !!(q.capability || q.solution || q.filter || q.q.trim());
}

/** A stable key for a filter state without the page (selection is cleared when it changes). */
export function filterKey(q: RowQuery): string {
  return JSON.stringify([q.capability, q.solution, q.filter, q.q.trim().toLowerCase()]);
}

export const SOLUTION_FILTER_LABEL: Record<SolutionFilter, string> = {
  dev: 'Dev', config: 'Config', 'business-process': 'Business Process', blank: 'Blank', unknown: 'Not one of the three',
};

export const ROW_FILTER_LABEL: Record<RowFilter, string> = {
  descoped: 'Under a descoped capability',
  undecided: 'Under a descoped capability, not decided yet',
  trimmed: 'Trimmed at import',
  excluded: 'Left out of Jira',
  'no-capability': 'No capability on the map',
};

export const SOLUTION_FILTER_LIST = SOLUTION_FILTERS.map((s) => ({ value: s, label: SOLUTION_FILTER_LABEL[s] }));
export const ROW_FILTER_LIST = ROW_FILTERS.map((f) => ({ value: f, label: ROW_FILTER_LABEL[f] }));

export function isSolutionFilter(s: unknown): s is SolutionFilter {
  return typeof s === 'string' && (SOLUTION_FILTERS as readonly string[]).includes(s);
}
export function isRowFilter(s: unknown): s is RowFilter {
  return typeof s === 'string' && (ROW_FILTERS as readonly string[]).includes(s);
}

/** "Rows 101 to 200 of 5,000", or a plain sentence when nothing matches. */
export function pageLabel(offset: number, shown: number, total: number): string {
  if (!total) return 'No rows match.';
  if (!shown) return `No rows on this page. ${plural(total, 'row matches', 'rows match')}.`;
  return `Rows ${(offset + 1).toLocaleString('en-GB')} to ${(offset + shown).toLocaleString('en-GB')} of ${total.toLocaleString('en-GB')}`;
}

/** The offset of the previous and next page, or null where there is none. */
export function pageMoves(offset: number, total: number, limit = PAGE_SIZE): { prev: number | null; next: number | null; page: number; pages: number } {
  const pages = Math.max(1, Math.ceil(total / limit));
  const page = Math.min(pages, Math.floor(offset / limit) + 1);
  return { prev: offset > 0 ? Math.max(0, offset - limit) : null, next: offset + limit < total ? offset + limit : null, page, pages };
}

// ---------------------------------------------------------------------------------------------------------------------
// Solution and flags in words
// ---------------------------------------------------------------------------------------------------------------------

export interface SolutionView {
  /** What the cell says now, exactly as typed (never corrected), or "Blank". */
  text: string;
  state: 'blank' | 'canonical' | 'spelling' | 'unknown';
  /** A mark in words beside the text, or null for one of the three spelled the usual way. */
  mark: string | null;
}

/** Solution as the table shows it: the text as typed, and a mark in words when it is blank, spelled another way or not one of the three. */
export function solutionView(text: string | null | undefined): SolutionView {
  const t = String(text ?? '');
  const state = solutionState(t);
  if (state === 'blank') return { text: 'Blank', state, mark: 'Blank, stays blank until a person sets it' };
  if (state === 'unknown') return { text: t, state, mark: 'Not one of the three' };
  if (state === 'spelling') return { text: t, state, mark: 'Spelled another way' };
  return { text: t, state, mark: null };
}

export const CELL_FLAG_WORDS: Record<CellFlag, string> = {
  formula: 'a formula in the sheet (its last result was read)',
  error: 'an error value in the sheet (read as blank)',
  merged: 'part of a merged cell (read as blank on this row)',
  hyperlink: 'a link (its text was read)',
  struck: 'struck through',
  'partly-struck': 'partly struck through',
};

/** Every cell flag of a row in words, one sentence per cell, plus hidden and control characters. */
export function cellFlagSentences(row: Pick<RegisterRow, 'cellFlags'>): string[] {
  const out: string[] = [];
  const f = row.cellFlags ?? {};
  if (f.hidden) out.push('The row is hidden in the sheet. It was read like any other row.');
  if (f.controlChars) out.push(`${plural(f.controlChars, 'control character was', 'control characters were')} removed from this row's cells (Word and Excel cannot hold them).`);
  for (const field of REGISTER_FIELDS) {
    const flags = f.cells?.[field];
    if (!flags?.length) continue;
    out.push(`${FIELD_LABELS[field]}: ${flags.map((x) => CELL_FLAG_WORDS[x] ?? x).join(', ')}.`);
  }
  if (f.cells?.requirement?.includes('struck')) out.push('The requirement is struck through in the register. Leave it out of Jira on the Check tab, or remove the strike-through in the register and upload it again.');
  else if (f.cells?.requirement?.includes('partly-struck')) out.push('Part of the requirement is struck through in the register; the whole text, struck words included, would reach Jira.');
  if (f.capabilityAsNumber) out.push(`${FIELD_LABELS[f.capabilityAsNumber]} is typed as a number, so a capability such as 1.10 may have been read as 1.1. Format the column as text in the register and upload it again.`);
  return out;
}

export interface RowContext {
  /** Capabilities by number, to tell a descoped one. */
  descopedWith: (n: string | null | undefined) => string | undefined;
  onMap: (n: string | null | undefined) => boolean;
}

/** Short flags for the table, in words (never colour alone). */
export function rowFlagWords(row: RegisterRow, ctx?: RowContext): string[] {
  const out: string[] = [];
  if (row.excluded) out.push('Left out of Jira');
  if (row.capabilityOverride) out.push(`Moved to ${row.capabilityOverride}`);
  const under = ctx?.descopedWith(row.capabilityNo);
  if (under && !row.excluded && !row.capabilityOverride) out.push('Under a descoped capability, needs a decision');
  const cap = effectiveCapability(row);
  if (ctx && (!cap || !ctx.onMap(cap))) out.push('No capability on the map');
  if (!row.excluded && requirementStruck(row)) out.push('Requirement struck through');
  else if (!row.excluded && requirementPartlyStruck(row)) out.push('Requirement partly struck through');
  if (row.cellFlags?.capabilityAsNumber) out.push('Capability typed as a number');
  if (row.trimmed) out.push('Trimmed');
  if (row.cellFlags?.hidden) out.push('Hidden row');
  const cells = row.cellFlags?.cells ?? {};
  if (Object.values(cells).some((x) => x?.includes('formula'))) out.push('Formula cell');
  if (Object.values(cells).some((x) => x?.includes('merged'))) out.push('Merged cell');
  return out;
}

/** "Register, row 14". */
export function sheetRowLabel(row: Pick<RegisterRow, 'sheet' | 'rowNo'>): string {
  return `${row.sheet}, row ${row.rowNo}`;
}

/** Who set the Solution and when, in words (a role, never a name). */
export function solutionSetWords(row: Pick<RegisterRow, 'solutionSetByRole' | 'solutionSetAt' | 'solutionRaw' | 'solutionText'>): string {
  if (!row.solutionSetByRole) return 'As read from the sheet.';
  const at = row.solutionSetAt ? new Date(row.solutionSetAt) : null;
  const when = at && !Number.isNaN(at.getTime()) ? ` on ${at.toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' })}` : '';
  return `Set by the ${row.solutionSetByRole} role${when}. The sheet said ${row.solutionRaw ? `"${row.solutionRaw}"` : 'nothing'}.`;
}

/** The decision about a row under a descoped capability, in words. */
export function decisionWords(row: Pick<RegisterRow, 'excluded' | 'excludedReason' | 'capabilityOverride'>): string | null {
  if (row.excluded) return row.excludedReason ? `Left out of Jira. Reason: ${row.excludedReason}` : 'Left out of Jira. No reason given.';
  if (row.capabilityOverride) return `Moved to capability ${row.capabilityOverride}.`;
  return null;
}

// ---------------------------------------------------------------------------------------------------------------------
// The capability tree
// ---------------------------------------------------------------------------------------------------------------------

export interface TreeNode {
  cap: RegisterCapabilityCount;
  children: TreeNode[];
  /** Depth in the tree from 1, which can differ from the capability level when a parent is missing from the map. */
  depth: number;
}

/**
 * The tree from the flat list. A node whose parent is not on the map hangs under its nearest ancestor that is, or at the
 * top. Siblings sorted by number. Never loses a node.
 */
export function buildTree(caps: readonly RegisterCapabilityCount[]): TreeNode[] {
  const sorted = [...caps].sort((a, b) => compareCapability(a.number, b.number));
  const byNo = new Map<string, TreeNode>();
  for (const c of sorted) if (!byNo.has(c.number)) byNo.set(c.number, { cap: c, children: [], depth: 1 });
  const roots: TreeNode[] = [];
  for (const n of byNo.values()) {
    let parent: TreeNode | undefined;
    const parts = n.cap.number.split('.');
    for (let i = parts.length - 1; i > 0 && !parent; i--) parent = byNo.get(parts.slice(0, i).join('.'));
    if (parent) parent.children.push(n); else roots.push(n);
  }
  const depth = (list: TreeNode[], d: number) => { for (const n of list) { n.depth = d; depth(n.children, d + 1); } };
  depth(roots, 1);
  return roots;
}

export interface VisibleItem {
  node: TreeNode;
  parent: string | null;
  /** Position among its siblings from 1, and how many siblings there are (aria-posinset, aria-setsize). */
  pos: number;
  size: number;
}

/** The nodes a person can see: the roots and the children of every expanded node, in order. */
export function visibleItems(roots: TreeNode[], expanded: ReadonlySet<string>): VisibleItem[] {
  const out: VisibleItem[] = [];
  const walk = (list: TreeNode[], parent: string | null) => {
    list.forEach((node, i) => {
      out.push({ node, parent, pos: i + 1, size: list.length });
      if (node.children.length && expanded.has(node.cap.number)) walk(node.children, node.cap.number);
    });
  };
  walk(roots, null);
  return out;
}

/** The numbers to expand so a node is visible (its ancestors that are in the tree). */
export function ancestorsToExpand(roots: TreeNode[], number: string): string[] {
  const path: string[] = [];
  const find = (list: TreeNode[], trail: string[]): boolean => {
    for (const n of list) {
      if (n.cap.number === number) { path.push(...trail); return true; }
      if (find(n.children, [...trail, n.cap.number])) return true;
    }
    return false;
  };
  find(roots, []);
  return path;
}

/** Expanded at first: the level 1 nodes, so the epics show. */
export function initialExpanded(roots: TreeNode[]): Set<string> {
  return new Set(roots.filter((n) => n.children.length).map((n) => n.cap.number));
}

export type TreeMove =
  | { kind: 'focus'; number: string }
  | { kind: 'expand'; number: string }
  | { kind: 'collapse'; number: string }
  | { kind: 'select'; number: string }
  | { kind: 'none' };

/** What a key does in the tree (WAI-ARIA tree pattern). */
export function treeKey(items: VisibleItem[], current: string, key: string, expanded: ReadonlySet<string>): TreeMove {
  const i = items.findIndex((x) => x.node.cap.number === current);
  if (i < 0) return items.length ? { kind: 'focus', number: items[0].node.cap.number } : { kind: 'none' };
  const it = items[i];
  const hasKids = it.node.children.length > 0;
  const open = expanded.has(current);
  switch (key) {
    case 'ArrowDown': return i + 1 < items.length ? { kind: 'focus', number: items[i + 1].node.cap.number } : { kind: 'none' };
    case 'ArrowUp': return i > 0 ? { kind: 'focus', number: items[i - 1].node.cap.number } : { kind: 'none' };
    case 'Home': return { kind: 'focus', number: items[0].node.cap.number };
    case 'End': return { kind: 'focus', number: items[items.length - 1].node.cap.number };
    case 'ArrowRight':
      if (!hasKids) return { kind: 'none' };
      if (!open) return { kind: 'expand', number: current };
      return { kind: 'focus', number: it.node.children[0].cap.number };
    case 'ArrowLeft':
      if (hasKids && open) return { kind: 'collapse', number: current };
      return it.parent ? { kind: 'focus', number: it.parent } : { kind: 'none' };
    case 'Enter': case ' ': return { kind: 'select', number: current };
    default: return { kind: 'none' };
  }
}

/** How a capability stands, in words: "Descoped", "Descoped with 2.3", "Partly struck", or null when in scope. */
export function capabilityStatus(c: Pick<RegisterCapability, 'number' | 'struck' | 'descoped' | 'descopedWith' | 'partlyStruck'>): string | null {
  if (c.descoped) return c.descopedWith && c.descopedWith !== c.number ? `Descoped with ${c.descopedWith}` : 'Descoped';
  if (c.partlyStruck) return 'Partly struck';
  return null;
}

/** The label a screen reader hears for a tree node. */
export function treeItemLabel(c: RegisterCapabilityCount): string {
  const status = capabilityStatus(c);
  return `${c.number} ${c.title}, ${plural(c.rowsBelow, 'row')}${status ? `, ${status.toLowerCase()}` : ''}`;
}

/** In-scope capabilities a row can move to, in number order. */
export function moveTargets(caps: readonly RegisterCapability[]): RegisterCapability[] {
  return caps.filter((c) => !c.descoped).sort((a, b) => compareCapability(a.number, b.number));
}

// ---------------------------------------------------------------------------------------------------------------------
// Selection
// ---------------------------------------------------------------------------------------------------------------------

export function toggleId(sel: ReadonlySet<string>, id: string): Set<string> {
  const next = new Set(sel);
  if (next.has(id)) next.delete(id); else next.add(id);
  return next;
}

/** Ticks or unticks every row of the page, keeping the rest of the selection. */
export function setPage(sel: ReadonlySet<string>, pageIds: readonly string[], on: boolean): Set<string> {
  const next = new Set(sel);
  for (const id of pageIds) { if (on) next.add(id); else next.delete(id); }
  return next;
}

/** Whether the page's tick box is ticked, unticked or mixed. */
export function pageTick(sel: ReadonlySet<string>, pageIds: readonly string[]): 'all' | 'some' | 'none' {
  if (!pageIds.length) return 'none';
  const n = pageIds.filter((id) => sel.has(id)).length;
  return n === 0 ? 'none' : n === pageIds.length ? 'all' : 'some';
}

/** The bulk bar's sentence: "2 rows selected", with how many are on other pages. */
export function selectionWords(sel: ReadonlySet<string>, pageIds: readonly string[]): string {
  if (!sel.size) return 'No rows selected.';
  const here = pageIds.filter((id) => sel.has(id)).length;
  const away = sel.size - here;
  return `${plural(sel.size, 'row')} selected${away ? `, ${away.toLocaleString('en-GB')} of them on other pages` : ''}.`;
}

/** The value POST /rows/solution takes for a bulk choice. */
export const BULK_SOLUTIONS: { value: string; label: string }[] = [
  { value: SOLUTION_LABEL.dev, label: 'Dev' },
  { value: SOLUTION_LABEL.config, label: 'Config' },
  { value: SOLUTION_LABEL['business-process'], label: 'Business Process' },
  { value: '', label: 'Blank' },
];

// ---------------------------------------------------------------------------------------------------------------------
// The column mapping (Set up)
// ---------------------------------------------------------------------------------------------------------------------

/** Exactly what PUT /mapping takes (its schema is strict: no other keys). */
export interface MappingBody {
  registerSheet: string;
  capabilitySheet: string | null;
  flowSheet: string | null;
  headerRow: number;
  columns: Partial<Record<RegisterField, number | null>>;
  capabilityNumberColumn?: number | null;
}

export function mappingBody(m: Pick<RegisterMapping, 'registerSheet' | 'capabilitySheet' | 'flowSheet' | 'headerRow' | 'columns' | 'capabilityNumberColumn'>): MappingBody {
  const columns: Partial<Record<RegisterField, number | null>> = {};
  for (const f of REGISTER_FIELDS) { const c = m.columns[f]; if (typeof c === 'number') columns[f] = c; }
  const out: MappingBody = { registerSheet: m.registerSheet, capabilitySheet: m.capabilitySheet || null, flowSheet: m.flowSheet || null, headerRow: m.headerRow, columns };
  if (typeof m.capabilityNumberColumn === 'number') out.capabilityNumberColumn = m.capabilityNumberColumn;
  return out;
}

/**
 * Puts one field on a column (or none). A column holds one field, so a field that had this column before loses it.
 * Returns the new columns and the field that lost the column, if any.
 */
export function withColumn(columns: Partial<Record<RegisterField, number | null>>, field: RegisterField, col: number | null): { columns: Partial<Record<RegisterField, number | null>>; moved: RegisterField | null } {
  const next: Partial<Record<RegisterField, number | null>> = {};
  let moved: RegisterField | null = null;
  for (const f of REGISTER_FIELDS) {
    const c = columns[f];
    if (typeof c !== 'number') continue;
    if (f === field) continue;
    if (col !== null && c === col) { moved = f; continue; }
    next[f] = c;
  }
  if (col !== null) next[field] = col;
  return { columns: next, moved };
}

/** Columns found from a header row's texts: the first column whose header names a field. Never guessed from data. */
export function columnsFromHeaders(headers: readonly Pick<HeaderCell, 'column' | 'text'>[]): Partial<Record<RegisterField, number>> {
  const out: Partial<Record<RegisterField, number>> = {};
  for (const h of [...headers].sort((a, b) => a.column - b.column)) {
    const f = fieldOfHeader(h.text);
    if (f && out[f] === undefined) out[f] = h.column;
  }
  return out;
}

/** Whether a field's column is the one Forge found on its own (same sheet and header row as the detected mapping). */
export function isDetectedChoice(p: Pick<ImportPreview, 'detected' | 'mapping'>, field: RegisterField): boolean {
  const d = p.detected; const m = p.mapping;
  if (d.registerSheet !== m.registerSheet || d.headerRow !== m.headerRow) return false;
  return (d.columns[field] ?? null) === (m.columns[field] ?? null);
}

/** Why the import button is off, or undefined when it can be pressed. Role first, then the mapping. */
export function importBlockReason(p: Pick<ImportPreview, 'ready' | 'mapping' | 'counts'> | null, roleReason?: string): string | undefined {
  if (roleReason) return roleReason;
  if (!p) return 'The upload is still being read.';
  if (!p.mapping.columns.requirement) return 'Choose the column that holds Final Requirement first. Each row becomes one requirement from that column, so Forge cannot import without it.';
  if (!p.counts.rowsRead) return 'No rows were found under the header row with any of the chosen columns filled in. Check the register sheet and the header row.';
  if (!p.ready) return 'The mapping is not complete yet. Read the problems listed above.';
  return undefined;
}

/** The label of the import button. */
export function importLabel(p: Pick<ImportPreview, 'counts' | 'replacement'> | null): string {
  if (p?.replacement) return 'Replace the register';
  return `Import ${plural(p?.counts.rowsRead ?? 0, 'row')}`;
}

/**
 * What a replacement does beyond rows, for the replacement card and the confirm dialog (where the person decides): a
 * write-back copy and its Jira keys, and dismissed warnings that come back. One plain sentence per line; none when there
 * is nothing to say.
 */
export function replacementExtraLines(r: Pick<ReplacementPreview, 'dismissalsLapsing' | 'rowsWithLapsingDismissals' | 'writeback'>): { key: string; text: string }[] {
  const out: { key: string; text: string }[] = [];
  const w = r.writeback;
  if (w) {
    out.push({ key: 'writeback', text: 'This file is a copy of the register that Document Forge wrote back. The Feature and Solution cells Forge wrote become the sheet\'s own cells.' });
    if (w.problem) out.push({ key: 'keys', text: `Jira keys: none are read from this file. ${w.problem} Use Record Jira keys on Set up for them.` });
    else if (!w.registerIdColumn) out.push({ key: 'keys', text: 'Jira keys: none are read from this file, because its register sheet has no Register ID column to join them by. Use Record Jira keys on Set up for them.' });
    else {
      const rest = w.keysRefused + w.keysNotReplaced;
      const parts = [
        w.keysRefused ? `${plural(w.keysRefused, 'line is', 'lines are')} refused (a key that is not a Jira key, a formula, a row that moved or whose text changed, a repeat)` : '',
        w.keysNotReplaced ? `${plural(w.keysNotReplaced, 'key differs', 'keys differ')} from a key already recorded and ${w.keysNotReplaced === 1 ? 'is' : 'are'} not replaced here` : '',
      ].filter(Boolean);
      out.push({
        key: 'keys',
        text: `Jira keys: ${plural(w.keysRecorded, 'key')} read from the file will be recorded, each joined by its Register ID and checked against the sheet, the row number and the requirement text.${rest ? ` ${parts.join('; ')}. Record Jira keys on Set up is the way for the rest: it lists each one with its reason.` : ''}`,
      });
    }
  }
  if (r.dismissalsLapsing) {
    out.push({
      key: 'lapsing',
      text: `${plural(r.dismissalsLapsing, 'dismissed warning', 'dismissed warnings')} on ${plural(r.rowsWithLapsingDismissals ?? 0, 'row')} will come back on Check, because a cell of each of those rows differs in this copy${w ? ' (in a write-back copy, the Feature and Solution cells Forge wrote)' : ' or the row is gone'}, and a dismissal holds only while its rows' cells stay the same. The acknowledgement of the warnings will be asked for again.`,
    });
  }
  return out;
}

/**
 * True for a problem sentence the server adds about a replacement (lapsing dismissals, a write-back copy and its keys):
 * the replacement card and the confirm dialog say these, so the list at the top of Set up leaves them out.
 */
export function isReplacementSentence(x: string): boolean {
  return x.startsWith('This file is a copy of the register that Document Forge wrote back')
    || x.startsWith('Its Jira key')
    || /^[\d,]+ dismissed warnings? on [\d,]+ rows? will open again after the replacement/.test(x);
}

/** The sheet options of a select: the sheets, plus "None" for the capability map and the flow inventory. */
export function sheetOptions(sheets: readonly { name: string; hidden: boolean }[], allowNone: boolean): { value: string; label: string }[] {
  const out = sheets.map((s) => ({ value: s.name, label: s.hidden ? `${s.name} (hidden sheet)` : s.name }));
  return allowNone ? [{ value: '', label: 'None, this workbook has no such sheet' }, ...out] : out;
}

/** A header cell as a select option: "C: Final Requirement". */
export function headerOption(h: Pick<HeaderCell, 'letter' | 'text'>): string {
  return `${h.letter}: ${h.text}`;
}

/** The deep link of a row: #/p/KEY/register/rows/R-0001. */
export function rowHref(projectKey: string, rowId: string): string {
  return `#/p/${encodeURIComponent(projectKey)}/register/rows/${encodeURIComponent(rowId)}`;
}
export function rowPath(projectKey: string, rowId: string): string {
  return `/p/${encodeURIComponent(projectKey)}/register/rows/${encodeURIComponent(rowId)}`;
}

/** A row id from the address, or null when it is not one. */
export function rowIdFromRoute(item: string | undefined): string | null {
  if (!item) return null;
  const s = decodeURIComponent(item).trim();
  return /^R-\d{4,}$/.test(s) ? s : null;
}

/** The Solution filter a row falls under (the same rule as GET /rows). */
export function solutionFilterOf(r: Pick<RegisterRow, 'solutionText' | 'solution'>): SolutionFilter {
  if (solutionState(r.solutionText) === 'blank') return 'blank';
  return r.solution ?? 'unknown';
}

/**
 * The rows a query matches, worked out in the browser. Only the offline preview uses it; the real list is filtered and
 * paged by the server with the same rules (routes/reqregister.ts).
 */
export function filterRowsLocal(rows: readonly RegisterRow[], caps: readonly RegisterCapability[], q: Omit<RowQuery, 'offset'>): RegisterRow[] {
  const byNo = new Map(caps.map((c) => [c.number, c]));
  const descoped = (n: string | null) => { if (!n) return false; const parts = n.split('.'); return parts.some((_, i) => byNo.get(parts.slice(0, i + 1).join('.'))?.struck); };
  const text = q.q.trim().toLowerCase();
  return rows.filter((r) => {
    const cap = effectiveCapability(r);
    if (q.capability && (!cap || !(cap === q.capability || cap.startsWith(`${q.capability}.`)))) return false;
    if (q.solution && solutionFilterOf(r) !== q.solution) return false;
    if (q.filter) {
      const under = descoped(r.capabilityNo);
      const ok = q.filter === 'descoped' ? under
        : q.filter === 'undecided' ? under && !r.excluded && !r.capabilityOverride
          : q.filter === 'trimmed' ? !!r.trimmed
            : q.filter === 'excluded' ? r.excluded
              : !cap || !byNo.has(cap);
      if (!ok) return false;
    }
    if (text && !`${r.id}\n${r.requirement}\n${r.source}\n${r.notes}`.toLowerCase().includes(text)) return false;
    return true;
  });
}

/** File size in words. */
export function bytesWords(n: number): string {
  if (n < 1024) return plural(n, 'byte');
  if (n < 1024 * 1024) return `${Math.round(n / 1024).toLocaleString('en-GB')} KB`;
  return `${(n / (1024 * 1024)).toFixed(1)} MB`;
}

/** A date and time in words, or "not recorded". */
export function whenWords(iso: string | null | undefined): string {
  if (!iso) return 'not recorded';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return 'not recorded';
  return d.toLocaleString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', hour: '2-digit', minute: '2-digit' });
}
