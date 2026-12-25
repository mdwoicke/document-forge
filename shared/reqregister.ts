// The requirements register lane (design.md in the register scratch folder): the one contract the server, the web app
// and the tests share. Pure TypeScript with no imports from node or the browser, erasable syntax only.
//
// A register row reaches Jira word for word. The only changes ever made to a requirement's text are the documented
// trimming in trimCell below; everything else is kept exactly as typed. Rule logic for the check (lint) and for the
// feature proposals lives in shared/reqregister-lint.ts and shared/reqregister-group.ts; only their types are here.

// ---------------------------------------------------------------------------------------------------------------------
// Fields of the register sheet and the column mapping
// ---------------------------------------------------------------------------------------------------------------------

export const REGISTER_FIELDS = [
  'capability', 'blueprint', 'source', 'requirement', 'solution', 'futureMap', 'techItem', 'feature', 'newForNew', 'notes', 'jiraKey',
] as const;
export type RegisterField = (typeof REGISTER_FIELDS)[number];

/** The field names as the screen shows them. */
export const FIELD_LABELS: Record<RegisterField, string> = {
  capability: 'Capability',
  blueprint: 'Capability Blueprint',
  source: 'Source',
  requirement: 'Final Requirement',
  solution: 'Solution',
  futureMap: 'Future State Process Map',
  techItem: 'Technical Inventory Item',
  feature: 'Feature',
  newForNew: 'New for new system',
  notes: 'Notes',
  jiraKey: 'Jira key',
};

/** Header texts each field is detected by, already normalised (see normaliseHeader). */
export const FIELD_HEADERS: Record<RegisterField, string[]> = {
  capability: ['capability'],
  blueprint: ['capability blueprint', 'blueprint'],
  source: ['source'],
  requirement: ['final requirement', 'requirement', 'requirement text'],
  solution: ['solution'],
  futureMap: ['future state process map', 'future state map', 'process map'],
  techItem: ['technical inventory item', 'technical inventory', 'tech inventory item'],
  feature: ['feature'],
  newForNew: ['new for new system', 'new for new'],
  notes: ['notes', 'note'],
  jiraKey: ['jira key', 'issue key'],
};

/** Fields that the lint rule person-name treats as data columns (design 4.1). */
export const DATA_FIELDS: RegisterField[] = ['capability', 'blueprint', 'solution', 'futureMap', 'techItem', 'feature', 'newForNew'];

/** Header text compared without case, punctuation ignored, white space collapsed. */
export function normaliseHeader(s: string): string {
  return String(s ?? '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
}

/** The field a header names, or undefined. Never guessed from the data. */
export function fieldOfHeader(header: string): RegisterField | undefined {
  const h = normaliseHeader(header);
  if (!h) return undefined;
  for (const f of REGISTER_FIELDS) if (FIELD_HEADERS[f].includes(h)) return f;
  return undefined;
}

/** 1 -> A, 27 -> AA. Column letters are what the audit trail records. */
export function columnLetter(n: number): string {
  let s = '';
  let x = Math.floor(n);
  while (x > 0) { const m = (x - 1) % 26; s = String.fromCharCode(65 + m) + s; x = Math.floor((x - 1) / 26); }
  return s;
}

/**
 * Which sheet is which and which column holds which field. Columns are 1-based sheet column numbers.
 * `headerTexts` are the header cells as they were when the mapping was saved: a newer copy reuses the mapping only
 * while its header row still says the same.
 */
export interface RegisterMapping {
  registerSheet: string;
  capabilitySheet: string | null;
  flowSheet: string | null;
  /** 1-based row number of the header row in the register sheet. */
  headerRow: number;
  columns: Partial<Record<RegisterField, number>>;
  headerTexts: Partial<Record<RegisterField, string>>;
  /** Column of the capability number in the capability sheet (detected when not given). */
  capabilityNumberColumn?: number | null;
}

// ---------------------------------------------------------------------------------------------------------------------
// Trimming (design 3.2): the only changes ever made to requirement text
// ---------------------------------------------------------------------------------------------------------------------

/** What trimCell removed or changed. Counts only. */
export interface TrimInfo {
  /** Carriage returns (CRLF or lone CR) turned into, or dropped before, a new line. Excel's _x000D_ escape for a real
   *  carriage return is decoded by the workbook reader before this, so it arrives as a CR; a literal "_x000D_" a person
   *  typed arrives as those seven characters and is kept. */
  lineEndings: number;
  /** Characters a Word or Excel file cannot hold (XML 1.0 control characters other than tab and new line). */
  controlChars: number;
  /** White space characters removed at the start of the cell. */
  leading: number;
  /** White space characters removed at the end of the cell. */
  trailing: number;
}

// C0 controls other than tab (09) and new line (0A); CR (0D) is handled in step 1. Also U+FFFE, U+FFFF and lone
// surrogate halves, which no XML file can hold either.
const BAD_XML = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]|[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g;

/**
 * The documented trimming, in this order and nothing else:
 *   1. `\r\n` and lone `\r` become `\n`. (A real carriage return that Excel stored as `_x000D_` is already a CR here:
 *      the workbook reader decodes the escape. Seven typed characters `_x000D_` are a person's text and stay as typed.)
 *   2. XML 1.0 control characters other than tab and new line are removed (and lone surrogate halves, U+FFFE, U+FFFF).
 *   3. White space at the start and end of the whole cell is removed.
 * No Unicode normalisation, no quote or dash change, no collapse of inner spaces. `trim` is null when nothing changed.
 */
export function trimCell(input: string): { text: string; trim: TrimInfo | null } {
  const s0 = String(input ?? '');
  let lineEndings = 0;
  const s1 = s0.replace(/\r\n?/g, () => { lineEndings++; return '\n'; });
  let controlChars = 0;
  const s2 = s1.replace(BAD_XML, () => { controlChars++; return ''; });
  const start = s2.length - s2.trimStart().length;
  const text = s2.trim();
  const trailing = s2.length - start - text.length;
  const info: TrimInfo = { lineEndings, controlChars, leading: start, trailing };
  return { text, trim: lineEndings || controlChars || start || trailing ? info : null };
}

/** The trimming in words, for the Rows screen. */
export function trimDescription(t: TrimInfo | null | undefined): string {
  if (!t) return 'Nothing was trimmed.';
  const n = (k: number, one: string, many: string) => `${k} ${k === 1 ? one : many}`;
  const parts: string[] = [];
  if (t.lineEndings) parts.push(`${n(t.lineEndings, 'Windows line ending', 'Windows line endings')} made a plain new line`);
  if (t.controlChars) parts.push(`${n(t.controlChars, 'control character', 'control characters')} removed (Word and Excel cannot hold ${t.controlChars === 1 ? 'it' : 'them'})`);
  if (t.leading) parts.push(`${n(t.leading, 'white space character', 'white space characters')} removed at the start`);
  if (t.trailing) parts.push(`${n(t.trailing, 'white space character', 'white space characters')} removed at the end`);
  return `${parts.join('; ')}.`;
}

// ---------------------------------------------------------------------------------------------------------------------
// Solution (design 3.3)
// ---------------------------------------------------------------------------------------------------------------------

export const SOLUTIONS = ['Dev', 'Config', 'Business Process'] as const;
export type SolutionLabel = (typeof SOLUTIONS)[number];
export const SOLUTION_VALUES = ['dev', 'config', 'business-process'] as const;
export type SolutionValue = (typeof SOLUTION_VALUES)[number];
export const SOLUTION_LABEL: Record<SolutionValue, SolutionLabel> = { dev: 'Dev', config: 'Config', 'business-process': 'Business Process' };

/**
 * One of the three, compared after trimming and collapsing inner white space, without case. Blank is undefined and
 * stays blank. Anything else (Development, Configuration, BP, "Dev/Config") is undefined too: Forge never maps it.
 */
export function solutionOf(text: string | null | undefined): SolutionValue | undefined {
  const v = String(text ?? '').trim().replace(/\s+/g, ' ').toLowerCase();
  if (v === 'dev') return 'dev';
  if (v === 'config') return 'config';
  if (v === 'business process') return 'business-process';
  return undefined;
}

/** The canonical spelling of a value: 'Dev', 'Config' or 'Business Process'. */
export function canonicalSolution(v: SolutionValue): SolutionLabel {
  return SOLUTION_LABEL[v];
}

/** Where a typed Solution stands: blank, one of the three spelled the canonical way, misspelled, or not one of the three. */
export type SolutionState = 'blank' | 'canonical' | 'spelling' | 'unknown';
export function solutionState(text: string | null | undefined): SolutionState {
  const t = String(text ?? '');
  if (!t.trim()) return 'blank';
  const v = solutionOf(t);
  if (!v) return 'unknown';
  return t === SOLUTION_LABEL[v] ? 'canonical' : 'spelling';
}

/** Filter values for Solution on the Rows screen and in GET /rows. */
export const SOLUTION_FILTERS = ['dev', 'config', 'business-process', 'blank', 'unknown'] as const;
export type SolutionFilter = (typeof SOLUTION_FILTERS)[number];

// ---------------------------------------------------------------------------------------------------------------------
// Capabilities (design 3.4): pure helpers on numbers such as 2.1.1
// ---------------------------------------------------------------------------------------------------------------------

/** A capability number after trimming and dropping a trailing dot, or undefined when it is not one. */
export function parseCapabilityNumber(s: string | null | undefined): string | undefined {
  const v = String(s ?? '').trim().replace(/\.$/, '');
  return /^\d+(\.\d+)*$/.test(v) ? v : undefined;
}

/** The capability number at the start of a cell such as "2.1.1 Credentialing" or "2.1.1. Credentialing". */
export function leadingCapabilityNumber(s: string | null | undefined): string | undefined {
  const m = /^\s*(\d+(?:\.\d+)*)\.?(?=$|[\s:;,)/-])/.exec(String(s ?? ''));
  return m ? m[1] : undefined;
}

export function capabilityLevel(n: string): number {
  return n ? n.split('.').length : 0;
}

/** The number less its last part, or undefined at level 1. */
export function capabilityParent(n: string): string | undefined {
  const i = n.lastIndexOf('.');
  return i > 0 ? n.slice(0, i) : undefined;
}

/** The numbers from level 1 down to the number itself: '2.1.1' -> ['2', '2.1', '2.1.1']. */
export function capabilityChain(n: string): string[] {
  const parts = n.split('.');
  return parts.map((_, i) => parts.slice(0, i + 1).join('.'));
}

/** The Epic of a capability: its level 2 ancestor (or itself). Undefined for a level 1 number. */
export function epicNumberOf(n: string): string | undefined {
  return capabilityLevel(n) >= 2 ? capabilityChain(n)[1] : undefined;
}

/** The Parent Epic of a capability: its level 1 ancestor (or itself). */
export function parentEpicNumberOf(n: string): string | undefined {
  return n ? capabilityChain(n)[0] : undefined;
}

/** True when `n` is `anc` or sits under it. */
export function isUnder(n: string, anc: string): boolean {
  return n === anc || n.startsWith(`${anc}.`);
}

/** Sort order of capability numbers: 2 < 2.1 < 2.1.1 < 2.2 < 10. */
export function compareCapability(a: string, b: string): number {
  const pa = a.split('.').map(Number);
  const pb = b.split('.').map(Number);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    if (pa[i] === undefined) return -1;
    if (pb[i] === undefined) return 1;
    if (pa[i] !== pb[i]) return pa[i] - pb[i];
  }
  return 0;
}

/** A node of the capability map, as served. */
export interface RegisterCapability {
  number: string;
  title: string;
  level: number;
  parent: string | null;
  /** The node itself is struck through on the map (its number or title cell). */
  struck: boolean;
  /** Struck itself or under a struck node. Descoped capabilities produce nothing in the Jira file. */
  descoped: boolean;
  /** The highest struck node this one is descoped with ("descoped with 2.3"); its own number when only it is struck. */
  descopedWith: string | null;
  /** Some of the title is struck through and some is not: in scope, listed for a person to look at. */
  partlyStruck: boolean;
  sheet: string;
  rowNo: number;
  ord: number;
}

/** GET /capabilities adds row counts. */
export interface RegisterCapabilityCount extends RegisterCapability {
  /** Live rows whose capability is exactly this node. */
  rows: number;
  /** Live rows on this node or any node under it. */
  rowsBelow: number;
}

export type CapabilityLookup = readonly RegisterCapability[] | ReadonlyMap<string, RegisterCapability>;
const lookupCache = new WeakMap<object, ReadonlyMap<string, RegisterCapability>>();
function asMap(c: CapabilityLookup): ReadonlyMap<string, RegisterCapability> {
  if (!Array.isArray(c)) return c as ReadonlyMap<string, RegisterCapability>;
  let m = lookupCache.get(c);
  if (!m) { m = new Map((c as readonly RegisterCapability[]).map((x) => [x.number, x])); lookupCache.set(c, m); }
  return m;
}

/** One capability by number. */
export function capabilityByNumber(caps: CapabilityLookup, n: string | null | undefined): RegisterCapability | undefined {
  return n ? asMap(caps).get(n) : undefined;
}

/**
 * The highest struck node among the number and its ancestors that are on the map, or undefined when none is struck.
 * Works for a number that is not on the map itself (its ancestors on the map still count).
 */
export function descopedBy(caps: CapabilityLookup, n: string | null | undefined): string | undefined {
  if (!n) return undefined;
  const m = asMap(caps);
  for (const a of capabilityChain(n)) if (m.get(a)?.struck) return a;
  return undefined;
}

/** On the map and not descoped (itself or through an ancestor). */
export function inScope(caps: CapabilityLookup, n: string | null | undefined): boolean {
  return !!n && asMap(caps).has(n) && !descopedBy(caps, n);
}

/** The map's nodes for the chain of a number, from level 1 down, skipping numbers that are not on the map. */
export function capabilityNodes(caps: CapabilityLookup, n: string | null | undefined): RegisterCapability[] {
  if (!n) return [];
  const m = asMap(caps);
  return capabilityChain(n).map((x) => m.get(x)).filter((x): x is RegisterCapability => !!x);
}

// ---------------------------------------------------------------------------------------------------------------------
// Rows (design 2 and 3.1)
// ---------------------------------------------------------------------------------------------------------------------

/** What the reader noticed about one cell. */
export type CellFlag = 'formula' | 'error' | 'merged' | 'hyperlink' | 'struck' | 'partly-struck';

export interface RowFlags {
  /** The row is hidden in the sheet. It is read like any other. */
  hidden?: boolean;
  /** Control characters removed from the row's cells (trimCell step 2), all cells together. */
  controlChars?: number;
  /** Per mapped field, what the reader noticed about its cell. */
  cells?: Partial<Record<RegisterField, CellFlag[]>>;
  /**
   * The row's capability number came from a cell typed as a number with a fractional part (Excel holds 1.10 as 1.1),
   * so the number may have lost a trailing zero. Which cell: 'blueprint' or 'capability'.
   */
  capabilityAsNumber?: 'blueprint' | 'capability';
}

/** True when the Final Requirement cell is struck through as a whole (every non-blank run). */
export function requirementStruck(r: Pick<RegisterRow, 'cellFlags'>): boolean {
  return (r.cellFlags?.cells?.requirement ?? []).includes('struck');
}

/** True when some of the Final Requirement is struck through and some is not. */
export function requirementPartlyStruck(r: Pick<RegisterRow, 'cellFlags'>): boolean {
  return (r.cellFlags?.cells?.requirement ?? []).includes('partly-struck');
}

/** The most characters a requirement may have. Jira and Excel both stop at 32,767 characters in one field, and the
 *  story description wraps the requirement with a heading and the register's other columns. */
export const MAX_REQUIREMENT_CHARS = 30000;

/** A register row as the API serves it. Who set things is served as a role, never a name. */
export interface RegisterRow {
  id: string;
  sheet: string;
  rowNo: number;
  ord: number;
  capabilityRaw: string;
  blueprintRaw: string;
  /** Resolved at import from Capability Blueprint or Capability (design 3.4); may be a number that is not on the map. */
  capabilityNo: string | null;
  /** Set by a person (Move to another capability); wins over capabilityNo. */
  capabilityOverride: string | null;
  source: string;
  /** The requirement cell exactly as read. */
  requirementRaw: string;
  /** After the documented trimming (trimCell). This is the text that reaches Jira and the form. */
  requirement: string;
  /** sha256 hex of `requirement`. */
  textHash: string;
  /** The Solution cell as read, trimmed. */
  solutionRaw: string;
  /** What stands now: solutionRaw until a person normalises or sets it. */
  solutionText: string;
  /** solutionOf(solutionText). */
  solution: SolutionValue | null;
  solutionSetByRole: string | null;
  solutionSetAt: string | null;
  futureMap: string;
  techItem: string;
  /** The register's own Feature column, as typed. */
  featureRaw: string;
  newForNew: string;
  notes: string;
  jiraKey: string;
  cellFlags: RowFlags;
  excluded: boolean;
  excludedReason: string | null;
  /** What the trimming changed in the requirement, or null. */
  trimmed: TrimInfo | null;
  /** The confirmed feature this row is linked to, or null. */
  featureId: string | null;
}

/** capabilityOverride when a person set one, else capabilityNo. */
export function effectiveCapability(r: Pick<RegisterRow, 'capabilityNo' | 'capabilityOverride'>): string | null {
  return r.capabilityOverride || r.capabilityNo || null;
}

export interface RegisterFlow {
  ord: number;
  name: string;
  ref: string;
  /** The link cell's text, or a hyperlink's address. */
  link: string;
  capability: string;
  sheet: string;
  rowNo: number;
}

/** Row list filters (GET /rows `filter`). */
export const ROW_FILTERS = ['descoped', 'undecided', 'trimmed', 'excluded', 'no-capability'] as const;
export type RowFilter = (typeof ROW_FILTERS)[number];

export interface RowTotals {
  /** Live rows, excluded ones included. */
  all: number;
  bySolution: Record<SolutionFilter, number>;
  byFilter: Record<RowFilter, number>;
}

export interface RowsPage {
  rows: RegisterRow[];
  /** Rows matching the query. */
  total: number;
  offset: number;
  limit: number;
  /** Over every live row, whatever the query. */
  totals: RowTotals;
  rev: number;
}

/** GET /rows/:id. */
export interface RowDetail {
  row: RegisterRow;
  /** The map's nodes from level 1 down to the row's capability. */
  chain: RegisterCapability[];
  descopedWith: string | null;
  feature: { id: string; name: string } | null;
  rev: number;
}

export const MAX_ROWS_PAGE = 500;

// ---------------------------------------------------------------------------------------------------------------------
// Import, summary and the replacement preview (design 3.1, 3.5, 3.6)
// ---------------------------------------------------------------------------------------------------------------------

export interface SheetInfo {
  name: string;
  /** Rows with any content. */
  rows: number;
  /** Highest column with content. */
  columns: number;
  hidden: boolean;
}

/** A header cell of the register sheet. */
export interface HeaderCell { column: number; letter: string; text: string; field: RegisterField | null }

export interface FieldChoice {
  field: RegisterField;
  label: string;
  column: number | null;
  letter: string | null;
  header: string | null;
  /** The first non-blank cell under the header, trimmed and cut to 200 characters for the set up screen. */
  sample: string | null;
}

export interface SampleRow {
  rowNo: number;
  cells: Partial<Record<RegisterField, string>>;
}

export interface ImportCounts {
  /** Rows that become register rows. */
  rowsRead: number;
  blankSkipped: number;
  /** Rows under the header that repeat the header row (a header copied down the sheet): skipped, not imported. */
  repeatedHeaders?: number;
  /** Capability number cells (on the map, or the cell that placed a row) typed as numbers with a fractional part. */
  capabilityNumbersAsNumbers?: number;
  hidden: number;
  capabilities: number;
  descoped: number;
  partlyStruck: number;
  flows: number;
}

export interface FeatureLoss { featureId: string; name: string; losing: number; remaining: number }

export interface ReplacementPreview {
  /** Stored rows matched by text: they keep their id, feature, Solution set by a person, decisions and Jira key. */
  stay: number;
  /** Rows in the new copy with no match: new ids. */
  added: number;
  /** Stored rows with no match in the new copy: kept as gone, never counted or exported again. */
  gone: number;
  goneIds: string[];
  featuresLosingRows: FeatureLoss[];
  /** Kept rows whose Solution changed in the sheet while a person had set a value in Forge: the sheet's value wins. */
  solutionResets?: number;
  /**
   * Wave 2. Dismissed warnings that open again after the replacement: a finding's key follows its rows' cells, so a
   * dismissal lapses when one of its rows goes or a cell of one of its rows differs in the new copy (0 when none).
   */
  dismissalsLapsing?: number;
  /** Wave 2. The rows those lapsing dismissals name. */
  rowsWithLapsingDismissals?: number;
  /** Wave 2. Set when the uploaded file is Forge's write-back copy of the register (design 13.3); null otherwise. */
  writeback?: ReplacementWriteback | null;
}

/** What a replacement does with a write-back copy's Jira key column (read as Record Jira keys reads it). */
export interface ReplacementWriteback {
  /** The file has the "Forge changes" sheet. */
  changesSheet: boolean;
  /** The register sheet has the Register ID column, so its Jira key column is read on the replacement. */
  registerIdColumn: boolean;
  /** Keys that will be recorded: joined by Register ID, checked against the sheet, row and text, the key pattern. */
  keysRecorded: number;
  /** Keys that differ from a key already recorded: not replaced here (Record Jira keys can, with a tick). */
  keysNotReplaced: number;
  /** Lines with a key that is not read (pattern, formula, moved row, changed text, duplicates ...). */
  keysRefused: number;
  /** Set when the Jira key column could not be read at all, in plain words. */
  problem: string | null;
}

export interface ImportPreview {
  importId: string;
  fileName: string;
  bytes: number;
  uploadedAt: string;
  sheets: SheetInfo[];
  /** What Forge found on its own, for the person to confirm or change. */
  detected: RegisterMapping;
  /** What stands now: the saved mapping when it still fits, else the detected one, else what was put. */
  mapping: RegisterMapping;
  mappingSource: 'detected' | 'saved' | 'chosen';
  headers: HeaderCell[];
  fields: FieldChoice[];
  sample: SampleRow[];
  counts: ImportCounts;
  /** Plain sentences about what is missing or doubtful (no requirement column, duplicate headers ...). */
  problems: string[];
  /** True when the mapping is good enough to import (a register sheet and a requirement column). */
  ready: boolean;
  /** When a register exists already. */
  replacement: ReplacementPreview | null;
}

export interface RegisterModeInfo {
  register: boolean;
  sharedJira: boolean;
  /** The stored team label, or the default team-<project key in lower case>. */
  teamLabel: string;
  teamLabelIsDefault: boolean;
}

export interface RegisterCounts {
  /** Live rows (gone rows never counted). */
  rows: number;
  excluded: number;
  bySolution: Record<SolutionFilter, number>;
  capabilities: number;
  descoped: number;
  partlyStruck: number;
  flows: number;
  /** Rows under a descoped capability with no decision yet. */
  undecided: number;
  features: number;
}

export interface RegisterSummary {
  hasRegister: boolean;
  fileName: string | null;
  uploadedAt: string | null;
  sheets: SheetInfo[];
  mapping: RegisterMapping | null;
  counts: RegisterCounts;
  rev: number;
  mode: RegisterModeInfo;
  /** An upload waiting for its mapping to be confirmed. */
  pending: { importId: string; fileName: string; uploadedAt: string } | null;
  /**
   * Whether a register may be imported into this project, by the same test the import uses: false only when the project
   * has no register yet and already holds documents or generated items (a register needs a project of its own). Always
   * served by the server; optional so older readers and offline preview data still type.
   */
  canImport?: boolean;
  /** Why not, in words, when canImport is false; else null. */
  whyNot?: string | null;
}

/** The answer of every row write. */
export interface RowWriteResult { count: number; rev: number; summary: RegisterSummary }

export function defaultTeamLabel(projectKey: string): string {
  return `team-${projectKey.toLowerCase()}`;
}

/** The project mode as the register lane uses it. mode.ts serves { register, sharedJira, teamLabel }. */
export interface RegisterMode { register: boolean; sharedJira: boolean; teamLabel: string }

// ---------------------------------------------------------------------------------------------------------------------
// Features (design 5)
// ---------------------------------------------------------------------------------------------------------------------

export const SIZES = ['', 'XS', 'S', 'M', 'L', 'XL'] as const;
export type Size = (typeof SIZES)[number];

export const SIGNOFF_STATES = ['not-sent', 'sent', 'signed-off', 'changes-asked'] as const;
export type SignoffState = (typeof SIGNOFF_STATES)[number];
export const SIGNOFF_LABEL: Record<SignoffState, string> = {
  'not-sent': 'Not sent', sent: 'Sent for sign-off', 'signed-off': 'Signed off', 'changes-asked': 'Changes asked',
};

export interface RegisterFeature {
  /** F-<anchor>-<nn>, for example F-2.1.1-01. Never reused. */
  id: string;
  /** A capability number at any depth. */
  anchor: string;
  seq: number;
  name: string;
  size: Size;
  wave: number | null;
  dayOne: boolean | null;
  /** A role or team, never a person's name. */
  ownerRole: string;
  signoff: SignoffState;
  signoffSetByRole: string | null;
  signoffSetAt: string | null;
  jiraKey: string;
  createdAt: string;
  updatedAt: string;
  rev: number;
  rowIds: string[];
}

export function featureId(anchor: string, seq: number): string {
  return `F-${anchor}-${String(seq).padStart(2, '0')}`;
}

export type ProposalRule = 'feature-column' | 'tech-item' | 'flow' | 'capability' | 'similar-wording';

/** A suggested grouping. Never counted as a feature anywhere. */
export interface FeatureProposal {
  /** Hash of rule and row ids. */
  key: string;
  rule: ProposalRule;
  /** The reason in words. */
  reason: string;
  /** The deepest capability common to its rows. */
  anchor: string;
  suggestedName: string;
  rowIds: string[];
}

// ---------------------------------------------------------------------------------------------------------------------
// The check (design 4): types only; the rules are in shared/reqregister-lint.ts
// ---------------------------------------------------------------------------------------------------------------------

export const LINT_RULES = [
  'requirement-blank', 'solution-unknown', 'capability-missing', 'capability-top-level', 'descoped-undecided',
  'solution-blank', 'solution-spelling', 'displaced-text', 'dev-without-feature', 'feature-on-non-dev', 'near-duplicate',
  'reads-like-other-capability', 'flow-link-broken', 'new-for-new-blank', 'person-name', 'formula-text', 'capability-partly-struck',
  'requirement-struck', 'requirement-partly-struck', 'capability-gap', 'requirement-too-long', 'capability-number-as-number',
  'feature-anchor-descoped',
] as const;
export type LintRule = (typeof LINT_RULES)[number];
export type Severity = 'error' | 'warning';

export const LINT_SEVERITY: Record<LintRule, Severity> = {
  'requirement-blank': 'error', 'solution-unknown': 'error', 'capability-missing': 'error', 'capability-top-level': 'error',
  'descoped-undecided': 'error', 'solution-blank': 'warning', 'solution-spelling': 'warning', 'displaced-text': 'warning',
  'dev-without-feature': 'warning', 'feature-on-non-dev': 'warning', 'near-duplicate': 'warning',
  'reads-like-other-capability': 'warning', 'flow-link-broken': 'warning', 'new-for-new-blank': 'warning',
  'person-name': 'warning', 'formula-text': 'warning', 'capability-partly-struck': 'warning',
  'requirement-struck': 'error', 'requirement-partly-struck': 'warning', 'capability-gap': 'error', 'requirement-too-long': 'error',
  'capability-number-as-number': 'warning', 'feature-anchor-descoped': 'warning',
};

export const LINT_DISMISSIBLE: Record<LintRule, boolean> = {
  'requirement-blank': false, 'solution-unknown': false, 'capability-missing': false, 'capability-top-level': false,
  'descoped-undecided': false, 'solution-blank': false, 'solution-spelling': false, 'displaced-text': false,
  'dev-without-feature': false, 'feature-on-non-dev': false, 'near-duplicate': true, 'reads-like-other-capability': true,
  'flow-link-broken': false, 'new-for-new-blank': false, 'person-name': true, 'formula-text': false, 'capability-partly-struck': true,
  'requirement-struck': false, 'requirement-partly-struck': true, 'capability-gap': false, 'requirement-too-long': false,
  'capability-number-as-number': false, 'feature-anchor-descoped': false,
};

export type FindingFix =
  | { kind: 'normalise'; count: number }
  | { kind: 'set-solution'; fromText: string; count: number }
  | { kind: 'decide'; count: number }
  /** Leave the rows out of Jira (no move offered): a struck-through requirement. */
  | { kind: 'exclude'; count: number };

export interface Finding {
  /** rule + sorted row ids + each row's text hash and a hash of all its cells: changes when any cell of its rows does. */
  key: string;
  rule: LintRule;
  severity: Severity;
  rowIds: string[];
  message: string;
  fix?: FindingFix;
  dismissible: boolean;
}

export interface LintDismissal { key: string; reason: string; byRole: string; at: string }
export interface LintAck { warningsHash: string; count: number; byRole: string; at: string }

export type GateState = 'blocked' | 'needs-acknowledging' | 'passes-with-warnings' | 'passes';
export interface Gate {
  state: GateState;
  errors: number;
  /** Open warnings (not dismissed). */
  warnings: number;
  dismissed: number;
  /** sha256 of the sorted keys of the open warnings: what an acknowledgement is for. */
  warningsHash?: string;
  acknowledged?: { byRole: string; at: string } | null;
}

// ---------------------------------------------------------------------------------------------------------------------
// The Jira hierarchy profile (design 6.2)
// ---------------------------------------------------------------------------------------------------------------------

export type LevelMode = 'issue' | 'label';
export type SolutionAs = 'label' | 'field' | 'both';

export interface RegisterJiraProfile {
  projectKey: string;
  initiative: { name: string; mode: LevelMode; type: string };
  parentEpic: { mode: LevelMode; type: string };
  epicType: string;
  storyType: string;
  subtaskType: string;
  featureAnchorType: string;
  emptyEpics: boolean;
  solution: { as: SolutionAs; fieldName: string };
  capabilityLabel: boolean;
  subtasks: Record<SolutionValue, string[]>;
  syncedTypes: string[];
  extraLabels: string[];
}

export const SUBTASK_DEFAULTS: Record<SolutionValue, string[]> = {
  dev: ['Development', 'QA', 'UAT'],
  config: ['Configuration', 'QA', 'UAT'],
  'business-process': ['UAT'],
};
export const MAX_SUBTASKS = 8;
export const MAX_SUBTASK_NAME = 60;

/** The profile used until a person saves one. Computed in code; never stored by a read. */
export function defaultProfile(projectKey: string, projectName: string): RegisterJiraProfile {
  return {
    projectKey,
    initiative: { name: projectName, mode: 'issue', type: 'Initiative' },
    parentEpic: { mode: 'issue', type: 'Parent Epic' },
    epicType: 'Epic',
    storyType: 'Story',
    subtaskType: 'Sub-task',
    featureAnchorType: 'Story',
    emptyEpics: true,
    solution: { as: 'label', fieldName: 'Solution' },
    capabilityLabel: true,
    subtasks: { dev: [...SUBTASK_DEFAULTS.dev], config: [...SUBTASK_DEFAULTS.config], 'business-process': [...SUBTASK_DEFAULTS['business-process']] },
    syncedTypes: [],
    extraLabels: [],
  };
}

export const SOLUTION_JIRA_LABEL: Record<SolutionValue, string> = {
  dev: 'solution-dev', config: 'solution-config', 'business-process': 'solution-business-process',
};

// ---------------------------------------------------------------------------------------------------------------------
// Feature forms (design 8)
// ---------------------------------------------------------------------------------------------------------------------

export interface FormHeading { level: 1 | 2 | 3; text: string }
export interface FormOutline {
  source: 'default' | 'template';
  /** The template's file name when there is one. */
  fileName: string | null;
  headings: FormHeading[];
  /** True while the built-in outline is used: every form says "Outline assumed until the team's template arrives." */
  assumed: boolean;
}

export const OUTLINE_ASSUMED_NOTE = "Outline assumed until the team's template arrives.";

export const DEFAULT_OUTLINE: FormHeading[] = [
  { level: 1, text: 'Feature summary' },
  { level: 1, text: 'Requirements in this feature' },
  { level: 1, text: 'Future-state process' },
  { level: 1, text: 'What is new against the current system' },
  { level: 1, text: 'Assumptions and open questions' },
  { level: 1, text: 'Size' },
  { level: 1, text: 'Jira' },
  { level: 1, text: 'Sign-off' },
];

// ---------------------------------------------------------------------------------------------------------------------
// Wave 2 (design 13): flow files and callouts (update 7), capacity, sizing and waves (updates 8 and 9), the
// current-system baseline (update 12). Types only; the rules live in the tab builders' own shared files. Every table
// below is created by ensureRegisterTables (server/src/reqregister/store.ts) and read there.
// ---------------------------------------------------------------------------------------------------------------------

/** How a flow file was matched to a Flow Inventory entry: by Forge on the file name, or by a person. */
export type FlowMatchBy = 'name' | 'ref' | 'link' | 'person';

/** An uploaded flow file (reqreg_flowfile). Never a source document; read by rules only. */
export interface RegisterFlowFile {
  id: string;
  fileName: string;
  sha256: string;
  bytes: number;
  /** The kept file under <dataDir>/register/<pid>/flows/. Server side only; never served. */
  rawPath: string;
  /** The `ord` of the matched Flow Inventory entry (reqreg_flow), or null while not matched. reqreg_flow is written
   *  again on every register replace, so a reader resolves this against the current flows and treats a miss as not
   *  matched. */
  flowOrd: number | null;
  matchedBy: FlowMatchBy | null;
  uploadedAt: string;
  uploadedByRole: string;
}

/** A tech-dev callout read from a flow file (reqreg_callout). */
export interface RegisterCallout {
  id: string;
  fileId: string;
  flowOrd: number | null;
  /** The reference after the marker (TD-012, #14, 12), or '' when the shape has none (kept and flagged). */
  ref: string;
  /** The shape's text as typed in the flow file (markup stripped by the reader). Text only, on screen and in Word. */
  text: string;
  shapeId: string;
  /** The page (diagram) name, '' when the file has one unnamed page. */
  page: string;
  ord: number;
}

/** A person's link of a callout to a feature (reqreg_feature_callout): one feature per callout. Kept by flow and ref
 *  too, so a link whose callout went away on a re-upload is listed, never dropped. */
export interface RegisterFeatureCallout {
  calloutId: string;
  flowOrd: number | null;
  ref: string;
  featureId: string;
  byRole: string;
  at: string;
}

/** The callout marker until a person saves another (setting 'flow-marker'). Also matched as "tech dev", "techdev". */
export const DEFAULT_FLOW_MARKER = 'tech-dev';

/** Names of the per-project settings in reqreg_setting. */
export const REGISTER_SETTINGS = ['flow-marker', 'capacity', 'sizing'] as const;
export type RegisterSettingName = (typeof REGISTER_SETTINGS)[number];

/** A saved setting as read back: the JSON value as stored (the owning tab validates it), who saved it and when. */
export interface SavedSetting<T> { value: T; updatedAt: string; updatedByRole: string }

/** A wave number a person saved for a level 1 or level 2 capability (reqreg_capability_wave). */
export interface RegisterCapabilityWave { number: string; wave: number }

/** The T-shirt sizes that carry points (Size less the blank). */
export type SizedSize = Exclude<Size, ''>;
export const SIZED_SIZES: readonly SizedSize[] = ['XS', 'S', 'M', 'L', 'XL'];
/** Point range per size (setting 'sizing'). */
export type RegisterSizing = Record<SizedSize, { low: number; high: number }>;

/** Capacity settings (setting 'capacity'). Dates are ISO days (YYYY-MM-DD). */
export interface RegisterCapacity {
  firstSprintStart: string;
  sprintWeeks: number;
  targetDate: string;
  developers: number;
  pointsPerDeveloper: number;
  /** Set by confirming the what-if "defer features not needed on day one". */
  deferNotDayOne?: boolean;
}

/** Columns of the baseline sheet, 1-based. */
export interface BaselineMapping {
  sheet: string;
  headerRow: number;
  columns: { key?: number; summary?: number; description?: number; group?: number };
  headerTexts?: { key?: string; summary?: string; description?: string; group?: string };
}

/** The uploaded current-system document (reqreg_baseline, one per project). */
export interface RegisterBaselineFile {
  fileName: string;
  sha256: string;
  bytes: number;
  /** Server side only; never served. */
  rawPath: string;
  sheet: string | null;
  headerRow: number | null;
  mapping: BaselineMapping | null;
  confirmed: boolean;
  uploadedAt: string;
  uploadedByRole: string;
}

/** One item of the current system (reqreg_baseline_item). */
export interface RegisterBaselineItem {
  id: string;
  /** The current system's own key, as typed ('' when the sheet has none). */
  key: string;
  /** Summary and or description as the mapping says, as typed. */
  text: string;
  textHash: string;
  /** The old feature or epic name, '' when none. */
  group: string;
  sheet: string;
  rowNo: number;
  ord: number;
}

export const BASELINE_TAGS = ['carried', 'changed', 'new'] as const;
export type BaselineTagValue = (typeof BASELINE_TAGS)[number];
export const BASELINE_TAG_LABEL: Record<BaselineTagValue, string> = { carried: 'Carried', changed: 'Changed', new: 'New' };

/** A tag a person confirmed or changed (reqreg_baseline_tag). Suggestions are computed on read and never stored. */
export interface RegisterBaselineTag {
  rowId: string;
  tag: BaselineTagValue;
  itemId: string | null;
  /** The row's text hash when the person confirmed: a different hash now means "changed since it was confirmed". */
  rowTextHash: string;
  confirmed: boolean;
  byRole: string;
  at: string;
}

/** A person's "this feature existed before as <group>" (reqreg_baseline_feature). */
export interface RegisterBaselineFeature { featureId: string; group: string; byRole: string; at: string }

export interface LoadedBaseline {
  file: RegisterBaselineFile | null;
  items: RegisterBaselineItem[];
  tags: RegisterBaselineTag[];
  features: RegisterBaselineFeature[];
}
