// Pure logic of Register > Baseline: what each role may do and why not, the words for tags, states, scores and the
// "existed before" suggestions, and the mapping step's column choices and sample items. Tested in
// tests/web/register-baseline-logic.test.ts.
import { BASELINE_TAG_LABEL, type BaselineMapping, type BaselineTagValue } from '../../../../shared/reqregister.ts';
import {
  BASELINE_COLUMNS, CHANGED_THRESHOLD, COLUMN_LABEL, MAX_BASELINE_MB, STATE_LABEL, itemTextOf, type BaselineColumn, type BaselineRowLine,
  type BaselineSheetPreview, type BaselineSummary, type FeatureExistedBefore, type TagCount,
} from '../../../../shared/reqregister-baseline.ts';

export type Role = 'admin' | 'author' | 'reviewer' | 'viewer' | null | undefined;
export type { BaselineRowLine, BaselineSummary, FeatureExistedBefore, BaselineSheetPreview };

export const canWrite = (r: Role) => r === 'admin' || r === 'author';
export const whyNot = (r: Role) => `Your role is ${r ?? 'unknown'}. Only an author or an admin can load the current-system document, confirm tags or record a feature that existed before.`;

export const percent = (score: number | null | undefined): string => (score === null || score === undefined ? '' : `${Math.round(score * 100)}%`);
export const thresholdText = (t = CHANGED_THRESHOLD) => `${Math.round(t * 100)}%`;

/** Why a chosen file cannot be the document, or undefined. */
export function fileProblem(name: string, bytes: number): string | undefined {
  if (!/\.(xlsx|csv)$/i.test(name.trim())) return 'The current-system document must be an Excel workbook (.xlsx) or a CSV file (.csv). Nothing was sent.';
  if (bytes > MAX_BASELINE_MB * 1024 * 1024) return `The file is larger than the ${MAX_BASELINE_MB} MB limit. Nothing was sent.`;
  if (bytes === 0) return 'The file is empty. Nothing was sent.';
  return undefined;
}

export const TAG_TONE: Record<BaselineTagValue, 'teal' | 'amber' | 'green'> = { carried: 'teal', changed: 'amber', new: 'green' };

/** The one-line count of a tag: "15 Carried: 3 confirmed, 12 suggestions". */
export function countText(tag: BaselineTagValue, c: TagCount): string {
  return `${c.total} ${BASELINE_TAG_LABEL[tag]}: ${c.confirmed} confirmed, ${c.suggested} ${c.suggested === 1 ? 'suggestion' : 'suggestions'}`;
}

/** What the tag column of a row says besides the tag: its state and, when it stands, the score. */
export function stateText(r: Pick<BaselineRowLine, 'state' | 'stored'>): string {
  if (r.state === 'confirmed' && r.stored) return `Confirmed by the ${r.stored.byRole} role on ${r.stored.at.slice(0, 10)}`;
  if (r.state === 'stale' && r.stored) return `${STATE_LABEL.stale}: it was ${BASELINE_TAG_LABEL[r.stored.tag]}, the suggestion stands until someone looks`;
  return 'Suggestion: not confirmed yet';
}

/** Why the row got its tag, in words a person can check against the item shown beside it. */
export function reasonText(r: Pick<BaselineRowLine, 'tag' | 'score' | 'item' | 'requirement'>): string {
  if (r.tag === 'carried') return 'Same text as the current-system item (case, spaces and end punctuation ignored).';
  if (r.tag === 'changed') return r.score === null ? 'A person matched it to this item.' : `${percent(r.score)} alike by its words: at or above the ${thresholdText()} line.`;
  return r.requirement.trim() ? `No current-system item is the same or ${thresholdText()} alike.` : 'The requirement is blank, so there is nothing to compare.';
}

export function featureText(f: FeatureExistedBefore): string {
  if (f.confirmed) return `Confirmed: existed before as "${f.confirmed.group}" (by the ${f.confirmed.byRole} role on ${f.confirmed.at.slice(0, 10)}). Its feature form says so.`;
  if (f.suggestion) return `Suggestion: existed before as "${f.suggestion.group}", ${f.suggestion.matched} of ${f.rows} ${f.rows === 1 ? 'row matches' : 'rows match'} its items. The old form may be reused.`;
  if (!f.rows) return 'No rows, so nothing to compare.';
  const top = f.matchedBy[0];
  return top ? `No suggestion: the most rows matching one old feature is ${top.matched} of ${f.rows} ("${top.group}"), under half.` : 'No suggestion: none of its rows matches an item with an old feature or epic name.';
}

// ---------------------------------------------------------------------------------------------------------------------
// The mapping step
// ---------------------------------------------------------------------------------------------------------------------

export function columnLetter(n: number): string {
  let s = '';
  let x = n;
  while (x > 0) { const m = (x - 1) % 26; s = String.fromCharCode(65 + m) + s; x = Math.floor((x - 1) / 26); }
  return s;
}

/** The choices of a column picker: "Not used" and every column with its letter and header text. */
export function columnOptions(sheet: BaselineSheetPreview | undefined, headerRow: number): { value: string; label: string }[] {
  const head = sheet?.rows.find((r) => r.rowNo === headerRow)?.cells ?? [];
  const n = sheet?.columns ?? 0;
  const out = [{ value: '', label: 'Not used' }];
  for (let c = 1; c <= n; c++) out.push({ value: String(c), label: `${columnLetter(c)}${head[c - 1]?.trim() ? `: ${head[c - 1].trim().slice(0, 40)}` : ''}` });
  return out;
}

/** The first items the mapping would read, from the preview rows (the server reads the whole sheet on confirm). */
export function sampleItems(sheet: BaselineSheetPreview | undefined, m: BaselineMapping, max = 5): { rowNo: number; key: string; text: string; group: string }[] {
  if (!sheet) return [];
  const at = (cells: string[], c?: number) => (c ? cells[c - 1] ?? '' : '');
  const out: { rowNo: number; key: string; text: string; group: string }[] = [];
  for (const r of sheet.rows) {
    if (r.rowNo <= m.headerRow) continue;
    const text = itemTextOf(at(r.cells, m.columns.summary), at(r.cells, m.columns.description), m);
    const key = at(r.cells, m.columns.key).trim();
    if (!key && !text.trim()) continue;
    out.push({ rowNo: r.rowNo, key, text, group: at(r.cells, m.columns.group).trim() });
    if (out.length >= max) break;
  }
  return out;
}

/** Why the mapping cannot be confirmed yet, or undefined. */
export function mappingWhyNot(m: BaselineMapping): string | undefined {
  if (!m.sheet) return 'Choose the sheet.';
  if (!m.columns.summary && !m.columns.description) return 'Choose the Summary column, the Description column or both.';
  const cols = BASELINE_COLUMNS.map((k) => m.columns[k]).filter((c): c is number => !!c);
  if (new Set(cols).size !== cols.length) return 'Each column can be used for one thing only.';
  return undefined;
}

export const COLUMN_HELP: Record<BaselineColumn, string> = {
  key: "The current system's own id, such as an issue key. Optional.",
  summary: 'A short title. Used as the text where the Description is blank.',
  description: 'The full text. When chosen, it is the text the rows are compared with.',
  group: 'The old feature or epic name. Needed for "features that existed before". Optional.',
};
export { COLUMN_LABEL, BASELINE_COLUMNS };

/** A page window over a total: from and to (1-based) and the page count. */
export function pageInfo(total: number, offset: number, limit: number): { from: number; to: number; page: number; pages: number } {
  const pages = Math.max(1, Math.ceil(total / limit));
  const page = Math.min(pages - 1, Math.floor(offset / limit));
  return { from: total ? page * limit + 1 : 0, to: Math.min(total, (page + 1) * limit), page, pages };
}
