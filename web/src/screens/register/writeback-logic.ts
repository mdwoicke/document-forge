// Pure helpers behind Register > Set up > write-back (WritebackPanel.tsx): the server's answers as types (mirrored from
// server/src/routes/reqwriteback.ts and server/src/reqregister/{writeback,keyload}.ts, since shared/ is not this
// panel's to change), the words for counts, refusals and results, who may record keys, the file check before upload,
// and the replace ticks.
import type { Role } from '@shared/types.ts';

export type WriteField = 'solution' | 'feature' | 'jiraKey' | 'registerId' | 'header';
export interface ColumnUse { col: number; letter: string; header: string; added: boolean; why?: string }
export interface SkippedCell { registerId: string; field: WriteField; row: number; letter: string; reason: string }
export interface WritebackCounts { solution: number; feature: number; jiraKey: number; registerId: number; headers: number; skipped: number }

export interface WritebackInfo {
  hasRegister: boolean;
  available: boolean;
  why: string | null;
  fileName: string | null;
  downloadName: string | null;
  sheet: string | null;
  headerRow: number | null;
  rev: number;
  plan: { counts: WritebackCounts; columns: { solution?: ColumnUse | null; feature?: ColumnUse | null; jiraKey: ColumnUse; registerId: ColumnUse }; rows: number; missingRows: string[] } | null;
  /** The name of the changes sheet in the download ("Forge changes", or "Forge changes (2)" when the team has that name). */
  changesSheet?: string | null;
  /** The one word for the fill of every cell Forge wrote. */
  fillWords?: string;
  skipped: SkippedCell[];
  rowsWithKeys: number;
  featuresWithKeys: number;
  features: number;
  survives: string[];
  lost: string[];
  notVerified: string[];
  inYourFile: string[];
  jiraExportAssumed: string;
  joinOrder: string[];
  keyFileLimitMb: number;
}

export type KeySource = 'writeback' | 'jira-csv' | 'jira-xlsx';
export type JoinBy = 'register-id' | 'description' | 'summary' | 'writeback';
export type RefusalCode =
  | 'key-pattern' | 'key-formula' | 'no-match' | 'several-matches' | 'unknown-id' | 'row-gone' | 'row-excluded' | 'moved'
  | 'text-changed' | 'two-keys-one-target' | 'key-two-targets' | 'key-held-elsewhere'
  | 'not-this-register' | 'summary-differs' | 'label-missing' | 'description-differs';
export interface Target { kind: 'row' | 'feature'; id: string }
export interface PlanItem extends Target { key: string; from: string; line: number; joinedBy: JoinBy }
export interface Refusal { line: number; key: string; target: Target | null; code: RefusalCode; reason: string; detail?: string }
export interface KeyPlan {
  source: KeySource;
  sheet: string;
  keyColumn: string;
  joins: { registerId: string | null; description: string | null; summary: string | null; issueType: string | null };
  lines: number;
  blank: number;
  otherIssues: number;
  repeated: number;
  writes: PlanItem[];
  replaces: PlanItem[];
  unchanged: number;
  refused: Refusal[];
  counts: { writes: number; replaces: number; refused: number; rows: number; features: number };
  planHash: string;
  cut: { writes: boolean; replaces: boolean; refused: boolean };
}
export interface KeyPreview { plan: KeyPlan; rev: number; sourceLabel: string; joinLabels: Record<string, string> }
export interface KeyConfirm {
  recorded: { rows: number; features: number; replaced: number };
  notReplaced: number; refused: number; unchanged: number; rev: number;
}

export const MAX_KEY_FILE_MB = 20;
export const KEY_FILE_ACCEPT = '.xlsx,.csv,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

const n = (x: number) => x.toLocaleString('en-GB');
export const plural = (x: number, one: string, many = `${one}s`) => `${n(x)} ${x === 1 ? one : many}`;

export const targetRef = (t: Target): string => `${t.kind}:${t.id}`;
export const targetWords = (t: Target | null): string => (!t ? 'no row' : t.kind === 'row' ? t.id : `feature ${t.id}`);

export const canRecordKeys = (r?: Role): boolean => r === 'admin' || r === 'author';
export const recordWhyNot = (r?: Role): string | undefined =>
  canRecordKeys(r) ? undefined : `Your role is ${r ?? 'unknown'}. Only an author or an admin can record Jira keys. You can still download the workbook.`;

/** What the download writes, in one sentence per kind (only the kinds that write something). */
export function writesText(c: WritebackCounts, cols: NonNullable<WritebackInfo['plan']>['columns']): string[] {
  const out: string[] = [];
  if (c.solution) out.push(`${plural(c.solution, 'Solution cell')} (column ${cols.solution?.letter ?? '?'}), where someone set or normalised the Solution in Document Forge.`);
  if (c.feature) out.push(`${plural(c.feature, 'Feature cell')} (column ${cols.feature?.letter ?? '?'}${cols.feature?.added ? ', added' : ''}), as "F-id name".`);
  const at = (u: ColumnUse, plain: string) => `${u.letter}${u.added && u.header && u.header !== plain ? `, headed "${u.header}"` : ''}${u.added ? ', added' : ''}`;
  out.push(`Register ID on ${plural(c.registerId, 'row')} (column ${at(cols.registerId, 'Register ID')}).`);
  out.push(c.jiraKey ? `Jira key on ${plural(c.jiraKey, 'row')} (column ${at(cols.jiraKey, 'Jira key')}).` : `A Jira key column (${at(cols.jiraKey, 'Jira key')}), empty for now: type the keys there and record them below.`);
  return out;
}

/** Which column each of Forge's columns is, and why (the server's sentence), one line each. */
export function columnWhys(cols: NonNullable<WritebackInfo['plan']>['columns']): string[] {
  const out: string[] = [];
  const add = (what: string, u: ColumnUse | null | undefined) => { if (u?.why) out.push(`${what}, column ${u.letter}${u.header ? ` ("${u.header}")` : ''}: ${u.why}`); };
  add('Jira key', cols.jiraKey);
  add('Register ID', cols.registerId);
  add('Feature', cols.feature);
  return out;
}

/** Why a file is not sent, before it is sent (the server checks again). */
export function keyFileProblem(f: { name: string; size: number }): string | undefined {
  if (!f.size) return `${f.name} is empty.`;
  if (f.size > MAX_KEY_FILE_MB * 1024 * 1024) return `${f.name} is larger than ${MAX_KEY_FILE_MB} MB. Export only this project's issues and try again.`;
  if (/\.xls$/i.test(f.name)) return `${f.name} is an older Excel file (.xls). Save it as .xlsx, or export CSV from Jira.`;
  if (!/\.(xlsx|csv)$/i.test(f.name)) return `${f.name} is not an Excel workbook (.xlsx) or a CSV file.`;
  return undefined;
}

/** The refusals grouped by their reason, largest group first (the reason text is the server's). */
export function refusalGroups(refused: Refusal[]): { code: RefusalCode; reason: string; items: Refusal[] }[] {
  const m = new Map<RefusalCode, { code: RefusalCode; reason: string; items: Refusal[] }>();
  for (const r of refused) {
    const g = m.get(r.code) ?? { code: r.code, reason: r.reason, items: [] };
    g.items.push(r);
    m.set(r.code, g);
  }
  return [...m.values()].sort((a, b) => b.items.length - a.items.length || (a.code < b.code ? -1 : 1));
}

/** The line a refusal is about, in words. */
export function refusalLine(r: Refusal, source: KeySource): string {
  const where = source === 'writeback' ? `Row ${r.line}` : `Line ${r.line}`;
  const key = r.key ? ` (${r.key})` : '';
  const t = r.target ? `, ${targetWords(r.target)}` : '';
  return `${where}${key}${t}${r.detail ? `: ${r.detail}` : ''}`;
}

/** The preview summed up in one sentence for the live region. */
export function previewText(p: KeyPlan, sourceLabel: string): string {
  const parts = [`Read ${sourceLabel}: ${plural(p.lines, 'line')}.`];
  parts.push(p.counts.writes ? `${plural(p.counts.writes, 'key')} to record.` : 'No new key to record.');
  if (p.counts.replaces) parts.push(`${plural(p.counts.replaces, 'key')} would replace a different one and ${p.counts.replaces === 1 ? 'needs' : 'need'} a tick.`);
  if (p.unchanged) parts.push(`${plural(p.unchanged, 'key')} already recorded.`);
  if (p.counts.refused) parts.push(`${plural(p.counts.refused, 'line')} refused, each with its reason below.`);
  parts.push('Nothing has been recorded yet.');
  return parts.join(' ');
}

/** What Confirm would do with the ticks as they are. */
export function confirmText(p: KeyPlan, ticked: number): string {
  const total = p.counts.writes + ticked;
  if (!total) return 'Nothing to record: no new key, and no replacement ticked.';
  return `Record ${plural(total, 'key')}${ticked ? ` (${plural(ticked, 'replacement')} ticked)` : ''}.`;
}

export function resultText(r: KeyConfirm): string {
  const parts = [`Recorded: ${plural(r.recorded.rows, 'row')} and ${plural(r.recorded.features, 'feature')} got a key`];
  if (r.recorded.replaced) parts[0] += ` (${plural(r.recorded.replaced, 'key')} replaced)`;
  parts[0] += '.';
  if (r.notReplaced) parts.push(`${plural(r.notReplaced, 'key')} not ticked, left as ${r.notReplaced === 1 ? 'it was' : 'they were'}.`);
  if (r.refused) parts.push(`${plural(r.refused, 'line')} refused, nothing recorded for ${r.refused === 1 ? 'it' : 'them'}.`);
  parts.push('The file was not kept.');
  return parts.join(' ');
}

/** The ticks after "replace all shown" or one tick, as a new set. */
export function toggleTick(ticks: ReadonlySet<string>, ref: string, on: boolean): Set<string> {
  const s = new Set(ticks);
  if (on) s.add(ref); else s.delete(ref);
  return s;
}
export const allShown = (p: KeyPlan): Set<string> => new Set(p.replaces.map(targetRef));

export const JOIN_WORDS: Record<JoinBy, string> = {
  writeback: 'Register ID, row and text', 'register-id': 'Register ID column', description: 'Description line', summary: 'exact Summary',
};
