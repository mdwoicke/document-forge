// The register lane's tables (design section 2) and the reads every builder of the lane uses. All tables are created
// here, additively, by ensureRegisterTables (called from the route files' register functions, never from a read).
// Every read works on a database where the tables do not exist yet and then answers "nothing": a GET never writes.
//
// Who set something is kept as a role and a date for readers; user ids are stored for the audit trail only and never
// leave through these reads.
import type { DatabaseSync } from 'node:sqlite';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import {
  capabilityChain, capabilityParent, capabilityLevel, compareCapability, defaultTeamLabel, descopedBy, effectiveCapability,
  epicNumberOf, inScope, solutionOf, type RegisterCapability, type RegisterFeature, type RegisterFlow, type RegisterMapping,
  type RegisterModeInfo, type RegisterRow, type RowFlags, type SheetInfo, type SignoffState, type Size, type TrimInfo,
  type CapabilityLookup,
  DEFAULT_FLOW_MARKER, type BaselineMapping, type BaselineTagValue, type FlowMatchBy, type LoadedBaseline, type RegisterBaselineFile,
  type RegisterCallout, type RegisterCapabilityWave, type RegisterCapacity, type RegisterFeatureCallout, type RegisterFlowFile,
  type RegisterSettingName, type RegisterSizing, type SavedSetting,
} from '../../../shared/reqregister.ts';
import { bumpRev, ensureModeTable, getRev, registerMode } from './mode.ts';

export { bumpRev, getRev, registerMode };
export { capabilityChain, descopedBy, inScope };

const ready = new WeakSet<DatabaseSync>();

/** Creates every table of the lane if it is missing. Safe on an existing database; rewrites nothing. */
export function ensureRegisterTables(db: DatabaseSync): void {
  if (ready.has(db)) return;
  ensureModeTable(db);
  db.exec(`
    create table if not exists reqreg_import (
      id text primary key, project_id text not null, file_name text not null, sha256 text not null, bytes integer not null,
      uploaded_by text not null, uploaded_by_role text, uploaded_at text not null, raw_path text not null,
      sheets text not null, register_sheet text, capability_sheet text, flow_sheet text, header_row integer,
      mapping text, mapping_confirmed integer not null default 0, status text not null
    );
    create index if not exists reqreg_import_project on reqreg_import(project_id, status);
    create table if not exists reqreg_capability (
      project_id text not null, number text not null, title text not null, level integer not null, parent text,
      descoped integer not null default 0, partly_struck integer not null default 0, sheet text not null,
      row_no integer not null, ord integer not null, primary key (project_id, number)
    );
    create table if not exists reqreg_row (
      project_id text not null, id text not null, import_id text not null, sheet text not null, row_no integer not null,
      ord integer not null, capability_raw text not null default '', blueprint_raw text not null default '',
      capability_no text, capability_override text, source text not null default '', requirement_raw text not null default '',
      requirement text not null default '', text_hash text not null, solution_raw text not null default '',
      solution_text text not null default '', solution_set_by_role text, solution_set_at text,
      future_map text not null default '', tech_item text not null default '', feature_raw text not null default '',
      new_for_new text not null default '', notes text not null default '', jira_key text not null default '',
      cell_flags text not null default '{}', excluded integer not null default 0, excluded_reason text,
      gone integer not null default 0, primary key (project_id, id)
    );
    create index if not exists reqreg_row_order on reqreg_row(project_id, gone, ord);
    create table if not exists reqreg_flow (
      project_id text not null, ord integer not null, name text not null default '', ref text not null default '',
      link text not null default '', capability text not null default '', sheet text not null, row_no integer not null
    );
    create index if not exists reqreg_flow_project on reqreg_flow(project_id, ord);
    create table if not exists reqreg_feature (
      project_id text not null, id text not null, anchor text not null, seq integer not null, name text not null,
      size text not null default '', wave integer, day_one integer, owner_role text not null default '',
      signoff text not null default 'not-sent', signoff_set_by_role text, signoff_set_at text,
      jira_key text not null default '', created_at text not null, updated_at text not null, rev integer not null default 1,
      primary key (project_id, id)
    );
    create table if not exists reqreg_feature_row (
      project_id text not null, row_id text not null, feature_id text not null, primary key (project_id, row_id)
    );
    create index if not exists reqreg_feature_row_feature on reqreg_feature_row(project_id, feature_id);
    create table if not exists reqreg_lint_dismissal (
      project_id text not null, finding_key text not null, reason text not null, by_role text not null, by_user text not null,
      at text not null, primary key (project_id, finding_key)
    );
    create table if not exists reqreg_lint_ack (
      project_id text primary key, warnings_hash text not null, count integer not null, by_role text not null,
      by_user text not null, at text not null
    );
    create table if not exists reqreg_profile (
      project_id text primary key, profile text not null, updated_at text not null, updated_by_role text not null
    );
    create table if not exists reqreg_template (
      project_id text primary key, file_name text not null, sha256 text not null, raw_path text not null,
      headings text not null, uploaded_at text not null, uploaded_by_role text not null
    );
  `);
  // wave 2 (design 13.6), additive
  db.exec(`
    create table if not exists reqreg_flowfile (
      project_id text not null, id text not null, file_name text not null, sha256 text not null, bytes integer not null,
      raw_path text not null, flow_ord integer, matched_by text, uploaded_at text not null, uploaded_by_role text not null,
      primary key (project_id, id)
    );
    create table if not exists reqreg_callout (
      project_id text not null, id text not null, file_id text not null, flow_ord integer, ref text not null default '',
      text text not null default '', shape_id text not null default '', page text not null default '', ord integer not null,
      primary key (project_id, id)
    );
    create index if not exists reqreg_callout_file on reqreg_callout(project_id, file_id, ord);
    create table if not exists reqreg_feature_callout (
      project_id text not null, flow_ord integer, ref text not null default '', callout_id text not null, feature_id text not null,
      by_role text not null, at text not null, primary key (project_id, callout_id)
    );
    create table if not exists reqreg_setting (
      project_id text not null, name text not null, value text not null, updated_at text not null, updated_by_role text not null,
      primary key (project_id, name)
    );
    create table if not exists reqreg_capability_wave (
      project_id text not null, number text not null, wave integer not null, primary key (project_id, number)
    );
    create table if not exists reqreg_baseline (
      project_id text primary key, file_name text not null, sha256 text not null, bytes integer not null, raw_path text not null,
      sheet text, header_row integer, mapping text, confirmed integer not null default 0, uploaded_at text not null,
      uploaded_by_role text not null
    );
    create table if not exists reqreg_baseline_item (
      project_id text not null, id text not null, key text not null default '', text text not null default '',
      text_hash text not null, group_name text not null default '', sheet text not null default '', row_no integer not null,
      ord integer not null, primary key (project_id, id)
    );
    create table if not exists reqreg_baseline_tag (
      project_id text not null, row_id text not null, tag text not null, item_id text, row_text_hash text not null,
      confirmed integer not null default 0, by_role text not null, at text not null, primary key (project_id, row_id)
    );
    create table if not exists reqreg_baseline_feature (
      project_id text not null, feature_id text not null, group_name text not null, by_role text not null, at text not null,
      primary key (project_id, feature_id)
    );
  `);
  ready.add(db);
}

/** The tables wave 2 added (design 13.6). */
export const REGISTER_WAVE2_TABLES = [
  'reqreg_flowfile', 'reqreg_callout', 'reqreg_feature_callout', 'reqreg_setting', 'reqreg_capability_wave', 'reqreg_baseline',
  'reqreg_baseline_item', 'reqreg_baseline_tag', 'reqreg_baseline_feature',
] as const;

/**
 * Tables a tab builder's own store creates (not ensureRegisterTables): reqreg_flow_key (flow-store.ts, the stable keys of
 * flow files and callout links, and the id high-water marks).
 */
export const REGISTER_OWN_TABLES = ['reqreg_flow_key'] as const;

/** Every table of the lane, for tests that check a GET writes nothing and for removal. */
export const REGISTER_TABLES = [
  'reqreg_state', 'reqreg_import', 'reqreg_capability', 'reqreg_row', 'reqreg_flow', 'reqreg_feature', 'reqreg_feature_row',
  'reqreg_lint_dismissal', 'reqreg_lint_ack', 'reqreg_profile', 'reqreg_template', ...REGISTER_WAVE2_TABLES, ...REGISTER_OWN_TABLES,
] as const;

/** True when the table exists. Reads use it so a read on a fresh database never creates anything. */
export function hasTable(db: DatabaseSync, name: string): boolean {
  return !!db.prepare("select 1 from sqlite_master where type = 'table' and name = ?").get(name);
}

/** Runs a read and answers `fallback` when the lane's tables do not exist yet. */
function safeRead<T>(db: DatabaseSync, fallback: T, fn: () => T): T {
  if (!hasTable(db, 'reqreg_row')) return fallback;
  return fn();
}

export function sha256(s: string | Uint8Array): string {
  return createHash('sha256').update(s).digest('hex');
}

/** Where the lane keeps the raw workbook and template files of a project. */
export function registerDir(dataDir: string, projectId: string): string {
  return join(dataDir, 'register', projectId.replace(/[^\w-]/g, '_'));
}

// ---------------------------------------------------------------------------------------------------------------------
// Imports
// ---------------------------------------------------------------------------------------------------------------------

export type ImportStatus = 'pending' | 'active' | 'replaced';
export interface ImportRecord {
  id: string; projectId: string; fileName: string; sha256: string; bytes: number;
  uploadedBy: string; uploadedByRole: string | null; uploadedAt: string; rawPath: string;
  sheets: SheetInfo[]; mapping: RegisterMapping | null; mappingConfirmed: boolean; status: ImportStatus;
}
interface ImportDbRow {
  id: string; project_id: string; file_name: string; sha256: string; bytes: number; uploaded_by: string; uploaded_by_role: string | null;
  uploaded_at: string; raw_path: string; sheets: string; mapping: string | null; mapping_confirmed: number; status: string;
}
const toImport = (r: ImportDbRow): ImportRecord => ({
  id: r.id, projectId: r.project_id, fileName: r.file_name, sha256: r.sha256, bytes: r.bytes, uploadedBy: r.uploaded_by,
  uploadedByRole: r.uploaded_by_role, uploadedAt: r.uploaded_at, rawPath: r.raw_path, sheets: JSON.parse(r.sheets) as SheetInfo[],
  mapping: r.mapping ? JSON.parse(r.mapping) as RegisterMapping : null, mappingConfirmed: !!r.mapping_confirmed, status: r.status as ImportStatus,
});

export function getImport(db: DatabaseSync, projectId: string, status: 'pending' | 'active'): ImportRecord | undefined {
  if (!hasTable(db, 'reqreg_import')) return undefined;
  const r = db.prepare('select * from reqreg_import where project_id = ? and status = ? order by uploaded_at desc, rowid desc limit 1')
    .get(projectId, status) as ImportDbRow | undefined;
  return r ? toImport(r) : undefined;
}

export function listImports(db: DatabaseSync, projectId: string): ImportRecord[] {
  if (!hasTable(db, 'reqreg_import')) return [];
  return (db.prepare('select * from reqreg_import where project_id = ? order by uploaded_at, rowid').all(projectId) as unknown as ImportDbRow[]).map(toImport);
}

export function insertImport(db: DatabaseSync, rec: ImportRecord): void {
  db.prepare(`insert into reqreg_import (id, project_id, file_name, sha256, bytes, uploaded_by, uploaded_by_role, uploaded_at, raw_path,
    sheets, register_sheet, capability_sheet, flow_sheet, header_row, mapping, mapping_confirmed, status) values (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
    .run(rec.id, rec.projectId, rec.fileName, rec.sha256, rec.bytes, rec.uploadedBy, rec.uploadedByRole, rec.uploadedAt, rec.rawPath,
      JSON.stringify(rec.sheets), rec.mapping?.registerSheet ?? null, rec.mapping?.capabilitySheet ?? null, rec.mapping?.flowSheet ?? null,
      rec.mapping?.headerRow ?? null, rec.mapping ? JSON.stringify(rec.mapping) : null, rec.mappingConfirmed ? 1 : 0, rec.status);
}

export function saveImportMapping(db: DatabaseSync, importId: string, m: RegisterMapping, confirmed: boolean): void {
  db.prepare(`update reqreg_import set mapping = ?, register_sheet = ?, capability_sheet = ?, flow_sheet = ?, header_row = ?,
    mapping_confirmed = ? where id = ?`)
    .run(JSON.stringify(m), m.registerSheet, m.capabilitySheet, m.flowSheet, m.headerRow, confirmed ? 1 : 0, importId);
}

export function setImportStatus(db: DatabaseSync, importId: string, status: ImportStatus): void {
  db.prepare('update reqreg_import set status = ? where id = ?').run(status, importId);
}

export function deleteImport(db: DatabaseSync, importId: string): void {
  db.prepare('delete from reqreg_import where id = ?').run(importId);
}

// ---------------------------------------------------------------------------------------------------------------------
// Capabilities, flows, rows
// ---------------------------------------------------------------------------------------------------------------------

interface CapDbRow { number: string; title: string; level: number; parent: string | null; descoped: number; partly_struck: number; sheet: string; row_no: number; ord: number }

/** The capability map in sheet order, with descoped inherited from struck ancestors. */
export function loadCapabilities(db: DatabaseSync, projectId: string): RegisterCapability[] {
  return safeRead(db, [], () => {
    const raw = db.prepare('select * from reqreg_capability where project_id = ? order by ord').all(projectId) as unknown as CapDbRow[];
    const base: RegisterCapability[] = raw.map((r) => ({
      number: r.number, title: r.title, level: r.level, parent: r.parent, struck: !!r.descoped, descoped: false, descopedWith: null,
      partlyStruck: !!r.partly_struck, sheet: r.sheet, rowNo: r.row_no, ord: r.ord,
    }));
    for (const c of base) {
      const by = descopedBy(base, c.number);
      c.descoped = !!by;
      c.descopedWith = by ?? null;
    }
    return base;
  });
}

/** A capability as the importer writes it. `struck` is the node's own strike. */
export interface CapabilityInput { number: string; title: string; struck: boolean; partlyStruck: boolean; sheet: string; rowNo: number; ord: number }

export function replaceCapabilities(db: DatabaseSync, projectId: string, caps: CapabilityInput[]): void {
  db.prepare('delete from reqreg_capability where project_id = ?').run(projectId);
  const ins = db.prepare(`insert into reqreg_capability (project_id, number, title, level, parent, descoped, partly_struck, sheet, row_no, ord)
    values (?,?,?,?,?,?,?,?,?,?)`);
  for (const c of caps) ins.run(projectId, c.number, c.title, capabilityLevel(c.number), capabilityParent(c.number) ?? null, c.struck ? 1 : 0, c.partlyStruck ? 1 : 0, c.sheet, c.rowNo, c.ord);
}

interface FlowDbRow { ord: number; name: string; ref: string; link: string; capability: string; sheet: string; row_no: number }
export function loadFlows(db: DatabaseSync, projectId: string): RegisterFlow[] {
  return safeRead(db, [], () => (db.prepare('select * from reqreg_flow where project_id = ? order by ord').all(projectId) as unknown as FlowDbRow[])
    .map((r) => ({ ord: r.ord, name: r.name, ref: r.ref, link: r.link, capability: r.capability, sheet: r.sheet, rowNo: r.row_no })));
}

export function replaceFlows(db: DatabaseSync, projectId: string, flows: RegisterFlow[]): void {
  db.prepare('delete from reqreg_flow where project_id = ?').run(projectId);
  const ins = db.prepare('insert into reqreg_flow (project_id, ord, name, ref, link, capability, sheet, row_no) values (?,?,?,?,?,?,?,?)');
  for (const f of flows) ins.run(projectId, f.ord, f.name, f.ref, f.link, f.capability, f.sheet, f.rowNo);
}

export interface RowDbRow {
  id: string; import_id: string; sheet: string; row_no: number; ord: number; capability_raw: string; blueprint_raw: string;
  capability_no: string | null; capability_override: string | null; source: string; requirement_raw: string; requirement: string;
  text_hash: string; solution_raw: string; solution_text: string; solution_set_by_role: string | null; solution_set_at: string | null;
  future_map: string; tech_item: string; feature_raw: string; new_for_new: string; notes: string; jira_key: string; cell_flags: string;
  excluded: number; excluded_reason: string | null; gone: number; feature_id?: string | null;
}

/** Stored flags: the reader's flags plus the requirement's trimming. */
interface StoredFlags extends RowFlags { trim?: TrimInfo }

export function toRow(r: RowDbRow): RegisterRow {
  const f = JSON.parse(r.cell_flags || '{}') as StoredFlags;
  const { trim, ...flags } = f;
  return {
    id: r.id, sheet: r.sheet, rowNo: r.row_no, ord: r.ord, capabilityRaw: r.capability_raw, blueprintRaw: r.blueprint_raw,
    capabilityNo: r.capability_no, capabilityOverride: r.capability_override, source: r.source, requirementRaw: r.requirement_raw,
    requirement: r.requirement, textHash: r.text_hash, solutionRaw: r.solution_raw, solutionText: r.solution_text,
    solution: solutionOf(r.solution_text) ?? null, solutionSetByRole: r.solution_set_by_role, solutionSetAt: r.solution_set_at,
    futureMap: r.future_map, techItem: r.tech_item, featureRaw: r.feature_raw, newForNew: r.new_for_new, notes: r.notes,
    jiraKey: r.jira_key, cellFlags: flags, excluded: !!r.excluded, excludedReason: r.excluded_reason, trimmed: trim ?? null,
    featureId: r.feature_id ?? null,
  };
}

const ROW_SELECT = `select r.*, fr.feature_id as feature_id from reqreg_row r
  left join reqreg_feature_row fr on fr.project_id = r.project_id and fr.row_id = r.id`;

/** Live rows (not gone) in sheet order, each with its feature id. Excluded rows are included. */
export function loadRows(db: DatabaseSync, projectId: string): RegisterRow[] {
  return safeRead(db, [], () => (db.prepare(`${ROW_SELECT} where r.project_id = ? and r.gone = 0 order by r.ord`).all(projectId) as unknown as RowDbRow[]).map(toRow));
}

/** One row by id, gone rows included (callers decide). */
export function getRow(db: DatabaseSync, projectId: string, id: string): (RegisterRow & { gone: boolean }) | undefined {
  return safeRead(db, undefined, () => {
    const r = db.prepare(`${ROW_SELECT} where r.project_id = ? and r.id = ?`).get(projectId, id) as RowDbRow | undefined;
    return r ? { ...toRow(r), gone: !!r.gone } : undefined;
  });
}

/** Raw stored rows, gone ones included, for the importer's replacement matching. */
export function loadRowRecords(db: DatabaseSync, projectId: string, opts: { gone?: boolean } = {}): RowDbRow[] {
  return safeRead(db, [], () => {
    const where = opts.gone === undefined ? '' : ` and r.gone = ${opts.gone ? 1 : 0}`;
    return db.prepare(`${ROW_SELECT} where r.project_id = ?${where} order by r.ord`).all(projectId) as unknown as RowDbRow[];
  });
}

/** The highest row number ever given in a project, kept in reqreg_state so it survives removal of the register. */
function rowHighWater(db: DatabaseSync, projectId: string): number {
  try {
    const r = db.prepare('select row_seq from reqreg_state where project_id = ?').get(projectId) as { row_seq: number | null } | undefined;
    return r?.row_seq ?? 0;
  } catch {
    return 0; // no table or no column yet
  }
}

/** Raises the stored high-water mark of row numbers to `n` (never lowers it). Call inside the write's transaction. */
export function setRowHighWater(db: DatabaseSync, projectId: string, n: number): void {
  ensureModeTable(db);
  db.prepare('insert into reqreg_state (project_id) values (?) on conflict(project_id) do nothing').run(projectId);
  db.prepare('update reqreg_state set row_seq = max(coalesce(row_seq, 0), ?) where project_id = ?').run(n, projectId);
}

/**
 * The next row number: one more than the highest id ever given in this project. Gone rows count, and so do rows of a
 * register that was removed (the high-water mark in reqreg_state), so an R- id is never reused in a project.
 */
export function nextRowNumber(db: DatabaseSync, projectId: string): number {
  const fromRows = safeRead(db, 0, () => {
    const r = db.prepare("select max(cast(substr(id, 3) as integer)) as n from reqreg_row where project_id = ? and id like 'R-%'").get(projectId) as { n: number | null };
    return r.n ?? 0;
  });
  return Math.max(fromRows, rowHighWater(db, projectId)) + 1;
}

export function rowIdOf(n: number): string {
  return `R-${String(n).padStart(4, '0')}`;
}

/** Counts per table for one project: the "a GET never writes" tests compare these before and after. */
export function tableCounts(db: DatabaseSync, projectId?: string): Record<string, number> {
  const out: Record<string, number> = {};
  for (const t of [...REGISTER_TABLES, 'audit']) {
    if (!hasTable(db, t)) { out[t] = -1; continue; }
    const r = (projectId ? db.prepare(`select count(*) as n from "${t}" where project_id = ?`).get(projectId) : db.prepare(`select count(*) as n from "${t}"`).get()) as { n: number };
    out[t] = r.n;
  }
  return out;
}

// ---------------------------------------------------------------------------------------------------------------------
// Features (read here because every builder needs them; the Features builder owns the writes)
// ---------------------------------------------------------------------------------------------------------------------

interface FeatureDbRow {
  id: string; anchor: string; seq: number; name: string; size: string; wave: number | null; day_one: number | null; owner_role: string;
  signoff: string; signoff_set_by_role: string | null; signoff_set_at: string | null; jira_key: string; created_at: string; updated_at: string; rev: number;
}

/** Confirmed features with their live row ids (in sheet order), ordered by anchor then number. */
export function loadFeatures(db: DatabaseSync, projectId: string): RegisterFeature[] {
  return safeRead(db, [], () => {
    const feats = db.prepare('select * from reqreg_feature where project_id = ?').all(projectId) as unknown as FeatureDbRow[];
    const links = db.prepare(`select fr.feature_id, fr.row_id from reqreg_feature_row fr
      join reqreg_row r on r.project_id = fr.project_id and r.id = fr.row_id
      where fr.project_id = ? and r.gone = 0 order by r.ord`).all(projectId) as { feature_id: string; row_id: string }[];
    const byFeature = new Map<string, string[]>();
    for (const l of links) { const a = byFeature.get(l.feature_id) ?? []; a.push(l.row_id); byFeature.set(l.feature_id, a); }
    return feats.map((f) => ({
      id: f.id, anchor: f.anchor, seq: f.seq, name: f.name, size: f.size as Size, wave: f.wave, dayOne: f.day_one === null ? null : !!f.day_one,
      ownerRole: f.owner_role, signoff: f.signoff as SignoffState, signoffSetByRole: f.signoff_set_by_role, signoffSetAt: f.signoff_set_at,
      jiraKey: f.jira_key, createdAt: f.created_at, updatedAt: f.updated_at, rev: f.rev, rowIds: byFeature.get(f.id) ?? [],
    })).sort((a, b) => compareCapability(a.anchor, b.anchor) || a.seq - b.seq);
  });
}

// ---------------------------------------------------------------------------------------------------------------------
// The shared read
// ---------------------------------------------------------------------------------------------------------------------

export interface LoadedRegister {
  /** Live rows (not gone), excluded ones included, in sheet order. */
  rows: RegisterRow[];
  capabilities: RegisterCapability[];
  /** The same capabilities by number. */
  capabilityIndex: Map<string, RegisterCapability>;
  flows: RegisterFlow[];
  /** Live row id to confirmed feature id. */
  featureByRow: Map<string, string>;
  features: RegisterFeature[];
  rev: number;
}

/** Everything about a project's register in one read. Writes nothing; empty when there is no register. */
export function loadRegister(db: DatabaseSync, projectId: string): LoadedRegister {
  const rows = loadRows(db, projectId);
  const capabilities = loadCapabilities(db, projectId);
  const featureByRow = new Map<string, string>();
  for (const r of rows) if (r.featureId) featureByRow.set(r.id, r.featureId);
  return {
    rows, capabilities, capabilityIndex: new Map(capabilities.map((c) => [c.number, c])), flows: loadFlows(db, projectId),
    featureByRow, features: loadFeatures(db, projectId), rev: getRev(db, projectId),
  };
}

/** The Epic capability of a row (its level 2 ancestor on the map), or undefined. */
export function epicOf(caps: CapabilityLookup, row: Pick<RegisterRow, 'capabilityNo' | 'capabilityOverride'>): RegisterCapability | undefined {
  const n = effectiveCapability(row);
  const e = n ? epicNumberOf(n) : undefined;
  if (!e) return undefined;
  const list = Array.isArray(caps) ? caps as readonly RegisterCapability[] : [...(caps as ReadonlyMap<string, RegisterCapability>).values()];
  return list.find((c) => c.number === e);
}

/** True when a row sits under a descoped capability by its own sheet capability (ignoring a person's move). */
export function underDescoped(caps: CapabilityLookup, row: Pick<RegisterRow, 'capabilityNo'>): boolean {
  return !!descopedBy(caps, row.capabilityNo);
}

/** Under a descoped capability and not decided yet (neither left out nor moved). */
export function undecided(caps: CapabilityLookup, row: Pick<RegisterRow, 'capabilityNo' | 'capabilityOverride' | 'excluded'>): boolean {
  return underDescoped(caps, row) && !row.excluded && !row.capabilityOverride;
}

/** The register mode with the default team label filled in. */
export function modeInfo(db: DatabaseSync, projectId: string, projectKey: string): RegisterModeInfo {
  const m = registerMode(db, projectId);
  return { register: m.register, sharedJira: m.sharedJira, teamLabel: m.teamLabel || defaultTeamLabel(projectKey), teamLabelIsDefault: !m.teamLabel };
}

/** Removes everything of the lane for a project, except the mode row (the caller switches the register flag off). */
export function removeRegisterData(db: DatabaseSync, projectId: string): void {
  for (const t of REGISTER_TABLES) {
    if (t === 'reqreg_state' || !hasTable(db, t)) continue;
    db.prepare(`delete from "${t}" where project_id = ?`).run(projectId);
  }
}


// ---------------------------------------------------------------------------------------------------------------------
// Wave 2 reads (design 13.0 item 1). Each read checks its own table, so a database made before wave 2 (where
// ensureRegisterTables has not run yet) answers "nothing" and a read never creates a table. The writes of these tables
// belong to the tab builders' own store files; saveSetting is shared because two tabs keep settings.
// ---------------------------------------------------------------------------------------------------------------------

/** Runs a read and answers `fallback` when `table` does not exist yet. */
function readTable<T>(db: DatabaseSync, table: string, fallback: T, fn: () => T): T {
  return hasTable(db, table) ? fn() : fallback;
}

/** Where a project's flow files are kept: <dataDir>/register/<pid>/flows. */
export function flowFilesDir(dataDir: string, projectId: string): string {
  return join(registerDir(dataDir, projectId), 'flows');
}

/** Where a project's current-system baseline document is kept: <dataDir>/register/<pid>/baseline. */
export function baselineDir(dataDir: string, projectId: string): string {
  return join(registerDir(dataDir, projectId), 'baseline');
}

interface FlowFileDbRow { id: string; file_name: string; sha256: string; bytes: number; raw_path: string; flow_ord: number | null; matched_by: string | null; uploaded_at: string; uploaded_by_role: string }

/** Uploaded flow files, oldest first. */
export function loadFlowFiles(db: DatabaseSync, projectId: string): RegisterFlowFile[] {
  return readTable(db, 'reqreg_flowfile', [], () => (db.prepare('select * from reqreg_flowfile where project_id = ? order by uploaded_at, rowid').all(projectId) as unknown as FlowFileDbRow[])
    .map((r) => ({
      id: r.id, fileName: r.file_name, sha256: r.sha256, bytes: r.bytes, rawPath: r.raw_path, flowOrd: r.flow_ord,
      matchedBy: (r.matched_by as FlowMatchBy | null) ?? null, uploadedAt: r.uploaded_at, uploadedByRole: r.uploaded_by_role,
    })));
}

interface CalloutDbRow { id: string; file_id: string; flow_ord: number | null; ref: string; text: string; shape_id: string; page: string; ord: number }

/** Callouts of every flow file (or of one file), in file order then their order in the file. */
export function loadCallouts(db: DatabaseSync, projectId: string, fileId?: string): RegisterCallout[] {
  return readTable(db, 'reqreg_callout', [], () => {
    const rows = (fileId
      ? db.prepare('select * from reqreg_callout where project_id = ? and file_id = ? order by ord').all(projectId, fileId)
      : db.prepare('select * from reqreg_callout where project_id = ? order by file_id, ord').all(projectId)) as unknown as CalloutDbRow[];
    return rows.map((r) => ({ id: r.id, fileId: r.file_id, flowOrd: r.flow_ord, ref: r.ref, text: r.text, shapeId: r.shape_id, page: r.page, ord: r.ord }));
  });
}

interface FeatureCalloutDbRow { flow_ord: number | null; ref: string; callout_id: string; feature_id: string; by_role: string; at: string }

/** Links of callouts to features, including links whose callout is gone (the reader lists those). */
export function loadFeatureCallouts(db: DatabaseSync, projectId: string): RegisterFeatureCallout[] {
  return readTable(db, 'reqreg_feature_callout', [], () => (db.prepare('select * from reqreg_feature_callout where project_id = ? order by feature_id, at, callout_id').all(projectId) as unknown as FeatureCalloutDbRow[])
    .map((r) => ({ calloutId: r.callout_id, flowOrd: r.flow_ord, ref: r.ref, featureId: r.feature_id, byRole: r.by_role, at: r.at })));
}

/** Wave numbers a person saved per capability, in capability order. Defaults by rule are computed by the Plan tab. */
export function loadCapabilityWaves(db: DatabaseSync, projectId: string): RegisterCapabilityWave[] {
  return readTable(db, 'reqreg_capability_wave', [], () => (db.prepare('select number, wave from reqreg_capability_wave where project_id = ?').all(projectId) as { number: string; wave: number }[])
    .map((r) => ({ number: r.number, wave: r.wave })).sort((a, b) => compareCapability(a.number, b.number)));
}

/** A saved setting, or null while nobody has saved it (the tab then shows its labelled defaults). The value is the JSON
 *  as stored; the owning tab validates it before use. A value that no longer parses reads as null. */
export function loadSetting<T = unknown>(db: DatabaseSync, projectId: string, name: RegisterSettingName): SavedSetting<T> | null {
  return readTable(db, 'reqreg_setting', null, () => {
    const r = db.prepare('select value, updated_at, updated_by_role from reqreg_setting where project_id = ? and name = ?').get(projectId, name) as
      { value: string; updated_at: string; updated_by_role: string } | undefined;
    if (!r) return null;
    try { return { value: JSON.parse(r.value) as T, updatedAt: r.updated_at, updatedByRole: r.updated_by_role }; } catch { return null; }
  });
}

/** Saves a setting (insert or replace). Call inside the write's transaction, then bumpRev and audit. */
export function saveSetting(db: DatabaseSync, projectId: string, name: RegisterSettingName, value: unknown, role: string, at = new Date().toISOString()): void {
  db.prepare(`insert into reqreg_setting (project_id, name, value, updated_at, updated_by_role) values (?,?,?,?,?)
    on conflict(project_id, name) do update set value = excluded.value, updated_at = excluded.updated_at, updated_by_role = excluded.updated_by_role`)
    .run(projectId, name, JSON.stringify(value), at, role);
}

/** The saved point ranges per T-shirt size, or null while not saved. */
export function loadSizing(db: DatabaseSync, projectId: string): SavedSetting<Partial<RegisterSizing>> | null {
  return loadSetting<Partial<RegisterSizing>>(db, projectId, 'sizing');
}

/** The saved capacity settings, or null while not saved. */
export function loadCapacity(db: DatabaseSync, projectId: string): SavedSetting<Partial<RegisterCapacity>> | null {
  return loadSetting<Partial<RegisterCapacity>>(db, projectId, 'capacity');
}

/** The saved callout marker, or the default 'tech-dev' with saved false. */
export function loadFlowMarker(db: DatabaseSync, projectId: string): { marker: string; saved: boolean } {
  const s = loadSetting<unknown>(db, projectId, 'flow-marker');
  return typeof s?.value === 'string' && s.value.trim() ? { marker: s.value, saved: true } : { marker: DEFAULT_FLOW_MARKER, saved: false };
}

interface BaselineDbRow { file_name: string; sha256: string; bytes: number; raw_path: string; sheet: string | null; header_row: number | null; mapping: string | null; confirmed: number; uploaded_at: string; uploaded_by_role: string }
interface BaselineItemDbRow { id: string; key: string; text: string; text_hash: string; group_name: string; sheet: string; row_no: number; ord: number }
interface BaselineTagDbRow { row_id: string; tag: string; item_id: string | null; row_text_hash: string; confirmed: number; by_role: string; at: string }

const parseJson = <T>(s: string | null): T | null => { if (!s) return null; try { return JSON.parse(s) as T; } catch { return null; } };

/** The current-system baseline: the file and its mapping, its items in sheet order, the tags a person confirmed or
 *  changed (suggestions are computed by the Baseline tab, never stored), and the confirmed "existed before" links. */
export function loadBaseline(db: DatabaseSync, projectId: string): LoadedBaseline {
  const fileRow = readTable(db, 'reqreg_baseline', undefined, () => db.prepare('select * from reqreg_baseline where project_id = ?').get(projectId) as BaselineDbRow | undefined);
  const file: RegisterBaselineFile | null = fileRow ? {
    fileName: fileRow.file_name, sha256: fileRow.sha256, bytes: fileRow.bytes, rawPath: fileRow.raw_path, sheet: fileRow.sheet, headerRow: fileRow.header_row,
    mapping: parseJson<BaselineMapping>(fileRow.mapping), confirmed: !!fileRow.confirmed, uploadedAt: fileRow.uploaded_at, uploadedByRole: fileRow.uploaded_by_role,
  } : null;
  const items = readTable(db, 'reqreg_baseline_item', [], () => (db.prepare('select * from reqreg_baseline_item where project_id = ? order by ord').all(projectId) as unknown as BaselineItemDbRow[])
    .map((r) => ({ id: r.id, key: r.key, text: r.text, textHash: r.text_hash, group: r.group_name, sheet: r.sheet, rowNo: r.row_no, ord: r.ord })));
  const tags = readTable(db, 'reqreg_baseline_tag', [], () => (db.prepare('select * from reqreg_baseline_tag where project_id = ? order by row_id').all(projectId) as unknown as BaselineTagDbRow[])
    .map((r) => ({ rowId: r.row_id, tag: r.tag as BaselineTagValue, itemId: r.item_id, rowTextHash: r.row_text_hash, confirmed: !!r.confirmed, byRole: r.by_role, at: r.at })));
  const features = readTable(db, 'reqreg_baseline_feature', [], () => (db.prepare('select feature_id, group_name, by_role, at from reqreg_baseline_feature where project_id = ? order by feature_id').all(projectId) as { feature_id: string; group_name: string; by_role: string; at: string }[])
    .map((r) => ({ featureId: r.feature_id, group: r.group_name, byRole: r.by_role, at: r.at })));
  return { file, items, tags, features };
}
