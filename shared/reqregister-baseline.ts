// The current-system baseline compare of the requirements register (design 13.4): rules only, no model, no node or
// browser imports, so the server, the web app and the tests run the same code.
//
// Tags, per live register row, against the items of the current system's Jira mapping document:
//   Carried  the row's requirement equals an item's text once case, runs of white space and punctuation at the start
//            and the end are ignored (normaliseForCarried).
//   Changed  not Carried, but the closest item is at least CHANGED_THRESHOLD alike by the check's own measure: token
//            Jaccard (lintTokens and jaccard, imported from shared/reqregister-lint.ts, the near-duplicate measure).
//   New      neither.
// Every tag is a suggestion until a person confirms it. Only what a person confirmed is stored; suggestions are computed
// here on every read. A confirmed tag whose row text changed since (text hash) counts as a suggestion again.
//
// Matching never compares every pair: items are indexed by token; a row is compared only with the items that share one
// of its rarest tokens (prefix filtering: two token sets at least t alike by Jaccard share one of the first
// n - ceil(t * n) + 1 tokens of each in one fixed order, rarest first), and only when their sizes allow t at all. Tokens
// are numbered once per index, so a comparison is a merge of two short sorted number lists (the same count, and so the
// same score, as jaccard in reqregister-lint.ts). Each row is compared with at most MAX_BASELINE_CANDIDATES items; when
// the cap is hit the row says so and the tab says how many rows hit it.
import { jaccard, lintTokens } from './reqregister-lint.ts';
import {
  BASELINE_TAGS, type BaselineMapping, type BaselineTagValue, type RegisterBaselineFeature, type RegisterBaselineItem, type RegisterBaselineTag,
} from './reqregister.ts';

export { BASELINE_TAGS };

/** Changed: the closest item is at least this alike (token Jaccard, 0..1). The check's near-duplicate rule uses 0.8 on
 *  the same measure; a requirement carried over with a few words edited scores lower, so the baseline uses 0.5. */
export const CHANGED_THRESHOLD = 0.5;
/** "Existed before": at least this share of a feature's rows match items of one old feature (group). */
export const FEATURE_SHARE = 0.5;
/** At most this many items are compared with one row. 500 keeps a worst case (5,000 rows against 5,000 items that all
 *  share their words) to a few seconds; a real document rarely gives a row more than a few dozen candidates. */
export const MAX_BASELINE_CANDIDATES = 500;
/** Upload limits. */
export const MAX_BASELINE_BYTES = 20 * 1024 * 1024;
export const MAX_BASELINE_MB = 20;
export const MAX_BASELINE_ITEMS = 20000;
/** A sheet wider than this many columns is refused (a Jira export has a few dozen). */
export const MAX_BASELINE_COLUMNS = 256;
/** A sheet with more rows of text than this is refused before anything else is read from it (the item limit and room
 *  for a title and a header). */
export const MAX_BASELINE_SHEET_ROWS = MAX_BASELINE_ITEMS + 100;
/** A workbook with more sheets than this is refused. */
export const MAX_BASELINE_SHEETS = 50;
/** An item text longer than this is cut (Excel holds 32,767 characters in a cell; the register limit is 30,000). */
export const MAX_ITEM_CHARS = 30000;
/** Rows per page on the tab, and the most one read may ask for. */
export const BASELINE_PAGE = 50;
export const MAX_BASELINE_PAGE = 200;

export const TAG_MEANING: Record<BaselineTagValue, string> = {
  carried: 'The requirement is the same as a current-system item once case, spaces and punctuation at the start and end are ignored.',
  changed: `Not the same, but the closest current-system item is at least ${Math.round(CHANGED_THRESHOLD * 100)}% alike by its words.`,
  new: `No current-system item is the same or at least ${Math.round(CHANGED_THRESHOLD * 100)}% alike.`,
};

/** How the words are compared, in one plain paragraph for the tab and the Excel sheet. */
export const MEASURE_TEXT =
  `"Alike by its words" is the measure the Jira debt check uses for near-duplicates: the words the two texts share, divided by all the different words of both, with case and punctuation ignored and small words such as "the", "of" and "and" left out. The check calls two rows near-duplicates at 80%; here ${Math.round(CHANGED_THRESHOLD * 100)}% is enough for Changed, because a requirement carried over with a few words edited scores lower than a copy.`;

/** The layout the tab assumes until the team's real document arrives. */
export const BASELINE_ASSUMED_NOTE =
  "The layout of the current-system document is assumed until the team's real one arrives: one sheet with a header row, then one item per row, with a key column, a summary and or a description, and the old feature or epic name. If the team's document is laid out differently, map its columns here and tell the person who looks after Document Forge.";

/** Characters never shown from an uploaded document: control characters Word and Excel cannot hold (those trimCell
 *  removes) and the bidirectional controls that can make text read differently from what it holds (U+202A to U+202E,
 *  U+2066 to U+2069). */
const NOT_SHOWN = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F\uFFFE\uFFFF\u202A-\u202E\u2066-\u2069]|[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g;
export function shownText(s: string): string {
  return String(s ?? '').replace(NOT_SHOWN, '');
}

// ---------------------------------------------------------------------------------------------------------------------
// Matching
// ---------------------------------------------------------------------------------------------------------------------

/** Lower case, runs of white space as one space, punctuation and white space at the start and the end dropped. */
export function normaliseForCarried(text: string): string {
  return text.toLowerCase().replace(/\s+/gu, ' ').replace(/^[\s\p{P}]+|[\s\p{P}]+$/gu, '');
}

/** The text an item is compared by: the Description when that column is mapped and the cell is not blank, else the
 *  Summary. Exactly as typed (no trimming), cut at MAX_ITEM_CHARS. */
export function itemTextOf(summary: string, description: string, mapping: Pick<BaselineMapping, 'columns'>): string {
  const d = mapping.columns.description ? description : '';
  const s = mapping.columns.summary ? summary : '';
  const t = d.trim() ? d : s.trim() ? s : '';
  return t.length > MAX_ITEM_CHARS ? t.slice(0, MAX_ITEM_CHARS) : t;
}

export interface MatchItem { id: string; text: string; ord: number }

export interface BaselineIndex {
  items: MatchItem[];
  /** Normalised text to the first item (by ord) with it. */
  exact: Map<string, number>;
  sets: Set<string>[];
  /** Item frequency of each token: the global order is rarest first, ties by the token itself. */
  freq: Map<string, number>;
  /** Token to the items that hold it. */
  postings: Map<string, number[]>;
  /** Token to its number in this index, and each item's tokens as sorted numbers (for a fast comparison). */
  tokenNo?: Map<string, number>;
  numbers?: Int32Array[];
}

export function buildIndex(items: readonly MatchItem[]): BaselineIndex {
  const sorted = [...items].sort((a, b) => a.ord - b.ord);
  const exact = new Map<string, number>();
  const sets: Set<string>[] = [];
  const freq = new Map<string, number>();
  const postings = new Map<string, number[]>();
  const tokenNo = new Map<string, number>();
  const numbers: Int32Array[] = [];
  sorted.forEach((it, i) => {
    const n = normaliseForCarried(it.text);
    if (n && !exact.has(n)) exact.set(n, i);
    const s = new Set(lintTokens(it.text));
    sets.push(s);
    const nums = new Int32Array(s.size);
    let k = 0;
    for (const t of s) {
      freq.set(t, (freq.get(t) ?? 0) + 1);
      const p = postings.get(t);
      if (p) p.push(i); else postings.set(t, [i]);
      let no = tokenNo.get(t);
      if (no === undefined) { no = tokenNo.size; tokenNo.set(t, no); }
      nums[k++] = no;
    }
    numbers.push(nums.sort());
  });
  return { items: sorted, exact, sets, freq, postings, tokenNo, numbers };
}

/** How many numbers two sorted lists share. */
function sharedCount(a: Int32Array, b: Int32Array): number {
  let i = 0; let j = 0; let n = 0;
  while (i < a.length && j < b.length) {
    const x = a[i]; const y = b[j];
    if (x === y) { n++; i++; j++; } else if (x < y) i++; else j++;
  }
  return n;
}

export interface Suggestion {
  tag: BaselineTagValue;
  /** The matched item for Carried and Changed; null for New. */
  itemId: string | null;
  /** Token Jaccard against the matched item (1 for Carried), null for New. */
  score: number | null;
  /** The row was compared with MAX_BASELINE_CANDIDATES items only, so a closer item may have been missed. */
  capped: boolean;
}

const rank = (freq: Map<string, number>) => (a: string, b: string) => (freq.get(a) ?? 0) - (freq.get(b) ?? 0) || (a < b ? -1 : a > b ? 1 : 0);

/** The suggested tag of one requirement text. A blank text (or one with no words) is New: there is nothing to compare. */
export function suggestFor(index: BaselineIndex, text: string, threshold = CHANGED_THRESHOLD): Suggestion {
  const norm = normaliseForCarried(text);
  if (!norm) return { tag: 'new', itemId: null, score: null, capped: false };
  const hit = index.exact.get(norm);
  if (hit !== undefined) return { tag: 'carried', itemId: index.items[hit].id, score: 1, capped: false };
  const set = new Set(lintTokens(text));
  if (!set.size) return { tag: 'new', itemId: null, score: null, capped: false };
  const toks = [...set].sort(rank(index.freq));
  const prefix = toks.length - Math.ceil(threshold * toks.length) + 1;
  // the row's tokens as the index numbers them (a token no item holds can only add to the union, never to the count)
  let mine: Int32Array | undefined;
  if (index.tokenNo && index.numbers) {
    const known: number[] = [];
    for (const t of set) { const no = index.tokenNo.get(t); if (no !== undefined) known.push(no); }
    mine = Int32Array.from(known).sort();
  }
  const seen = new Set<number>();
  let capped = false;
  let best = -1;
  let bestScore = -1;
  outer: for (let k = 0; k < prefix; k++) {
    const list = index.postings.get(toks[k]);
    if (!list) continue;
    for (const j of list) {
      if (seen.has(j)) continue;
      if (seen.size >= MAX_BASELINE_CANDIDATES) { capped = true; break outer; }
      seen.add(j);
      const other = index.sets[j];
      const small = Math.min(set.size, other.size);
      const big = Math.max(set.size, other.size);
      if (small < threshold * big) continue;
      let score: number;
      if (mine) { const inter = sharedCount(mine, index.numbers![j]); score = inter / (set.size + other.size - inter); }
      else score = jaccard(set, other);
      if (score > bestScore || (score === bestScore && j < best)) { best = j; bestScore = score; }
    }
  }
  if (best >= 0 && bestScore >= threshold) return { tag: 'changed', itemId: index.items[best].id, score: bestScore, capped };
  return { tag: 'new', itemId: null, score: null, capped };
}

/** Token Jaccard of a row text and an item text, for showing a confirmed match's score; null when either has no words. */
export function scoreOf(a: string, b: string): number | null {
  const x = new Set(lintTokens(a));
  const y = new Set(lintTokens(b));
  if (!x.size || !y.size) return null;
  return jaccard(x, y);
}

// ---------------------------------------------------------------------------------------------------------------------
// The view: suggestions, confirmed tags, counts, disagreements, features that existed before
// ---------------------------------------------------------------------------------------------------------------------

/** What the register's own New for new system cell says: yes, no, or not judged (blank or any other text). */
export function newForNewValue(cell: string): 'yes' | 'no' | null {
  const v = cell.trim().toLowerCase();
  if (['yes', 'y', 'true', 'new'].includes(v)) return 'yes';
  if (['no', 'n', 'false'].includes(v)) return 'no';
  return null;
}

/** The register row facts the compare reads. */
export interface BaselineRowInput {
  id: string;
  requirement: string;
  textHash: string;
  solution: string | null;
  featureId: string | null;
  newForNew: string;
  excluded: boolean;
}

export type BaselineRowState = 'suggested' | 'confirmed' | 'stale';
export const BASELINE_STATES = ['suggested', 'confirmed', 'stale'] as const;
export const STATE_LABEL: Record<BaselineRowState, string> = {
  suggested: 'Suggestion', confirmed: 'Confirmed', stale: 'Changed since it was confirmed',
};

export interface BaselineRowView {
  rowId: string;
  suggestion: Suggestion;
  /** The tag a person stored, whether or not it still holds. */
  stored: RegisterBaselineTag | null;
  /** confirmed: a stored tag whose row text is unchanged; stale: a stored tag whose row text changed (it counts as a
   *  suggestion again); suggested: nothing stored. */
  state: BaselineRowState;
  /** What stands: the stored tag when confirmed, else the suggestion. */
  tag: BaselineTagValue;
  itemId: string | null;
  score: number | null;
}

export interface FeatureExistedBefore {
  featureId: string;
  name: string;
  /** The feature's live rows. */
  rows: number;
  /** The group with the most matching rows when at least half of the rows match it, else null. */
  suggestion: { group: string; matched: number } | null;
  /** Rows matched per group, most first (ties by name). */
  matchedBy: { group: string; matched: number }[];
  confirmed: { group: string; byRole: string; at: string } | null;
}

export interface UnfeaturedGroup { group: string; rowIds: string[] }

export interface TagCount { total: number; confirmed: number; suggested: number }

export interface BaselineView {
  rows: BaselineRowView[];
  counts: Record<BaselineTagValue, TagCount>;
  stale: string[];
  /** Row ids of confirmed tags whose row is no longer a live row of the register. A replacement that edits a row's
   *  requirement gives it a new id (rows are matched by their text), so its confirmed tag is left here. */
  orphaned: string[];
  capped: number;
  disagreements: { rowId: string; cell: string; tag: BaselineTagValue }[];
  features: FeatureExistedBefore[];
  unfeatured: UnfeaturedGroup[];
  groups: string[];
}

export interface BaselineViewInput {
  rows: readonly BaselineRowInput[];
  items: readonly RegisterBaselineItem[];
  tags: readonly RegisterBaselineTag[];
  features: readonly { id: string; name: string; rowIds: readonly string[] }[];
  links: readonly RegisterBaselineFeature[];
  /** A prebuilt index of `items` (the server keeps one per baseline). */
  index?: BaselineIndex;
  /** Suggestions already worked out, by row text hash (the server keeps them per baseline, so a register change only
   *  matches the texts it has not seen). A row whose text hash is missing here is matched now. */
  suggestions?: ReadonlyMap<string, Suggestion>;
}

const byName = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/** Everything the tab shows, computed from the stored facts. Pure; writes nothing. */
export function baselineView(input: BaselineViewInput): BaselineView {
  let built = input.index;
  const index = () => (built ??= buildIndex(input.items));
  const itemById = new Map(input.items.map((i) => [i.id, i]));
  const tagByRow = new Map(input.tags.map((t) => [t.rowId, t]));
  const counts = Object.fromEntries(BASELINE_TAGS.map((t) => [t, { total: 0, confirmed: 0, suggested: 0 }])) as Record<BaselineTagValue, TagCount>;
  const rows: BaselineRowView[] = [];
  const stale: string[] = [];
  const disagreements: BaselineView['disagreements'] = [];
  let capped = 0;
  for (const r of input.rows) {
    const suggestion = input.suggestions?.get(r.textHash) ?? suggestFor(index(), r.requirement);
    if (suggestion.capped) capped++;
    const stored = tagByRow.get(r.id) ?? null;
    const holds = !!stored && stored.confirmed && stored.rowTextHash === r.textHash && (!stored.itemId || itemById.has(stored.itemId));
    const state: BaselineRowState = !stored ? 'suggested' : holds ? 'confirmed' : 'stale';
    let view: BaselineRowView;
    if (holds && stored) {
      const item = stored.itemId ? itemById.get(stored.itemId) : undefined;
      view = { rowId: r.id, suggestion, stored, state, tag: stored.tag, itemId: stored.itemId, score: item ? scoreOf(r.requirement, item.text) : null };
      if (stored.tag === 'carried' && item && normaliseForCarried(item.text) === normaliseForCarried(r.requirement)) view.score = 1;
    } else {
      view = { rowId: r.id, suggestion, stored, state, tag: suggestion.tag, itemId: suggestion.itemId, score: suggestion.score };
    }
    if (state === 'stale') stale.push(r.id);
    const c = counts[view.tag];
    c.total++;
    if (state === 'confirmed') c.confirmed++; else c.suggested++;
    if (state === 'confirmed') {
      const said = newForNewValue(r.newForNew);
      if ((said === 'yes' && view.tag === 'carried') || (said === 'no' && view.tag === 'new')) disagreements.push({ rowId: r.id, cell: r.newForNew, tag: view.tag });
    }
    rows.push(view);
  }

  // the old feature (group) each row matches: Carried or Changed (confirmed, or suggested when not confirmed) to an item
  // whose group is not blank
  const groupOfRow = new Map<string, string>();
  for (const v of rows) {
    if (v.tag === 'new' || !v.itemId) continue;
    const g = itemById.get(v.itemId)?.group.trim() ? itemById.get(v.itemId)!.group : '';
    if (g) groupOfRow.set(v.rowId, g);
  }
  const live = new Map(input.rows.map((r) => [r.id, r]));
  const linkOf = new Map(input.links.map((l) => [l.featureId, l]));
  const features: FeatureExistedBefore[] = input.features.map((f) => {
    const ids = f.rowIds.filter((id) => live.has(id));
    const per = new Map<string, number>();
    for (const id of ids) { const g = groupOfRow.get(id); if (g) per.set(g, (per.get(g) ?? 0) + 1); }
    const matchedBy = [...per.entries()].map(([group, matched]) => ({ group, matched })).sort((a, b) => b.matched - a.matched || byName(a.group, b.group));
    const top = matchedBy[0];
    const link = linkOf.get(f.id);
    return {
      featureId: f.id, name: f.name, rows: ids.length,
      suggestion: top && ids.length && top.matched * 2 >= ids.length ? top : null,
      matchedBy,
      confirmed: link ? { group: link.group, byRole: link.byRole, at: link.at } : null,
    };
  });

  // Dev rows in no feature whose matches share a group (two rows or more)
  const loose = new Map<string, string[]>();
  for (const r of input.rows) {
    if (r.solution !== 'dev' || r.featureId || r.excluded) continue;
    const g = groupOfRow.get(r.id);
    if (!g) continue;
    const a = loose.get(g) ?? [];
    a.push(r.id);
    loose.set(g, a);
  }
  const unfeatured = [...loose.entries()].filter(([, ids]) => ids.length >= 2).map(([group, rowIds]) => ({ group, rowIds })).sort((a, b) => byName(a.group, b.group));
  const groups = [...new Set(input.items.map((i) => i.group).filter((g) => g.trim()))].sort(byName);
  const orphaned = input.tags.filter((t) => !live.has(t.rowId)).map((t) => t.rowId).sort(byName);
  return { rows, counts, stale, orphaned, capped, disagreements, features, unfeatured, groups };
}

// ---------------------------------------------------------------------------------------------------------------------
// The API's shapes (server/src/routes/reqbaseline.ts)
// ---------------------------------------------------------------------------------------------------------------------

/** Header words that suggest a column, tried in this order. */
export const HEADER_WORDS: Record<keyof BaselineMapping['columns'], RegExp> = {
  key: /^(issue\s*)?(key|id)$|^jira\s*(key|id)$|^(ref|reference|number|no\.?)$/i,
  summary: /summary|title|^name$/i,
  description: /description|requirement|detail|story\s*text/i,
  group: /feature|epic|group|module|component/i,
};
export const BASELINE_COLUMNS = ['key', 'summary', 'description', 'group'] as const;
export type BaselineColumn = (typeof BASELINE_COLUMNS)[number];
export const COLUMN_LABEL: Record<BaselineColumn, string> = {
  key: 'Key or id', summary: 'Summary', description: 'Description', group: 'Old feature or epic name',
};

/** One sheet of an uploaded document, as the mapping step sees it: the first rows, text only, each cell cut short. */
export interface BaselineSheetPreview { name: string; rows: { rowNo: number; cells: string[] }[]; columns: number; dataRows: number }

/** The file as served (never its path on the server). */
export interface BaselineFileInfo {
  fileName: string;
  bytes: number;
  uploadedAt: string;
  uploadedByRole: string;
  confirmed: boolean;
  mapping: BaselineMapping | null;
}

export interface BaselineFeatureView extends FeatureExistedBefore {}

export interface BaselineSummary {
  projectKey: string;
  hasRegister: boolean;
  rev: number;
  file: BaselineFileInfo | null;
  /** While the mapping waits for a person: the sheets with their first rows, and Forge's guess, as stored at upload (a
   *  read never opens the kept file). `missing` is true for an upload kept before the preview was stored. */
  pending: { sheets: BaselineSheetPreview[]; guess: BaselineMapping; missing?: boolean } | null;
  items: number;
  groups: string[];
  counts: Record<BaselineTagValue, TagCount>;
  rowsTotal: number;
  stale: string[];
  /** Confirmed tags for rows that are no longer in the register (see BaselineView.orphaned). Optional for older readers. */
  orphaned?: string[];
  capped: number;
  /** The most items one row is compared with (MAX_BASELINE_CANDIDATES), for the sentence about capped rows. */
  candidateCap?: number;
  disagreements: BaselineView['disagreements'];
  features: BaselineFeatureView[];
  unfeatured: UnfeaturedGroup[];
  threshold: number;
  /** True when stored tags or feature links exist (the mapping can then no longer be changed). */
  hasDecisions: boolean;
}

export interface BaselineItemRef { id: string; key: string; group: string; text: string; sheet: string; rowNo: number }

export interface BaselineRowLine {
  rowId: string;
  sheet: string;
  rowNo: number;
  requirement: string;
  excluded: boolean;
  newForNew: string;
  featureId: string | null;
  tag: BaselineTagValue;
  state: BaselineRowState;
  score: number | null;
  item: BaselineItemRef | null;
  suggestion: { tag: BaselineTagValue; score: number | null; item: BaselineItemRef | null; capped: boolean };
  stored: { tag: BaselineTagValue; item: BaselineItemRef | null; byRole: string; at: string } | null;
}

export interface BaselineRowsPage {
  rows: BaselineRowLine[];
  total: number;
  offset: number;
  limit: number;
  /** Ids of every row this filter matches that is still a suggestion (for "confirm all shown"). */
  suggestedIds: string[];
  rev: number;
}

export const ROW_TAG_FILTERS = ['all', ...BASELINE_TAGS] as const;
export type RowTagFilter = (typeof ROW_TAG_FILTERS)[number];
export const ROW_STATE_FILTERS = ['all', ...BASELINE_STATES] as const;
export type RowStateFilter = (typeof ROW_STATE_FILTERS)[number];

export interface BaselineWriteResult { message: string; count: number; rev: number }
