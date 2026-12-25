// The tables of Register > Baseline (design 13.4 and 13.6): reqreg_baseline (the file and its mapping),
// reqreg_baseline_item, reqreg_baseline_tag (only what a person confirmed) and reqreg_baseline_feature (a person's
// "existed before"). Reads go through store.ts (loadBaseline). The writes here run inside the caller's transaction; the
// caller raises the revision and audits. Suggestions are computed on read (computeBaseline) and never stored.
import type { DatabaseSync } from 'node:sqlite';
import { mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import type { BaselineMapping, BaselineTagValue, RegisterBaselineItem } from '../../../shared/reqregister.ts';
import {
  baselineView, buildIndex, suggestFor, type BaselineIndex, type BaselineRowInput, type BaselineSheetPreview, type BaselineView, type Suggestion,
} from '../../../shared/reqregister-baseline.ts';
import { baselineDir, hasTable, loadBaseline, loadRegister, loadRows, sha256, type LoadedRegister } from './store.ts';
import type { ParsedItem } from './baseline-read.ts';
import type { LoadedBaseline } from '../../../shared/reqregister.ts';

/** The kept file's name on disk (fixed: the uploaded name is never used as a path). */
export const keptName = (kind: 'xlsx' | 'csv') => `current-system.${kind}`;

/** Writes the uploaded bytes under <dataDir>/register/<pid>/baseline/ (anything else there is removed) and returns the path. */
export function keepFile(dataDir: string, projectId: string, bytes: Uint8Array, kind: 'xlsx' | 'csv'): string {
  const dir = baselineDir(dataDir, projectId);
  mkdirSync(dir, { recursive: true });
  for (const f of readdirSync(dir)) if (f !== keptName(kind)) rmSync(join(dir, f), { force: true, recursive: true });
  const path = join(dir, keptName(kind));
  writeFileSync(path, bytes);
  return path;
}

export function removeFiles(dataDir: string, projectId: string): void {
  rmSync(baselineDir(dataDir, projectId), { recursive: true, force: true });
}

// ---------------------------------------------------------------------------------------------------------------------
// The stored preview (an additive column on reqreg_baseline): the first rows of each sheet, kept at upload, so a read of
// the tab never opens the kept file again while the mapping waits for a person.
// ---------------------------------------------------------------------------------------------------------------------

const previewReady = new WeakSet<DatabaseSync>();

/** Adds the preview column when it is missing (called from the route's register, never from a read). */
export function ensureBaselineColumns(db: DatabaseSync): void {
  if (previewReady.has(db)) return;
  if (hasTable(db, 'reqreg_baseline')) {
    const cols = db.prepare("select name from pragma_table_info('reqreg_baseline')").all() as { name: string }[];
    if (!cols.some((c) => c.name === 'preview')) db.exec('alter table reqreg_baseline add column preview text');
    previewReady.add(db);
  }
}

/** The preview stored with a pending upload, or null (none stored, an older upload, or the column is missing). Read only. */
export function loadPreview(db: DatabaseSync, projectId: string): BaselineSheetPreview[] | null {
  if (!hasTable(db, 'reqreg_baseline')) return null;
  const cols = db.prepare("select name from pragma_table_info('reqreg_baseline')").all() as { name: string }[];
  if (!cols.some((c) => c.name === 'preview')) return null;
  const r = db.prepare('select preview from reqreg_baseline where project_id = ?').get(projectId) as { preview: string | null } | undefined;
  if (!r?.preview) return null;
  try { const v = JSON.parse(r.preview); return Array.isArray(v) ? v as BaselineSheetPreview[] : null; } catch { return null; }
}

/** Stores an upload waiting for its mapping (confirmed 0, no items) with its preview. Refused by the route while a
 *  confirmed one exists. */
export function savePending(db: DatabaseSync, projectId: string, f: { fileName: string; bytes: Uint8Array; rawPath: string; guess: BaselineMapping; preview: BaselineSheetPreview[]; role: string; at: string }): void {
  db.prepare('delete from reqreg_baseline_item where project_id = ?').run(projectId);
  db.prepare(`insert into reqreg_baseline (project_id, file_name, sha256, bytes, raw_path, sheet, header_row, mapping, confirmed, uploaded_at, uploaded_by_role)
    values (?,?,?,?,?,?,?,?,0,?,?) on conflict(project_id) do update set file_name = excluded.file_name, sha256 = excluded.sha256, bytes = excluded.bytes,
    raw_path = excluded.raw_path, sheet = excluded.sheet, header_row = excluded.header_row, mapping = excluded.mapping, confirmed = 0,
    uploaded_at = excluded.uploaded_at, uploaded_by_role = excluded.uploaded_by_role`)
    .run(projectId, f.fileName, sha256(f.bytes), f.bytes.length, f.rawPath, f.guess.sheet, f.guess.headerRow, JSON.stringify(f.guess), f.at, f.role);
  ensureBaselineColumns(db);
  db.prepare('update reqreg_baseline set preview = ? where project_id = ?').run(JSON.stringify(f.preview), projectId);
}

/** Writes the items read with the confirmed mapping (ids B-0001 and up in sheet order) and marks the mapping confirmed. */
export function confirmMapping(db: DatabaseSync, projectId: string, m: BaselineMapping, items: ParsedItem[]): RegisterBaselineItem[] {
  db.prepare('delete from reqreg_baseline_item where project_id = ?').run(projectId);
  const out: RegisterBaselineItem[] = items.map((it, i) => ({
    id: `B-${String(i + 1).padStart(4, '0')}`, key: it.key, text: it.text, textHash: sha256(it.text), group: it.group, sheet: it.sheet, rowNo: it.rowNo, ord: i + 1,
  }));
  const ins = db.prepare('insert into reqreg_baseline_item (project_id, id, key, text, text_hash, group_name, sheet, row_no, ord) values (?,?,?,?,?,?,?,?,?)');
  for (const x of out) ins.run(projectId, x.id, x.key, x.text, x.textHash, x.group, x.sheet, x.rowNo, x.ord);
  db.prepare('update reqreg_baseline set sheet = ?, header_row = ?, mapping = ?, confirmed = 1 where project_id = ?').run(m.sheet, m.headerRow, JSON.stringify(m), projectId);
  ensureBaselineColumns(db);
  db.prepare('update reqreg_baseline set preview = null where project_id = ?').run(projectId);
  return out;
}

export interface TagWrite { rowId: string; tag: BaselineTagValue; itemId: string | null; rowTextHash: string }

export function storeTags(db: DatabaseSync, projectId: string, tags: TagWrite[], role: string, at: string): void {
  const up = db.prepare(`insert into reqreg_baseline_tag (project_id, row_id, tag, item_id, row_text_hash, confirmed, by_role, at) values (?,?,?,?,?,1,?,?)
    on conflict(project_id, row_id) do update set tag = excluded.tag, item_id = excluded.item_id, row_text_hash = excluded.row_text_hash, confirmed = 1,
    by_role = excluded.by_role, at = excluded.at`);
  for (const t of tags) up.run(projectId, t.rowId, t.tag, t.itemId, t.rowTextHash, role, at);
}

export function clearTags(db: DatabaseSync, projectId: string, rowIds: string[]): number {
  const del = db.prepare('delete from reqreg_baseline_tag where project_id = ? and row_id = ?');
  let n = 0;
  for (const id of rowIds) n += Number(del.run(projectId, id).changes);
  return n;
}

/** Removes the confirmed tags of rows that are no longer live rows of the register. Returns how many went. */
export function clearOrphanTags(db: DatabaseSync, projectId: string): number {
  const live = new Set(loadRows(db, projectId).map((r) => r.id));
  const tags = db.prepare('select row_id from reqreg_baseline_tag where project_id = ?').all(projectId) as { row_id: string }[];
  const del = db.prepare('delete from reqreg_baseline_tag where project_id = ? and row_id = ?');
  let n = 0;
  for (const t of tags) if (!live.has(t.row_id)) n += Number(del.run(projectId, t.row_id).changes);
  return n;
}

export function setFeatureLink(db: DatabaseSync, projectId: string, featureId: string, group: string | null, role: string, at: string): void {
  if (group === null) {
    db.prepare('delete from reqreg_baseline_feature where project_id = ? and feature_id = ?').run(projectId, featureId);
    return;
  }
  db.prepare(`insert into reqreg_baseline_feature (project_id, feature_id, group_name, by_role, at) values (?,?,?,?,?)
    on conflict(project_id, feature_id) do update set group_name = excluded.group_name, by_role = excluded.by_role, at = excluded.at`).run(projectId, featureId, group, role, at);
}

/** Removes the baseline whole: file record, items, tags and feature links. Returns what was removed. */
export function removeBaseline(db: DatabaseSync, projectId: string): { items: number; tags: number; features: number } {
  const n = (t: string) => Number(db.prepare(`delete from ${t} where project_id = ?`).run(projectId).changes);
  const items = n('reqreg_baseline_item');
  const tags = n('reqreg_baseline_tag');
  const features = n('reqreg_baseline_feature');
  n('reqreg_baseline');
  return { items, tags, features };
}

// ---------------------------------------------------------------------------------------------------------------------
// The computed view (read only)
//
// Only the expensive part is kept in memory: the suggestion for each requirement text (by its text hash), per baseline
// (keyed by a hash of the items' ids, text hashes and order, which is all a suggestion depends on). Everything else
// (confirmed tags, counts, features, disagreements) is worked out again on every call from what is stored, which is
// cheap, so nothing outside the key can go stale. A register write therefore only matches the texts not seen before.
// The first match of a large register yields to the event loop every SUGGEST_CHUNK rows, so other requests are served
// meanwhile; one match per project runs at a time and later calls wait for it.
// ---------------------------------------------------------------------------------------------------------------------

export interface ComputedBaseline {
  reg: LoadedRegister;
  base: LoadedBaseline;
  view: BaselineView;
  index: BaselineIndex;
  /** Milliseconds the match took on this call (0 when every suggestion came from memory). */
  ms: number;
}

const SUGGEST_CHUNK = 200;

interface SuggestMemo { key: string; index: BaselineIndex; byText: Map<string, Suggestion>; running: Promise<void> | null }
const memos = new WeakMap<DatabaseSync, Map<string, SuggestMemo>>();

/** What a suggestion depends on: each item's id, text hash and order, in order. */
export function itemsKey(items: readonly Pick<RegisterBaselineItem, 'id' | 'textHash' | 'ord'>[]): string {
  const h = createHash('sha256');
  for (const i of items) h.update(`${i.id}\u0000${i.textHash}\u0000${i.ord}\n`);
  return `${items.length}:${h.digest('hex')}`;
}

function memoFor(db: DatabaseSync, projectId: string, items: readonly RegisterBaselineItem[]): SuggestMemo {
  let all = memos.get(db);
  if (!all) { all = new Map(); memos.set(db, all); }
  const key = itemsKey(items);
  let m = all.get(projectId);
  if (!m || m.key !== key) {
    m = { key, index: buildIndex(items), byText: new Map(), running: null };
    all.delete(projectId);
    all.set(projectId, m);
    if (all.size > 50) all.delete(all.keys().next().value as string);
  }
  return m;
}

const confirmedItems = (db: DatabaseSync, projectId: string): RegisterBaselineItem[] => {
  const base = loadBaseline(db, projectId);
  return base.file?.confirmed ? base.items : [];
};

/** Matches, in chunks, every live requirement text this baseline has not matched yet. Writes nothing. */
async function warm(db: DatabaseSync, projectId: string): Promise<number> {
  let matched = 0;
  for (;;) {
    const m = memoFor(db, projectId, confirmedItems(db, projectId));
    if (m.running) { await m.running; continue; }
    const todo = new Map<string, string>();
    for (const r of loadRows(db, projectId)) if (!m.byText.has(r.textHash)) todo.set(r.textHash, r.requirement);
    if (todo.size <= SUGGEST_CHUNK) return matched; // few enough to match in the final, synchronous step
    matched += todo.size;
    m.running = (async () => {
      let k = 0;
      for (const [hash, text] of todo) {
        m.byText.set(hash, suggestFor(m.index, text));
        if (++k % SUGGEST_CHUNK === 0) await new Promise<void>((done) => setImmediate(done));
      }
    })().finally(() => { m.running = null; });
    await m.running;
  }
}

/** The register rows the compare reads. */
export function rowInputs(reg: LoadedRegister): BaselineRowInput[] {
  return reg.rows.map((r) => ({
    id: r.id, requirement: r.requirement, textHash: r.textHash, solution: r.solution, featureId: reg.featureByRow.get(r.id) ?? null,
    newForNew: r.newForNew, excluded: r.excluded,
  }));
}

/**
 * Everything the tab shows. The final step reads the register and the baseline and builds the view in one synchronous
 * go, so the view, the revision a caller reads right after it and the stored tags all belong to the same moment.
 */
export async function computeBaseline(db: DatabaseSync, projectId: string): Promise<ComputedBaseline> {
  const t0 = performance.now();
  const matched = await warm(db, projectId);
  const reg = loadRegister(db, projectId);
  const base = loadBaseline(db, projectId);
  const items = base.file?.confirmed ? base.items : [];
  const m = memoFor(db, projectId, items);
  let fresh = 0;
  for (const r of reg.rows) if (!m.byText.has(r.textHash)) { m.byText.set(r.textHash, suggestFor(m.index, r.requirement)); fresh++; }
  // texts of rows long gone are dropped once the memory holds many more texts than the register has rows
  if (m.byText.size > reg.rows.length * 3 + 1000) {
    const live = new Set(reg.rows.map((r) => r.textHash));
    for (const k of m.byText.keys()) if (!live.has(k)) m.byText.delete(k);
  }
  const links = base.features.filter((l) => reg.features.some((f) => f.id === l.featureId));
  const view = baselineView({
    rows: rowInputs(reg), items, tags: base.tags, index: m.index, links, suggestions: m.byText,
    features: reg.features.map((f) => ({ id: f.id, name: f.name, rowIds: f.rowIds })),
  });
  return { reg, base, view, index: m.index, ms: matched + fresh ? Math.round(performance.now() - t0) : 0 };
}
