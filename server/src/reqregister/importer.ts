// Register import (design 3.1, 3.4, 3.5): detection of sheets and columns, the preview, the replacement matching and
// the writes on confirm. Rules only: no model, nothing guessed from the data. A field with no matching header is left
// unmapped; a Solution that is not one of the three is kept as typed.
import { mkdirSync, writeFileSync, existsSync, rmSync, copyFileSync, readFileSync } from 'node:fs';
import { basename, join, resolve, sep } from 'node:path';
import { randomBytes } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import {
  FIELD_LABELS, REGISTER_FIELDS, columnLetter, fieldOfHeader, leadingCapabilityNumber, normaliseHeader, parseCapabilityNumber,
  trimCell, descopedBy, type CellFlag, type FieldChoice, type HeaderCell, type ImportCounts, type ImportPreview, type RegisterField,
  type RegisterFlow, type RegisterMapping, type ReplacementPreview, type RowFlags, type SampleRow, type SheetInfo, type TrimInfo,
  type RegisterCapability, type ReplacementWriteback,
} from '../../../shared/reqregister.ts';
import { rowCellsHash } from '../../../shared/reqregister-lint.ts';
import { cellText, readWorkbook, type RawRow, type RawSheet, type RawWorkbook } from './workbook.ts';
import {
  bumpRev, deleteImport, getImport, getRev, hasTable, insertImport, loadFeatures, loadRowRecords, nextRowNumber, registerDir, replaceCapabilities,
  replaceFlows, rowIdOf, saveImportMapping, setImportStatus, setRowHighWater, sha256, type CapabilityInput, type ImportRecord, type RowDbRow,
} from './store.ts';
import { registerMode, setRegisterFlag, setSharedJira } from './mode.ts';
import { resyncFlowOrds } from './flow-store.ts';
import { checkRegister } from './lint-store.ts';
import { KeyFileError, keyFileOfWorkbook, planKeys, registerIdColumnOf, type KeyPlan, type RegisterView } from './keyload.ts';
import { isChangesSheetRaw } from './writeback.ts';

/** Who does an import. Only the role leaves through the API; the id is kept for the record. */
export interface Actor { userId: string; role: string }

/** Runs writes as one transaction. Routes pass ctx.repo.transaction; the default uses a savepoint. */
export type Tx = <T>(fn: () => T) => T;
let spSeq = 0;
export function savepointTx(db: DatabaseSync): Tx {
  return <T>(fn: () => T): T => {
    const sp = `reqreg_${++spSeq}`;
    db.exec(`savepoint ${sp}`);
    try { const out = fn(); db.exec(`release ${sp}`); return out; } catch (e) { db.exec(`rollback to ${sp}`); db.exec(`release ${sp}`); throw e; }
  };
}

export class ImportError extends Error {
  code: 'invalid' | 'not-found' | 'conflict';
  constructor(code: 'invalid' | 'not-found' | 'conflict', message: string) { super(message); this.code = code; }
}

const HEADER_SEARCH_ROWS = 15;
const SAMPLE_ROWS = 10;
const SAMPLE_CUT = 300;

// ---------------------------------------------------------------------------------------------------------------------
// Workbooks are read once per import and kept for a short while (Set up changes the mapping a few times)
// ---------------------------------------------------------------------------------------------------------------------

const cache = new Map<string, Promise<RawWorkbook>>();
export function workbookOf(rec: Pick<ImportRecord, 'id' | 'rawPath'>, bytes?: Uint8Array): Promise<RawWorkbook> {
  let p = cache.get(rec.id);
  if (!p) {
    p = readWorkbook(bytes ?? readFileSync(rec.rawPath));
    p.catch(() => cache.delete(rec.id));
    cache.set(rec.id, p);
    while (cache.size > 3) cache.delete(cache.keys().next().value as string);
  }
  return p;
}

// ---------------------------------------------------------------------------------------------------------------------
// Detection
// ---------------------------------------------------------------------------------------------------------------------

function sheetInfo(s: RawSheet): SheetInfo {
  return { name: s.name, rows: s.rows.length, columns: s.columns, hidden: s.hidden };
}

/** The header row of a sheet (first 15 rows searched) and its field columns: first column wins for a field. */
function headerOf(s: RawSheet): { row: number; columns: Partial<Record<RegisterField, number>>; matches: number } {
  let best = { row: 0, columns: {} as Partial<Record<RegisterField, number>>, matches: 0 };
  for (const r of s.rows) {
    if (r.rowNo > HEADER_SEARCH_ROWS) break;
    const cols: Partial<Record<RegisterField, number>> = {};
    for (const [c, cell] of [...r.cells.entries()].sort((a, b) => a[0] - b[0])) {
      const f = fieldOfHeader(cell.text);
      if (f && cols[f] === undefined) cols[f] = c;
    }
    const n = Object.keys(cols).length;
    if (n > best.matches) best = { row: r.rowNo, columns: cols, matches: n };
  }
  return best;
}

const CAP_NAME = /blueprint|capabilit(y|ies)\s*map/i;
const FLOW_NAME = /flow\s*inventor/i;

/** The first column whose non-blank cells are mostly capability numbers (at least 3 of them), or undefined. */
export function numberColumnOf(s: RawSheet): number | undefined {
  for (let c = 1; c <= Math.min(s.columns, 12); c++) {
    let nonBlank = 0; let nums = 0;
    for (const r of s.rows) {
      const t = r.cells.get(c)?.text.trim() ?? '';
      if (!t) continue;
      nonBlank++;
      if (parseCapabilityNumber(t)) nums++;
    }
    if (nonBlank && nums >= 3 && nums / nonBlank >= 0.5) return c;
    if (nonBlank >= 3) return undefined; // the first non-blank column decides
  }
  return undefined;
}

export interface Detection { mapping: RegisterMapping; found: boolean }

/** Detects the three sheets, the header row and the columns. A suggestion the person confirms. */
export function detect(wb: RawWorkbook): Detection {
  let reg: { sheet: RawSheet; h: ReturnType<typeof headerOf> } | undefined;
  for (const s of wb.sheets) {
    const h = headerOf(s);
    if (h.matches > (reg?.h.matches ?? 0)) reg = { sheet: s, h };
  }
  const others = wb.sheets.filter((s) => s !== reg?.sheet);
  const cap = others.find((s) => CAP_NAME.test(s.name)) ?? others.find((s) => numberColumnOf(s) !== undefined);
  const flow = others.find((s) => s !== cap && FLOW_NAME.test(s.name)) ?? others.find((s) => s !== cap && /flows?\b/i.test(s.name));
  const registerSheet = reg?.sheet.name ?? wb.sheets[0]?.name ?? '';
  const sheet = reg?.sheet ?? wb.sheets[0];
  const headerRow = reg?.h.row ?? 1;
  const columns = reg?.h.columns ?? {};
  return {
    mapping: {
      registerSheet, capabilitySheet: cap?.name ?? null, flowSheet: flow?.name ?? null, headerRow, columns,
      headerTexts: sheet ? headerTexts(sheet, headerRow, columns) : {}, capabilityNumberColumn: cap ? numberColumnOf(cap) ?? null : null,
    },
    found: !!reg && reg.h.matches > 0,
  };
}

function headerTexts(s: RawSheet, headerRow: number, columns: Partial<Record<RegisterField, number>>): Partial<Record<RegisterField, string>> {
  const row = s.rows.find((r) => r.rowNo === headerRow);
  const out: Partial<Record<RegisterField, string>> = {};
  for (const f of REGISTER_FIELDS) { const c = columns[f]; if (c) out[f] = cellText(row, c).trim(); }
  return out;
}

/** The saved mapping still fits a newer copy when its sheet exists and every saved header says the same. */
export function savedMappingFits(wb: RawWorkbook, m: RegisterMapping): boolean {
  const s = wb.sheets.find((x) => x.name === m.registerSheet);
  if (!s) return false;
  const row = s.rows.find((r) => r.rowNo === m.headerRow);
  const fields = Object.keys(m.columns) as RegisterField[];
  if (!fields.length) return false;
  return fields.every((f) => normaliseHeader(cellText(row, m.columns[f])) === normaliseHeader(m.headerTexts[f] ?? ''));
}

/** A mapping sent by a person, checked against the workbook. headerTexts are always read from the sheet. */
export function checkMapping(wb: RawWorkbook, m: Omit<RegisterMapping, 'headerTexts'> & { headerTexts?: unknown }): RegisterMapping {
  const s = wb.sheets.find((x) => x.name === m.registerSheet);
  if (!s) throw new ImportError('invalid', 'There is no sheet of that name in this workbook. Choose the register sheet from the list.');
  for (const [label, name] of [['capability map', m.capabilitySheet], ['flow inventory', m.flowSheet]] as const) {
    if (name && !wb.sheets.some((x) => x.name === name)) throw new ImportError('invalid', `There is no sheet of that name for the ${label}. Choose one from the list or none.`);
  }
  if (!Number.isInteger(m.headerRow) || m.headerRow < 1 || m.headerRow > 1_048_576) throw new ImportError('invalid', 'The header row is a row number from 1 up.');
  const seen = new Map<number, RegisterField>();
  const columns: Partial<Record<RegisterField, number>> = {};
  for (const [f, c] of Object.entries(m.columns ?? {}) as [RegisterField, number | null | undefined][]) {
    if (!REGISTER_FIELDS.includes(f)) throw new ImportError('invalid', `${f} is not a field of the register.`);
    if (c === null || c === undefined) continue;
    if (!Number.isInteger(c) || c < 1 || c > 16384) throw new ImportError('invalid', `The column for ${FIELD_LABELS[f]} is not a column of the sheet.`);
    const other = seen.get(c);
    if (other) throw new ImportError('invalid', `Column ${columnLetter(c)} is chosen for both ${FIELD_LABELS[other]} and ${FIELD_LABELS[f]}. One column holds one field.`);
    seen.set(c, f);
    columns[f] = c;
  }
  const cn = m.capabilityNumberColumn;
  if (cn !== undefined && cn !== null && (!Number.isInteger(cn) || cn < 1 || cn > 16384)) throw new ImportError('invalid', 'The capability number column is not a column of the sheet.');
  const capSheet = m.capabilitySheet ? wb.sheets.find((x) => x.name === m.capabilitySheet) : undefined;
  return {
    registerSheet: m.registerSheet, capabilitySheet: m.capabilitySheet || null, flowSheet: m.flowSheet || null, headerRow: m.headerRow,
    columns, headerTexts: headerTexts(s, m.headerRow, columns),
    capabilityNumberColumn: capSheet ? (cn ?? numberColumnOf(capSheet) ?? null) : null,
  };
}

// ---------------------------------------------------------------------------------------------------------------------
// Reading with a mapping
// ---------------------------------------------------------------------------------------------------------------------

export interface ParsedRow {
  sheet: string; rowNo: number; ord: number; hidden: boolean;
  /** Trimmed text of every mapped field ('' when unmapped or blank). */
  cells: Record<RegisterField, string>;
  requirementRaw: string;
  trim: TrimInfo | null;
  flags: RowFlags;
  capabilityNo: string | null;
  textHash: string;
}

export interface Parsed {
  mapping: RegisterMapping;
  rows: ParsedRow[];
  capabilities: CapabilityInput[];
  flows: RegisterFlow[];
  counts: ImportCounts;
  headers: HeaderCell[];
  fields: FieldChoice[];
  problems: string[];
}

/** What the map reader counted besides the nodes. */
export interface CapabilityReadStats { asNumbers: number }

/** The capability map (design 3.4): a number in the number column and a title in the next non-blank cell. */
export function readCapabilities(s: RawSheet, numberCol: number | null | undefined, problems: string[], stats: CapabilityReadStats = { asNumbers: 0 }): CapabilityInput[] {
  const col = numberCol ?? numberColumnOf(s);
  if (!col) { problems.push(`No column of capability numbers was found on the sheet "${s.name}", so no capability was read from it.`); return []; }
  const out: CapabilityInput[] = [];
  const seen = new Map<string, number[]>();
  for (const r of s.rows) {
    const numCell = r.cells.get(col);
    const n = parseCapabilityNumber(numCell?.text);
    if (!n) continue;
    const titleCol = [...r.cells.keys()].filter((c) => c > col && r.cells.get(c)!.text.trim()).sort((a, b) => a - b)[0];
    const titleCell = titleCol ? r.cells.get(titleCol) : undefined;
    const title = titleCell ? trimCell(titleCell.text).text : '';
    if (!title) continue;
    if (numCell?.fraction) stats.asNumbers++;
    const at = seen.get(n);
    if (at) { at.push(r.rowNo); continue; }
    seen.set(n, [r.rowNo]);
    out.push({
      number: n, title, struck: numCell?.strike === 'all' || titleCell?.strike === 'all',
      partlyStruck: titleCell?.strike === 'part' || numCell?.strike === 'part', sheet: s.name, rowNo: r.rowNo, ord: out.length + 1,
    });
  }
  const dups = [...seen.entries()].filter(([, rows]) => rows.length > 1);
  if (dups.length) {
    const list = (rows: number[]) => (rows.length === 2 ? `${rows[0]} and ${rows[1]}` : `${rows.slice(0, -1).join(', ')} and ${rows[rows.length - 1]}`);
    const shown = dups.slice(0, 20).map(([n, rows]) => `${n} (rows ${list(rows)})`).join(', ');
    problems.push(`${dups.length === 1 ? 'One capability number is' : `${dups.length} capability numbers are`} on the map more than once: ${shown}${dups.length > 20 ? ` and ${dups.length - 20} more` : ''}. The first of each is used; the others are not read.`);
  }
  return out;
}

const FLOW_HEADERS: Record<'name' | 'ref' | 'link' | 'capability', string[]> = {
  name: ['flow name', 'name', 'flow', 'process flow', 'process name', 'flow title', 'title'],
  ref: ['flow id', 'ref', 'reference', 'id', 'ref no', 'reference number', 'flow ref', 'flow reference', 'flow number', 'flow no'],
  link: ['file', 'link', 'location', 'url', 'file link', 'file name', 'path'],
  capability: ['capability', 'capability no', 'capability number'],
};

/** The Flow Inventory: one flow per row under its header row with a name or a reference. */
export function readFlows(s: RawSheet, problems: string[]): RegisterFlow[] {
  let header: { row: number; cols: Partial<Record<keyof typeof FLOW_HEADERS, number>> } | undefined;
  for (const r of s.rows) {
    if (r.rowNo > HEADER_SEARCH_ROWS) break;
    const cols: Partial<Record<keyof typeof FLOW_HEADERS, number>> = {};
    for (const [c, cell] of [...r.cells.entries()].sort((a, b) => a[0] - b[0])) {
      const h = normaliseHeader(cell.text);
      for (const k of Object.keys(FLOW_HEADERS) as (keyof typeof FLOW_HEADERS)[]) if (cols[k] === undefined && FLOW_HEADERS[k].includes(h)) { cols[k] = c; break; }
    }
    if (cols.name || cols.ref) { header = { row: r.rowNo, cols }; break; }
  }
  if (!header) { problems.push(`No header with a flow name or reference was found on the sheet "${s.name}", so no flow was read.`); return []; }
  const out: RegisterFlow[] = [];
  const t = (r: RawRow, c: number | undefined) => (c ? trimCell(r.cells.get(c)?.text ?? '').text : '');
  for (const r of s.rows) {
    if (r.rowNo <= header.row) continue;
    const name = t(r, header.cols.name); const ref = t(r, header.cols.ref);
    if (!name && !ref) continue;
    const linkCell = header.cols.link ? r.cells.get(header.cols.link) : undefined;
    const link = linkCell?.link ?? (header.cols.name ? r.cells.get(header.cols.name)?.link : undefined) ?? t(r, header.cols.link);
    out.push({ ord: out.length + 1, name, ref, link, capability: t(r, header.cols.capability), sheet: s.name, rowNo: r.rowNo });
  }
  return out;
}

/** A row's capability (design 3.4): a number at the start of Blueprint, else of Capability, else an exact title match. */
export function resolveCapability(blueprint: string, capability: string, caps: Pick<RegisterCapability, 'number' | 'title'>[]): string | null {
  const n = leadingCapabilityNumber(blueprint) ?? leadingCapabilityNumber(capability);
  if (n) return n;
  for (const cell of [blueprint, capability]) {
    const v = cell.trim().toLowerCase();
    if (!v) continue;
    const hits = caps.filter((c) => c.title.trim().toLowerCase() === v);
    if (hits.length === 1) return hits[0].number;
  }
  return null;
}

/** Reads the register, the capability map and the flows of a workbook with a mapping. No database. */
export function parseWithMapping(wb: RawWorkbook, mapping: RegisterMapping): Parsed {
  const problems: string[] = [];
  const s = wb.sheets.find((x) => x.name === mapping.registerSheet);
  if (!s) throw new ImportError('invalid', 'The register sheet of this mapping is not in the workbook.');
  const capSheet = mapping.capabilitySheet ? wb.sheets.find((x) => x.name === mapping.capabilitySheet) : undefined;
  const flowSheet = mapping.flowSheet ? wb.sheets.find((x) => x.name === mapping.flowSheet) : undefined;
  const capStats: CapabilityReadStats = { asNumbers: 0 };
  const capabilities = capSheet ? readCapabilities(capSheet, mapping.capabilityNumberColumn, problems, capStats) : [];
  if (!capSheet) problems.push('No capability map is chosen, so no row can be placed under a capability until one is.');
  const flows = flowSheet ? readFlows(flowSheet, problems) : [];

  const headerRowCells = s.rows.find((r) => r.rowNo === mapping.headerRow);
  const headers: HeaderCell[] = headerRowCells
    ? [...headerRowCells.cells.entries()].sort((a, b) => a[0] - b[0]).filter(([, c]) => c.text.trim())
      .map(([column, c]) => ({ column, letter: columnLetter(column), text: trimCell(c.text).text, field: (Object.keys(mapping.columns) as RegisterField[]).find((f) => mapping.columns[f] === column) ?? null }))
    : [];
  // duplicate headers: a second column with the same field's header is not used
  const byField = new Map<RegisterField, number[]>();
  for (const h of headers) { const f = fieldOfHeader(h.text); if (f) byField.set(f, [...(byField.get(f) ?? []), h.column]); }
  for (const [f, cols] of byField) {
    if (cols.length > 1) problems.push(`${cols.length} columns are headed like ${FIELD_LABELS[f]} (${cols.map(columnLetter).join(', ')}); only column ${columnLetter(mapping.columns[f] ?? cols[0])} is read for it.`);
  }
  if (!mapping.columns.requirement) problems.push('No column is chosen for Final Requirement. Choose it before importing.');

  const mapped = REGISTER_FIELDS.filter((f) => mapping.columns[f]);
  const headerOfField = new Map(mapped.map((f) => [f, normaliseHeader(cellText(headerRowCells, mapping.columns[f]))]));
  /** A row under the header that says the header again (copied down the sheet): every non-blank mapped cell is its header. */
  const repeatsHeader = (r: RawRow): boolean => {
    let same = 0; let filled = 0;
    for (const f of mapped) {
      const t = normaliseHeader(cellText(r, mapping.columns[f]));
      if (!t) continue;
      filled++;
      if (t === headerOfField.get(f)) same++;
    }
    return same > 0 && same === filled && same >= Math.min(2, mapped.length);
  };
  const rows: ParsedRow[] = [];
  let lastRow = mapping.headerRow;
  let hidden = 0;
  let repeatedHeaders = 0;
  let rowsAsNumbers = 0;
  for (const r of s.rows) {
    if (r.rowNo <= mapping.headerRow) continue;
    lastRow = Math.max(lastRow, r.rowNo);
    if (repeatsHeader(r)) { repeatedHeaders++; continue; }
    const cells = Object.fromEntries(REGISTER_FIELDS.map((f) => [f, ''])) as Record<RegisterField, string>;
    const cellFlags: Partial<Record<RegisterField, CellFlag[]>> = {};
    let any = false; let control = 0; let reqRaw = ''; let reqTrim: TrimInfo | null = null;
    for (const f of mapped) {
      const c = r.cells.get(mapping.columns[f]!);
      if (!c) continue;
      const t = trimCell(c.text);
      cells[f] = t.text;
      if (t.trim?.controlChars) control += t.trim.controlChars;
      if (f === 'requirement') { reqRaw = c.text; reqTrim = t.trim; }
      if (c.flags.length) cellFlags[f] = [...c.flags];
      if (t.text) any = true;
    }
    if (!any) continue;
    if (r.hidden) hidden++;
    const flags: RowFlags = {};
    if (r.hidden) flags.hidden = true;
    if (control) flags.controlChars = control;
    if (Object.keys(cellFlags).length) flags.cells = cellFlags;
    // the cell that gave the capability number (design 3.4: Blueprint first, then Capability) typed as a fractional number
    const capFrom: 'blueprint' | 'capability' | null = leadingCapabilityNumber(cells.blueprint) ? 'blueprint' : leadingCapabilityNumber(cells.capability) ? 'capability' : null;
    if (capFrom && mapping.columns[capFrom] && r.cells.get(mapping.columns[capFrom]!)?.fraction) { flags.capabilityAsNumber = capFrom; rowsAsNumbers++; }
    rows.push({
      sheet: s.name, rowNo: r.rowNo, ord: rows.length + 1, hidden: r.hidden, cells, requirementRaw: reqRaw, trim: reqTrim, flags,
      capabilityNo: resolveCapability(cells.blueprint, cells.capability, capabilities), textHash: sha256(cells.requirement),
    });
  }
  const caps: RegisterCapability[] = capabilities.map((c) => ({ number: c.number, title: c.title, level: 0, parent: null, struck: c.struck, descoped: false, descopedWith: null, partlyStruck: c.partlyStruck, sheet: c.sheet, rowNo: c.rowNo, ord: c.ord }));
  const asNumbers = capStats.asNumbers + rowsAsNumbers;
  if (asNumbers) {
    problems.unshift(`${asNumbers.toLocaleString('en-GB')} capability number${asNumbers === 1 ? ' is' : 's are'} typed as ${asNumbers === 1 ? 'a number' : 'numbers'}, so 1.10 and 1.1 cannot be told apart. Format the column as text and upload again.`);
  }
  if (repeatedHeaders) problems.push(`${repeatedHeaders} row${repeatedHeaders === 1 ? ' repeats' : 's repeat'} the header row further down the sheet; ${repeatedHeaders === 1 ? 'it is' : 'they are'} skipped, not imported as requirements.`);
  const counts: ImportCounts = {
    rowsRead: rows.length, blankSkipped: Math.max(0, lastRow - mapping.headerRow - rows.length - repeatedHeaders), repeatedHeaders, capabilityNumbersAsNumbers: asNumbers, hidden,
    capabilities: capabilities.length, descoped: caps.filter((c) => descopedBy(caps, c.number)).length,
    partlyStruck: capabilities.filter((c) => c.partlyStruck).length, flows: flows.length,
  };
  const fields: FieldChoice[] = REGISTER_FIELDS.map((f) => {
    const col = mapping.columns[f] ?? null;
    const first = col ? rows.find((r) => r.cells[f])?.cells[f] : undefined;
    return {
      field: f, label: FIELD_LABELS[f], column: col, letter: col ? columnLetter(col) : null,
      header: col ? headers.find((h) => h.column === col)?.text ?? null : null, sample: first ? cut(first) : null,
    };
  });
  return { mapping, rows, capabilities, flows, counts, headers, fields, problems };
}

function cut(s: string): string {
  return s.length > SAMPLE_CUT ? `${s.slice(0, SAMPLE_CUT)} ...` : s;
}

// ---------------------------------------------------------------------------------------------------------------------
// Replacement (design 3.5)
// ---------------------------------------------------------------------------------------------------------------------

export interface Matching {
  /** Parsed row index to stored row id. */
  matched: Map<number, string>;
  goneIds: string[];
}

/** Matches new rows to stored live rows by text hash, the n-th occurrence of a text to the n-th, in sheet order. */
export function matchRows(stored: Pick<RowDbRow, 'id' | 'text_hash' | 'ord'>[], incoming: Pick<ParsedRow, 'textHash'>[]): Matching {
  const queues = new Map<string, string[]>();
  for (const r of [...stored].sort((a, b) => a.ord - b.ord)) { const q = queues.get(r.text_hash) ?? []; q.push(r.id); queues.set(r.text_hash, q); }
  const matched = new Map<number, string>();
  incoming.forEach((r, i) => { const q = queues.get(r.textHash); const id = q?.shift(); if (id) matched.set(i, id); });
  const used = new Set(matched.values());
  return { matched, goneIds: stored.filter((r) => !used.has(r.id)).sort((a, b) => a.ord - b.ord).map((r) => r.id) };
}

function replacementPreview(db: DatabaseSync, projectId: string, rows: ParsedRow[], wb?: RawWorkbook, mapping?: RegisterMapping): ReplacementPreview | null {
  if (!getImport(db, projectId, 'active')) return null;
  const stored = loadRowRecords(db, projectId, { gone: false });
  const m = matchRows(stored, rows);
  const gone = new Set(m.goneIds);
  const losses = loadFeatures(db, projectId).map((f) => {
    const losing = f.rowIds.filter((id) => gone.has(id)).length;
    return { featureId: f.id, name: f.name, losing, remaining: f.rowIds.length - losing };
  }).filter((x) => x.losing > 0);
  const byId = new Map(stored.map((r) => [r.id, r]));
  let solutionResets = 0;
  for (const [i, id] of m.matched) if (sheetSolutionChanged(byId.get(id)!, rows[i].cells.solution)) solutionResets++;
  const lapsing = lapsingDismissals(db, projectId, stored, rows, m);
  const wbk = wb && mapping ? writebackKeys(db, projectId, wb, mapping) : null;
  return {
    stay: m.matched.size, added: rows.length - m.matched.size, gone: m.goneIds.length, goneIds: m.goneIds, featuresLosingRows: losses, solutionResets,
    dismissalsLapsing: lapsing.dismissals, rowsWithLapsingDismissals: lapsing.rows, writeback: wbk ? wbk.summary : null,
  };
}

/** The cells of a row as a confirm would store them, in the shape rowCellsHash reads. */
const parsedCells = (r: ParsedRow) => ({
  capabilityRaw: r.cells.capability, blueprintRaw: r.cells.blueprint, source: r.cells.source, requirement: r.cells.requirement,
  solutionRaw: r.cells.solution, futureMap: r.cells.futureMap, techItem: r.cells.techItem, featureRaw: r.cells.feature,
  newForNew: r.cells.newForNew, notes: r.cells.notes,
});
const storedCells = (r: RowDbRow) => ({
  capabilityRaw: r.capability_raw, blueprintRaw: r.blueprint_raw, source: r.source, requirement: r.requirement, solutionRaw: r.solution_raw,
  futureMap: r.future_map, techItem: r.tech_item, featureRaw: r.feature_raw, newForNew: r.new_for_new, notes: r.notes,
});

/**
 * Dismissals that lapse on this replacement. A finding's key is made of its rows' text hashes and cell hashes (shared
 * reqregister-lint.ts, unchanged here), so a dismissal no longer counts when one of its rows goes or any cell of one of
 * its rows differs in the new copy. Read only when the project has a dismissal (the check is cached per revision).
 */
function lapsingDismissals(db: DatabaseSync, projectId: string, stored: RowDbRow[], rows: ParsedRow[], m: ReturnType<typeof matchRows>): { dismissals: number; rows: number } {
  if (!hasTable(db, 'reqreg_lint_dismissal') || !db.prepare('select 1 from reqreg_lint_dismissal where project_id = ? limit 1').get(projectId)) return { dismissals: 0, rows: 0 };
  const dismissed = checkRegister(db, projectId).dismissed;
  if (!dismissed.length) return { dismissals: 0, rows: 0 };
  const byId = new Map(stored.map((r) => [r.id, r]));
  const changed = new Set(m.goneIds);
  for (const [i, id] of m.matched) {
    const old = byId.get(id)!;
    if (old.text_hash !== rows[i].textHash || rowCellsHash(storedCells(old)) !== rowCellsHash(parsedCells(rows[i]))) changed.add(id);
  }
  let n = 0;
  const named = new Set<string>();
  for (const f of dismissed) {
    const hit = f.rowIds.filter((id) => changed.has(id));
    if (!hit.length) continue;
    n++;
    for (const id of hit) named.add(id);
  }
  return { dismissals: n, rows: named.size };
}

/**
 * A write-back copy of the register (design 13.3) read as Record Jira keys reads it: its Jira key column, joined by the
 * Register ID column and checked against the sheet, the row number and the requirement text of the register as it is
 * before the replacement, keys checked against the Jira key pattern, nothing guessed (planKeys in keyload.ts). Only new
 * keys are taken; a key that differs from one already recorded is left for Record Jira keys. Null when the file is not
 * a write-back copy (no Register ID column on the register sheet and no "Forge changes" sheet).
 */
function writebackKeys(db: DatabaseSync, projectId: string, wb: RawWorkbook, mapping: RegisterMapping): { summary: ReplacementWriteback; plan: KeyPlan | null } | null {
  // Forge's changes sheet is known by the marker in its first cell, whatever its name ("Forge changes (2)" ...)
  const changesSheet = wb.sheets.some((s) => s.name !== mapping.registerSheet && isChangesSheetRaw(s));
  // the same test as keyload.ts: a "Register ID" or "Forge Register ID" heading in the header row of the register sheet
  const sheet = wb.sheets.find((s) => s.name === mapping.registerSheet);
  const head = sheet?.rows.find((r) => r.rowNo === mapping.headerRow);
  const hasRegisterId = !!head && registerIdColumnOf(head.cells) !== undefined;
  if (!hasRegisterId && !changesSheet) return null;
  let plan: KeyPlan | null = null;
  let problem: string | null = null;
  if (hasRegisterId) {
    const view: RegisterView = {
      mapping,
      rows: loadRowRecords(db, projectId).map((r) => ({ id: r.id, sheet: r.sheet, rowNo: r.row_no, requirement: r.requirement, textHash: r.text_hash, jiraKey: r.jira_key, excluded: !!r.excluded, gone: !!r.gone })),
      features: loadFeatures(db, projectId).map((f) => ({ id: f.id, name: f.name, jiraKey: f.jiraKey })),
      rev: getRev(db, projectId),
    };
    try {
      const p = planKeys(keyFileOfWorkbook(wb), view, '');
      if (p.source === 'writeback') plan = p;
    } catch (e) {
      if (!(e instanceof KeyFileError)) throw e;
      // a Register ID column with no Jira key column: a write-back copy whose keys cannot be read
      problem = e.message;
    }
  }
  const rowWrites = plan ? plan.writes.filter((w) => w.kind === 'row') : [];
  return {
    plan,
    summary: {
      changesSheet, registerIdColumn: !!plan || !!problem, keysRecorded: rowWrites.length, keysNotReplaced: plan ? plan.replaces.length : 0,
      keysRefused: plan ? plan.refused.length : 0, problem,
    },
  };
}

/**
 * Records the new keys of a write-back plan after the rows are written: only on a row that is still in the register,
 * has no key, and now sits at the sheet and row of the line the key came from (the line was matched to that row).
 */
function recordWritebackKeys(db: DatabaseSync, projectId: string, plan: KeyPlan): number {
  const st = db.prepare("update reqreg_row set jira_key = ? where project_id = ? and id = ? and gone = 0 and jira_key = '' and sheet = ? and row_no = ?");
  let n = 0;
  for (const w of plan.writes) if (w.kind === 'row') n += Number(st.run(w.key, projectId, w.id, plan.sheet, w.line).changes);
  return n;
}

/** Plain sentences for the preview about lapsing dismissals and a write-back copy's keys (shown with the problems). */
function replacementSentences(r: ReplacementPreview | null): string[] {
  if (!r) return [];
  const out: string[] = [];
  const pl = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString('en-GB')} ${n === 1 ? one : many}`;
  const w = r.writeback;
  if (w) {
    const what = [w.registerIdColumn ? 'the Register ID column' : '', w.changesSheet ? 'Document Forge\'s changes sheet' : ''].filter(Boolean).join(' and ');
    out.push(`This file is a copy of the register that Document Forge wrote back (it has ${what}). Replacing the register with it takes the Feature and Solution cells Forge wrote as the sheet's own cells.`);
    if (w.problem) out.push(`Its Jira keys are not read on this replacement: ${w.problem} Use Record Jira keys on Set up for the keys.`);
    else if (!w.registerIdColumn) out.push('Its Jira keys are not read on this replacement, because the register sheet has no Register ID column to join them by. Use Record Jira keys on Set up for the keys.');
    else {
      const extra = [
        w.keysNotReplaced ? `${pl(w.keysNotReplaced, 'key differs', 'keys differ')} from a key already recorded and ${w.keysNotReplaced === 1 ? 'is' : 'are'} not replaced here` : '',
        w.keysRefused ? `${pl(w.keysRefused, 'line is', 'lines are')} not read (each reason is listed by Record Jira keys)` : '',
      ].filter(Boolean);
      out.push(`Its Jira key column is read the way Record Jira keys reads it: ${pl(w.keysRecorded, 'key')} will be recorded, each joined by its Register ID and checked against the sheet, the row number and the requirement text; nothing is guessed.${extra.length ? ` ${extra.join('; ')}: use Record Jira keys on Set up for ${w.keysNotReplaced + w.keysRefused === 1 ? 'it' : 'them'}.` : ''}`);
    }
  }
  if (r.dismissalsLapsing) {
    const why = w
      ? 'because a cell of each of those rows differs in this copy from the register now (in a write-back copy these are the Feature and Solution cells Forge wrote, and any cell edited since), and a dismissal is kept only while its rows\' cells stay the same'
      : 'because those rows are gone or a cell of theirs differs in this copy, and a dismissal is kept only while its rows\' cells stay the same';
    out.push(`${pl(r.dismissalsLapsing, 'dismissed warning', 'dismissed warnings')} on ${pl(r.rowsWithLapsingDismissals ?? 0, 'row')} will open again after the replacement, ${why}. Dismiss them again on Check if they still do not apply; an acknowledgement of the warnings is then asked for again too.`);
  }
  return out;
}

/** A kept row's Solution set by a person gives way when the sheet's Solution cell is not what it was: the sheet wins. */
function sheetSolutionChanged(old: Pick<RowDbRow, 'solution_set_by_role' | 'solution_raw'>, sheetSolution: string): boolean {
  return !!old.solution_set_by_role && sheetSolution !== old.solution_raw;
}

// ---------------------------------------------------------------------------------------------------------------------
// Pending imports and the preview
// ---------------------------------------------------------------------------------------------------------------------

function newImportId(): string {
  return `imp-${randomBytes(6).toString('hex')}`;
}

/** The preview of an import with its stored mapping (or the detected one). Writes nothing. */
export async function previewOf(db: DatabaseSync, projectId: string, rec: ImportRecord): Promise<ImportPreview> {
  const wb = await workbookOf(rec);
  const det = detect(wb);
  const mapping = rec.mapping ?? det.mapping;
  const parsed = parseWithMapping(wb, mapping);
  const problems = [...parsed.problems];
  if (!det.found && !rec.mapping) problems.unshift('No sheet has a header row with the register\'s column names in its first 15 rows. Choose the register sheet, the header row and the columns.');
  // a mapping stored on a pending import before anyone chose one can only be the saved one (stagePendingImport)
  const source: ImportPreview['mappingSource'] = !rec.mapping ? 'detected' : rec.mappingConfirmed ? 'chosen' : 'saved';
  const sample: SampleRow[] = parsed.rows.slice(0, SAMPLE_ROWS).map((r) => ({
    rowNo: r.rowNo, cells: Object.fromEntries(REGISTER_FIELDS.filter((f) => mapping.columns[f]).map((f) => [f, cut(r.cells[f])])),
  }));
  const replacement = replacementPreview(db, projectId, parsed.rows, wb, mapping);
  problems.push(...replacementSentences(replacement));
  return {
    importId: rec.id, fileName: rec.fileName, bytes: rec.bytes, uploadedAt: rec.uploadedAt, sheets: rec.sheets,
    detected: det.mapping, mapping, mappingSource: source, headers: parsed.headers, fields: parsed.fields, sample,
    counts: parsed.counts, problems, ready: !!mapping.columns.requirement && parsed.rows.length > 0,
    replacement,
  };
}

function dropPendingFiles(rec: ImportRecord, keep: Set<string>): void {
  cache.delete(rec.id);
  if (!keep.has(rec.rawPath) && existsSync(rec.rawPath)) rmSync(rec.rawPath, { force: true });
}

/** Drops the pending import of a project (its record and its file). Returns whether there was one. */
export function discardPending(db: DatabaseSync, projectId: string): boolean {
  const p = getImport(db, projectId, 'pending');
  if (!p) return false;
  deleteImport(db, p.id);
  const active = getImport(db, projectId, 'active');
  dropPendingFiles(p, new Set(active ? [active.rawPath] : []));
  return true;
}

/**
 * Reads an uploaded workbook and stores it as the project's pending import (replacing an earlier pending one). The
 * saved mapping is applied when the header row still matches; otherwise the detected one is proposed. Writes no rows.
 * Throws WorkbookError (from the reader) when the bytes are not a workbook.
 */
export async function stagePendingImport(db: DatabaseSync, dataDir: string, projectId: string, bytes: Uint8Array, fileName: string, actor: Actor, tx: Tx = savepointTx(db), now = new Date()): Promise<ImportPreview> {
  const id = newImportId();
  const wb = await readWorkbook(bytes);
  if (!wb.sheets.length) throw new ImportError('invalid', 'This workbook has no sheets.');
  const det = detect(wb);
  const saved = getImport(db, projectId, 'active')?.mapping;
  const fits = saved && savedMappingFits(wb, saved);
  const mapping: RegisterMapping | null = fits
    ? { ...saved, capabilitySheet: saved.capabilitySheet && wb.sheets.some((s) => s.name === saved.capabilitySheet) ? saved.capabilitySheet : det.mapping.capabilitySheet,
      flowSheet: saved.flowSheet && wb.sheets.some((s) => s.name === saved.flowSheet) ? saved.flowSheet : det.mapping.flowSheet }
    : null;
  const dir = registerDir(dataDir, projectId);
  mkdirSync(dir, { recursive: true });
  const rawPath = join(dir, `${id}.xlsx`);
  writeFileSync(rawPath, bytes);
  cache.set(id, Promise.resolve(wb));
  const rec: ImportRecord = {
    id, projectId, fileName, sha256: sha256(bytes), bytes: bytes.byteLength, uploadedBy: actor.userId, uploadedByRole: actor.role,
    uploadedAt: now.toISOString(), rawPath, sheets: wb.sheets.map(sheetInfo), mapping, mappingConfirmed: false, status: 'pending',
  };
  tx(() => {
    discardPending(db, projectId);
    insertImport(db, rec);
    bumpRev(db, projectId);
  });
  return previewOf(db, projectId, rec);
}

/**
 * Saves a mapping for the pending import. With no pending import but an active one ("Change the mapping"), the kept
 * workbook of the active import is staged again as a pending import first, so nothing changes before a confirm.
 */
export async function putMapping(db: DatabaseSync, dataDir: string, projectId: string, input: Omit<RegisterMapping, 'headerTexts'>, actor: Actor, tx: Tx = savepointTx(db), now = new Date()): Promise<{ preview: ImportPreview; restaged: boolean }> {
  let rec = getImport(db, projectId, 'pending');
  let restaged = false;
  if (!rec) {
    const active = getImport(db, projectId, 'active');
    if (!active) throw new ImportError('not-found', 'There is no upload waiting and no register yet. Upload the register workbook first.');
    if (!existsSync(active.rawPath)) throw new ImportError('conflict', 'The kept copy of the register workbook is missing. Upload the workbook again.');
    const id = newImportId();
    const rawPath = join(registerDir(dataDir, projectId), `${id}.xlsx`);
    copyFileSync(active.rawPath, rawPath);
    rec = { ...active, id, rawPath, status: 'pending', mappingConfirmed: false, uploadedBy: actor.userId, uploadedByRole: actor.role, uploadedAt: now.toISOString() };
    restaged = true;
  }
  const wb = await workbookOf(rec);
  let mapping: RegisterMapping;
  try { mapping = checkMapping(wb, input); } catch (e) { if (restaged && existsSync(rec.rawPath)) rmSync(rec.rawPath, { force: true }); throw e; }
  const record = rec;
  tx(() => {
    if (restaged) insertImport(db, record);
    saveImportMapping(db, record.id, mapping, true);
    bumpRev(db, projectId);
  });
  return { preview: await previewOf(db, projectId, { ...rec, mapping, mappingConfirmed: true }), restaged };
}

export interface ConfirmResult {
  importId: string; first: boolean; rows: number; stay: number; added: number; gone: number;
  capabilities: number; flows: number; columns: string[];
  /** Kept rows whose Solution set in Forge gave way to a changed Solution cell in the sheet. */
  solutionResets: number;
  /** Write-back copy only: Jira keys recorded from its Jira key column, and lines with a key that were not read. */
  keysRecorded?: number;
  keysNotRead?: number;
}

/**
 * Makes the pending import active (design 3.6): capabilities, flows and rows are written in one transaction (the caller
 * wraps it with its audit entry). On the first import of a project the register flag and shared Jira mode go on.
 */
export async function confirmImport(db: DatabaseSync, projectId: string, actor: Actor, tx: Tx = savepointTx(db)): Promise<ConfirmResult> {
  const rec = getImport(db, projectId, 'pending');
  if (!rec) throw new ImportError('not-found', 'There is no upload waiting to be imported. Upload the register workbook first.');
  const wb = await workbookOf(rec);
  const mapping = rec.mapping ?? detect(wb).mapping;
  if (!mapping.columns.requirement) throw new ImportError('invalid', 'Choose the column that holds Final Requirement before importing.');
  const parsed = parseWithMapping(wb, mapping);
  if (!parsed.rows.length) throw new ImportError('invalid', 'No row with content was found under the header row. Check the sheet and the header row.');
  return tx(() => {
    if (getImport(db, projectId, 'pending')?.id !== rec.id) throw new ImportError('conflict', 'Another upload or import happened while this one was being read. Nothing was changed; look at Set up again.');
    // a write-back copy on a replacement: its Jira keys are read as Record Jira keys reads them (checked, never guessed),
    // planned against the register before the rows are written; its Jira key column is then not read as a sheet cell
    const wbk = getImport(db, projectId, 'active') ? writebackKeys(db, projectId, wb, parsed.mapping) : null;
    const out = writeParsed(db, projectId, rec, parsed, actor, { sheetKeys: !wbk });
    if (wbk) {
      out.keysRecorded = wbk.plan ? recordWritebackKeys(db, projectId, wbk.plan) : 0;
      out.keysNotRead = wbk.summary.keysNotReplaced + wbk.summary.keysRefused + (wbk.plan ? wbk.summary.keysRecorded - out.keysRecorded : 0);
    }
    return out;
  });
}

/** The writes of a confirm, for a parsed register. Also used by the test fixture for generated registers. */
export function writeParsed(db: DatabaseSync, projectId: string, rec: ImportRecord, parsed: Parsed, actor: Actor, opts: { sheetKeys?: boolean } = {}): ConfirmResult {
  // false for a write-back copy: its keys are recorded through the checked plan (writebackKeys), not as a sheet cell
  const sheetKey = (k: string) => (opts.sheetKeys === false ? '' : k);
  const previous = getImport(db, projectId, 'active');
  const first = !previous && !registerMode(db, projectId).register;
  const stored = previous ? loadRowRecords(db, projectId, { gone: false }) : [];
  const m = matchRows(stored, parsed.rows);
  const byId = new Map(stored.map((r) => [r.id, r]));
  let next = nextRowNumber(db, projectId);
  let solutionResets = 0;

  if (previous) setImportStatus(db, previous.id, 'replaced');
  saveImportMapping(db, rec.id, parsed.mapping, true);
  setImportStatus(db, rec.id, 'active');
  replaceCapabilities(db, projectId, parsed.capabilities);
  replaceFlows(db, projectId, parsed.flows);
  // reqreg_flow.ord is rewritten above: the flow_ord stored with flow files, callouts and callout links is looked up
  // again now (by the flow's reference and name), so the feature form never reads a number that points at another flow
  resyncFlowOrds(db, projectId);

  const update = db.prepare(`update reqreg_row set import_id = ?, sheet = ?, row_no = ?, ord = ?, capability_raw = ?, blueprint_raw = ?,
    capability_no = ?, source = ?, requirement_raw = ?, requirement = ?, text_hash = ?, solution_raw = ?, solution_text = ?,
    solution_set_by_role = ?, solution_set_at = ?,
    future_map = ?, tech_item = ?, feature_raw = ?, new_for_new = ?, notes = ?, jira_key = ?, cell_flags = ?, gone = 0
    where project_id = ? and id = ?`);
  const insert = db.prepare(`insert into reqreg_row (project_id, id, import_id, sheet, row_no, ord, capability_raw, blueprint_raw, capability_no,
    capability_override, source, requirement_raw, requirement, text_hash, solution_raw, solution_text, solution_set_by_role, solution_set_at,
    future_map, tech_item, feature_raw, new_for_new, notes, jira_key, cell_flags, excluded, excluded_reason, gone)
    values (?,?,?,?,?,?,?,?,?,null,?,?,?,?,?,?,null,null,?,?,?,?,?,?,?,0,null,0)`);
  parsed.rows.forEach((r, i) => {
    const c = r.cells;
    const flags = JSON.stringify({ ...r.flags, ...(r.trim ? { trim: r.trim } : {}) });
    const id = m.matched.get(i);
    if (id) {
      const old = byId.get(id)!;
      // A Solution a person set stays while the sheet's Solution cell says what it said then. When the sheet's cell changed,
      // the sheet wins: its value stands and the person's mark is cleared. Otherwise the newer sheet's value stands.
      const keep = !!old.solution_set_by_role && !sheetSolutionChanged(old, c.solution);
      if (!keep && old.solution_set_by_role) solutionResets++;
      update.run(rec.id, r.sheet, r.rowNo, r.ord, c.capability, c.blueprint, r.capabilityNo, c.source, r.requirementRaw, c.requirement, r.textHash,
        c.solution, keep ? old.solution_text : c.solution, keep ? old.solution_set_by_role : null, keep ? old.solution_set_at : null,
        c.futureMap, c.techItem, c.feature, c.newForNew, c.notes, sheetKey(c.jiraKey) || old.jira_key, flags, projectId, id);
    } else {
      insert.run(projectId, rowIdOf(next++), rec.id, r.sheet, r.rowNo, r.ord, c.capability, c.blueprint, r.capabilityNo, c.source, r.requirementRaw,
        c.requirement, r.textHash, c.solution, c.solution, c.futureMap, c.techItem, c.feature, c.newForNew, c.notes, sheetKey(c.jiraKey), flags);
    }
  });
  setRowHighWater(db, projectId, next - 1);
  if (m.goneIds.length) {
    const gone = db.prepare('update reqreg_row set gone = 1 where project_id = ? and id = ?');
    const unlink = db.prepare('delete from reqreg_feature_row where project_id = ? and row_id = ?');
    for (const id of m.goneIds) { gone.run(projectId, id); unlink.run(projectId, id); }
  }
  if (first) {
    setRegisterFlag(db, projectId, true);
    setSharedJira(db, projectId, true, undefined, actor.role);
  } else if (!registerMode(db, projectId).register) {
    setRegisterFlag(db, projectId, true);
  }
  bumpRev(db, projectId);
  return {
    importId: rec.id, first, rows: parsed.rows.length, stay: m.matched.size, added: parsed.rows.length - m.matched.size, gone: m.goneIds.length,
    capabilities: parsed.capabilities.length, flows: parsed.flows.length, solutionResets,
    columns: REGISTER_FIELDS.filter((f) => parsed.mapping.columns[f]).map((f) => `${f}=${columnLetter(parsed.mapping.columns[f]!)}`),
  };
}

/** Forgets cached workbooks (tests and removal). */
export function clearWorkbookCache(): void { cache.clear(); }

/**
 * Removes a project's register folder (<dataDir>/register/<projectId>/: the kept workbook, flow files, baseline file,
 * form template) when the project is deleted: these are the client's own files, unscrubbed. Only a plain id (letters,
 * digits, _ and -) and only a folder that resolves inside <dataDir>/register/ with that id as its name. Answers null
 * when the folder is gone (or never was), else a plain sentence for the caller to log and report; it never throws.
 */
export function removeRegisterFolder(dataDir: string, projectId: string, rm: typeof rmSync = rmSync): string | null {
  const root = resolve(dataDir, 'register');
  const dir = resolve(registerDir(dataDir, projectId));
  if (!/^[\w-]+$/.test(projectId) || !dir.startsWith(root + sep) || basename(dir) !== projectId) {
    return 'The register files of this project were not removed: its id is not a plain folder name inside the register folder.';
  }
  clearWorkbookCache();
  if (!existsSync(dir)) return null;
  try {
    rm(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
    return null;
  } catch (e) {
    const code = (e as { code?: string }).code ?? 'unknown error';
    console.warn(`[register] could not remove ${dir}: ${code}`);
    return `The register files of this project (folder register/${projectId} in the data folder) could not be removed: ${code}. Remove that folder by hand.`;
  }
}
